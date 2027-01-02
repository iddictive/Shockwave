// GPU-instanced HDR sparks, molten slag, shrapnel & unified 3D OBB ricochet system.
// - 1 draw call per burst, screen-space velocity-aligned tapered SDF capsule needles
// - Exact linear-drag ballistics with up to 2 analytical terrain/crater/3D-OBB ricochets
// - Unified 3D OBB schema (`center/halfExtents/yaw/restitution` + `min/max` + `minX..maxZ` fallback)
//   so sparks genuinely ricochet off DDG-51 hull & superstructure AND Land baffle wall/containers/bunker!
// - Nuclear Midair ember buoyancy & anvil-torus scaling (`Math.max(1.0, blastRadius / 65.0)`)
// - Pooled ShaderMaterials + zero-churn `warmUp()` (0 GL_INVALID_VALUE warnings)
// - Crisp Pass 3c hardware-depth soft occlusion against `sceneRT.depthTexture`
// - Zero unseeded `Math.random()`

import * as THREE from 'three';
import {
  EXPLOSION_SPECS,
  SurfaceKind,
  TANDEM_DELAY,
  WarheadWire,
  createSeededRng,
  evaluateTerrainBaseHeight,
  evaluateTerrainBaseNormal,
} from './explosion_math.js?v=21';

const MAX_BURSTS_DEFAULT = 12;
const NO_BOUNCE_PAD = 10.0;

const QUAD_POSITIONS = new Float32Array([
  -1, -1, 0,
   1, -1, 0,
  -1,  1, 0,
   1,  1, 0,
]);
const QUAD_INDICES = new Uint16Array([0, 1, 2, 2, 1, 3]);

// 1x1 fallback texture so uSceneDepthTex is always bound to a valid sampler2D even during boot warmUp
let _fallbackDepthTex = null;
function getFallbackDepthTexture() {
  if (!_fallbackDepthTex) {
    const data = new Uint8Array([255, 255, 255, 255]);
    _fallbackDepthTex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    _fallbackDepthTex.minFilter = THREE.NearestFilter;
    _fallbackDepthTex.magFilter = THREE.NearestFilter;
    _fallbackDepthTex.needsUpdate = true;
  }
  return _fallbackDepthTex;
}

/**
 * Helper constructing exact 2-OBB DDG-51 hull + superstructure descriptors in canonical
 * `{ center, halfExtents, yaw, restitution }` schema unified with Land OBBs.
 */
export function buildShipHullObbs(shipPos, headingRad = 0.62) {
  const sx = shipPos?.x ?? shipPos?.[0] ?? 0;
  const sy = shipPos?.y ?? shipPos?.[1] ?? 0;
  const sz = shipPos?.z ?? shipPos?.[2] ?? 0;
  const hd = Number.isFinite(headingRad) ? headingRad : 0.62;
  const fx = Math.sin(hd);
  const fz = Math.cos(hd);
  return [
    {
      center: [sx, sy + 2.5, sz],
      halfExtents: [6.2, 4.2, 41.0],
      yaw: hd,
      restitution: 0.68,
      kind: 2,
    },
    {
      center: [sx + fx * 4.0, sy + 9.5, sz + fz * 4.0],
      halfExtents: [4.8, 5.2, 16.0],
      yaw: hd,
      restitution: 0.74,
      kind: 2,
    },
  ];
}

// Kind encodings packed in aStyle.z:
//   0.0 = FocusedJet electric cyan-white plasma lance spark
//   0.5 = FocusedJet molten copper-gold slag shard
//   1.0 = Incendiary weeping magnesium / thermite drop
//   2.0 = HE / Thermobaric casing steel-gold fragmentation spark
//   2.5 = Cluster submunition spark
//   3.0 = Thermobaric turbulent rising ember
//   3.5 = Nuclear convective stem / anvil ember
export const SPARKS_VS = /* glsl */ `
precision highp float;

in vec3 aOrigin;
in vec3 aVel;
in vec3 aBouncePos;
in vec3 aBounceVel;
in vec3 aBounce2Pos;
in vec3 aBounce2Vel;
in vec4 aTiming;   // delay, tBounce1, tBounce2, life
in vec4 aPhysics;  // drag, gravEff, windScale, swirlAmp
in vec4 aStyle;    // size, heat, kind, seed

uniform float uAge;
uniform vec2 uWindXZ;
uniform vec2 uSpawnWindXZ;
uniform vec2 uViewport;
uniform float uDpr;
uniform vec3 uBurstOrigin;

out vec2 vLocalCoord;
out vec2 vLocalQuad;
out vec4 vCapsule;   // segLenPx, coreRadiusPx, padPx, segAgeNorm
out vec4 vColorMeta; // temp, intensity, kind, seed
out float vBounceFlash;
out float vAlpha;
out float vClipDepth;
out vec2 vDepthSoft; // (epsBehind, epsFront) in window depth units

float sparkTravel(float t, float d) {
  float dt = d * t;
  if (dt < 0.02) {
    return t * (1.0 - 0.5 * dt + dt * dt * 0.1666667);
  }
  return (1.0 - exp(-dt)) / d;
}

float sparkGravDisp(float t, float d) {
  float dt = d * t;
  if (dt < 0.02) {
    return 0.5 * t * t * (1.0 - dt * 0.3333333);
  }
  float tr = (1.0 - exp(-dt)) / d;
  return (t - tr) / d;
}

vec3 evalDragSegment(vec3 p0, vec3 v0, float lt, float drag, float gravEff, vec2 windXZ, float windScale) {
  float d = max(drag, 0.001);
  float tr = sparkTravel(lt, d);
  float gd = sparkGravDisp(lt, d);
  float wl = max(0.0, lt - tr);
  return p0 + v0 * tr + vec3(windXZ.x * windScale * wl, gravEff * gd, windXZ.y * windScale * wl);
}

vec3 evalDragVel(vec3 v0, float lt, float drag, float gravEff, vec2 windXZ, float windScale) {
  float d = max(drag, 0.001);
  float e = exp(-d * lt);
  float tr = sparkTravel(lt, d);
  return v0 * e + vec3(windXZ.x * windScale * (1.0 - e), gravEff * tr, windXZ.y * windScale * (1.0 - e));
}

vec3 evalEmberSwirl(float t, float kind, float swirlAmp, float seed, vec3 p0) {
  if (swirlAmp <= 0.0001) return vec3(0.0);
  float ramp = smoothstep(0.0, 0.32, t);
  float phase = seed * 6.2831853;
  float freq = mix(1.05, 2.35, fract(seed * 7.31));
  float s1 = sin(t * freq + phase);
  float c1 = cos(t * freq * 0.87 + phase * 1.3);
  float s2 = sin(t * freq * 2.13 - phase * 0.7);
  vec3 turb = vec3(s1 + 0.35 * s2, 0.14 * sin(t * freq * 1.4 + phase * 2.1), c1 - 0.35 * s2) * (swirlAmp * ramp);

  // Nuclear convective toroidal pull: wide ring pinches inward into the rising stem & anvil torus
  if (kind > 3.25) {
    vec2 rel = p0.xz - uBurstOrigin.xz;
    float r = length(rel);
    if (r > 1.0) {
      vec2 radialDir = rel / r;
      vec2 tangDir = vec2(-radialDir.y, radialDir.x);
      float pinch = 1.0 - exp(-t * 0.42);
      float swirlDir = (fract(seed * 19.7) > 0.5) ? 1.0 : -1.0;
      float inward = -r * 0.42 * pinch * ramp;
      float vortex = (0.35 + 0.45 * swirlAmp) * t * swirlDir * ramp;
      turb.xz += radialDir * inward + tangDir * vortex;
    }
  }
  return turb;
}

vec3 evalSparkPos(float t, float tB1, float tB2, float life, float drag, float gravEff, float windScale, float swirlAmp, float kind, float seed) {
  bool freeFly = (tB1 >= life);
  vec2 w0 = freeFly ? uWindXZ : uSpawnWindXZ;
  vec3 basePos;
  if (t < tB1) {
    basePos = evalDragSegment(aOrigin, aVel, t, drag, gravEff, w0, windScale);
  } else if (t < tB2) {
    float lt = t - tB1;
    vec2 w1 = (tB2 >= life) ? mix(uSpawnWindXZ, uWindXZ, smoothstep(0.0, 0.28, lt)) : uSpawnWindXZ;
    basePos = evalDragSegment(aBouncePos, aBounceVel, lt, drag, gravEff, w1, windScale);
  } else {
    float lt = t - tB2;
    vec2 w2 = mix(uSpawnWindXZ, uWindXZ, smoothstep(0.0, 0.28, lt));
    basePos = evalDragSegment(aBounce2Pos, aBounce2Vel, lt, drag, gravEff, w2, windScale);
  }
  return basePos + (freeFly ? evalEmberSwirl(t, kind, swirlAmp, seed, aOrigin) : vec3(0.0));
}

vec3 evalSparkVel(float t, float tB1, float tB2, float life, float drag, float gravEff, float windScale) {
  bool freeFly = (tB1 >= life);
  vec2 w = freeFly ? uWindXZ : uSpawnWindXZ;
  if (t < tB1) return evalDragVel(aVel, t, drag, gravEff, w, windScale);
  if (t < tB2) return evalDragVel(aBounceVel, t - tB1, drag, gravEff, w, windScale);
  return evalDragVel(aBounce2Vel, t - tB2, drag, gravEff, uWindXZ, windScale);
}

void main() {
  float delay = aTiming.x;
  float tB1 = aTiming.y;
  float tB2 = aTiming.z;
  float life = max(aTiming.w, 0.001);

  float t = uAge - delay;
  if (t <= 0.0 || t >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vLocalCoord = vec2(0.0);
    vLocalQuad = vec2(0.0);
    vCapsule = vec4(0.0);
    vColorMeta = vec4(0.0);
    vBounceFlash = 0.0;
    vAlpha = 0.0;
    vClipDepth = 1.0;
    vDepthSoft = vec2(0.0004, 0.0008);
    return;
  }

  float drag = max(aPhysics.x, 0.001);
  float gravEff = aPhysics.y;
  float windScale = aPhysics.z;
  float swirlAmp = aPhysics.w;

  float baseSize = max(aStyle.x, 0.02);
  float birthHeat = aStyle.y;
  float kind = aStyle.z;
  float seed = aStyle.w;

  float ageNorm = clamp(t / life, 0.0, 1.0);
  float segStart = (t >= tB2) ? tB2 : ((t >= tB1) ? tB1 : 0.0);

  float exposureDt;
  if (kind < 0.75) {
    exposureDt = mix(0.036, 0.082, fract(seed * 13.7));
  } else if (kind < 1.5) {
    exposureDt = mix(0.055, 0.115, fract(seed * 11.3));
  } else if (kind < 2.75) {
    exposureDt = mix(0.034, 0.072, fract(seed * 17.9));
  } else {
    exposureDt = mix(0.016, 0.034, fract(seed * 23.1));
  }

  float tTail = max(segStart, t - exposureDt);
  vec3 posHead = evalSparkPos(t, tB1, tB2, life, drag, gravEff, windScale, swirlAmp, kind, seed);
  vec3 posTail = evalSparkPos(tTail, tB1, tB2, life, drag, gravEff, windScale, swirlAmp, kind, seed);

  if (t - tTail < 0.0008) {
    vec3 vNow = evalSparkVel(t, tB1, tB2, life, drag, gravEff, windScale);
    posTail = posHead - vNow * min(exposureDt, 0.016);
  }

  vec4 vH = viewMatrix * vec4(posHead, 1.0);
  vec4 vT = viewMatrix * vec4(posTail, 1.0);
  const float NEAR_Z = -0.25;
  if (vH.z > NEAR_Z && vT.z > NEAR_Z) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vLocalCoord = vec2(0.0);
    vLocalQuad = vec2(0.0);
    vCapsule = vec4(0.0);
    vColorMeta = vec4(0.0);
    vBounceFlash = 0.0;
    vAlpha = 0.0;
    vClipDepth = 1.0;
    vDepthSoft = vec2(0.0004, 0.0008);
    return;
  }
  if (vT.z > NEAR_Z && vH.z <= NEAR_Z) {
    float frac = clamp((NEAR_Z - vH.z) / max(vT.z - vH.z, 1e-5), 0.0, 1.0);
    vT = mix(vH, vT, frac);
  } else if (vH.z > NEAR_Z && vT.z <= NEAR_Z) {
    float frac = clamp((NEAR_Z - vT.z) / max(vH.z - vT.z, 1e-5), 0.0, 1.0);
    vH = mix(vT, vH, frac);
  }

  vec4 clipH = projectionMatrix * vH;
  vec4 clipT = projectionMatrix * vT;
  if (min(clipH.w, clipT.w) < 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vLocalCoord = vec2(0.0);
    vLocalQuad = vec2(0.0);
    vCapsule = vec4(0.0);
    vColorMeta = vec4(0.0);
    vBounceFlash = 0.0;
    vAlpha = 0.0;
    vClipDepth = 1.0;
    vDepthSoft = vec2(0.0004, 0.0008);
    return;
  }

  vec2 vp = max(uViewport, vec2(1.0));
  vec2 ndcH = clipH.xy / clipH.w;
  vec2 ndcT = clipT.xy / clipT.w;
  vec2 segPx = (ndcH - ndcT) * vp * 0.5;
  float rawLenPx = length(segPx);
  vec2 axis = rawLenPx > 0.001 ? (segPx / rawLenPx) : vec2(0.0, 1.0);
  vec2 side = vec2(-axis.y, axis.x);

  float maxStreakPx = vp.y * 0.28;
  float segLenPx = min(rawLenPx, maxStreakPx);
  float tClipFrac = rawLenPx > 0.001 ? (segLenPx / rawLenPx) : 0.0;

  float flash1 = (t >= tB1 && tB1 < life) ? exp(-(t - tB1) / 0.050) : 0.0;
  float flash2 = (t >= tB2 && tB2 < life) ? exp(-(t - tB2) / 0.044) : 0.0;
  float bounceFlash = clamp(flash1 + flash2 * 0.85, 0.0, 1.25);

  float coolExp = (kind < 0.75) ? 1.85 : (kind < 1.5) ? 1.05 : (kind < 2.75) ? 2.15 : 0.85;
  float temp = clamp(pow(max(1.0 - ageNorm, 0.0), coolExp) + bounceFlash * 0.26, 0.0, 1.15);

  float remaining = max(life - t, 0.0);
  float remFrac = clamp(remaining / life, 0.0, 1.0);
  float birthFade = smoothstep(0.0, 0.012, t);
  float endFade = smoothstep(0.0, 0.25, remFrac);
  float quenchFade = (tB1 >= life && life < 2.2) ? (1.0 - smoothstep(life - 0.045, life, t)) : 1.0;

  bool isEmber = (kind > 2.75);
  bool isIncendiary = (kind > 0.75 && kind < 1.5);
  float dprScale = clamp(uDpr, 1.0, 2.5);
  float worldRadiusPx = baseSize * abs(projectionMatrix[1][1]) * vp.y * 0.5 / max(clipH.w, 0.25);
  float minRadiusPx = (isEmber ? mix(0.60, 0.78, clamp(temp, 0.0, 1.0)) : mix(0.62, 0.82, clamp(temp, 0.0, 1.0))) * mix(1.0, 1.22, dprScale - 1.0);
  float maxRadiusPx = (isEmber ? 2.45 : isIncendiary ? 2.15 : 1.90) * dprScale;
  float coreRadiusPx = max(minRadiusPx, min(worldRadiusPx, maxRadiusPx));
  coreRadiusPx *= (1.0 + bounceFlash * 0.28);
  coreRadiusPx *= mix(0.62, 1.0, clamp(0.35 + temp * 0.65, 0.0, 1.0));
  coreRadiusPx *= mix(0.50, 1.0, endFade);

  float haloR = coreRadiusPx * (isEmber ? 0.54 : 0.60);
  float padPx = max(haloR * 6.5, coreRadiusPx * 5.2) + 4.0 * dprScale;

  float uAlong = mix(-padPx, segLenPx + padPx, position.y * 0.5 + 0.5);
  float uAcross = position.x * padPx;

  float depthLerp = segLenPx > 0.001 ? clamp(uAlong / segLenPx, 0.0, 1.0) : 1.0;
  float clipZ = mix(mix(clipH.z, clipT.z, tClipFrac), clipH.z, depthLerp);
  float clipW = mix(mix(clipH.w, clipT.w, tClipFrac), clipH.w, depthLerp);

  vec2 headPx = ndcH * vp * 0.5;
  vec2 ptPx = headPx - axis * (segLenPx - uAlong) + side * uAcross;
  gl_Position = vec4((ptPx / (vp * 0.5)) * clipW, clipZ, clipW);

  vClipDepth = clamp((gl_Position.z / max(gl_Position.w, 1e-5)) * 0.5 + 0.5, 0.0, 1.0);
  float dzPerM = (projectionMatrix[2][3] < -0.5)
    ? (-0.5 * projectionMatrix[3][2] / max(clipW * clipW, 0.25))
    : (0.5 * abs(projectionMatrix[2][2]));
  vDepthSoft = vec2(
    clamp(dzPerM * 0.22, 1.5e-6, 0.0004),
    clamp(dzPerM * 0.55, 3.0e-6, 0.0008)
  );

  float intensity = birthHeat * mix(0.28, 1.0, clamp(temp, 0.0, 1.0)) * (0.35 + 0.65 * endFade) * (1.0 + bounceFlash * 0.45);

  vLocalCoord = vec2(uAlong, uAcross);
  vLocalQuad = position.xy;
  vCapsule = vec4(segLenPx, coreRadiusPx, padPx, ageNorm);
  vColorMeta = vec4(clamp(temp, 0.0, 1.0), intensity, kind, seed);
  vBounceFlash = bounceFlash;
  vAlpha = birthFade * endFade * quenchFade;
}
`;

export const SPARKS_FS = /* glsl */ `
precision highp float;

in vec2 vLocalCoord;
in vec2 vLocalQuad;
in vec4 vCapsule;
in vec4 vColorMeta;
in float vBounceFlash;
in float vAlpha;
in float vClipDepth;
in vec2 vDepthSoft;

out vec4 fragColor;

uniform float uAge;
uniform vec2 uViewport;
uniform sampler2D uSceneDepthTex;
uniform float uUseSceneDepth;

vec3 sparkBlackbody(float temp, float kind, float seed) {
  float t = clamp(temp, 0.0, 1.0);
  if (kind < 0.75) {
    bool isElectric = (kind < 0.25);
    vec3 cCold = vec3(0.68, 0.065, 0.012);
    vec3 cMid  = vec3(1.00, 0.42, 0.055);
    vec3 cWarm = isElectric ? vec3(0.56, 0.88, 1.00) : vec3(1.00, 0.88, 0.56);
    vec3 cHot  = isElectric ? vec3(0.84, 0.96, 1.00) : vec3(1.00, 0.96, 0.82);
    vec3 col = mix(cCold, cMid, smoothstep(0.0, 0.38, t));
    col = mix(col, cWarm, smoothstep(0.32, 0.72, t));
    col = mix(col, cHot, smoothstep(0.68, 1.0, t));
    return col;
  }
  if (kind < 1.5) {
    vec3 cCold = vec3(0.52, 0.035, 0.008);
    vec3 cMid  = vec3(0.98, 0.24, 0.025);
    vec3 cWarm = vec3(1.00, 0.74, 0.22);
    vec3 cHot  = vec3(1.00, 0.99, 0.84);
    vec3 col = mix(cCold, cMid, smoothstep(0.0, 0.34, t));
    col = mix(col, cWarm, smoothstep(0.30, 0.68, t));
    col = mix(col, cHot, smoothstep(0.66, 1.0, t));
    return col;
  }
  if (kind < 2.75) {
    bool isCluster = (kind > 2.25);
    vec3 cCold = vec3(0.56, 0.06, 0.012);
    vec3 cMid  = vec3(1.00, 0.38, 0.05);
    vec3 cWarm = vec3(1.00, 0.76, 0.28);
    vec3 cHot  = isCluster ? vec3(0.92, 0.97, 1.00) : vec3(1.00, 0.94, 0.74);
    vec3 col = mix(cCold, cMid, smoothstep(0.0, 0.35, t));
    col = mix(col, cWarm, smoothstep(0.32, 0.68, t));
    col = mix(col, cHot, smoothstep(0.66, 1.0, t));
    return col;
  }
  float sparkFleck = step(0.84, fract(seed * 29.7));
  vec3 cCold = vec3(0.38, 0.032, 0.005);
  vec3 cMid  = vec3(0.96, 0.25, 0.022);
  vec3 cWarm = vec3(1.00, 0.56, 0.11);
  vec3 cHot  = mix(vec3(1.00, 0.84, 0.42), vec3(1.00, 0.96, 0.78), sparkFleck);
  vec3 col = mix(cCold, cMid, smoothstep(0.0, 0.36, t));
  col = mix(col, cWarm, smoothstep(0.32, 0.72, t));
  col = mix(col, cHot, smoothstep(0.70, 1.0, t));
  return col;
}

void main() {
  if (vAlpha <= 0.0001) discard;

  // Crisp Pass 3c hardware-depth occlusion against sceneRT.depthTexture (baffle wall, bunker,
  // ISO containers, basalt cliffs, DDG-51 hull) while blazing unimpeded over Pass 3 smoke.
  float depthVis = 1.0;
  if (uUseSceneDepth > 0.5) {
    float sceneD = texture(uSceneDepthTex, gl_FragCoord.xy / max(uViewport, vec2(1.0))).r;
    if (sceneD < 0.99999) {
      depthVis = smoothstep(vClipDepth - vDepthSoft.x, vClipDepth + vDepthSoft.y, sceneD);
    }
    if (depthVis <= 0.0001) discard;
  }

  float segLen = vCapsule.x;
  float coreR = max(vCapsule.y, 0.35);
  float padPx = max(vCapsule.z, 1.0);
  float temp = vColorMeta.x;
  float intensity = vColorMeta.y;
  float kind = vColorMeta.z;
  float seed = vColorMeta.w;
  bool isEmber = (kind > 2.75);

  float sideFade = 1.0 - smoothstep(0.66, 0.94, abs(vLocalQuad.x));
  float endDistPx = min(vLocalCoord.x + padPx, (segLen + padPx) - vLocalCoord.x);
  float endFade = smoothstep(padPx * 0.04, padPx * 0.34, endDistPx);
  float edgeFade = sideFade * endFade;
  if (edgeFade <= 0.0001) discard;

  float s = segLen > 0.01 ? clamp(vLocalCoord.x / segLen, 0.0, 1.0) : 1.0;
  float taper = (segLen > 1.5) ? mix(0.18, 1.0, pow(max(s, 0.0), 0.72)) : 1.0;
  float localR = coreR * taper;

  float qx = clamp(vLocalCoord.x, 0.0, segLen);
  float d = length(vec2(vLocalCoord.x - qx, vLocalCoord.y));
  float dHead = length(vec2(vLocalCoord.x - segLen, vLocalCoord.y));

  float coreMask = 1.0 - smoothstep(localR * 0.08, localR * 0.72, d);
  float innerGlow = exp(-(d * d) / max(localR * localR * 0.85, 0.22)) * 0.42;
  float haloR = coreR * (isEmber ? 0.54 : 0.60);
  float outerHalo = exp(-d / max(haloR, 0.45)) * (isEmber ? 0.14 : 0.17);
  float headTip = exp(-(dHead * dHead) / max(coreR * coreR * 0.68, 0.22)) * (0.42 + 0.48 * vBounceFlash);

  float tailEnv = (segLen > 1.5) ? (pow(max(s, 0.0), 1.85) * smoothstep(0.0, 0.12, s)) : 1.0;
  float flickerFreq = (kind > 0.75 && kind < 1.5) ? 46.0 : isEmber ? 9.5 : 31.0;
  float flicker = 0.78 + 0.22 * sin(uAge * flickerFreq + seed * 51.3 - vLocalCoord.x * 0.38)
                              * cos(uAge * (flickerFreq * 0.63) + seed * 19.7);
  if (isEmber) {
    float pulse = 0.62 + 0.38 * sin(uAge * 7.2 + seed * 37.9);
    flicker = mix(flicker, pulse * (0.85 + 0.25 * sin(uAge * 21.0 + seed * 11.4)), 0.65);
  }

  float streakDim = mix(1.0, 0.68, smoothstep(14.0, 145.0, segLen));
  float localTemp = clamp(temp * mix(0.46, 1.0, pow(max(s, 0.0), 0.58)) + headTip * 0.22, 0.0, 1.0);
  vec3 col = sparkBlackbody(localTemp, kind, seed);

  float whiteHot = clamp(coreMask * temp * (0.35 + 0.65 * s + vBounceFlash * 0.4), 0.0, 1.0);
  col = mix(col, vec3(1.0, 0.99, 0.95), whiteHot * 0.44);

  float shape = (coreMask * 1.05 + innerGlow + outerHalo * (0.45 + 0.55 * temp)) * tailEnv * streakDim;
  shape += headTip * 0.68;

  float alpha = clamp(shape * vAlpha * flicker * edgeFade * depthVis, 0.0, 1.0);
  if (alpha <= 0.0001) discard;

  vec3 hdr = col * intensity * (0.46 + 0.64 * coreMask + headTip * 0.42) * edgeFade;
  fragColor = vec4(hdr, alpha);
}
`;

// ============================================================================
// Physics & Unified 3D OBB Collision Helpers
// ============================================================================
function normalizeTypeId(typeId) {
  if (typeof typeId === 'number') {
    if (typeId === WarheadWire.Nuclear) return 'nuclear';
    if (typeId === WarheadWire.Thermobaric) return 'thermobaric';
    if (typeId === WarheadWire.Incendiary) return 'incendiary';
    if (typeId === WarheadWire.Cluster) return 'cluster';
    if (typeId === WarheadWire.TandemJet || typeId === WarheadWire.FocusedContact) return 'focused';
    return 'he';
  }
  const s = String(typeId || 'he').toLowerCase();
  if (s.includes('nuc')) return 'nuclear';
  if (s.includes('therm')) return 'thermobaric';
  if (s.includes('inc') || s.includes('mag')) return 'incendiary';
  if (s.includes('clust')) return 'cluster';
  if (s.includes('focus') || s.includes('jet') || s.includes('tandem')) return 'focused';
  return 'he';
}

function readVec3(v, fallback = [0, 0, 0]) {
  if (!v) return { x: fallback[0], y: fallback[1], z: fallback[2] };
  if (Array.isArray(v)) {
    return {
      x: Number.isFinite(v[0]) ? v[0] : fallback[0],
      y: Number.isFinite(v[1]) ? v[1] : fallback[1],
      z: Number.isFinite(v[2]) ? v[2] : fallback[2],
    };
  }
  return {
    x: Number.isFinite(v.x) ? v.x : fallback[0],
    y: Number.isFinite(v.y) ? v.y : fallback[1],
    z: Number.isFinite(v.z) ? v.z : fallback[2],
  };
}

function readWind(getWindXZ) {
  if (typeof getWindXZ !== 'function') return [0, 0];
  const w = getWindXZ();
  if (!w) return [0, 0];
  if (Array.isArray(w)) return [Number.isFinite(w[0]) ? w[0] : 0, Number.isFinite(w[1]) ? w[1] : 0];
  return [Number.isFinite(w.x) ? w.x : 0, Number.isFinite(w.z) ? w.z : (Number.isFinite(w.y) ? w.y : 0)];
}

function travelDist(t, d) {
  const dt = d * t;
  if (dt < 0.02) return t * (1 - 0.5 * dt + dt * dt / 6);
  return (1 - Math.exp(-dt)) / d;
}

function gravDisp(t, d) {
  const dt = d * t;
  if (dt < 0.02) return 0.5 * t * t * (1 - dt / 3);
  return (t - travelDist(t, d)) / d;
}

function evalArcJS(px, py, pz, vx, vy, vz, t, drag, gravEff, wx, wz, windScale, out) {
  const d = Math.max(drag, 0.001);
  const tr = travelDist(t, d);
  const gd = gravDisp(t, d);
  const wl = Math.max(0, t - tr);
  out.x = px + vx * tr + wx * windScale * wl;
  out.y = py + vy * tr + gravEff * gd;
  out.z = pz + vz * tr + wz * windScale * wl;
}

function evalVelJS(vx, vy, vz, t, drag, gravEff, wx, wz, windScale, out) {
  const d = Math.max(drag, 0.001);
  const e = Math.exp(-d * t);
  const tr = travelDist(t, d);
  out.x = vx * e + wx * windScale * (1 - e);
  out.y = vy * e + gravEff * tr;
  out.z = vz * e + wz * windScale * (1 - e);
}

function sampleSurfaceHeight(x, z, surface, craterField) {
  if (surface === SurfaceKind.Sea) return 0.0;
  let h = evaluateTerrainBaseHeight(x, z);
  if (craterField && typeof craterField.evaluate === 'function') {
    h += craterField.evaluate(x, z).dy;
  }
  return h;
}

function sampleSurfaceNormal(x, z, surface, craterField) {
  if (surface === SurfaceKind.Sea) return { x: 0, y: 1, z: 0 };
  if (craterField && typeof craterField.evaluate === 'function') {
    const cs = craterField.evaluate(x, z);
    if (Math.abs(cs.slopeX) > 1e-4 || Math.abs(cs.slopeZ) > 1e-4) {
      const eps = 0.6;
      const hx = (evaluateTerrainBaseHeight(x + eps, z) - evaluateTerrainBaseHeight(x - eps, z)) / (2 * eps) + cs.slopeX;
      const hz = (evaluateTerrainBaseHeight(x, z + eps) - evaluateTerrainBaseHeight(x, z - eps)) / (2 * eps) + cs.slopeZ;
      const sx = -hx;
      const sz = -hz;
      const inv = 1 / Math.hypot(sx, 1, sz);
      return { x: sx * inv, y: inv, z: sz * inv };
    }
  }
  return evaluateTerrainBaseNormal(x, z);
}

/**
 * Normalizes obstacles from ALL valid schemas so DDG-51 hull & Land OBBs can never silently drop:
 * 1) Unified 3D OBB: `{ center, halfExtents, yaw|rotationY, restitution }`
 * 2) Vec3 bounds: `{ min, max, yaw|rotationY, restitution }`
 * 3) Flat AABB fallback: `{ minX, maxX, minY, maxY, minZ, maxZ, yaw|rotationY, restitution }`
 */
export function normalizeObstacles(rawObstacles) {
  if (!Array.isArray(rawObstacles) || rawObstacles.length === 0) return [];
  const out = [];
  for (const obs of rawObstacles) {
    if (!obs) continue;
    let cx, cy, cz, hx, hy, hz;
    if (obs.center && obs.halfExtents) {
      const c = readVec3(obs.center);
      const h = readVec3(obs.halfExtents);
      cx = c.x; cy = c.y; cz = c.z;
      hx = Math.max(0.05, Math.abs(h.x));
      hy = Math.max(0.05, Math.abs(h.y));
      hz = Math.max(0.05, Math.abs(h.z));
    } else if (obs.min && obs.max) {
      const mn = readVec3(obs.min);
      const mx = readVec3(obs.max);
      cx = 0.5 * (mn.x + mx.x);
      cy = 0.5 * (mn.y + mx.y);
      cz = 0.5 * (mn.z + mx.z);
      hx = Math.max(0.05, 0.5 * Math.abs(mx.x - mn.x));
      hy = Math.max(0.05, 0.5 * Math.abs(mx.y - mn.y));
      hz = Math.max(0.05, 0.5 * Math.abs(mx.z - mn.z));
    } else if (
      Number.isFinite(obs.minX) && Number.isFinite(obs.maxX) &&
      Number.isFinite(obs.minY) && Number.isFinite(obs.maxY) &&
      Number.isFinite(obs.minZ) && Number.isFinite(obs.maxZ)
    ) {
      cx = 0.5 * (obs.minX + obs.maxX);
      cy = 0.5 * (obs.minY + obs.maxY);
      cz = 0.5 * (obs.minZ + obs.maxZ);
      hx = Math.max(0.05, 0.5 * Math.abs(obs.maxX - obs.minX));
      hy = Math.max(0.05, 0.5 * Math.abs(obs.maxY - obs.minY));
      hz = Math.max(0.05, 0.5 * Math.abs(obs.maxZ - obs.minZ));
    } else {
      continue;
    }
    const yaw = Number.isFinite(obs.yaw) ? obs.yaw : (Number.isFinite(obs.rotationY) ? obs.rotationY : 0);
    out.push({
      cx, cy, cz, hx, hy, hz,
      cosY: Math.cos(yaw),
      sinY: Math.sin(yaw),
      restitution: Number.isFinite(obs.restitution) ? obs.restitution : 0.72,
    });
  }
  return out;
}

// Exact slab segment intersection against an oriented 3D box (Y-axis yaw)
function intersectSegmentObstacles(p0, p1, obstacles) {
  if (obstacles.length === 0) return null;
  let best = null;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dz = p1.z - p0.z;

  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    const r0x = p0.x - o.cx;
    const r0z = p0.z - o.cz;
    const l0x = r0x * o.cosY - r0z * o.sinY;
    const l0y = p0.y - o.cy;
    const l0z = r0x * o.sinY + r0z * o.cosY;

    const ldx = dx * o.cosY - dz * o.sinY;
    const ldy = dy;
    const ldz = dx * o.sinY + dz * o.cosY;

    let tMin = 0.0;
    let tMax = 1.0;
    let hitAxis = -1;
    let hitSign = 1;

    if (Math.abs(ldx) < 1e-6) {
      if (l0x < -o.hx || l0x > o.hx) continue;
    } else {
      const inv = 1 / ldx;
      let t1 = (-o.hx - l0x) * inv;
      let t2 = (o.hx - l0x) * inv;
      let sign = -1;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sign = 1; }
      if (t1 > tMin) { tMin = t1; hitAxis = 0; hitSign = sign; }
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }

    if (Math.abs(ldy) < 1e-6) {
      if (l0y < -o.hy || l0y > o.hy) continue;
    } else {
      const inv = 1 / ldy;
      let t1 = (-o.hy - l0y) * inv;
      let t2 = (o.hy - l0y) * inv;
      let sign = -1;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sign = 1; }
      if (t1 > tMin) { tMin = t1; hitAxis = 1; hitSign = sign; }
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }

    if (Math.abs(ldz) < 1e-6) {
      if (l0z < -o.hz || l0z > o.hz) continue;
    } else {
      const inv = 1 / ldz;
      let t1 = (-o.hz - l0z) * inv;
      let t2 = (o.hz - l0z) * inv;
      let sign = -1;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sign = 1; }
      if (t1 > tMin) { tMin = t1; hitAxis = 2; hitSign = sign; }
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) continue;
    }

    if (hitAxis < 0 || tMin <= 0.0001) continue;
    if (!best || tMin < best.alpha) {
      const lnx = hitAxis === 0 ? hitSign : 0;
      const lny = hitAxis === 1 ? hitSign : 0;
      const lnz = hitAxis === 2 ? hitSign : 0;
      const wnx = lnx * o.cosY + lnz * o.sinY;
      const wny = lny;
      const wnz = -lnx * o.sinY + lnz * o.cosY;
      best = {
        alpha: tMin,
        nx: wnx,
        ny: wny,
        nz: wnz,
        restMul: o.restitution,
      };
    }
  }
  return best;
}

function reflectSparkVelocity(vx, vy, vz, nx, ny, nz, restitution, scatterFrac, rng, out) {
  const vn = vx * nx + vy * ny + vz * nz;
  if (vn >= 0) {
    out.x = vx; out.y = vy; out.z = vz;
    return;
  }
  const speed = Math.hypot(vx, vy, vz) || 1;
  const grazing = 1.0 - Math.min(1.0, Math.abs(vn) / speed);
  const effRest = Math.min(0.92, restitution * (0.82 + 0.34 * grazing));
  const tangDamp = 0.72 + 0.24 * grazing;

  const vtx = vx - vn * nx;
  const vty = vy - vn * ny;
  const vtz = vz - vn * nz;

  let rvx = vtx * tangDamp - vn * effRest * nx;
  let rvy = vty * tangDamp - vn * effRest * ny;
  let rvz = vtz * tangDamp - vn * effRest * nz;

  const sc = speed * scatterFrac;
  rvx += (rng() * 2 - 1) * sc;
  rvy += rng() * sc * 0.65;
  rvz += (rng() * 2 - 1) * sc;

  const rvn = rvx * nx + rvy * ny + rvz * nz;
  if (rvn < 0.75) {
    const push = 0.75 - rvn;
    rvx += nx * push;
    rvy += ny * push;
    rvz += nz * push;
  }
  out.x = rvx;
  out.y = rvy;
  out.z = rvz;
}

function traceSegmentCollision(p0, v0, maxT, drag, gravEff, wx, wz, windScale, surface, craterField, obstacles) {
  const speed = Math.hypot(v0.x, v0.y, v0.z);
  const maxSteps = 220;
  const dtStep = Math.max(0.012, Math.min(0.036, Math.max(1.4 / Math.max(speed, 1.0), maxT / maxSteps)));
  const canBounceTerrain = (surface === SurfaceKind.Land);
  const isSea = (surface === SurfaceKind.Sea);
  const hasObs = obstacles.length > 0;
  if (!canBounceTerrain && !isSea && !hasObs) return null;

  const prev = { x: p0.x, y: p0.y, z: p0.z };
  const curr = { x: 0, y: 0, z: 0 };
  const mid = { x: 0, y: 0, z: 0 };

  let tPrev = 0;
  for (let step = 1; step <= maxSteps && tPrev < maxT; step++) {
    const tCurr = Math.min(maxT, tPrev + dtStep);
    evalArcJS(p0.x, p0.y, p0.z, v0.x, v0.y, v0.z, tCurr, drag, gravEff, wx, wz, windScale, curr);

    let obsHit = null;
    if (hasObs) {
      obsHit = intersectSegmentObstacles(prev, curr, obstacles);
    }

    let terrainHitT = -1;
    if (isSea && curr.y <= 0.0 && prev.y > 0.0) {
      terrainHitT = tPrev + (tCurr - tPrev) * (prev.y / Math.max(prev.y - curr.y, 1e-5));
    } else if (canBounceTerrain) {
      const hCurr = sampleSurfaceHeight(curr.x, curr.z, surface, craterField);
      if (curr.y <= hCurr) {
        let lo = tPrev;
        let hi = tCurr;
        for (let iter = 0; iter < 5; iter++) {
          const mt = 0.5 * (lo + hi);
          evalArcJS(p0.x, p0.y, p0.z, v0.x, v0.y, v0.z, mt, drag, gravEff, wx, wz, windScale, mid);
          if (mid.y <= sampleSurfaceHeight(mid.x, mid.z, surface, craterField)) {
            hi = mt;
          } else {
            lo = mt;
          }
        }
        terrainHitT = hi;
      }
    }

    const obsT = obsHit ? tPrev + (tCurr - tPrev) * obsHit.alpha : Infinity;
    const terT = terrainHitT >= 0 ? terrainHitT : Infinity;

    if (obsT < Infinity || terT < Infinity) {
      if (obsT <= terT) {
        evalArcJS(p0.x, p0.y, p0.z, v0.x, v0.y, v0.z, obsT, drag, gravEff, wx, wz, windScale, mid);
        return {
          kind: 'obstacle',
          t: obsT,
          x: mid.x + obsHit.nx * 0.08,
          y: mid.y + obsHit.ny * 0.08,
          z: mid.z + obsHit.nz * 0.08,
          nx: obsHit.nx,
          ny: obsHit.ny,
          nz: obsHit.nz,
          restMul: obsHit.restMul,
        };
      }
      evalArcJS(p0.x, p0.y, p0.z, v0.x, v0.y, v0.z, terT, drag, gravEff, wx, wz, windScale, mid);
      if (isSea) {
        return { kind: 'sea', t: terT, x: mid.x, y: 0.0, z: mid.z, nx: 0, ny: 1, nz: 0, restMul: 0 };
      }
      const n = sampleSurfaceNormal(mid.x, mid.z, surface, craterField);
      const hExact = sampleSurfaceHeight(mid.x, mid.z, surface, craterField);
      return {
        kind: 'terrain',
        t: terT,
        x: mid.x + n.x * 0.08,
        y: Math.max(mid.y, hExact) + 0.08,
        z: mid.z + n.z * 0.08,
        nx: n.x,
        ny: n.y,
        nz: n.z,
        restMul: 1.0,
      };
    }

    prev.x = curr.x; prev.y = curr.y; prev.z = curr.z;
    tPrev = tCurr;
  }
  return null;
}

function buildOrthonormalBasis(dir) {
  const ax = dir.x, ay = dir.y, az = dir.z;
  const al = Math.hypot(ax, ay, az) || 1;
  const zx = ax / al, zy = ay / al, zz = az / al;
  const refX = Math.abs(zy) < 0.9 ? 0 : 1;
  const refY = Math.abs(zy) < 0.9 ? 1 : 0;
  let ux = refY * zz;
  let uy = -refX * zz;
  let uz = refX * zy - refY * zx;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const vx = zy * uz - zz * uy;
  const vy = zz * ux - zx * uz;
  const vz = zx * uy - zy * ux;
  return { ux, uy, uz, vx, vy, vz, zx, zy, zz };
}

function buildSparkProfile(typeId) {
  switch (typeId) {
    case 'focused':
      return {
        primaryCount: 204,
        precursorCount: 38,
        casingCount: 0,
        maxSecondary: 40,
        speedRange: [34, 132],
        dragRange: [0.22, 0.46],
        gravRange: [-21.5, -14.5],
        lifeRange: [0.85, 2.35],
        sizeRange: [0.055, 0.125],
        heatRange: [3.8, 6.4],
        windRange: [0.05, 0.16],
        restRange: [0.46, 0.68],
        scatterFrac: 0.18,
        maxBounces: 2,
        swirlRange: [0.0, 0.0],
      };
    case 'incendiary':
      return {
        primaryCount: 164,
        precursorCount: 0,
        casingCount: 0,
        maxSecondary: 42,
        speedRange: [20, 72],
        dragRange: [0.18, 0.40],
        gravRange: [-19.5, -12.5],
        lifeRange: [1.85, 4.65],
        sizeRange: [0.070, 0.155],
        heatRange: [3.4, 6.2],
        windRange: [0.26, 0.56],
        restRange: [0.44, 0.68],
        scatterFrac: 0.22,
        maxBounces: 2,
        swirlRange: [0.0, 0.0],
      };
    case 'cluster':
      return {
        primaryCount: 112,
        precursorCount: 0,
        casingCount: 0,
        maxSecondary: 24,
        speedRange: [26, 98],
        dragRange: [0.36, 0.78],
        gravRange: [-22.0, -15.5],
        lifeRange: [0.56, 1.82],
        sizeRange: [0.048, 0.105],
        heatRange: [3.0, 5.6],
        windRange: [0.14, 0.34],
        restRange: [0.38, 0.58],
        scatterFrac: 0.24,
        maxBounces: 2,
        swirlRange: [0.0, 0.0],
      };
    case 'thermobaric':
      return {
        primaryCount: 146,
        precursorCount: 0,
        casingCount: 44, // Fast hot casing fragments on initial fuel-air detonation (ricochet off hulls/walls!)
        maxSecondary: 24,
        speedRange: [6.0, 22.0],
        dragRange: [0.55, 1.05],
        gravRange: [4.8, 10.2],
        lifeRange: [2.4, 6.4],
        sizeRange: [0.068, 0.160],
        heatRange: [2.2, 4.6],
        windRange: [0.90, 1.45],
        restRange: [0.34, 0.54],
        scatterFrac: 0.26,
        maxBounces: 2,
        swirlRange: [1.4, 3.6],
      };
    case 'nuclear':
      return {
        primaryCount: 224,
        precursorCount: 0,
        casingCount: 0,
        maxSecondary: 0,
        speedRange: [8.0, 34.0],
        dragRange: [0.50, 0.98],
        gravRange: [7.5, 16.5],
        lifeRange: [3.2, 8.2],
        sizeRange: [0.110, 0.255],
        heatRange: [2.4, 5.4],
        windRange: [0.85, 1.50],
        restRange: [0.22, 0.38],
        scatterFrac: 0.30,
        maxBounces: 1,
        swirlRange: [2.4, 6.2],
      };
    case 'he':
    default:
      return {
        primaryCount: 152,
        precursorCount: 0,
        casingCount: 0,
        maxSecondary: 34,
        speedRange: [28, 114],
        dragRange: [0.30, 0.68],
        gravRange: [-22.0, -14.5],
        lifeRange: [0.62, 2.15],
        sizeRange: [0.052, 0.115],
        heatRange: [3.2, 5.8],
        windRange: [0.12, 0.32],
        restRange: [0.38, 0.58],
        scatterFrac: 0.24,
        maxBounces: 2,
        swirlRange: [0.0, 0.0],
      };
  }
}

function lerpRange(rng, pair) {
  return pair[0] + (pair[1] - pair[0]) * rng();
}

function createSparkMaterial(sceneDepthTex = null) {
  const hasDepthTex = !!sceneDepthTex;
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SPARKS_VS,
    fragmentShader: SPARKS_FS,
    transparent: true,
    depthTest: !hasDepthTex,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uAge: { value: 0.0 },
      uWindXZ: { value: new THREE.Vector2(0, 0) },
      uSpawnWindXZ: { value: new THREE.Vector2(0, 0) },
      uViewport: { value: new THREE.Vector2(1280, 720) },
      uDpr: { value: 1.0 },
      uBurstOrigin: { value: new THREE.Vector3(0, 0, 0) },
      uSceneDepthTex: { value: sceneDepthTex || getFallbackDepthTexture() },
      uUseSceneDepth: { value: hasDepthTex ? 1.0 : 0.0 },
    },
  });
}

function createBurstGeometry(records) {
  const count = records.length;
  const aOrigin = new Float32Array(count * 3);
  const aVel = new Float32Array(count * 3);
  const aBouncePos = new Float32Array(count * 3);
  const aBounceVel = new Float32Array(count * 3);
  const aBounce2Pos = new Float32Array(count * 3);
  const aBounce2Vel = new Float32Array(count * 3);
  const aTiming = new Float32Array(count * 4);
  const aPhysics = new Float32Array(count * 4);
  const aStyle = new Float32Array(count * 4);

  let maxLife = 0.1;
  for (let i = 0; i < count; i++) {
    const r = records[i];
    const i3 = i * 3;
    const i4 = i * 4;
    aOrigin[i3] = r.ox; aOrigin[i3 + 1] = r.oy; aOrigin[i3 + 2] = r.oz;
    aVel[i3] = r.vx; aVel[i3 + 1] = r.vy; aVel[i3 + 2] = r.vz;
    aBouncePos[i3] = r.b1x; aBouncePos[i3 + 1] = r.b1y; aBouncePos[i3 + 2] = r.b1z;
    aBounceVel[i3] = r.b1vx; aBounceVel[i3 + 1] = r.b1vy; aBounceVel[i3 + 2] = r.b1vz;
    aBounce2Pos[i3] = r.b2x; aBounce2Pos[i3 + 1] = r.b2y; aBounce2Pos[i3 + 2] = r.b2z;
    aBounce2Vel[i3] = r.b2vx; aBounce2Vel[i3 + 1] = r.b2vy; aBounce2Vel[i3 + 2] = r.b2vz;
    aTiming[i4] = r.delay; aTiming[i4 + 1] = r.tB1; aTiming[i4 + 2] = r.tB2; aTiming[i4 + 3] = r.life;
    aPhysics[i4] = r.drag; aPhysics[i4 + 1] = r.gravEff; aPhysics[i4 + 2] = r.windScale; aPhysics[i4 + 3] = r.swirlAmp;
    aStyle[i4] = r.size; aStyle[i4 + 1] = r.heat; aStyle[i4 + 2] = r.kind; aStyle[i4 + 3] = r.seed;
    const endT = r.delay + r.life;
    if (endT > maxLife) maxLife = endT;
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(new THREE.BufferAttribute(QUAD_INDICES.slice(), 1));
  geo.setAttribute('position', new THREE.BufferAttribute(QUAD_POSITIONS.slice(), 3));
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
  geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(aVel, 3));
  geo.setAttribute('aBouncePos', new THREE.InstancedBufferAttribute(aBouncePos, 3));
  geo.setAttribute('aBounceVel', new THREE.InstancedBufferAttribute(aBounceVel, 3));
  geo.setAttribute('aBounce2Pos', new THREE.InstancedBufferAttribute(aBounce2Pos, 3));
  geo.setAttribute('aBounce2Vel', new THREE.InstancedBufferAttribute(aBounce2Vel, 3));
  geo.setAttribute('aTiming', new THREE.InstancedBufferAttribute(aTiming, 4));
  geo.setAttribute('aPhysics', new THREE.InstancedBufferAttribute(aPhysics, 4));
  geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(aStyle, 4));
  geo.instanceCount = count;

  return { geo, maxLife, count };
}

// ============================================================================
// SparkSystem (Pooled Zero-Warning Material Lifecycle + OBB Bounce Metrics)
// ============================================================================
export class SparkSystem {
  constructor(scene, sharedUniforms = null, getWindXZ = null) {
    this.scene = scene || null;
    this.sharedUniforms = sharedUniforms || null;
    this.getWindXZ = typeof getWindXZ === 'function' ? getWindXZ : () => [0, 0];
    this.maxBursts = MAX_BURSTS_DEFAULT;
    this._bursts = [];
    this._matPool = [];
    this._tmpVp4 = new THREE.Vector4();
    this._tmpVp2 = new THREE.Vector2();
    this._sceneDepthTex = null;
    this._warmedUp = false;
    this._lastBounceCount = 0;
    this._lastObstacleBounceCount = 0;
    this._totalObstacleBounceCount = 0;
  }

  _acquireMaterial(origin, spawnWindXZ) {
    let mat = this._matPool.pop();
    if (!mat) {
      mat = createSparkMaterial(this._sceneDepthTex);
    }
    const hasDepth = !!this._sceneDepthTex;
    mat.depthTest = !hasDepth;
    mat.uniforms.uAge.value = 0.0;
    mat.uniforms.uWindXZ.value.set(spawnWindXZ[0], spawnWindXZ[1]);
    mat.uniforms.uSpawnWindXZ.value.set(spawnWindXZ[0], spawnWindXZ[1]);
    mat.uniforms.uBurstOrigin.value.set(origin.x, origin.y, origin.z);
    mat.uniforms.uSceneDepthTex.value = this._sceneDepthTex || getFallbackDepthTexture();
    mat.uniforms.uUseSceneDepth.value = hasDepth ? 1.0 : 0.0;
    return mat;
  }

  _releaseMaterial(mat) {
    if (!mat) return;
    if (this._matPool.length < this.maxBursts + 2) {
      this._matPool.push(mat);
    } else {
      mat.dispose();
    }
  }

  setSceneDepthTexture(depthTex) {
    const tex = depthTex || null;
    this._sceneDepthTex = tex;
    const useDepth = tex ? 1.0 : 0.0;
    const useHwDepthTest = !tex;
    const boundTex = tex || getFallbackDepthTexture();
    for (let i = 0; i < this._bursts.length; i++) {
      const mat = this._bursts[i].mat;
      if (!mat || !mat.uniforms) continue;
      mat.uniforms.uSceneDepthTex.value = boundTex;
      mat.uniforms.uUseSceneDepth.value = useDepth;
      mat.depthTest = useHwDepthTest;
    }
    for (let i = 0; i < this._matPool.length; i++) {
      const mat = this._matPool[i];
      mat.uniforms.uSceneDepthTex.value = boundTex;
      mat.uniforms.uUseSceneDepth.value = useDepth;
      mat.depthTest = useHwDepthTest;
    }
  }

  _bindViewportHook(mesh, mat) {
    const vp4 = this._tmpVp4;
    const vp2 = this._tmpVp2;
    mesh.onBeforeRender = (renderer) => {
      if (!renderer) return;
      if (typeof renderer.getCurrentViewport === 'function') {
        renderer.getCurrentViewport(vp4);
        if (vp4.z > 0 && vp4.w > 0) {
          mat.uniforms.uViewport.value.set(vp4.z, vp4.w);
        } else if (typeof renderer.getDrawingBufferSize === 'function') {
          renderer.getDrawingBufferSize(vp2);
          mat.uniforms.uViewport.value.set(Math.max(1, vp2.x), Math.max(1, vp2.y));
        }
      } else if (typeof renderer.getDrawingBufferSize === 'function') {
        renderer.getDrawingBufferSize(vp2);
        mat.uniforms.uViewport.value.set(Math.max(1, vp2.x), Math.max(1, vp2.y));
      }
      if (typeof renderer.getPixelRatio === 'function') {
        mat.uniforms.uDpr.value = Math.max(1.0, renderer.getPixelRatio());
      }
    };
  }

  _traceSparkRecord(
    p0, v0, delay, life, drag, gravEff, windScale, swirlAmp, size, heat, kind, seed,
    restitution, scatterFrac, maxBounces, surface, craterField, obstacles, windXZ, rng
  ) {
    let tB1 = life + NO_BOUNCE_PAD;
    let tB2 = life + NO_BOUNCE_PAD;
    let b1x = p0.x, b1y = p0.y, b1z = p0.z;
    let b1vx = 0, b1vy = 0, b1vz = 0;
    let b2x = p0.x, b2y = p0.y, b2z = p0.z;
    let b2vx = 0, b2vy = 0, b2vz = 0;
    let effLife = life;
    let firstHit = null;
    let bounceCount = 0;
    let obstacleBounceCount = 0;
    const velTmp = { x: 0, y: 0, z: 0 };
    const reflTmp = { x: 0, y: 0, z: 0 };

    const wx = windXZ[0];
    const wz = windXZ[1];

    const checkBounces = (swirlAmp <= 0.001) || (v0.y < -1.0) || surface === SurfaceKind.Sea || obstacles.length > 0;
    if (checkBounces) {
      const hit1 = traceSegmentCollision(p0, v0, effLife, drag, gravEff, wx, wz, windScale, surface, craterField, obstacles);
      if (hit1) {
        if (hit1.kind === 'sea' || maxBounces < 1) {
          effLife = Math.max(0.05, hit1.t);
        } else {
          tB1 = hit1.t;
          b1x = hit1.x; b1y = hit1.y; b1z = hit1.z;
          evalVelJS(v0.x, v0.y, v0.z, hit1.t, drag, gravEff, wx, wz, windScale, velTmp);
          reflectSparkVelocity(velTmp.x, velTmp.y, velTmp.z, hit1.nx, hit1.ny, hit1.nz, restitution * hit1.restMul, scatterFrac, rng, reflTmp);
          b1vx = reflTmp.x; b1vy = reflTmp.y; b1vz = reflTmp.z;
          bounceCount++;
          if (hit1.kind === 'obstacle') obstacleBounceCount++;
          firstHit = {
            kind: hit1.kind,
            t: hit1.t, x: b1x, y: b1y, z: b1z,
            nx: hit1.nx, ny: hit1.ny, nz: hit1.nz,
            vx: b1vx, vy: b1vy, vz: b1vz,
            inSpeed: Math.hypot(velTmp.x, velTmp.y, velTmp.z),
          };

          const rem1 = effLife - tB1;
          if (rem1 > 0.04) {
            const p1 = { x: b1x, y: b1y, z: b1z };
            const v1 = { x: b1vx, y: b1vy, z: b1vz };
            const hit2 = traceSegmentCollision(p1, v1, rem1, drag, gravEff, wx, wz, windScale, surface, craterField, obstacles);
            if (hit2) {
              if (hit2.kind === 'sea' || maxBounces < 2) {
                effLife = Math.max(tB1 + 0.03, tB1 + hit2.t);
              } else {
                tB2 = tB1 + hit2.t;
                b2x = hit2.x; b2y = hit2.y; b2z = hit2.z;
                evalVelJS(v1.x, v1.y, v1.z, hit2.t, drag, gravEff, wx, wz, windScale, velTmp);
                reflectSparkVelocity(velTmp.x, velTmp.y, velTmp.z, hit2.nx, hit2.ny, hit2.nz, restitution * hit2.restMul * 0.88, scatterFrac * 1.15, rng, reflTmp);
                b2vx = reflTmp.x; b2vy = reflTmp.y; b2vz = reflTmp.z;
                bounceCount++;
                if (hit2.kind === 'obstacle') obstacleBounceCount++;

                const rem2 = effLife - tB2;
                if (rem2 > 0.04) {
                  const hit3 = traceSegmentCollision(
                    { x: b2x, y: b2y, z: b2z }, { x: b2vx, y: b2vy, z: b2vz },
                    rem2, drag, gravEff, wx, wz, windScale, surface, craterField, obstacles
                  );
                  if (hit3) {
                    effLife = Math.max(tB2 + 0.03, tB2 + hit3.t);
                  }
                }
              }
            }
          }
        }
      }
    }

    return {
      record: {
        ox: p0.x, oy: p0.y, oz: p0.z,
        vx: v0.x, vy: v0.y, vz: v0.z,
        b1x, b1y, b1z, b1vx, b1vy, b1vz,
        b2x, b2y, b2z, b2vx, b2vy, b2vz,
        delay, tB1, tB2, life: effLife,
        drag, gravEff, windScale, swirlAmp,
        size, heat, kind, seed,
      },
      firstHit,
      bounceCount,
      obstacleBounceCount,
    };
  }

  spawnBurst({
    point,
    pos,
    position,
    origin,
    surface = SurfaceKind.Land,
    typeId = 'he',
    radius,
    incomingDir = null,
    seed = 1337,
    craterField = null,
    obstacles = null,
  } = {}) {
    if (!this.scene) return null;
    const normType = normalizeTypeId(typeId);
    const spec = EXPLOSION_SPECS[normType] || EXPLOSION_SPECS.he;
    const profile = buildSparkProfile(normType);
    const blastRadius = Number.isFinite(radius) && radius > 0 ? radius : spec.defaultRadiusM;
    const scaleFactor = Math.max(0.55, Math.min(2.2, Math.cbrt(blastRadius / Math.max(1, spec.defaultRadiusM))));
    // Nuclear Midair ember buoyancy & anvil-radius scaling (MASTER-ABSOLUTE-SPEC.md §4.3)
    const nucBuoyancyScale = normType === 'nuclear' ? Math.max(1.0, blastRadius / 65.0) : 1.0;

    const pIn = readVec3(point ?? pos ?? position ?? origin, [0, surface === SurfaceKind.Air ? 24 : 0, 0]);
    if (surface === SurfaceKind.Land) {
      const groundH = sampleSurfaceHeight(pIn.x, pIn.z, surface, craterField);
      if (pIn.y < groundH + 0.22) pIn.y = groundH + 0.22;
    } else if (surface === SurfaceKind.Sea) {
      if (pIn.y < 0.35) pIn.y = 0.35;
    }

    const intSeed = (Math.floor(Number.isFinite(seed) ? Math.abs(seed * 2654435761) : 1337) ^ (normType.length * 4099) ^ (surface * 8191)) >>> 0;
    const rng = createSeededRng(intSeed || 1);
    const windXZ = readWind(this.getWindXZ);
    const normObstacles = normalizeObstacles(obstacles);

    const rawIn = incomingDir ? readVec3(incomingDir, [0.44, -0.79, 0.43]) : { x: 0.44, y: -0.79, z: 0.43 };
    const rawInLen = Math.hypot(rawIn.x, rawIn.y, rawIn.z) || 1;
    const inc = { x: rawIn.x / rawInLen, y: rawIn.y / rawInLen, z: rawIn.z / rawInLen };
    const fwdBasis = buildOrthonormalBasis(inc);

    const surfUp = surface === SurfaceKind.Land
      ? evaluateTerrainBaseNormal(pIn.x, pIn.z)
      : { x: 0, y: 1, z: 0 };
    const incDotUp = inc.x * surfUp.x + inc.y * surfUp.y + inc.z * surfUp.z;
    const reflDir = incDotUp < -0.05
      ? {
          x: inc.x - 2 * incDotUp * surfUp.x,
          y: inc.y - 2 * incDotUp * surfUp.y,
          z: inc.z - 2 * incDotUp * surfUp.z,
        }
      : { x: inc.x, y: Math.max(0.45, Math.abs(inc.y) + 0.45), z: inc.z };
    if (reflDir.y < 0.24) reflDir.y = 0.24;
    const reflLen = Math.hypot(reflDir.x, reflDir.y, reflDir.z) || 1;
    reflDir.x /= reflLen; reflDir.y /= reflLen; reflDir.z /= reflLen;
    const reflBasis = buildOrthonormalBasis(reflDir);

    const incHorizLen = Math.hypot(inc.x, inc.z);
    const incHx = incHorizLen > 1e-4 ? inc.x / incHorizLen : 0;
    const incHz = incHorizLen > 1e-4 ? inc.z / incHorizLen : 0;

    const clusterNodes = [];
    if (normType === 'cluster') {
      const nodeCount = 5;
      for (let k = 0; k < nodeCount; k++) {
        const a = (k / nodeCount) * Math.PI * 2 + rng() * 0.5;
        const rOff = (k === 0 ? 0 : (0.18 + rng() * 0.34) * blastRadius);
        const nx = pIn.x + Math.cos(a) * rOff;
        const nz = pIn.z + Math.sin(a) * rOff;
        let ny = pIn.y + (surface === SurfaceKind.Air ? (rng() - 0.5) * blastRadius * 0.35 : 0.35);
        if (surface === SurfaceKind.Land) ny = Math.max(ny, sampleSurfaceHeight(nx, nz, surface, craterField) + 0.25);
        clusterNodes.push({ x: nx, y: ny, z: nz, delay: k === 0 ? 0 : 0.03 + k * 0.045 + rng() * 0.04 });
      }
    }

    const records = [];
    const secondaryCandidates = [];
    const isAir = surface === SurfaceKind.Air;
    const isSea = surface === SurfaceKind.Sea;
    let burstBounces = 0;
    let burstObsBounces = 0;

    const totalPrimary = profile.primaryCount + (profile.casingCount || 0);
    for (let i = 0; i < totalPrimary; i++) {
      const isPrecursor = (normType === 'focused') && (i < profile.precursorCount);
      const isThermoCasing = (normType === 'thermobaric') && (i >= profile.primaryCount);
      let ox = pIn.x, oy = pIn.y, oz = pIn.z;
      let delay = 0;
      let speed = lerpRange(rng, isThermoCasing ? [32, 118] : profile.speedRange) * scaleFactor;
      let dx = 0, dy = 1, dz = 0;
      let kind = 2.0;

      if (normType === 'focused') {
        if (isPrecursor) {
          delay = rng() * 0.04;
          speed *= 0.65;
          kind = rng() < 0.55 ? 0.0 : 0.5;
        } else {
          delay = TANDEM_DELAY + rng() * 0.055;
          kind = rng() < 0.42 ? 0.0 : 0.5;
        }
        const az = rng() * Math.PI * 2;
        if (isAir) {
          if (rng() < 0.70) {
            const cone = isPrecursor
              ? (0.06 + Math.pow(rng(), 1.35) * 0.24)
              : (0.02 + Math.pow(rng(), 1.55) * 0.22);
            const sc = Math.sin(cone);
            const cc = Math.cos(cone);
            dx = fwdBasis.zx * cc + (fwdBasis.ux * Math.cos(az) + fwdBasis.vx * Math.sin(az)) * sc;
            dy = fwdBasis.zy * cc + (fwdBasis.uy * Math.cos(az) + fwdBasis.vy * Math.sin(az)) * sc;
            dz = fwdBasis.zz * cc + (fwdBasis.uz * Math.cos(az) + fwdBasis.vz * Math.sin(az)) * sc;
            speed *= 1.08 + 0.42 * (1.0 - cone / 0.26);
            const spreadR = (isPrecursor ? 0.30 : 0.75) * Math.sqrt(rng());
            const fwdStagger = rng() * (isPrecursor ? 0.5 : 1.4);
            ox += (fwdBasis.ux * Math.cos(az) + fwdBasis.vx * Math.sin(az)) * spreadR + inc.x * fwdStagger;
            oy += (fwdBasis.uy * Math.cos(az) + fwdBasis.vy * Math.sin(az)) * spreadR + inc.y * fwdStagger;
            oz += (fwdBasis.uz * Math.cos(az) + fwdBasis.vz * Math.sin(az)) * spreadR + inc.z * fwdStagger;
          } else {
            const rx = fwdBasis.ux * Math.cos(az) + fwdBasis.vx * Math.sin(az);
            const ry = fwdBasis.uy * Math.cos(az) + fwdBasis.vy * Math.sin(az);
            const rz = fwdBasis.uz * Math.cos(az) + fwdBasis.vz * Math.sin(az);
            const axialTilt = -0.06 + rng() * 0.28;
            dx = rx + inc.x * axialTilt;
            dy = ry + inc.y * axialTilt;
            dz = rz + inc.z * axialTilt;
            speed *= 0.40 + rng() * 0.34;
            const spreadR = (isPrecursor ? 0.45 : 1.05) * Math.sqrt(rng());
            ox += rx * spreadR; oy += ry * spreadR; oz += rz * spreadR;
          }
        } else {
          if (isPrecursor) {
            // Standoff air-detonation precursor sparks burst radially & forward from 18-24m standoff nose!
            const renderR = blastRadius * 1.69;
            const standoffM = Math.max(18.0, Math.min(24.0, 16.0 + 0.148 * renderR));
            ox = pIn.x - inc.x * standoffM;
            oy = pIn.y - inc.y * standoffM;
            oz = pIn.z - inc.z * standoffM;
            if (rng() < 0.45) {
              const cone = 0.04 + Math.pow(rng(), 1.3) * 0.22;
              const sc = Math.sin(cone);
              const cc = Math.cos(cone);
              dx = fwdBasis.zx * cc + (fwdBasis.ux * Math.cos(az) + fwdBasis.vx * Math.sin(az)) * sc;
              dy = fwdBasis.zy * cc + (fwdBasis.uy * Math.cos(az) + fwdBasis.vy * Math.sin(az)) * sc;
              dz = fwdBasis.zz * cc + (fwdBasis.uz * Math.cos(az) + fwdBasis.vz * Math.sin(az)) * sc;
              speed *= 1.15;
            } else {
              const rx = fwdBasis.ux * Math.cos(az) + fwdBasis.vx * Math.sin(az);
              const ry = fwdBasis.uy * Math.cos(az) + fwdBasis.vy * Math.sin(az);
              const rz = fwdBasis.uz * Math.cos(az) + fwdBasis.vz * Math.sin(az);
              dx = rx + inc.x * (-0.1 + rng() * 0.35);
              dy = ry + inc.y * (-0.1 + rng() * 0.35);
              dz = rz + inc.z * (-0.1 + rng() * 0.35);
              speed *= 0.45 + rng() * 0.35;
            }
          } else if (rng() < 0.58) {
            const cone = 0.10 + Math.pow(rng(), 1.25) * 0.52;
            const sc = Math.sin(cone);
            const cc = Math.cos(cone);
            dx = reflBasis.zx * cc + (reflBasis.ux * Math.cos(az) + reflBasis.vx * Math.sin(az)) * sc;
            dy = reflBasis.zy * cc + (reflBasis.uy * Math.cos(az) + reflBasis.vy * Math.sin(az)) * sc;
            dz = reflBasis.zz * cc + (reflBasis.uz * Math.cos(az) + reflBasis.vz * Math.sin(az)) * sc;
            if (dy < 0.06) dy = 0.06 + rng() * 0.14;
            speed *= 0.94 + 0.36 * (1.0 - cone / 0.62);
            const spreadR = 1.25 * Math.sqrt(rng());
            ox += Math.cos(az) * spreadR;
            oz += Math.sin(az) * spreadR;
          } else {
            const elev = (isSea ? 0.10 : 0.04) + Math.pow(rng(), 0.92) * 0.52;
            const ce = Math.cos(elev);
            const fwdBias = (0.16 + 0.24 * rng()) * incHorizLen;
            dx = Math.cos(az) * ce + incHx * fwdBias;
            dy = Math.sin(elev);
            dz = Math.sin(az) * ce + incHz * fwdBias;
            speed *= 0.55 + rng() * 0.44;
            const spreadR = 1.25 * Math.sqrt(rng());
            ox += Math.cos(az) * spreadR;
            oz += Math.sin(az) * spreadR;
          }
        }
      } else if (normType === 'incendiary') {
        kind = 1.0;
        delay = rng() * 0.14;
        const az = rng() * Math.PI * 2;
        const spreadR = (isAir ? 1.4 : Math.min(blastRadius * 0.24, 4.8)) * Math.sqrt(rng());
        ox += Math.cos(az) * spreadR;
        oz += Math.sin(az) * spreadR;
        if (isAir) {
          const u = rng() * 2 - 1;
          const h = Math.sqrt(Math.max(0, 1 - u * u));
          dx = Math.cos(az) * h; dy = u; dz = Math.sin(az) * h;
        } else {
          const elev = rng() < 0.32 ? (0.12 + rng() * 0.28) : (0.28 + Math.pow(rng(), 0.85) * 0.92);
          const ce = Math.cos(elev);
          dx = Math.cos(az) * ce; dy = Math.sin(elev); dz = Math.sin(az) * ce;
        }
      } else if (normType === 'cluster') {
        kind = 2.5;
        const node = clusterNodes[i % clusterNodes.length];
        ox = node.x; oy = node.y; oz = node.z;
        delay = node.delay + rng() * 0.04;
        const az = rng() * Math.PI * 2;
        if (isAir) {
          const u = rng() * 2 - 1;
          const h = Math.sqrt(Math.max(0, 1 - u * u));
          dx = Math.cos(az) * h; dy = u; dz = Math.sin(az) * h;
        } else {
          const elev = (isSea ? 0.10 : 0.06) + Math.pow(rng(), 0.92) * 1.12;
          const ce = Math.cos(elev);
          dx = Math.cos(az) * ce; dy = Math.sin(elev); dz = Math.sin(az) * ce;
        }
      } else if (isThermoCasing) {
        // Fast hot fuel-air casing fragments radiating outward along grazing arcs -> hull/wall ricochets!
        kind = 2.0;
        delay = 0.02 + rng() * 0.08;
        const az = rng() * Math.PI * 2;
        const spreadR = Math.min(blastRadius * 0.24, 6.0) * Math.sqrt(rng());
        ox += Math.cos(az) * spreadR;
        oz += Math.sin(az) * spreadR;
        oy += isAir ? (rng() - 0.5) * 3.0 : (0.8 + rng() * 2.2);
        const elev = isAir ? ((rng() - 0.5) * 1.4) : (0.06 + rng() * 0.36);
        const ce = Math.cos(elev);
        dx = Math.cos(az) * ce; dy = Math.sin(elev); dz = Math.sin(az) * ce;
      } else if (normType === 'thermobaric') {
        kind = 3.0;
        delay = 0.06 + rng() * 0.65;
        const az = rng() * Math.PI * 2;
        const rSpread = Math.min(blastRadius * 0.72, 24.0) * (0.18 + 0.82 * Math.sqrt(rng()));
        ox += Math.cos(az) * rSpread;
        oz += Math.sin(az) * rSpread;
        oy += isAir ? (rng() - 0.35) * blastRadius * 0.45 : (0.6 + rng() * Math.min(blastRadius * 0.42, 11.0));
        if (isAir) {
          const u = rng() * 1.6 - 0.5;
          const h = Math.sqrt(Math.max(0, 1 - Math.min(1, u * u)));
          dx = Math.cos(az) * h; dy = Math.max(-0.4, u); dz = Math.sin(az) * h;
        } else {
          const elev = 0.35 + rng() * 1.05;
          const ce = Math.cos(elev);
          dx = Math.cos(az) * ce; dy = Math.sin(elev); dz = Math.sin(az) * ce;
        }
      } else if (normType === 'nuclear') {
        kind = 3.5;
        delay = 0.04 + rng() * 0.92;
        const az = rng() * Math.PI * 2;
        speed *= nucBuoyancyScale;
        if (isAir) {
          // Align Nuclear Midair embers directly into the rising fireball/anvil torus!
          const ringR = Math.min(blastRadius * 0.56, 132.0) * (0.24 + 0.76 * Math.pow(rng(), 0.55));
          ox += Math.cos(az) * ringR;
          oz += Math.sin(az) * ringR;
          oy += blastRadius * (0.12 + rng() * 0.44);
          const outFrac = 0.34 + rng() * 0.52;
          const upFrac = 0.62 + rng() * 0.78;
          const dl = Math.hypot(outFrac, upFrac) || 1;
          dx = (Math.cos(az) * outFrac) / dl;
          dy = upFrac / dl;
          dz = (Math.sin(az) * outFrac) / dl;
        } else {
          const ringR = Math.min(blastRadius * 0.48, 86.0) * (0.28 + 0.72 * Math.pow(rng(), 0.55));
          ox += Math.cos(az) * ringR;
          oz += Math.sin(az) * ringR;
          oy += 0.8 + rng() * 18.0;
          const outFrac = 0.25 + rng() * 0.55;
          const upFrac = 0.65 + rng() * 0.75;
          const dl = Math.hypot(outFrac, upFrac) || 1;
          dx = (Math.cos(az) * outFrac) / dl;
          dy = upFrac / dl;
          dz = (Math.sin(az) * outFrac) / dl;
        }
      } else {
        // HE unitary blast: rich grazing fragment band + steep arcs for authentic hull & wall ricochets
        kind = 2.0;
        delay = rng() * 0.06;
        const az = rng() * Math.PI * 2;
        const spreadR = (isAir ? 1.2 : Math.min(blastRadius * 0.18, 3.6)) * Math.sqrt(rng());
        ox += Math.cos(az) * spreadR;
        oz += Math.sin(az) * spreadR;
        if (isAir) {
          const u = rng() * 2 - 1;
          const h = Math.sqrt(Math.max(0, 1 - u * u));
          dx = Math.cos(az) * h; dy = u; dz = Math.sin(az) * h;
        } else {
          const elev = rng() < 0.44
            ? ((isSea ? 0.08 : 0.04) + rng() * 0.32)
            : (0.26 + Math.pow(rng(), 0.85) * 1.02);
          const ce = Math.cos(elev);
          dx = Math.cos(az) * ce; dy = Math.sin(elev); dz = Math.sin(az) * ce;
        }
      }

      if (surface === SurfaceKind.Land) {
        oy = Math.max(oy, sampleSurfaceHeight(ox, oz, surface, craterField) + 0.2);
      } else if (isSea) {
        oy = Math.max(oy, 0.35);
      }

      const dLen = Math.hypot(dx, dy, dz) || 1;
      const v0 = { x: (dx / dLen) * speed, y: (dy / dLen) * speed, z: (dz / dLen) * speed };
      const drag = lerpRange(rng, isThermoCasing ? [0.28, 0.56] : profile.dragRange);
      const gravEff = lerpRange(rng, isThermoCasing ? [-19.5, -13.5] : profile.gravRange) * (isThermoCasing ? 1.0 : nucBuoyancyScale);
      const life = lerpRange(rng, isThermoCasing ? [0.75, 2.05] : profile.lifeRange) * (isPrecursor ? 0.62 : 1.0);
      const size = lerpRange(rng, isThermoCasing ? [0.055, 0.115] : profile.sizeRange) * scaleFactor * (isPrecursor ? 0.78 : 1.0);
      const heat = lerpRange(rng, isThermoCasing ? [3.4, 5.8] : profile.heatRange);
      const windScale = lerpRange(rng, isThermoCasing ? [0.12, 0.28] : profile.windRange);
      const swirlAmp = (isThermoCasing ? 0.0 : lerpRange(rng, profile.swirlRange) * scaleFactor * nucBuoyancyScale);
      const restitution = lerpRange(rng, profile.restRange);
      const sparkSeed = rng() * 100.0 + i * 0.0173;

      const traced = this._traceSparkRecord(
        { x: ox, y: oy, z: oz },
        v0,
        delay,
        life,
        drag,
        gravEff,
        windScale,
        swirlAmp,
        size,
        heat,
        kind,
        sparkSeed,
        restitution,
        profile.scatterFrac,
        isThermoCasing ? 2 : profile.maxBounces,
        surface,
        craterField,
        normObstacles,
        windXZ,
        rng
      );
      records.push(traced.record);
      burstBounces += traced.bounceCount;
      burstObsBounces += traced.obstacleBounceCount;

      if (traced.firstHit && profile.maxSecondary > 0 && secondaryCandidates.length < profile.maxSecondary) {
        secondaryCandidates.push({ hit: traced.firstHit, delay, kind, heat, size, drag, gravEff, windScale });
      }
    }

    // Secondary ground/obstacle impact splatter sparks born directly at exact first-bounce points
    for (let s = 0; s < secondaryCandidates.length; s++) {
      const c = secondaryCandidates[s];
      const h = c.hit;
      const subSpeed = Math.max(8.0, h.inSpeed * (0.30 + rng() * 0.34));
      const nBasis = buildOrthonormalBasis({ x: h.nx, y: h.ny, z: h.nz });
      const az = rng() * Math.PI * 2;
      const cone = 0.35 + rng() * 0.85;
      const sc = Math.sin(cone);
      const cc = Math.cos(cone);
      const sdx = nBasis.zx * cc + (nBasis.ux * Math.cos(az) + nBasis.vx * Math.sin(az)) * sc;
      const sdy = nBasis.zy * cc + (nBasis.uy * Math.cos(az) + nBasis.vy * Math.sin(az)) * sc;
      const sdz = nBasis.zz * cc + (nBasis.uz * Math.cos(az) + nBasis.vz * Math.sin(az)) * sc;
      const sl = Math.hypot(sdx, sdy, sdz) || 1;
      const sv0 = { x: (sdx / sl) * subSpeed, y: (sdy / sl) * subSpeed, z: (sdz / sl) * subSpeed };

      const subTraced = this._traceSparkRecord(
        { x: h.x, y: h.y, z: h.z },
        sv0,
        c.delay + h.t,
        0.24 + rng() * 0.42,
        c.drag * 1.25,
        c.gravEff,
        c.windScale * 1.2,
        0.0,
        c.size * (0.48 + rng() * 0.24),
        Math.min(9.0, c.heat * 0.92),
        c.kind,
        rng() * 100.0 + 333.3 + s * 0.13,
        0.42,
        0.28,
        1,
        surface,
        craterField,
        normObstacles,
        windXZ,
        rng
      );
      records.push(subTraced.record);
      burstBounces += subTraced.bounceCount;
      burstObsBounces += subTraced.obstacleBounceCount;
    }

    this._lastBounceCount = burstBounces;
    this._lastObstacleBounceCount = burstObsBounces;
    this._totalObstacleBounceCount += burstObsBounces;

    while (this._bursts.length >= this.maxBursts) {
      const oldest = this._bursts.shift();
      this._retireBurst(oldest);
    }

    const built = createBurstGeometry(records);
    const mat = this._acquireMaterial(pIn, windXZ);
    const mesh = new THREE.Mesh(built.geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    this._bindViewportHook(mesh, mat);
    this.scene.add(mesh);

    const burst = {
      typeId: normType,
      surface,
      age: 0.0,
      maxLife: built.maxLife,
      count: built.count,
      bounceCount: burstBounces,
      obstacleBounceCount: burstObsBounces,
      mesh,
      geo: built.geo,
      mat,
    };
    this._bursts.push(burst);
    return {
      count: burst.count,
      typeId: normType,
      surface,
      maxLife: burst.maxLife,
      bounceCount: burstBounces,
      obstacleBounceCount: burstObsBounces,
    };
  }

  advance(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    const [wx, wz] = readWind(this.getWindXZ);
    for (let i = this._bursts.length - 1; i >= 0; i--) {
      const b = this._bursts[i];
      b.age += dt;
      if (b.age >= b.maxLife) {
        this._retireBurst(b);
        this._bursts.splice(i, 1);
        continue;
      }
      b.mat.uniforms.uAge.value = b.age;
      b.mat.uniforms.uWindXZ.value.set(wx, wz);
    }
  }

  _retireBurst(b) {
    if (!b) return;
    if (this.scene && b.mesh) this.scene.remove(b.mesh);
    if (b.geo) b.geo.dispose();
    // Recycle pooled ShaderMaterial instead of disposing -> 0 GL_INVALID_VALUE warnings!
    this._releaseMaterial(b.mat);
  }

  clear() {
    for (let i = 0; i < this._bursts.length; i++) {
      this._retireBurst(this._bursts[i]);
    }
    this._bursts.length = 0;
    this._lastBounceCount = 0;
    this._lastObstacleBounceCount = 0;
    this._totalObstacleBounceCount = 0;
  }

  activeCount() {
    return this._bursts.length;
  }

  totalSparkCount() {
    let n = 0;
    for (let i = 0; i < this._bursts.length; i++) n += this._bursts[i].count;
    return n;
  }

  getLastBounceCount() {
    return this._lastBounceCount;
  }

  getLastObstacleBounceCount() {
    return this._lastObstacleBounceCount;
  }

  getTotalObstacleBounceCount() {
    return this._totalObstacleBounceCount;
  }

  getMeshes() {
    return this._bursts.map((b) => b.mesh);
  }

  /**
   * Compiles the exact live ShaderMaterial variant once and retains it in the material pool
   * (zero mid-frame compile hitches and zero GL_INVALID_VALUE glGetProgramiv disposal warnings!).
   */
  warmUp(renderer, camera) {
    if (this._warmedUp || !renderer || !camera || typeof renderer.compile !== 'function') return;
    const dummyRec = [{
      ox: 0, oy: 0, oz: 0, vx: 0, vy: 1, vz: 0,
      b1x: 0, b1y: 0, b1z: 0, b1vx: 0, b1vy: 0, b1vz: 0,
      b2x: 0, b2y: 0, b2z: 0, b2vx: 0, b2vy: 0, b2vz: 0,
      delay: 1, tB1: 2, tB2: 2, life: 0.1,
      drag: 0.5, gravEff: -24, windScale: 0.1, swirlAmp: 0,
      size: 0.2, heat: 4.0, kind: 2.0, seed: 1.0,
    }];
    const built = createBurstGeometry(dummyRec);
    const mat = this._acquireMaterial({ x: 0, y: 0, z: 0 }, [0, 0]);
    const mesh = new THREE.Mesh(built.geo, mat);
    mesh.frustumCulled = false;
    const tempScene = new THREE.Scene();
    tempScene.add(mesh);
    try {
      renderer.compile(tempScene, camera);
      this._warmedUp = true;
    } finally {
      tempScene.remove(mesh);
      built.geo.dispose();
      // Keep compiled material warm in pool instead of destroying active WebGL program!
      this._releaseMaterial(mat);
    }
  }

  dispose() {
    this.clear();
    while (this._matPool.length > 0) {
      this._matPool.pop().dispose();
    }
  }
}

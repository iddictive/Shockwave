// GPU-instanced Weeping White-Phosphorus / Thermite Parabolic Streamer Ribbons
// & Persistent Ground Burn-Pool / Water-Quench Steam Emitters (WebGL2 / GLSL 300 es).
//
// Signature visual identity for Incendiary warheads across all 3 media:
// - Land: 36 parabolic curling ivory-white phosphorus smoke ribbons with blinding molten tips
//   (HDR 6..11), 1 analytical terrain/OBB bounce + 4..6 persistent 8..14 s thermite burn pools
//   (flickering HDR flames + rising soot/phosphorus smoke wisps + exported uBurnPools[6] data)
// - Sea: 32 parabolic weeping smoke streamers that hiss & quench into rising white steam columns
//   at exact water-entry points
// - Midair: iconic 36-tentacle weeping-willow WP airburst starburst drooping under gravity & wind
//
// 1 instanced draw call per streamer burst + 1 pooled instanced draw call for burn pools/steam.
// Zero unseeded Math.random(), zero runtime ShaderMaterial churn, Pass 3c soft depth termination.

import * as THREE from 'three';
import {
  SurfaceKind,
  createSeededRng,
  evaluateTerrainBaseHeight,
  evaluateTerrainBaseNormal,
} from './explosion_math.js?v=23';
import { normalizeObstacles } from './sparks_system.js?v=23';

const RIBBON_SEGMENTS = 18;
const MAX_STREAMERS_PER_BURST = 36;
const MAX_BURN_POOLS_TOTAL = 24;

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

// Builds static base strip geometry: (RIBBON_SEGMENTS + 1) rows along s in [0, 1], side in [-1, +1]
function createRibbonBaseGeometry() {
  const verts = [];
  const indices = [];
  for (let i = 0; i <= RIBBON_SEGMENTS; i++) {
    const s = i / RIBBON_SEGMENTS;
    verts.push(-1.0, s, 0.0);
    verts.push( 1.0, s, 0.0);
    if (i < RIBBON_SEGMENTS) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }
  return {
    positions: new Float32Array(verts),
    indices: new Uint16Array(indices),
  };
}

const RIBBON_BASE = createRibbonBaseGeometry();

// ============================================================================
// 1) Weeping WP / Thermite Parabolic Curling Smoke Streamer Shaders
// ============================================================================
export const WP_STREAMER_VS = /* glsl */ `
precision highp float;

// Base strip vertex: position.x = side in [-1, +1], position.y = s in [0..1] (0=molten head, 1=tail)
in vec3 aOrigin;
in vec3 aVel;
in vec3 aBouncePos;
in vec3 aBounceVel;
in vec4 aTiming;   // delay, tBounce (or >life), life, trailSpanSec
in vec4 aPhysics;  // drag, gravEff, windScale, curlAmp
in vec4 aStyle;    // widthScale, heatGain, seed, surfaceKind (0=Sea,1=Land,2=Air)

uniform float uAge;
uniform float uTime;
uniform vec2 uWindXZ;
uniform vec2 uSpawnWindXZ;
uniform vec3 uCamPos;

out vec2 vRibbonUv;    // x = side [-1, +1], y = s [0..1]
out vec4 vStreamMeta;  // ageNorm, tipHeat01, seed, segAgeSec
out vec3 vWorldPos;
out vec3 vNormalSide;
out vec3 vViewDir;
out float vViewZ;
out float vAlpha;

float wpTravel(float t, float d) {
  float dt = d * t;
  if (dt < 0.02) return t * (1.0 - 0.5 * dt + dt * dt * 0.1666667);
  return (1.0 - exp(-dt)) / d;
}

float wpGravDisp(float t, float d) {
  float dt = d * t;
  if (dt < 0.02) return 0.5 * t * t * (1.0 - dt * 0.3333333);
  return (t - wpTravel(t, d)) / d;
}

vec3 evalWpArc(vec3 p0, vec3 v0, float lt, float drag, float gravEff, vec2 windXZ, float windScale) {
  float d = max(drag, 0.001);
  float tr = wpTravel(lt, d);
  float gd = wpGravDisp(lt, d);
  float wl = max(0.0, lt - tr);
  return p0 + v0 * tr + vec3(windXZ.x * windScale * wl, gravEff * gd, windXZ.y * windScale * wl);
}

vec3 evalWpTrajectory(float tSample, float tB, float life, float drag, float gravEff, float windScale) {
  bool freeFly = (tB >= life);
  vec2 w0 = freeFly ? uWindXZ : uSpawnWindXZ;
  if (tSample < tB) {
    return evalWpArc(aOrigin, aVel, max(tSample, 0.0), drag, gravEff, w0, windScale);
  }
  float lt = max(0.0, tSample - tB);
  vec2 w1 = mix(uSpawnWindXZ, uWindXZ, smoothstep(0.0, 0.30, lt));
  return evalWpArc(aBouncePos, aBounceVel, lt, drag * 1.15, gravEff, w1, windScale);
}

void main() {
  float delay = aTiming.x;
  float tB = aTiming.y;
  float life = max(aTiming.z, 0.1);
  float maxTrailSpan = max(aTiming.w, 0.25);

  float t = uAge - delay;
  // Smoke trail lingers smoothly for trailSpan seconds AFTER the molten head burns out / quenches!
  float totalLife = life + maxTrailSpan * 0.85;
  if (t <= 0.001 || t >= totalLife) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vRibbonUv = vec2(0.0);
    vStreamMeta = vec4(0.0);
    vWorldPos = vec3(0.0);
    vNormalSide = vec3(0.0, 1.0, 0.0);
    vViewDir = vec3(0.0, 0.0, 1.0);
    vViewZ = 1.0;
    vAlpha = 0.0;
    return;
  }

  float sideSign = position.x;
  float s = position.y; // 0 = head, 1 = oldest tail

  float drag = max(aPhysics.x, 0.001);
  float gravEff = aPhysics.y;
  float windScale = aPhysics.z;
  float curlAmp = aPhysics.w;

  float widthScale = max(aStyle.x, 0.35);
  float heatGain = aStyle.y;
  float seed = aStyle.z;
  float surfKind = aStyle.w;

  // Head clamps at life when burned out/quenched while older smoke keeps billowing & drifting downwind!
  float headT = min(t, life);
  float effSpan = min(headT, maxTrailSpan);
  float tEmit = max(0.0, headT - s * effSpan);
  float segAge = max(0.0, t - tEmit); // true parcel age since emission

  vec3 baseP = evalWpTrajectory(tEmit, tB, life, drag, gravEff, windScale);
  float eps = max(0.008, effSpan * 0.025);
  vec3 pAhead = evalWpTrajectory(min(tEmit + eps, life), tB, life, drag, gravEff, windScale);
  vec3 pBehind = evalWpTrajectory(max(tEmit - eps, 0.0), tB, life, drag, gravEff, windScale);

  // Advect emitted smoke parcel downwind by live uWindXZ + thermal rise + 3D curl billowing
  float parcelGrowth = smoothstep(0.0, 0.14, segAge);
  vec3 windAdv = vec3(uWindXZ.x, 0.0, uWindXZ.y) * (segAge * 0.65 * parcelGrowth);
  float buoyantLift = segAge * (surfKind > 1.5 ? 0.32 : 0.62) * parcelGrowth;

  float phase = seed * 6.2831853;
  float curlScale = curlAmp * pow(max(segAge, 0.0), 0.78) * parcelGrowth;
  vec3 curlOff = vec3(
    sin(segAge * 2.4 + s * 6.5 + phase) + 0.45 * cos(segAge * 4.7 - s * 11.0 + phase * 1.7),
    0.55 * sin(segAge * 2.1 + s * 5.2 - phase * 0.9),
    cos(segAge * 2.3 + s * 6.1 + phase * 1.3) - 0.45 * sin(segAge * 4.3 + s * 9.8 - phase)
  ) * curlScale;

  vec3 wpCenter = baseP + windAdv + vec3(0.0, buoyantLift, 0.0) + curlOff;
  if (surfKind < 0.5) {
    wpCenter.y = max(wpCenter.y, 0.15);
  }

  // Approximate local ribbon tangent including wind/curl drift
  vec3 tang = pAhead - pBehind;
  float tangLen = length(tang);
  vec3 T = tangLen > 1e-4 ? (tang / tangLen) : vec3(0.0, 1.0, 0.0);

  vec3 toCam = uCamPos - wpCenter;
  float camDist = length(toCam);
  vec3 V = camDist > 1e-4 ? (toCam / camDist) : vec3(0.0, 0.0, 1.0);

  vec3 B = cross(T, V);
  float bLen = length(B);
  if (bLen < 1e-4) {
    B = cross(vec3(0.0, 1.0, 0.0), V);
    bLen = length(B);
  }
  B = bLen > 1e-4 ? (B / bLen) : vec3(1.0, 0.0, 0.0);

  // Organic ribbon expansion: razor-tight glowing tip -> thick billowing curly smoke trail!
  float headAlive = 1.0 - smoothstep(life - 0.12, life + 0.06, t);
  float expand = pow(max(s, 0.0), 0.72);
  float halfWidth = mix(0.16, 1.35 + segAge * 0.48, expand) * widthScale;
  // Slightly widen at very tip so HDR magnesium head bloom reads cleanly at Overview distance
  halfWidth = max(halfWidth, mix(0.24, 0.0, smoothstep(0.0, 0.08, s)) * headAlive * widthScale);

  vec3 wp = wpCenter + B * (sideSign * halfWidth);
  vec4 viewP = viewMatrix * vec4(wp, 1.0);

  float ageNorm = clamp(t / totalLife, 0.0, 1.0);
  float birthFade = smoothstep(0.0, 0.05, t);
  float parcelFade = 1.0 - smoothstep(maxTrailSpan * 0.55, maxTrailSpan * 1.15, segAge);
  float tailEndFade = 1.0 - smoothstep(0.76, 1.0, s);
  float overallFade = 1.0 - smoothstep(0.72, 1.0, ageNorm);
  float alpha = birthFade * parcelFade * tailEndFade * overallFade;

  vRibbonUv = vec2(sideSign, s);
  vStreamMeta = vec4(ageNorm, headAlive * heatGain, seed, segAge);
  vWorldPos = wp;
  vNormalSide = B;
  vViewDir = V;
  vViewZ = -viewP.z;
  vAlpha = alpha;
  gl_Position = projectionMatrix * viewP;
}
`;

export const WP_STREAMER_FS = /* glsl */ `
precision highp float;

in vec2 vRibbonUv;
in vec4 vStreamMeta; // ageNorm, tipHeat, seed, segAge
in vec3 vWorldPos;
in vec3 vNormalSide;
in vec3 vViewDir;
in float vViewZ;
in float vAlpha;

out vec4 fragColor;

uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;
uniform float uCamNear;
uniform float uCamFar;

float wpHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float wpNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(wpHash21(i), wpHash21(i + vec2(1.0, 0.0)), f.x),
    mix(wpHash21(i + vec2(0.0, 1.0)), wpHash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float wpFbm(vec2 p) {
  float a = wpNoise(p);
  float b = wpNoise(p * 2.17 + vec2(7.3, -4.1));
  float c = wpNoise(p * 4.53 - vec2(3.9, 8.7));
  return a * 0.54 + b * 0.30 + c * 0.16;
}

float wpLinearZ(float rawD) {
  if (rawD >= 0.99999) return 1.0e7;
  float n = uCamNear > 1e-5 ? uCamNear : 0.5;
  float f = uCamFar > n ? uCamFar : 12000.0;
  float ndc = rawD * 2.0 - 1.0;
  return (2.0 * n * f) / max(f + n - ndc * (f - n), 1e-4);
}

void main() {
  if (vAlpha <= 0.002) discard;

  float side = vRibbonUv.x; // [-1, +1]
  float s = vRibbonUv.y;    // 0 = head, 1 = tail
  float tipHeat = vStreamMeta.y;
  float seed = vStreamMeta.z;
  float segAge = vStreamMeta.w;

  // Soft hardware depth termination so ribbons hug terrain, walls & water cleanly
  float depthVis = 1.0;
  if (uUseSceneDepth > 0.5 && uViewport.x > 1.0 && uViewport.y > 1.0) {
    float rawD = texture(uSceneDepthTex, gl_FragCoord.xy / uViewport).r;
    if (rawD < 0.99999) {
      depthVis = smoothstep(-0.25, 1.85, wpLinearZ(rawD) - vViewZ);
    }
    if (depthVis <= 0.002) discard;
  }

  // Multi-octave billowing chemical smoke breakup along the ribbon (NEVER a flat paper strip!)
  vec2 nCoord = vec2(side * 1.85 + seed * 5.1, s * 10.5 - segAge * 0.85 + seed * 13.7);
  float billow = wpFbm(nCoord);
  float puffFine = wpNoise(nCoord * 2.6 + vec2(-uTime * 0.4, s * 8.0));
  float puffVal = billow * 0.68 + puffFine * 0.32;

  // Soft cross-ribbon density profile fading strictly to 0.000 before |side| == 1.0
  float edgePerturb = (puffVal - 0.5) * mix(0.18, 0.48, s);
  float absSide = abs(side) + edgePerturb;
  float sideMask = 1.0 - smoothstep(0.18, 0.92, absSide);
  float smokeDensity = sideMask * smoothstep(0.14, 0.72, puffVal + (1.0 - abs(side)) * 0.36);

  // Blinding white-hot molten white-phosphorus / magnesium head at s -> 0
  float headDist = length(vec2(side * 1.15, s * 18.0));
  float tipCore = exp(-headDist * headDist * 2.4) * smoothstep(0.0, 0.02, tipHeat);
  float tipFlicker = 0.84 + 0.16 * sin(uTime * 42.0 + seed * 37.3);
  float tipMask = tipCore * clamp(tipHeat, 0.0, 1.4) * tipFlicker;

  // Cylindrical 3D cross-ribbon normal approximation for sunlit ivory top / slate shadow underside
  vec3 viewDir = normalize(vViewDir);
  vec3 sideN = normalize(vNormalSide);
  float nz = sqrt(max(0.0, 1.0 - min(side * side, 0.96)));
  vec3 cylN = normalize(sideN * (side * 0.82) + viewDir * nz + vec3(0.0, 0.25, 0.0));

  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  vec3 sunTint = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.95, 0.97, 1.00);
  vec3 ambSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.14, 0.16, 0.20);

  float sunWrap = clamp(dot(cylN, sunL) * 0.55 + 0.45, 0.0, 1.0);
  float hgFwd = pow(clamp(dot(-viewDir, sunL), 0.0, 1.0), 3.2) * 0.38;

  // Iconic luminous white-phosphorus / pale-sulfur chemical smoke palette
  vec3 wpShadow = vec3(0.14, 0.15, 0.17) * (0.65 + ambSky * 2.2);
  vec3 wpLit    = vec3(0.78, 0.76, 0.70) * sunTint;
  vec3 smokeCol = mix(wpShadow, wpLit, 0.25 + 0.75 * sunWrap) + wpLit * hgFwd;
  // Slightly warmer sulfur tint near dense head puffs
  smokeCol = mix(smokeCol, vec3(0.84, 0.80, 0.68) * sunTint, (1.0 - smoothstep(0.0, 0.35, s)) * 0.30);

  // Golden-white magnesium head scatter illuminating the first 16% of the chemical smoke tail!
  float headScatter = (1.0 - smoothstep(0.0, 0.18, s)) * exp(-side * side * 1.8) * clamp(tipHeat, 0.0, 1.2);
  smokeCol += vec3(2.40, 1.65, 0.62) * headScatter * (0.45 + 0.55 * puffVal);

  // Blinding linear HDR molten tip core (6.0..10.5) catches selective Dual-Kawase bloom cleanly!
  vec3 moltenHead = vec3(1.00, 0.94, 0.74) * (6.2 + 4.2 * tipCore) * tipMask;

  float smokeAlpha = clamp(smokeDensity * vAlpha * depthVis * mix(0.86, 0.52, s), 0.0, 0.92);
  float outAlpha = clamp(max(smokeAlpha, tipMask * 0.95 * depthVis), 0.0, 0.98);
  if (outAlpha <= 0.002) discard;

  vec3 finalCol = smokeCol + moltenHead / max(outAlpha, 0.20);
  fragColor = vec4(finalCol, outAlpha);
}
`;

// ============================================================================
// 2) Persistent Land Thermite Burn-Pool Flames + Rising Wisps & Sea Steam Quench
//    1 pooled GPU-instanced draw call!
// ============================================================================
export const BURN_POOL_PLUME_VS = /* glsl */ `
precision highp float;

in vec3 aPoolPos;   // World position of burning thermite pool or sea steam quench
in vec4 aPoolMeta;  // ageSec, lifeSec, radiusM, seed
in vec4 aPoolKind;  // mode (0=Sea steam column, 1=Land thermite flame+wisp), heightM, activeFlag, pad

uniform vec2 uWindXZ;
uniform vec3 uCamPos;

out vec2 vQuad;     // x in [-1, 1], y in [0, 1] (0=ground/water, 1=top of rising wisp)
out vec4 vPoolMeta; // ageNorm, mode, seed, heightRatio
out vec3 vWorldPos;
out float vViewZ;

void main() {
  float activeFlag = aPoolKind.z;
  float age = aPoolMeta.x;
  float life = max(aPoolMeta.y, 0.1);
  if (activeFlag < 0.5 || age <= 0.0 || age >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vQuad = vec2(0.0);
    vPoolMeta = vec4(1.0, 0.0, 0.0, 0.0);
    vWorldPos = vec3(0.0);
    vViewZ = 1.0;
    return;
  }

  float u = clamp(age / life, 0.0, 1.0);
  float rBase = max(aPoolMeta.z, 0.6);
  float seed = aPoolMeta.w;
  float mode = aPoolKind.x; // 0 = Sea quench steam, 1 = Land thermite burn pool
  float maxH = max(aPoolKind.y, 3.0);

  float hFrac = position.y * 0.5 + 0.5; // [0..1]
  float side = position.x;              // [-1..1]

  float curH = maxH * smoothstep(0.0, 0.16, u) * mix(1.0, 0.72, smoothstep(0.65, 1.0, u));
  float curW = rBase * mix(0.85, mode > 0.5 ? 1.85 : 2.25, pow(max(hFrac, 0.0), 0.75));

  // Wind tilts the rising smoke/steam wisp organically downwind!
  vec3 windTilt = vec3(uWindXZ.x, 0.0, uWindXZ.y) * (hFrac * hFrac * (mode > 0.5 ? 0.42 : 0.34));
  vec3 center = aPoolPos + vec3(0.0, hFrac * curH, 0.0) + windTilt;

  // Cylindrical vertical billboard around Y axis (stays upright like real rising flame/steam!)
  vec3 toCamXZ = vec3(uCamPos.x - center.x, 0.0, uCamPos.z - center.z);
  float cLen = length(toCamXZ);
  vec3 viewXZ = cLen > 1e-4 ? (toCamXZ / cLen) : vec3(0.0, 0.0, 1.0);
  vec3 rightVec = vec3(-viewXZ.z, 0.0, viewXZ.x);

  vec3 wp = center + rightVec * (side * curW);
  vec4 viewP = viewMatrix * vec4(wp, 1.0);

  vQuad = vec2(side, hFrac);
  vPoolMeta = vec4(u, mode, seed, curH / max(rBase, 0.5));
  vWorldPos = wp;
  vViewZ = -viewP.z;
  gl_Position = projectionMatrix * viewP;
}
`;

export const BURN_POOL_PLUME_FS = /* glsl */ `
precision highp float;

in vec2 vQuad;
in vec4 vPoolMeta; // ageNorm, mode, seed, aspect
in vec3 vWorldPos;
in float vViewZ;

out vec4 fragColor;

uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;
uniform float uCamNear;
uniform float uCamFar;

float bpHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float bpNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(bpHash(i), bpHash(i + vec2(1.0, 0.0)), f.x),
    mix(bpHash(i + vec2(0.0, 1.0)), bpHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float bpFbm(vec2 p) {
  return bpNoise(p) * 0.55 + bpNoise(p * 2.13 + vec2(4.2, -2.9)) * 0.30 + bpNoise(p * 4.37 - vec2(1.7, 5.4)) * 0.15;
}

float bpLinearZ(float rawD) {
  if (rawD >= 0.99999) return 1.0e7;
  float n = uCamNear > 1e-5 ? uCamNear : 0.5;
  float f = uCamFar > n ? uCamFar : 12000.0;
  float ndc = rawD * 2.0 - 1.0;
  return (2.0 * n * f) / max(f + n - ndc * (f - n), 1e-4);
}

void main() {
  float ageNorm = vPoolMeta.x;
  float mode = vPoolMeta.y;
  float seed = vPoolMeta.z;
  if (ageNorm >= 0.995) discard;

  float side = vQuad.x; // [-1..1]
  float h = vQuad.y;    // [0..1]

  float depthSoft = 1.0;
  if (uUseSceneDepth > 0.5 && uViewport.x > 1.0 && uViewport.y > 1.0) {
    float rawD = texture(uSceneDepthTex, gl_FragCoord.xy / uViewport).r;
    if (rawD < 0.99999) {
      depthSoft = smoothstep(-0.25, 1.65, bpLinearZ(rawD) - vViewZ);
    }
    if (depthSoft <= 0.002) discard;
  }

  float env = smoothstep(0.0, 0.07, ageNorm) * pow(max(1.0 - ageNorm, 0.0), mode > 0.5 ? 1.15 : 1.55);
  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  vec3 sunTint = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.92, 0.96, 1.00);
  vec3 ambSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.14, 0.17, 0.22);

  // Rising turbulent flow coordinates
  float riseSpeed = mode > 0.5 ? 2.4 : 1.85;
  vec2 flowUV = vec2(side * 1.9 + seed * 4.3, h * 3.8 - uTime * riseSpeed + seed * 9.1);
  float n1 = bpFbm(flowUV);
  float n2 = bpFbm(flowUV * 2.1 + vec2(-uTime * 0.45, -uTime * riseSpeed * 0.7));
  float turb = n1 * 0.65 + n2 * 0.35;

  float sway = (n1 - 0.5) * 0.42 * h;
  float distAxis = abs(side + sway);
  float radialSoft = 1.0 - smoothstep(0.14, 0.88, distAxis + (turb - 0.5) * 0.28);
  float topSoft = 1.0 - smoothstep(0.62, 0.98, h + (turb - 0.5) * 0.22);
  float botSoft = smoothstep(0.0, 0.06, h);

  if (mode < 0.5) {
    // Sea WP water-quench sizzling steam column!
    float steamMask = radialSoft * topSoft * botSoft * smoothstep(0.20, 0.76, turb + (1.0 - h) * 0.22);
    float alpha = clamp(steamMask * env * depthSoft * 0.72, 0.0, 0.82);
    if (alpha <= 0.002) discard;
    float sunLit = 0.36 + 0.64 * clamp(0.5 + 0.5 * (-side * sunL.x + 0.45 * sunL.y), 0.0, 1.0);
    vec3 steamCol = mix(vec3(0.18, 0.22, 0.27) * (0.7 + ambSky * 2.0), vec3(0.76, 0.82, 0.88) * sunTint, sunLit);
    fragColor = vec4(steamCol, alpha);
    return;
  }

  // Land persistent thermite burn pool: flickering molten magnesium-orange flames at base
  // transitioning cleanly into thin curling dark-oily + pale-phosphorus chemical wisps!
  float flameHeight = mix(0.32, 0.14, ageNorm);
  float flameFlick = 0.78 + 0.22 * sin(uTime * 16.5 + seed * 29.0 + n2 * 6.0);
  float flameCore = (1.0 - smoothstep(0.0, flameHeight, h + (turb - 0.5) * 0.12))
                  * (1.0 - smoothstep(0.08, 0.62, distAxis))
                  * smoothstep(0.24, 0.76, turb + 0.25)
                  * flameFlick;

  float wispMask = radialSoft * topSoft * smoothstep(0.04, 0.24, h)
                 * smoothstep(0.26, 0.78, turb + (1.0 - abs(side)) * 0.18);

  float smokeAlpha = clamp(wispMask * env * depthSoft * 0.52, 0.0, 0.65);
  float flameAlpha = clamp(flameCore * env * depthSoft * 0.94, 0.0, 0.96);
  float outAlpha = clamp(max(smokeAlpha, flameAlpha), 0.0, 0.96);
  if (outAlpha <= 0.002) discard;

  // Thin oily-charcoal + pale-sulfur wisp shading
  float sunLit = 0.28 + 0.72 * clamp(0.5 + 0.5 * (-side * sunL.x + 0.4 * sunL.y), 0.0, 1.0);
  vec3 sootCol = mix(vec3(0.045, 0.042, 0.040), vec3(0.38, 0.36, 0.33) * sunTint, sunLit * (0.45 + 0.55 * n2));
  // Flickering HDR magnesium-thermite flame licks (3.8..7.2 linear HDR -> selective bloom!)
  vec3 flameCol = mix(vec3(2.40, 0.58, 0.05), vec3(6.80, 4.85, 1.95), smoothstep(0.25, 0.85, flameCore));
  // Warm fire bounce on lowest smoke
  sootCol += vec3(0.95, 0.36, 0.06) * (1.0 - smoothstep(0.0, 0.45, h)) * env * 0.65;

  vec3 col = mix(sootCol, flameCol, clamp(flameCore * 1.35, 0.0, 1.0));
  fragColor = vec4(col, outAlpha);
}
`;

// ============================================================================
// Analytical Trajectory + Terrain/OBB Bounce Helper for WP Streamers
// ============================================================================
function wpTravelJS(t, d) {
  const dt = d * t;
  if (dt < 0.02) return t * (1 - 0.5 * dt + dt * dt / 6);
  return (1 - Math.exp(-dt)) / d;
}

function wpGravJS(t, d) {
  const dt = d * t;
  if (dt < 0.02) return 0.5 * t * t * (1 - dt / 3);
  return (t - wpTravelJS(t, d)) / d;
}

function evalWpArcJS(p0, v0, t, drag, gravEff, wx, wz, windScale, out) {
  const d = Math.max(drag, 0.001);
  const tr = wpTravelJS(t, d);
  const gd = wpGravJS(t, d);
  const wl = Math.max(0, t - tr);
  out.x = p0.x + v0.x * tr + wx * windScale * wl;
  out.y = p0.y + v0.y * tr + gravEff * gd;
  out.z = p0.z + v0.z * tr + wz * windScale * wl;
}

function evalWpVelJS(v0, t, drag, gravEff, wx, wz, windScale, out) {
  const d = Math.max(drag, 0.001);
  const e = Math.exp(-d * t);
  const tr = wpTravelJS(t, d);
  out.x = v0.x * e + wx * windScale * (1 - e);
  out.y = v0.y * e + gravEff * tr;
  out.z = v0.z * e + wz * windScale * (1 - e);
}

function intersectObbSegment(p0, p1, obsList) {
  if (!obsList || obsList.length === 0) return null;
  let best = null;
  const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
  for (let i = 0; i < obsList.length; i++) {
    const o = obsList[i];
    const r0x = p0.x - o.cx, r0z = p0.z - o.cz;
    const l0x = r0x * o.cosY - r0z * o.sinY;
    const l0y = p0.y - o.cy;
    const l0z = r0x * o.sinY + r0z * o.cosY;
    const ldx = dx * o.cosY - dz * o.sinY;
    const ldy = dy;
    const ldz = dx * o.sinY + dz * o.cosY;

    let tMin = 0, tMax = 1, hitAxis = -1, hitSign = 1;
    const axes = [
      [l0x, ldx, o.hx, 0],
      [l0y, ldy, o.hy, 1],
      [l0z, ldz, o.hz, 2],
    ];
    let missed = false;
    for (let a = 0; a < 3; a++) {
      const [l0, ld, h, idx] = axes[a];
      if (Math.abs(ld) < 1e-6) {
        if (l0 < -h || l0 > h) { missed = true; break; }
      } else {
        const inv = 1 / ld;
        let t1 = (-h - l0) * inv;
        let t2 = (h - l0) * inv;
        let sign = -1;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; sign = 1; }
        if (t1 > tMin) { tMin = t1; hitAxis = idx; hitSign = sign; }
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) { missed = true; break; }
      }
    }
    if (missed || hitAxis < 0 || tMin <= 0.0001) continue;
    if (!best || tMin < best.alpha) {
      const lnx = hitAxis === 0 ? hitSign : 0;
      const lny = hitAxis === 1 ? hitSign : 0;
      const lnz = hitAxis === 2 ? hitSign : 0;
      best = {
        alpha: tMin,
        nx: lnx * o.cosY + lnz * o.sinY,
        ny: lny,
        nz: -lnx * o.sinY + lnz * o.cosY,
      };
    }
  }
  return best;
}

function traceStreamerImpact(p0, v0, maxT, drag, gravEff, wx, wz, windScale, surface, craterField, obsList) {
  const isAir = surface === SurfaceKind.Air;
  const isSea = surface === SurfaceKind.Sea;
  if (isAir && obsList.length === 0) return null;

  const steps = 64;
  const dt = maxT / steps;
  const prev = { x: p0.x, y: p0.y, z: p0.z };
  const curr = { x: 0, y: 0, z: 0 };
  const mid = { x: 0, y: 0, z: 0 };
  let tPrev = 0;

  for (let s = 1; s <= steps; s++) {
    const tCurr = s * dt;
    evalWpArcJS(p0, v0, tCurr, drag, gravEff, wx, wz, windScale, curr);

    const obsHit = intersectObbSegment(prev, curr, obsList);
    let terT = Infinity;

    if (isSea && curr.y <= 0.0 && prev.y > 0.0) {
      terT = tPrev + (tCurr - tPrev) * (prev.y / Math.max(prev.y - curr.y, 1e-5));
    } else if (!isSea && !isAir) {
      let h = evaluateTerrainBaseHeight(curr.x, curr.z);
      if (craterField && typeof craterField.evaluate === 'function') h += craterField.evaluate(curr.x, curr.z).dy;
      if (curr.y <= h) {
        let lo = tPrev, hi = tCurr;
        for (let b = 0; b < 5; b++) {
          const mt = 0.5 * (lo + hi);
          evalWpArcJS(p0, v0, mt, drag, gravEff, wx, wz, windScale, mid);
          let mh = evaluateTerrainBaseHeight(mid.x, mid.z);
          if (craterField && typeof craterField.evaluate === 'function') mh += craterField.evaluate(mid.x, mid.z).dy;
          if (mid.y <= mh) hi = mt;
          else lo = mt;
        }
        terT = hi;
      }
    }

    const obsT = obsHit ? tPrev + (tCurr - tPrev) * obsHit.alpha : Infinity;
    if (obsT < Infinity || terT < Infinity) {
      if (obsT <= terT) {
        evalWpArcJS(p0, v0, obsT, drag, gravEff, wx, wz, windScale, mid);
        return {
          kind: 'obstacle', t: obsT,
          x: mid.x + obsHit.nx * 0.14, y: mid.y + obsHit.ny * 0.14, z: mid.z + obsHit.nz * 0.14,
          nx: obsHit.nx, ny: obsHit.ny, nz: obsHit.nz,
        };
      }
      evalWpArcJS(p0, v0, terT, drag, gravEff, wx, wz, windScale, mid);
      if (isSea) {
        return { kind: 'sea', t: terT, x: mid.x, y: 0.05, z: mid.z, nx: 0, ny: 1, nz: 0 };
      }
      let hExact = evaluateTerrainBaseHeight(mid.x, mid.z);
      if (craterField && typeof craterField.evaluate === 'function') hExact += craterField.evaluate(mid.x, mid.z).dy;
      const n = evaluateTerrainBaseNormal(mid.x, mid.z);
      return {
        kind: 'terrain', t: terT,
        x: mid.x + n.x * 0.12, y: Math.max(mid.y, hExact) + 0.12, z: mid.z + n.z * 0.12,
        nx: n.x, ny: n.y, nz: n.z,
      };
    }
    prev.x = curr.x; prev.y = curr.y; prev.z = curr.z;
    tPrev = tCurr;
  }
  return null;
}

// ============================================================================
// Factory: createIncendiarySystem(maxBursts = 4)
// Locked contract from MASTER-ABSOLUTE-SPEC.md §4.3
// ============================================================================
export function createIncendiarySystem(maxBursts = 4) {
  const poolCap = Math.max(1, maxBursts | 0);
  const passScene = new THREE.Scene();

  // Pre-allocate pooled streamer burst slots (ZERO runtime ShaderMaterial alloc/dispose!)
  const slots = [];
  for (let i = 0; i < poolCap; i++) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setIndex(new THREE.BufferAttribute(RIBBON_BASE.indices.slice(), 1));
    geo.setAttribute('position', new THREE.BufferAttribute(RIBBON_BASE.positions.slice(), 3));

    const aOrigin = new Float32Array(MAX_STREAMERS_PER_BURST * 3);
    const aVel = new Float32Array(MAX_STREAMERS_PER_BURST * 3);
    const aBouncePos = new Float32Array(MAX_STREAMERS_PER_BURST * 3);
    const aBounceVel = new Float32Array(MAX_STREAMERS_PER_BURST * 3);
    const aTiming = new Float32Array(MAX_STREAMERS_PER_BURST * 4);
    const aPhysics = new Float32Array(MAX_STREAMERS_PER_BURST * 4);
    const aStyle = new Float32Array(MAX_STREAMERS_PER_BURST * 4);

    geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
    geo.setAttribute('aVel', new THREE.InstancedBufferAttribute(aVel, 3));
    geo.setAttribute('aBouncePos', new THREE.InstancedBufferAttribute(aBouncePos, 3));
    geo.setAttribute('aBounceVel', new THREE.InstancedBufferAttribute(aBounceVel, 3));
    geo.setAttribute('aTiming', new THREE.InstancedBufferAttribute(aTiming, 4));
    geo.setAttribute('aPhysics', new THREE.InstancedBufferAttribute(aPhysics, 4));
    geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(aStyle, 4));
    geo.instanceCount = 0;

    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: WP_STREAMER_VS,
      fragmentShader: WP_STREAMER_FS,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uAge: { value: 0.0 },
        uTime: { value: 0.0 },
        uWindXZ: { value: new THREE.Vector2(6.0, 10.0) },
        uSpawnWindXZ: { value: new THREE.Vector2(6.0, 10.0) },
        uCamPos: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
        uSunColor: { value: new THREE.Vector3(0.95, 0.97, 1.0) },
        uAmbientSky: { value: new THREE.Vector3(0.14, 0.16, 0.20) },
        uSceneDepthTex: { value: getFallbackDepthTexture() },
        uViewport: { value: new THREE.Vector2(1280, 720) },
        uUseSceneDepth: { value: 0.0 },
        uCamNear: { value: 0.5 },
        uCamFar: { value: 12000.0 },
      },
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 5;
    passScene.add(mesh);

    slots.push({
      active: false,
      age: 0,
      maxLife: 0,
      count: 0,
      surface: SurfaceKind.Land,
      geo,
      mat,
      mesh,
      aOrigin, aVel, aBouncePos, aBounceVel, aTiming, aPhysics, aStyle,
    });
  }

  // Pre-allocate 1 pooled instanced mesh for persistent Land thermite burn pools + Sea quench steam columns
  const poolQuadGeo = new THREE.InstancedBufferGeometry();
  poolQuadGeo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1));
  poolQuadGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -1, -1, 0,
     1, -1, 0,
    -1,  1, 0,
     1,  1, 0,
  ]), 3));

  const aPoolPos = new Float32Array(MAX_BURN_POOLS_TOTAL * 3);
  const aPoolMeta = new Float32Array(MAX_BURN_POOLS_TOTAL * 4);
  const aPoolKind = new Float32Array(MAX_BURN_POOLS_TOTAL * 4);
  poolQuadGeo.setAttribute('aPoolPos', new THREE.InstancedBufferAttribute(aPoolPos, 3));
  poolQuadGeo.setAttribute('aPoolMeta', new THREE.InstancedBufferAttribute(aPoolMeta, 4));
  poolQuadGeo.setAttribute('aPoolKind', new THREE.InstancedBufferAttribute(aPoolKind, 4));
  poolQuadGeo.instanceCount = MAX_BURN_POOLS_TOTAL;

  const poolMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: BURN_POOL_PLUME_VS,
    fragmentShader: BURN_POOL_PLUME_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0.0 },
      uWindXZ: { value: new THREE.Vector2(6.0, 10.0) },
      uCamPos: { value: new THREE.Vector3() },
      uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
      uSunColor: { value: new THREE.Vector3(0.95, 0.97, 1.0) },
      uAmbientSky: { value: new THREE.Vector3(0.14, 0.17, 0.22) },
      uSceneDepthTex: { value: getFallbackDepthTexture() },
      uViewport: { value: new THREE.Vector2(1280, 720) },
      uUseSceneDepth: { value: 0.0 },
      uCamNear: { value: 0.5 },
      uCamFar: { value: 12000.0 },
    },
  });

  const poolMesh = new THREE.Mesh(poolQuadGeo, poolMat);
  poolMesh.frustumCulled = false;
  poolMesh.visible = false;
  poolMesh.renderOrder = 4;
  passScene.add(poolMesh);

  const burnPools = [];
  let cursor = 0;
  let lastWindX = 6.0;
  let lastWindZ = 10.0;
  let warmedUp = false;
  const tmpCamPos = new THREE.Vector3();

  function addBurnOrSteamPool(x, y, z, radiusM, lifeSec, heightM, delaySec, mode, seed) {
    if (burnPools.length >= MAX_BURN_POOLS_TOTAL) {
      burnPools.shift();
    }
    burnPools.push({
      x, y, z,
      radiusM,
      age: -delaySec,
      lifeSec,
      heightM,
      mode, // 0 = Sea quench steam, 1 = Land persistent thermite burn pool
      seed,
    });
  }

  function syncBurnPoolBuffers() {
    let activeN = 0;
    for (let i = 0; i < MAX_BURN_POOLS_TOTAL; i++) {
      const i3 = i * 3;
      const i4 = i * 4;
      if (i < burnPools.length && burnPools[i].age < burnPools[i].lifeSec) {
        const bp = burnPools[i];
        aPoolPos[i3] = bp.x; aPoolPos[i3 + 1] = bp.y; aPoolPos[i3 + 2] = bp.z;
        aPoolMeta[i4] = bp.age; aPoolMeta[i4 + 1] = bp.lifeSec; aPoolMeta[i4 + 2] = bp.radiusM; aPoolMeta[i4 + 3] = bp.seed;
        aPoolKind[i4] = bp.mode; aPoolKind[i4 + 1] = bp.heightM; aPoolKind[i4 + 2] = bp.age > 0 ? 1.0 : 0.0; aPoolKind[i4 + 3] = 0.0;
        if (bp.age > 0) activeN++;
      } else {
        aPoolKind[i4 + 2] = 0.0;
      }
    }
    poolQuadGeo.attributes.aPoolPos.needsUpdate = true;
    poolQuadGeo.attributes.aPoolMeta.needsUpdate = true;
    poolQuadGeo.attributes.aPoolKind.needsUpdate = true;
    poolMesh.visible = activeN > 0;
  }

  function spawn(pos, radius = 15.4, surface = SurfaceKind.Land, seed = 1337, obstacles = null, craterField = null) {
    const px = pos?.x ?? pos?.[0] ?? 0;
    let py = pos?.y ?? pos?.[1] ?? (surface === SurfaceKind.Air ? 64 : 0);
    const pz = pos?.z ?? pos?.[2] ?? 0;
    const isAir = surface === SurfaceKind.Air;
    const isSea = surface === SurfaceKind.Sea;
    const isLand = surface === SurfaceKind.Land;

    if (isLand) {
      py = Math.max(py, evaluateTerrainBaseHeight(px, pz) + 0.45);
    } else if (isSea) {
      py = Math.max(py, 0.65);
    }

    const safeR = Math.max(6.0, Math.min(90.0, Number.isFinite(radius) ? radius : 15.4));
    const scaleFactor = Math.max(0.70, Math.min(2.1, Math.cbrt(safeR / 15.4)));
    const intSeed = (Math.floor(Math.abs(Number.isFinite(seed) ? seed : 1337) * 2654435761) ^ (surface * 9157) ^ 0x51a7) >>> 0;
    const rng = createSeededRng(intSeed || 1);
    const obsList = normalizeObstacles(obstacles);

    const slot = slots[cursor % poolCap];
    cursor = (cursor + 1) % poolCap;

    // 36 weeping streamers on Land/Air, 32 on Sea (strictly >= 28!)
    const count = isSea ? 32 : 36;
    const wx = lastWindX;
    const wz = lastWindZ;
    let maxSlotLife = 0.5;
    let landPoolsSpawned = 0;
    let seaSteamSpawned = 0;
    const velTmp = { x: 0, y: 0, z: 0 };

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const i4 = i * 4;

      // Golden-angle azimuthal spacing + jitter prevents clumping and builds a dramatic weeping umbrella
      const az = i * 2.3999632 + (rng() - 0.5) * 0.32;
      const spreadR = (isAir ? 1.2 : Math.min(safeR * 0.22, 4.2)) * Math.sqrt(rng());
      const ox = px + Math.cos(az) * spreadR;
      const oz = pz + Math.sin(az) * spreadR;
      let oy = py + (isAir ? (rng() - 0.5) * 2.4 : (0.5 + rng() * 2.0));
      if (isLand) oy = Math.max(oy, evaluateTerrainBaseHeight(ox, oz) + 0.35);

      let dx, dy, dz;
      let speed;
      if (isAir) {
        // Classic 3D WP Airburst Starburst: spherical weeping-willow tentacles arcing outward & drooping!
        const u = 1.0 - 2.0 * ((i + 0.5) / count) + (rng() - 0.5) * 0.14;
        const cu = Math.max(-0.92, Math.min(0.95, u));
        const h = Math.sqrt(Math.max(0, 1 - cu * cu));
        dx = Math.cos(az) * h;
        dy = cu * 0.78 + 0.22; // Slight upward dome bias before heavy drooping under gravity
        dz = Math.sin(az) * h;
        speed = (28.0 + rng() * 34.0) * scaleFactor;
      } else {
        // Mix of lower fast grazing incendiary arcs (landing 0.9..1.7s to ignite ground burn pools early)
        // and dramatic high sweeping weeping-willow parabolic fountains!
        const lowArc = (i % 5 === 0);
        const elev = lowArc
          ? (0.20 + rng() * 0.24)
          : (0.44 + Math.pow(rng(), 0.78) * 0.84);
        const ce = Math.cos(elev);
        dx = Math.cos(az) * ce;
        dy = Math.sin(elev);
        dz = Math.sin(az) * ce;
        speed = (lowArc ? (20.0 + rng() * 18.0) : (26.0 + rng() * 36.0)) * scaleFactor;
      }
      const dLen = Math.hypot(dx, dy, dz) || 1;
      const v0 = { x: (dx / dLen) * speed, y: (dy / dLen) * speed, z: (dz / dLen) * speed };
      const p0 = { x: ox, y: oy, z: oz };

      const delay = rng() * 0.12;
      const drag = 0.22 + rng() * 0.18;
      const gravEff = isAir ? (-13.5 - rng() * 5.0) : (-16.5 - rng() * 5.5);
      const windScale = 0.38 + rng() * 0.32;
      const curlAmp = (0.35 + rng() * 0.45) * scaleFactor;
      let life = (isAir ? 4.4 : 3.2) + rng() * (isAir ? 2.4 : 2.1);
      const trailSpan = (isAir ? 2.4 : 1.75) + rng() * 0.95;

      let tB = life + 10.0;
      let bx = ox, by = oy, bz = oz;
      let bvx = 0, bvy = 0, bvz = 0;

      const hit = traceStreamerImpact(p0, v0, life, drag, gravEff, wx, wz, windScale, surface, craterField, obsList);
      if (hit) {
        if (hit.kind === 'sea') {
          // Quench cleanly at waterline and emit rising white steam column!
          life = Math.max(0.18, hit.t);
          if (seaSteamSpawned < 8 && hit.t > 0.35) {
            addBurnOrSteamPool(
              hit.x, 0.05, hit.z,
              (1.2 + rng() * 1.1) * scaleFactor,
              2.6 + rng() * 1.8,
              (6.5 + rng() * 5.5) * scaleFactor,
              delay + hit.t,
              0.0,
              rng() * 100.0
            );
            seaSteamSpawned++;
          }
        } else {
          // Analytical 1-bounce off Land terrain/crater or 3D OBB (wall/containers/bunker)
          tB = hit.t;
          bx = hit.x; by = hit.y; bz = hit.z;
          evalWpVelJS(v0, hit.t, drag, gravEff, wx, wz, windScale, velTmp);
          const vn = velTmp.x * hit.nx + velTmp.y * hit.ny + velTmp.z * hit.nz;
          const rest = 0.28 + rng() * 0.16;
          const tang = 0.48 + rng() * 0.16;
          bvx = (velTmp.x - vn * hit.nx) * tang - vn * rest * hit.nx;
          bvy = Math.max(1.4, (velTmp.y - vn * hit.ny) * tang - vn * rest * hit.ny);
          bvz = (velTmp.z - vn * hit.nz) * tang - vn * rest * hit.nz;

          // Seed persistent 8..14 s thermite burn pools at the earliest-landing Land streamer impact sites!
          if (isLand && hit.kind === 'terrain' && landPoolsSpawned < 4 && hit.t > 0.25 && hit.t < 2.2) {
            addBurnOrSteamPool(
              hit.x, hit.y - 0.08, hit.z,
              (1.5 + rng() * 1.8) * scaleFactor,
              9.5 + rng() * 4.5, // 9.5..14 s persistent burn pool!
              (5.2 + rng() * 5.8) * scaleFactor,
              delay + hit.t,
              1.0,
              rng() * 100.0
            );
            landPoolsSpawned++;
          }
        }
      }

      slot.aOrigin[i3] = ox; slot.aOrigin[i3 + 1] = oy; slot.aOrigin[i3 + 2] = oz;
      slot.aVel[i3] = v0.x; slot.aVel[i3 + 1] = v0.y; slot.aVel[i3 + 2] = v0.z;
      slot.aBouncePos[i3] = bx; slot.aBouncePos[i3 + 1] = by; slot.aBouncePos[i3 + 2] = bz;
      slot.aBounceVel[i3] = bvx; slot.aBounceVel[i3 + 1] = bvy; slot.aBounceVel[i3 + 2] = bvz;
      slot.aTiming[i4] = delay; slot.aTiming[i4 + 1] = tB; slot.aTiming[i4 + 2] = life; slot.aTiming[i4 + 3] = trailSpan;
      slot.aPhysics[i4] = drag; slot.aPhysics[i4 + 1] = gravEff; slot.aPhysics[i4 + 2] = windScale; slot.aPhysics[i4 + 3] = curlAmp;
      slot.aStyle[i4] = (0.78 + rng() * 0.56) * scaleFactor;
      slot.aStyle[i4 + 1] = 0.85 + rng() * 0.50;
      slot.aStyle[i4 + 2] = rng() * 100.0 + i * 0.37;
      slot.aStyle[i4 + 3] = surface;

      const endT = delay + life + trailSpan * 0.85;
      if (endT > maxSlotLife) maxSlotLife = endT;
    }

    // Guarantee 5..6 persistent thermite burn pools on Land (central crater + near-field spatter pools active by t=1.2s!)
    if (isLand) {
      const centralH = evaluateTerrainBaseHeight(px, pz);
      addBurnOrSteamPool(
        px + (rng() - 0.5) * 2.4,
        centralH + 0.06,
        pz + (rng() - 0.5) * 2.4,
        (2.4 + rng() * 1.4) * scaleFactor,
        10.5 + rng() * 3.5,
        (7.5 + rng() * 4.5) * scaleFactor,
        0.18,
        1.0,
        rng() * 100.0
      );
      while (landPoolsSpawned < 4) {
        const a = (landPoolsSpawned * 1.57 + rng() * 0.75);
        const r = (5.0 + rng() * safeR * 0.90);
        const bx = px + Math.cos(a) * r;
        const bz = pz + Math.sin(a) * r;
        addBurnOrSteamPool(
          bx, evaluateTerrainBaseHeight(bx, bz) + 0.06, bz,
          (1.5 + rng() * 1.5) * scaleFactor,
          9.5 + rng() * 4.5,
          (5.0 + rng() * 5.0) * scaleFactor,
          0.32 + landPoolsSpawned * 0.18 + rng() * 0.25,
          1.0,
          rng() * 100.0
        );
        landPoolsSpawned++;
      }
    }

    slot.geo.attributes.aOrigin.needsUpdate = true;
    slot.geo.attributes.aVel.needsUpdate = true;
    slot.geo.attributes.aBouncePos.needsUpdate = true;
    slot.geo.attributes.aBounceVel.needsUpdate = true;
    slot.geo.attributes.aTiming.needsUpdate = true;
    slot.geo.attributes.aPhysics.needsUpdate = true;
    slot.geo.attributes.aStyle.needsUpdate = true;
    slot.geo.instanceCount = count;

    slot.active = true;
    slot.age = 0.0;
    slot.maxLife = maxSlotLife;
    slot.count = count;
    slot.surface = surface;
    slot.mat.uniforms.uAge.value = 0.0;
    slot.mat.uniforms.uSpawnWindXZ.value.set(wx, wz);
    slot.mat.uniforms.uWindXZ.value.set(wx, wz);
    slot.mesh.visible = true;

    syncBurnPoolBuffers();
    return { count, burnPoolCount: burnPools.length, maxLife: maxSlotLife };
  }

  function update(dt, time, windXZ, sunDir, sunColor = null, ambientSky = null) {
    const wx = Array.isArray(windXZ) ? (windXZ[0] ?? 0) : (windXZ?.x ?? 0);
    const wz = Array.isArray(windXZ) ? (windXZ[1] ?? 0) : (windXZ?.z ?? windXZ?.y ?? 0);
    lastWindX = Number.isFinite(wx) ? wx : 0;
    lastWindZ = Number.isFinite(wz) ? wz : 0;

    const sx = sunDir?.x ?? sunDir?.[0] ?? 0.68;
    const sy = sunDir?.y ?? sunDir?.[1] ?? 0.38;
    const sz = sunDir?.z ?? sunDir?.[2] ?? -0.62;
    const sLen = Math.hypot(sx, sy, sz) || 1;

    const safeDt = (Number.isFinite(dt) && dt > 0) ? dt : 0;
    const safeTime = Number.isFinite(time) ? time : 0;

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot.active) continue;
      slot.age += safeDt;
      if (slot.age >= slot.maxLife) {
        slot.active = false;
        slot.mesh.visible = false;
        slot.geo.instanceCount = 0;
        continue;
      }
      const u = slot.mat.uniforms;
      u.uAge.value = slot.age;
      u.uTime.value = safeTime;
      u.uWindXZ.value.set(lastWindX, lastWindZ);
      u.uSunDir.value.set(sx / sLen, sy / sLen, sz / sLen);
      if (sunColor) u.uSunColor.value.set(sunColor.r ?? sunColor.x ?? sunColor[0], sunColor.g ?? sunColor.y ?? sunColor[1], sunColor.b ?? sunColor.z ?? sunColor[2]);
      if (ambientSky) u.uAmbientSky.value.set(ambientSky.r ?? ambientSky.x ?? ambientSky[0], ambientSky.g ?? ambientSky.y ?? ambientSky[1], ambientSky.b ?? ambientSky.z ?? ambientSky[2]);
    }

    for (let i = burnPools.length - 1; i >= 0; i--) {
      burnPools[i].age += safeDt;
      if (burnPools[i].age >= burnPools[i].lifeSec) {
        burnPools.splice(i, 1);
      }
    }
    poolMat.uniforms.uTime.value = safeTime;
    poolMat.uniforms.uWindXZ.value.set(lastWindX, lastWindZ);
    poolMat.uniforms.uSunDir.value.set(sx / sLen, sy / sLen, sz / sLen);
    if (sunColor) poolMat.uniforms.uSunColor.value.set(sunColor.r ?? sunColor.x ?? sunColor[0], sunColor.g ?? sunColor.y ?? sunColor[1], sunColor.b ?? sunColor.z ?? sunColor[2]);
    if (ambientSky) poolMat.uniforms.uAmbientSky.value.set(ambientSky.r ?? ambientSky.x ?? ambientSky[0], ambientSky.g ?? ambientSky.y ?? ambientSky[1], ambientSky.b ?? ambientSky.z ?? ambientSky[2]);
    syncBurnPoolBuffers();
  }

  function renderPass3c(renderer, camera, sceneDepthTex, viewport) {
    if (!renderer || !camera) return;
    let anyVisible = poolMesh.visible;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].active) { anyVisible = true; break; }
    }
    if (!anyVisible) return;

    camera.getWorldPosition(tmpCamPos);
    const vw = viewport?.x ?? viewport?.[0] ?? 1280;
    const vh = viewport?.y ?? viewport?.[1] ?? 720;
    const hasDepth = !!sceneDepthTex;
    const boundTex = sceneDepthTex || getFallbackDepthTexture();
    const nearP = camera.near || 0.5;
    const farP = camera.far || 12000.0;

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot.active) continue;
      const u = slot.mat.uniforms;
      u.uCamPos.value.copy(tmpCamPos);
      u.uSceneDepthTex.value = boundTex;
      u.uUseSceneDepth.value = hasDepth ? 1.0 : 0.0;
      u.uViewport.value.set(vw, vh);
      u.uCamNear.value = nearP;
      u.uCamFar.value = farP;
    }

    if (poolMesh.visible) {
      const pu = poolMat.uniforms;
      pu.uCamPos.value.copy(tmpCamPos);
      pu.uSceneDepthTex.value = boundTex;
      pu.uUseSceneDepth.value = hasDepth ? 1.0 : 0.0;
      pu.uViewport.value.set(vw, vh);
      pu.uCamNear.value = nearP;
      pu.uCamFar.value = farP;
    }

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.render(passScene, camera);
    } finally {
      renderer.autoClear = prevAutoClear;
    }
  }

  /**
   * Packs up to 6 active Land burn pools into `outVec4Array` (`x, z, radiusM, intensity01`)
   * for seamless ground-glow & lighting coupling in `TERRAIN_PRO_FS` (`uBurnPools[6]`).
   */
  function getBurnPools(outVec4Array) {
    let count = 0;
    const cap = Array.isArray(outVec4Array) ? Math.min(6, outVec4Array.length) : 6;
    for (let i = 0; i < burnPools.length && count < cap; i++) {
      const bp = burnPools[i];
      if (bp.mode < 0.5 || bp.age <= 0 || bp.age >= bp.lifeSec) continue;
      const u = bp.age / bp.lifeSec;
      const fade = Math.min(1.0, bp.age / 0.35) * Math.pow(Math.max(1.0 - u, 0.0), 1.15);
      if (outVec4Array && outVec4Array[count]) {
        outVec4Array[count].set(bp.x, bp.z, bp.radiusM, fade);
      }
      count++;
    }
    if (Array.isArray(outVec4Array)) {
      for (let i = count; i < outVec4Array.length; i++) {
        outVec4Array[i].set(0, 0, 0, 0);
      }
    }
    return count;
  }

  function clear() {
    for (let i = 0; i < slots.length; i++) {
      slots[i].active = false;
      slots[i].age = 0;
      slots[i].count = 0;
      slots[i].mesh.visible = false;
      slots[i].geo.instanceCount = 0;
    }
    burnPools.length = 0;
    syncBurnPoolBuffers();
  }

  function warmUp(renderer, camera) {
    if (warmedUp || !renderer || !camera || typeof renderer.compile !== 'function') return;
    const prevVis = slots.map((s) => s.mesh.visible);
    const prevPoolVis = poolMesh.visible;
    slots[0].mesh.visible = true;
    slots[0].geo.instanceCount = 1;
    poolMesh.visible = true;
    try {
      renderer.compile(passScene, camera);
      warmedUp = true;
    } finally {
      for (let i = 0; i < slots.length; i++) {
        slots[i].mesh.visible = prevVis[i];
        if (!slots[i].active) slots[i].geo.instanceCount = 0;
      }
      poolMesh.visible = prevPoolVis;
    }
  }

  function dispose() {
    clear();
    for (let i = 0; i < slots.length; i++) {
      passScene.remove(slots[i].mesh);
      slots[i].geo.dispose();
      slots[i].mat.dispose();
    }
    passScene.remove(poolMesh);
    poolQuadGeo.dispose();
    poolMat.dispose();
  }

  return {
    spawn,
    update,
    renderPass3c,
    getBurnPools,
    activeCount: () => slots.reduce((n, s) => n + (s.active ? 1 : 0), 0) + (burnPools.length > 0 ? 1 : 0),
    streamerCount: () => slots.reduce((n, s) => n + (s.active ? s.count : 0), 0),
    clear,
    warmUp,
    dispose,
  };
}

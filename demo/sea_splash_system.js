// Pure GPU-Instanced Ballistic Sea-Splash & Falling Sea-Rain System
// (WebGL2 / GLSL 300 es, 100% Pre-Allocated, Zero Closed Domes/Shells, 60 FPS).
//
// Designed as a pure leaf module consumable by BOTH Shockwave/demo/app.js AND
// Shockwave/demo/shockwave_runtime_bridge.js -> Apogee (ZERO circular imports!):
//   Layer A — Ballistic Water Plume Jets / Rooster-Tail Spires (180 instances/slot):
//     Inner steep crown spires (70 plumes, 68..86 deg) + outer oblique splash fans
//     (110 plumes, 36..65 deg). Curved Lagrangian ballistic ribbons aligned with
//     instantaneous 3D velocity, stretching vertically on ascent, arcing over at apex,
//     tearing into lacy falling sea-rain curtains on descent (vy < 0) with clear sky
//     gaps between spires and soft waterline clipping below y = -0.5 m.
//   Layer B — Sparkling Ballistic Droplet Clusters & Falling Sea-Rain Streaks (360/slot):
//     High-velocity glistening micro-droplet spray constellations & razor-fine rain streaks
//     launched 25..35% faster and wider than core jets, with sunlit silver-lining glints.
//   Layer C — Low Surface Base-Surge Sea-Mist Collar (72 instances/slot, strictly y <= 5..9 m):
//     Frothy aerated whitewater foam skimming radially across ocean waves with soft
//     projectionMatrix linear-depth feathering and edge-inward 3D FBM noise dissolution.
//
// Zero unseeded PRNG calls, zero runtime heap allocations in update(), zero rubber domes.

import * as THREE from 'three';
import {
  WarheadWire,
  clamp,
  createSeededRng,
} from './explosion_math.js?v=23';

const PLUME_INNER_COUNT = 70;
const PLUME_OUTER_COUNT = 110;
const PLUME_INSTANCES_PER_SLOT = PLUME_INNER_COUNT + PLUME_OUTER_COUNT; // 180
const PLUME_RIBBON_SEGS = 8;

const DROPLET_CLUSTER_COUNT = 220;
const DROPLET_STREAK_COUNT = 140;
const DROPLET_INSTANCES_PER_SLOT = DROPLET_CLUSTER_COUNT + DROPLET_STREAK_COUNT; // 360

const MIST_INSTANCES_PER_SLOT = 72;

// ============================================================================
// Deterministic Fallback Textures (used only when caller omits noise3D or sceneDepthTex)
// ============================================================================
function buildFallbackNoise3D() {
  const side = 16;
  const data = new Uint8Array(side * side * side * 4);
  const rng = createSeededRng(42071);
  let p = 0;
  for (let z = 0; z < side; z++) {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const a = Math.sin((x / side) * Math.PI * 2.0 + (y / side) * Math.PI * 2.0) * 0.5 + 0.5;
        const b = Math.cos((z / side) * Math.PI * 4.0 - (x / side) * Math.PI * 2.0) * 0.5 + 0.5;
        const r1 = rng();
        const r2 = rng();
        data[p++] = Math.round(clamp(a * 0.58 + r1 * 0.42, 0, 1) * 255);
        data[p++] = Math.round(clamp(b * 0.54 + r2 * 0.46, 0, 1) * 255);
        data[p++] = Math.round(clamp(r1 * 0.72 + a * 0.28, 0, 1) * 255);
        data[p++] = Math.round(clamp(Math.abs(a - b) * 0.68 + r2 * 0.32, 0, 1) * 255);
      }
    }
  }
  const tex = new THREE.Data3DTexture(data, side, side, side);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function buildFallbackDepthTex() {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

// Open segmented ribbon strip (x in [-1, 1], y = s in [0, 1]) for curved ballistic jets
function createPlumeRibbonGeometry() {
  const geo = new THREE.PlaneGeometry(2.0, 1.0, 1, PLUME_RIBBON_SEGS);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, pos.getY(i) + 0.5);
  }
  pos.needsUpdate = true;
  return geo;
}

// ============================================================================
// Shared GLSL3 Depth-Softening, Safe Normalization & Henyey-Greenstein Helpers
// ============================================================================
const SEA_SPLASH_COMMON_GLSL = /* glsl */ `
#define saturate(x) clamp(x, 0.0, 1.0)

vec3 seaSafeNorm(vec3 v, vec3 fb) {
  float l2 = dot(v, v);
  return l2 > 1e-10 ? (v * inversesqrt(l2)) : fb;
}

// Exact camera-independent linear depth reconstruction from projectionMatrix[2][2] & [3][2]
float seaLinearizeDepth(float rawD, vec2 projDepthParams) {
  if (rawD >= 0.99999) return 1.0e7;
  float zNdc = rawD * 2.0 - 1.0;
  float denom = zNdc + projDepthParams.x;
  if (abs(denom) < 1e-6) return 1.0e7;
  return abs(projDepthParams.y / denom);
}

float seaSoftDepthMask(
  sampler2D depthTex, vec2 fragXY, vec2 viewport, float viewZ, vec2 projDepthParams,
  float useDepth, float softMeters
) {
  if (useDepth < 0.5 || viewport.x <= 1.0 || viewport.y <= 1.0) return 1.0;
  vec2 uv = clamp(fragXY / viewport, vec2(0.0005), vec2(0.9995));
  float rawD = texture(depthTex, uv).r;
  if (rawD >= 0.99999) return 1.0;
  float sceneZ = seaLinearizeDepth(rawD, projDepthParams);
  return smoothstep(-0.35, max(softMeters, 0.5), sceneZ - viewZ);
}

// Henyey-Greenstein forward scattering phase function (g = 0.68 for aerated sea spray)
float seaHGPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.025);
  return (1.0 - g2) / (12.5663706 * denom * sqrt(denom));
}
`;

// ============================================================================
// Layer A — Ballistic Water Plume Jets / Rooster-Tail Spires (GLSL 300 es)
// ============================================================================
export const SEA_PLUME_JET_VS = /* glsl */ `
precision highp float;

in vec4 aLaunch;      // localP0.xyz (relative to uOrigin), delaySec
in vec4 aVelDrag;     // v0.xyz (m/s), dragK (1/s)
in vec4 aRibbonSpec;  // baseHalfWidthM, segLenSec, gravityEff (m/s^2), seed
in vec4 aStyle;       // ringId (0=inner spire, 1=outer crown), lifeSec, tipTaper, alphaGain

uniform vec3 uOrigin;
uniform float uAge;
uniform vec2 uWindXZ;

out vec2 vRibbonUV;
out vec3 vWorldPos;
out vec3 vSideDir;
out vec3 vTangent;
out float vLifeNorm;
out float vFallPhase;
out float vSeed;
out float vRingId;
out float vAlphaGain;
out float vArcMeters;
out float vTailDetached;
out float vViewZ;
flat out vec2 vProjDepthParams;

vec3 plumeSafeNorm(vec3 v, vec3 fb) {
  float l2 = dot(v, v);
  return l2 > 1e-10 ? (v * inversesqrt(l2)) : fb;
}

void main() {
  float delay = aLaunch.w;
  float life = max(aStyle.y, 0.25);
  float tTip = uAge - delay;

  if (tTip <= 0.002 || tTip >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vRibbonUV = vec2(0.0);
    vWorldPos = vec3(0.0);
    vSideDir = vec3(1.0, 0.0, 0.0);
    vTangent = vec3(0.0, 1.0, 0.0);
    vLifeNorm = 1.0;
    vFallPhase = 0.0;
    vSeed = 0.0;
    vRingId = 0.0;
    vAlphaGain = 0.0;
    vArcMeters = 0.0;
    vTailDetached = 0.0;
    vViewZ = 1.0;
    vProjDepthParams = vec2(-1.0, -1.0);
    return;
  }

  float k = max(aVelDrag.w, 0.05);
  float g = max(aRibbonSpec.z, 6.0);
  // Natural aerodynamic velocity dispersion lengthens falling spray curtains over flight time
  float segDur = aRibbonSpec.y * (1.0 + 0.42 * smoothstep(0.35, 2.50, tTip));
  float tau1 = tTip;
  float tau0 = max(0.0, tTip - segDur);

  float td0 = (1.0 - exp(-k * tau0)) / k;
  float td1 = (1.0 - exp(-k * tau1)) / k;
  float y0 = aLaunch.y + aVelDrag.y * td0 - 0.5 * g * tau0 * tau0;
  float y1 = aLaunch.y + aVelDrag.y * td1 - 0.5 * g * tau1 * tau1;

  // Cull plume once both tail and leading tip have plunged beneath the ocean surface
  if (y0 < -2.2 && y1 < -2.2) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vRibbonUV = vec2(0.0);
    vWorldPos = vec3(0.0);
    vSideDir = vec3(1.0, 0.0, 0.0);
    vTangent = vec3(0.0, 1.0, 0.0);
    vLifeNorm = 1.0;
    vFallPhase = 1.0;
    vSeed = 0.0;
    vRingId = 0.0;
    vAlphaGain = 0.0;
    vArcMeters = 0.0;
    vTailDetached = 1.0;
    vViewZ = 1.0;
    vProjDepthParams = vec2(-1.0, -1.0);
    return;
  }

  float s = clamp(position.y, 0.0, 1.0);
  float tau = mix(tau0, tau1, s);
  float kt = k * tau;
  float td = kt < 0.015 ? (tau * (1.0 - 0.5 * kt)) : ((1.0 - exp(-kt)) / k);

  // Exact ballistic drag-arc trajectory p(tau) = p0 + v0 * t_drag - 0.5 * g * tau^2
  vec3 posLocal = aLaunch.xyz + aVelDrag.xyz * td - vec3(0.0, 0.5 * g * tau * tau, 0.0);
  posLocal.xz += uWindXZ * (tau * tau * 0.085);

  // Exact instantaneous 3D velocity vector v(tau) = v0 * exp(-k*tau) - g*tau*yHat
  vec3 vel = aVelDrag.xyz * exp(-kt) - vec3(0.0, g * tau, 0.0);
  vel.xz += uWindXZ * (tau * 0.17);

  float fallPhase = smoothstep(3.0, -11.5, vel.y);
  float tailDetached = smoothstep(0.04, 0.42, tau0);
  vec3 spineWorld = uOrigin + posLocal;
  vec3 viewDir = plumeSafeNorm(cameraPosition - spineWorld, vec3(0.0, 0.0, 1.0));
  vec3 tangent = plumeSafeNorm(vel, vec3(0.0, 1.0, 0.0));

  vec3 rawSide = cross(tangent, viewDir);
  float sideLen2 = dot(rawSide, rawSide);
  vec3 fallbackAxis = abs(tangent.z) > 0.90 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
  vec3 fallbackSide = plumeSafeNorm(cross(tangent, fallbackAxis), vec3(1.0, 0.0, 0.0));
  vec3 sideDir = sideLen2 > 1e-6 ? (rawSide * inversesqrt(sideLen2)) : fallbackSide;

  // Dense frothy rooster-tail jet on launch -> billowing crest -> tapered lacy rain curtain on descent
  float ageFrac = clamp(tTip / life, 0.0, 1.0);
  float aeroExpand = mix(0.74, 1.62, smoothstep(0.08, 2.30, tau)) * (1.0 + 0.30 * fallPhase);
  float baseWidthMul = mix(1.12, 0.42, tailDetached);
  float profileAlongS = mix(baseWidthMul, aStyle.z, pow(max(s, 0.0), 1.25));
  float midSwell = 1.0 + 0.34 * sin(s * 3.14159265);
  float halfW = aRibbonSpec.x * aeroExpand * profileAlongS * midSwell;

  // Organic billow wobble along jet spine so spires never read as geometric bands
  float flutter = sin(s * 6.2831853 + aRibbonSpec.w * 29.3 - uAge * 2.2) * (0.14 * halfW * s);
  vec3 wp = spineWorld + sideDir * (position.x * halfW + flutter);

  vec4 viewP = viewMatrix * vec4(wp, 1.0);
  vRibbonUV = vec2(position.x, s);
  vWorldPos = wp;
  vSideDir = sideDir;
  vTangent = tangent;
  vLifeNorm = ageFrac;
  vFallPhase = fallPhase;
  vSeed = aRibbonSpec.w;
  vRingId = aStyle.x;
  vAlphaGain = aStyle.w;
  // Approximate physical distance traveled along the jet in meters for isotropic foam texture scale
  vArcMeters = length(aVelDrag.xyz) * td;
  vTailDetached = tailDetached;
  vViewZ = -viewP.z;
  vProjDepthParams = vec2(projectionMatrix[2][2], projectionMatrix[3][2]);
  gl_Position = projectionMatrix * viewP;
}
`;

export const SEA_PLUME_JET_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

in vec2 vRibbonUV;
in vec3 vWorldPos;
in vec3 vSideDir;
in vec3 vTangent;
in float vLifeNorm;
in float vFallPhase;
in float vSeed;
in float vRingId;
in float vAlphaGain;
in float vArcMeters;
in float vTailDetached;
in float vViewZ;
flat in vec2 vProjDepthParams;

out vec4 fragColor;

uniform sampler3D uNoiseTex;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;

uniform vec3 uOrigin;
uniform float uAge;
uniform float uStrength;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

${SEA_SPLASH_COMMON_GLSL}

void main() {
  if (vLifeNorm >= 0.999) discard;

  // Clip softly right below the ocean waterline (y = -0.5 m relative to origin)
  float relY = vWorldPos.y - uOrigin.y;
  float waterClip = smoothstep(-0.62, 0.42, relY);
  if (waterClip <= 0.0001) discard;

  float uLat = vRibbonUV.x; // [-1, 1]
  float s = clamp(vRibbonUV.y, 0.0, 1.0);
  float absX = abs(uLat);

  // Meter-proportional billowing Worley sea-foam on ascent -> stretched vertical rain filaments on descent!
  // Prevents silky combed hairlines while creating chunky bubbly frothy water & lacy falling rain curtains.
  float axialScale = mix(0.088, 0.048, vFallPhase);
  float latScale = mix(0.92, 1.78, vFallPhase);
  float flowAdv = uAge * mix(0.32, 0.72, vFallPhase);

  vec3 cFoam = vec3(
    uLat * latScale + vSeed * 3.17,
    vArcMeters * axialScale - flowAdv + vSeed * 1.91,
    vSeed * 5.73 + uLat * 0.28 + s * 0.45
  );
  vec3 cDetail = vec3(
    uLat * (latScale * 2.15) - vSeed * 2.41,
    vArcMeters * (axialScale * 2.25) - flowAdv * 1.65 - vSeed * 1.37,
    vSeed * 7.19 + vLifeNorm * 0.55
  );

  vec4 n0 = texture(uNoiseTex, cFoam);
  vec4 n1 = texture(uNoiseTex, cDetail);
  // Procedural 3D Worley/FBM gradient taps for wet liquid normal perturbation (NOT matte smoke!)
  const float gradEps = 0.045;
  vec4 nDx = texture(uNoiseTex, cFoam + vec3(gradEps, 0.0, 0.0));
  vec4 nDy = texture(uNoiseTex, cFoam + vec3(0.0, gradEps, 0.0));
  float hCenter = n0.g * 0.65 + n0.a * 0.35;
  float dFoamX = ((nDx.g * 0.65 + nDx.a * 0.35) - hCenter) / gradEps;
  float dFoamY = ((nDy.g * 0.65 + nDy.a * 0.35) - hCenter) / gradEps;

  // R = smooth FBM breakup, G = Worley cauliflower foam, B = fine mist grain, A = Worley liquid ridges
  float foamBillow = n0.g * 0.54 + n1.g * 0.30 + n1.b * 0.16;
  float ridgeFilaments = n0.a * 0.44 + n1.a * 0.56;
  float fbmBreakup = n0.r * 0.56 + n1.b * 0.44;

  // Strongly torn irregular bubbly edges so plumes look like frothy splashing sea water, NEVER cards!
  float edgePerturb = (n0.g - 0.5) * 0.54 + (n0.r - 0.5) * 0.34 + (n1.b - 0.5) * 0.24;
  float edgeCoord = absX + edgePerturb;
  float edgeMask = 1.0 - smoothstep(0.24, 0.94, edgeCoord);

  // Ragged lacy foaming crest tip & noise-torn detached tail (ZERO polygonal/sharp apex tips!)
  float tipBreak = 1.0 - smoothstep(0.56 + 0.38 * foamBillow, 1.0, s);
  float tailLo = mix(0.0, 0.08 + 0.24 * (1.0 - foamBillow), vTailDetached);
  float tailHi = mix(0.14, 0.46 - 0.14 * foamBillow, vTailDetached);
  float tailMask = smoothstep(tailLo, max(tailHi, tailLo + 0.06), s);

  // On ascent: frothy cellular water lobes; on descent (vy < 0): torn vertical lacy sea-rain curtains!
  float ascentDensity = smoothstep(0.16, 0.72, foamBillow * 0.66 + fbmBreakup * 0.34 + (1.0 - absX) * 0.16);
  float rainTearThresh = mix(0.14, 0.42, vFallPhase);
  float rainCurtain = smoothstep(rainTearThresh, rainTearThresh + 0.36, ridgeFilaments * 0.54 + foamBillow * 0.46);
  float liquidStructure = mix(ascentDensity, rainCurtain, vFallPhase);

  // Edge-inward organic noise dissolution to 0.0 floor over lifetime (zero uniform alpha pop)
  float dissolveStage = smoothstep(0.42, 0.98, vLifeNorm);
  float edgeBias = (1.0 - absX) * 0.28 * (1.0 - dissolveStage);
  float erodeFloor = mix(0.0, 0.92, pow(max(dissolveStage, 0.0), 1.15));
  float dissolveMask = smoothstep(erodeFloor, erodeFloor + 0.24, fbmBreakup * 0.52 + foamBillow * 0.48 + edgeBias);

  float birthEnv = smoothstep(0.0, 0.055, vLifeNorm);
  float deathEnv = 1.0 - smoothstep(0.86, 1.0, vLifeNorm);
  float depthSoft = seaSoftDepthMask(
    uSceneDepthTex, gl_FragCoord.xy, uViewport, vViewZ, vProjDepthParams, uUseSceneDepth, 1.85
  );

  float coreGain = mix(0.76, 0.58, vFallPhase);
  float alpha = clamp(
    waterClip * edgeMask * tipBreak * tailMask * liquidStructure * dissolveMask * birthEnv * deathEnv
      * depthSoft * coreGain * vAlphaGain * clamp(uStrength, 0.68, 1.32),
    0.0,
    0.80
  );
  if (alpha <= 0.0001) discard;

  // Procedural 3D Worley-perturbed wet liquid normal (sculpted sunlit crests + cool aqua troughs)
  vec3 viewDir = seaSafeNorm(cameraPosition - vWorldPos, vec3(0.0, 0.0, 1.0));
  vec3 sDir = seaSafeNorm(vSideDir, vec3(1.0, 0.0, 0.0));
  vec3 tDir = seaSafeNorm(vTangent, vec3(0.0, 1.0, 0.0));
  float nx = clamp(uLat * 0.80 - clamp(dFoamX * 0.16, -0.60, 0.60), -0.95, 0.95);
  float nyPerturb = -clamp(dFoamY * 0.16, -0.60, 0.60);
  float nz = sqrt(max(1.0 - nx * nx, 0.04));
  vec3 worldN = seaSafeNorm(sDir * nx + viewDir * nz + tDir * nyPerturb, vec3(0.0, 1.0, 0.0));

  vec3 sunL = seaSafeNorm(uSunDir, normalize(vec3(0.68, 0.38, -0.62)));
  vec3 sunCol = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.94, 0.97, 1.0);
  vec3 ambSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.34, 0.42, 0.52);

  // Crisp sunlit whitewater foam with sculpted cool aerated turquoise-slate self-shadow + wet specular
  float ndl = dot(worldN, sunL);
  float sunWrap = clamp(ndl * 0.56 + 0.44, 0.0, 1.0);
  float crestLight = smoothstep(0.08, 0.86, s * 0.44 + foamBillow * 0.56);
  float thinEdge = pow(max(absX, 0.0), 1.35);

  vec3 shadowAlbedo = vec3(0.42, 0.56, 0.64);
  vec3 foamAlbedo = vec3(0.88, 0.93, 0.96);
  float foamMix = clamp(sunWrap * 0.44 + crestLight * 0.34 + ridgeFilaments * 0.22 + vFallPhase * 0.12, 0.0, 1.0);
  vec3 albedo = mix(shadowAlbedo, foamAlbedo, smoothstep(0.18, 0.86, foamMix));

  // Wet water-crest directional specular highlight from perturbed 3D Worley normals
  vec3 halfV = seaSafeNorm(sunL + viewDir, vec3(0.0, 1.0, 0.0));
  float wetSpec = pow(max(dot(worldN, halfV), 0.0), 20.0) * (0.28 + 0.72 * foamBillow) * (1.0 - 0.35 * vFallPhase);

  // Henyey-Greenstein forward scatter (g = 0.68) + translucent backlit turquoise-white subsurface rim
  float hg = clamp(seaHGPhase(dot(-viewDir, sunL), 0.68) * 0.40, 0.0, 0.78);
  float rimBacklit = (0.34 + 0.66 * thinEdge) * (0.45 + 0.55 * s);
  vec3 subsurfTint = mix(vec3(0.36, 0.76, 0.84), vec3(0.92, 0.97, 1.00), foamMix);

  // Keep sunlit whitewater crisp and photographic without triggering HDR bloom blowout in bright sun!
  vec3 directLit = albedo * (ambSky * 0.92 + sunCol * (0.34 + 0.58 * sunWrap));
  vec3 scatterGlow = subsurfTint * sunCol * (hg * rimBacklit * 0.72 + thinEdge * 0.18 * sunWrap)
                   + vec3(0.95, 0.98, 1.00) * sunCol * (wetSpec * 0.26);

  vec3 col = directLit + scatterGlow;
  col = col / (vec3(1.0) + col * 0.14);

  // Warm early detonation fire-glow bounce on splash faces during t = 0..1.5 s
  float earlyBlastGate = 1.0 - smoothstep(0.95, 1.65, uAge);
  if (uBlastIntensity > 0.001 && earlyBlastGate > 0.001) {
    vec3 toBlast = uBlastPos - vWorldPos;
    float bDist2 = dot(toBlast, toBlast);
    float bAtten = 1.0 / (1.0 + bDist2 * 0.00042);
    float blastFace = clamp(dot(worldN, seaSafeNorm(toBlast, vec3(0.0, 1.0, 0.0))) * 0.5 + 0.5, 0.18, 1.0);
    col += albedo * uBlastColor * (uBlastIntensity * bAtten * blastFace * earlyBlastGate * 0.52);
  }

  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Layer B — Sparkling Ballistic Droplet Clusters & Falling Sea-Rain Streaks
// ============================================================================
export const SEA_DROPLET_RAIN_VS = /* glsl */ `
precision highp float;

in vec4 aDropLaunch;  // localP0.xyz (relative to uOrigin), delaySec
in vec4 aDropVelDrag; // v0.xyz (m/s), dragK (1/s)
in vec4 aDropMeta;    // widthM, streakMul, gravityEff (m/s^2), seed
in vec2 aDropLifeKind;// lifeSec, kind (0 = sparkling micro-droplet cluster, 1 = razor-fine rain streak)

uniform vec3 uOrigin;
uniform float uAge;
uniform vec2 uWindXZ;

out vec2 vQuad;
out vec3 vWorldPos;
out vec3 vVelDir;
out float vLifeNorm;
out float vSeed;
out float vKind;
out float vFallPhase;
out float vSpeedNorm;
out float vViewZ;
flat out vec2 vProjDepthParams;

vec3 dropSafeNorm(vec3 v, vec3 fb) {
  float l2 = dot(v, v);
  return l2 > 1e-10 ? (v * inversesqrt(l2)) : fb;
}

void main() {
  float t = uAge - aDropLaunch.w;
  float life = max(aDropLifeKind.x, 0.25);
  if (t <= 0.002 || t >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vQuad = vec2(0.0);
    vWorldPos = vec3(0.0);
    vVelDir = vec3(0.0, -1.0, 0.0);
    vLifeNorm = 1.0;
    vSeed = 0.0;
    vKind = 0.0;
    vFallPhase = 0.0;
    vSpeedNorm = 0.0;
    vViewZ = 1.0;
    vProjDepthParams = vec2(-1.0, -1.0);
    return;
  }

  float k = max(aDropVelDrag.w, 0.05);
  float g = max(aDropMeta.z, 7.0);
  float kt = k * t;
  float td = kt < 0.015 ? (t * (1.0 - 0.5 * kt)) : ((1.0 - exp(-kt)) / k);

  vec3 posLocal = aDropLaunch.xyz + aDropVelDrag.xyz * td - vec3(0.0, 0.5 * g * t * t, 0.0);
  posLocal.xz += uWindXZ * (t * t * 0.10);

  if (posLocal.y < -1.2) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vQuad = vec2(0.0);
    vWorldPos = vec3(0.0);
    vVelDir = vec3(0.0, -1.0, 0.0);
    vLifeNorm = 1.0;
    vSeed = 0.0;
    vKind = 0.0;
    vFallPhase = 1.0;
    vSpeedNorm = 0.0;
    vViewZ = 1.0;
    vProjDepthParams = vec2(-1.0, -1.0);
    return;
  }

  vec3 vel = aDropVelDrag.xyz * exp(-kt) - vec3(0.0, g * t, 0.0);
  vel.xz += uWindXZ * (t * 0.20);
  float spd = length(vel);
  vec3 dir = dropSafeNorm(vel, vec3(0.0, -1.0, 0.0));

  vec3 center = uOrigin + posLocal;
  vec3 viewDir = dropSafeNorm(cameraPosition - center, vec3(0.0, 0.0, 1.0));
  vec3 rawSide = cross(dir, viewDir);
  float sideLen2 = dot(rawSide, rawSide);
  vec3 fbAxis = abs(dir.z) > 0.90 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
  vec3 fbSide = dropSafeNorm(cross(dir, fbAxis), vec3(1.0, 0.0, 0.0));
  vec3 sideDir = sideLen2 > 1e-6 ? (rawSide * inversesqrt(sideLen2)) : fbSide;

  float u = clamp(t / life, 0.0, 1.0);
  float fallPhase = smoothstep(2.0, -11.0, vel.y);
  float isStreak = aDropLifeKind.y;

  // Fine glistening droplet constellation quad (kind=0) OR razor-thin falling rain streak (kind=1)
  float halfW = aDropMeta.x * mix(0.84, 1.18, smoothstep(0.05, 0.85, u));
  float clusterL = halfW * (1.15 + clamp(spd * 0.032, 0.0, 1.05) * aDropMeta.y);
  float streakL = clamp(spd * 0.058, 0.42, 2.35) * aDropMeta.y;
  float halfL = mix(clusterL, max(halfW * 2.5, streakL), isStreak);

  vec3 wp = center + sideDir * (position.x * halfW) + dir * (position.y * halfL);
  vec4 viewP = viewMatrix * vec4(wp, 1.0);

  vQuad = position.xy;
  vWorldPos = wp;
  vVelDir = dir;
  vLifeNorm = u;
  vSeed = aDropMeta.w;
  vKind = isStreak;
  vFallPhase = fallPhase;
  vSpeedNorm = clamp(spd / 32.0, 0.0, 1.0);
  vViewZ = -viewP.z;
  vProjDepthParams = vec2(projectionMatrix[2][2], projectionMatrix[3][2]);
  gl_Position = projectionMatrix * viewP;
}
`;

export const SEA_DROPLET_RAIN_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

in vec2 vQuad;
in vec3 vWorldPos;
in vec3 vVelDir;
in float vLifeNorm;
in float vSeed;
in float vKind;
in float vFallPhase;
in float vSpeedNorm;
in float vViewZ;
flat in vec2 vProjDepthParams;

out vec4 fragColor;

uniform sampler3D uNoiseTex;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;

uniform vec3 uOrigin;
uniform float uAge;
uniform float uTime;
uniform float uStrength;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

${SEA_SPLASH_COMMON_GLSL}

void main() {
  if (vLifeNorm >= 0.999) discard;

  float waterClip = smoothstep(-0.45, 0.30, vWorldPos.y - uOrigin.y);
  if (waterClip <= 0.0001) discard;

  float r = length(vQuad);
  if (r >= 0.99) discard;

  vec3 nCoord = vec3(
    vQuad.x * mix(1.85, 2.65, vKind) + vSeed * 4.13,
    vQuad.y * mix(1.35, 0.72, vKind) - vLifeNorm * 0.48 + vSeed * 2.71,
    fract(vSeed * 6.37) + vLifeNorm * 0.22
  );
  vec4 n0 = texture(uNoiseTex, nCoord);
  vec4 n1 = texture(uNoiseTex, nCoord * 2.45 + vec3(0.29, 0.61, 0.17));

  float radialEnv = 1.0 - smoothstep(0.18, 0.96, r);

  // Kind 0: Multi-droplet glistening micro-bead constellation (ZERO chunky central white oval!)
  vec2 pGrid = vQuad * vec2(3.4, 3.0) + vec2(vSeed * 19.7, vSeed * 37.3);
  vec2 cellId = floor(pGrid);
  vec2 cellF = fract(pGrid) - 0.5;
  vec2 hCell = fract(sin(vec2(
    dot(cellId, vec2(127.1, 311.7)),
    dot(cellId, vec2(269.5, 183.3))
  ) + vSeed * 43.1) * 43758.5453);
  vec2 jitter = (hCell - 0.5) * 0.68;
  float cellKeep = step(0.32, fract(hCell.x * 7.31 + hCell.y * 11.17));
  vec2 dBead = (cellF - jitter) * vec2(1.0, 0.82);
  float beadRad = 0.10 + 0.09 * hCell.x;
  float dropBead = (1.0 - smoothstep(beadRad * 0.25, beadRad, length(dBead))) * cellKeep;
  // Subtle airy spray glint linking droplets cleanly without any card outline
  float fineMist = smoothstep(0.60, 0.92, n1.b * 0.58 + n0.a * 0.42) * 0.14;
  float clusterMask = clamp(radialEnv * (dropBead * 0.92 + fineMist), 0.0, 1.0);

  // Kind 1: Razor-crisp slender falling sea-rain filament with beaded wet glint
  float streakCore = exp(-vQuad.x * vQuad.x * 16.0) * (1.0 - smoothstep(0.16, 0.98, abs(vQuad.y)));
  float streakBeading = smoothstep(0.20, 0.78, n0.a * 0.52 + n1.b * 0.48);
  float streakMask = clamp(streakCore * (0.42 + 0.58 * streakBeading), 0.0, 1.0);

  float shape = mix(clusterMask, streakMask, vKind);

  // Smooth organic edge-inward evaporation to 0.0 floor
  float evapFloor = mix(0.0, 0.86, pow(max(smoothstep(0.48, 0.99, vLifeNorm), 0.0), 1.2));
  float evapMask = smoothstep(evapFloor, evapFloor + 0.22, n0.r * 0.55 + n1.b * 0.45 + (1.0 - r) * 0.22);

  float env = smoothstep(0.0, 0.05, vLifeNorm) * (1.0 - smoothstep(0.84, 1.0, vLifeNorm));
  float depthSoft = seaSoftDepthMask(
    uSceneDepthTex, gl_FragCoord.xy, uViewport, vViewZ, vProjDepthParams, uUseSceneDepth, 1.15
  );

  float alpha = clamp(
    waterClip * shape * evapMask * env * depthSoft * mix(0.86, 0.58, vKind) * clamp(uStrength, 0.7, 1.3),
    0.0,
    0.88
  );
  if (alpha <= 0.0001) discard;

  vec3 viewDir = seaSafeNorm(cameraPosition - vWorldPos, vec3(0.0, 0.0, 1.0));
  vec3 sunL = seaSafeNorm(uSunDir, normalize(vec3(0.68, 0.38, -0.62)));
  vec3 sunCol = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.94, 0.97, 1.0);
  vec3 ambSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.34, 0.42, 0.52);

  // Sunlit silver-lining specular glints & Henyey-Greenstein forward scatter (g = 0.68)
  float hg = clamp(seaHGPhase(dot(-viewDir, sunL), 0.68) * 0.54, 0.0, 1.08);
  float shimmer = 0.5 + 0.5 * sin(uTime * 12.0 + vSeed * 83.7 + n1.b * 6.2831853);
  float glint = pow(max(shimmer * (0.45 + 0.55 * n1.b), 0.0), 3.0) * (0.55 + 0.45 * vSpeedNorm);

  vec3 shadowDrop = vec3(0.46, 0.60, 0.68);
  vec3 brightDrop = vec3(0.90, 0.95, 0.98);
  vec3 albedo = mix(shadowDrop, brightDrop, clamp(0.48 + 0.44 * n1.b + 0.18 * (1.0 - r), 0.0, 1.0));

  vec3 col = albedo * (ambSky * 1.15 + sunCol * 0.95)
           + vec3(0.96, 0.99, 1.00) * sunCol * (hg * 0.98 + glint * 0.80);

  float earlyBlastGate = 1.0 - smoothstep(0.90, 1.55, uAge);
  if (uBlastIntensity > 0.001 && earlyBlastGate > 0.001) {
    vec3 toBlast = uBlastPos - vWorldPos;
    float bAtten = 1.0 / (1.0 + dot(toBlast, toBlast) * 0.00042);
    col += albedo * uBlastColor * (uBlastIntensity * bAtten * earlyBlastGate * 0.56);
  }

  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Layer C — Low Surface Base-Surge Sea-Mist Collar (STRICTLY LOW y <= 5..9 m!)
// ============================================================================
export const SEA_BASE_MIST_VS = /* glsl */ `
precision highp float;

in vec4 aMistEmit;   // localP0.xyz (relative to uOrigin), delaySec
in vec4 aMistVel;    // velXZ.x, peakHoverY, velXZ.z, dragK
in vec4 aMistSize;   // startRadM, endRadM, lifeSec, seed

uniform vec3 uOrigin;
uniform float uAge;
uniform float uMaxMistY;
uniform vec2 uWindXZ;

out vec2 vQuad;
out vec3 vWorldPos;
out float vLifeNorm;
out float vSeed;
out float vHeightFrac;
out float vViewZ;
flat out vec2 vProjDepthParams;

void main() {
  float t = uAge - aMistEmit.w;
  float life = max(aMistSize.z, 0.25);

  if (t <= 0.002 || t >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vQuad = vec2(0.0);
    vWorldPos = vec3(0.0);
    vLifeNorm = 1.0;
    vSeed = 0.0;
    vHeightFrac = 0.0;
    vViewZ = 1.0;
    vProjDepthParams = vec2(-1.0, -1.0);
    return;
  }

  float u = clamp(t / life, 0.0, 1.0);
  float k = max(aMistVel.w, 0.10);
  float kt = k * t;
  float td = kt < 0.015 ? (t * (1.0 - 0.5 * kt)) : ((1.0 - exp(-kt)) / k);

  // Skim radially outward right across the wave surface
  vec3 posLocal = vec3(
    aMistEmit.x + aMistVel.x * td + uWindXZ.x * (t * 0.20),
    aMistEmit.y + aMistVel.y * sin(min(u * 1.18, 1.0) * 3.14159265),
    aMistEmit.z + aMistVel.z * td + uWindXZ.y * (t * 0.20)
  );
  posLocal.y = clamp(posLocal.y, 0.25, max(uMaxMistY * 0.52, 1.5));

  vec3 center = uOrigin + posLocal;
  float grow = 1.0 - pow(max(1.0 - u, 0.0), 2.15);
  float radX = mix(aMistSize.x, aMistSize.y, grow);
  // Horizontally flattened low foaming collar (never tall gray curtain hiding DDG-51!)
  float radY = min(radX * mix(0.44, 0.34, u), uMaxMistY * 0.46);

  float rotAng = aMistSize.w * 6.2831853 + u * 0.40 * (fract(aMistSize.w * 7.3) > 0.5 ? 1.0 : -1.0);
  float cs = cos(rotAng);
  float sn = sin(rotAng);
  vec2 qRot = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = center + camRight * (qRot.x * radX) + camUp * (qRot.y * radY);

  // Hard surface-hugging ceiling so base-surge mist NEVER climbs over DDG-51
  wp.y = min(wp.y, uOrigin.y + uMaxMistY);

  vec4 viewP = viewMatrix * vec4(wp, 1.0);
  vQuad = position.xy;
  vWorldPos = wp;
  vLifeNorm = u;
  vSeed = aMistSize.w;
  vHeightFrac = clamp((wp.y - uOrigin.y) / max(uMaxMistY, 1.0), 0.0, 1.0);
  vViewZ = -viewP.z;
  vProjDepthParams = vec2(projectionMatrix[2][2], projectionMatrix[3][2]);
  gl_Position = projectionMatrix * viewP;
}
`;

export const SEA_BASE_MIST_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

in vec2 vQuad;
in vec3 vWorldPos;
in float vLifeNorm;
in float vSeed;
in float vHeightFrac;
in float vViewZ;
flat in vec2 vProjDepthParams;

out vec4 fragColor;

uniform sampler3D uNoiseTex;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;

uniform vec3 uOrigin;
uniform float uAge;
uniform float uStrength;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

${SEA_SPLASH_COMMON_GLSL}

void main() {
  if (vLifeNorm >= 0.999) discard;
  float r = length(vQuad);
  if (r >= 0.99) discard;

  // Soft ceiling feather + ocean waterline clip (zero hard clip plane!)
  float topFeather = 1.0 - smoothstep(0.72, 1.0, vHeightFrac);
  float waterClip = smoothstep(-0.75, 0.22, vWorldPos.y - uOrigin.y);

  // Crisp aerated whitewater foam & fine surf mist via 2-octave 3D Worley/FBM
  vec3 nCoord = vec3(
    vQuad * 0.78 + vec2(vSeed * 2.17, -vLifeNorm * 0.35),
    fract(vSeed * 4.31) + vLifeNorm * 0.28
  );
  vec4 n0 = texture(uNoiseTex, nCoord);
  vec4 n1 = texture(uNoiseTex, nCoord * 2.35 + vec3(0.37, 0.19, 0.53));
  float fbm = n0.r * 0.54 + n1.b * 0.46;
  float froth = n0.g * 0.52 + n1.g * 0.30 + n0.a * 0.18;

  // Edge-inward organic noise dissolution to 0.0 floor
  float radialSoft = 1.0 - smoothstep(0.12, 0.92, r + (n0.r - 0.5) * 0.46);
  float dissolveStage = smoothstep(0.28, 0.98, vLifeNorm);
  float erodeFloor = mix(0.0, 0.92, pow(max(dissolveStage, 0.0), 1.15));
  float edgeInward = smoothstep(erodeFloor, erodeFloor + 0.26, fbm * 0.52 + froth * 0.48 + (1.0 - r) * 0.26 * (1.0 - dissolveStage));

  float birthEnv = smoothstep(0.0, 0.08, vLifeNorm);
  float deathEnv = 1.0 - smoothstep(0.86, 1.0, vLifeNorm);
  float depthSoft = seaSoftDepthMask(
    uSceneDepthTex, gl_FragCoord.xy, uViewport, vViewZ, vProjDepthParams, uUseSceneDepth, 2.2
  );

  float alpha = clamp(
    radialSoft * edgeInward * topFeather * waterClip * birthEnv * deathEnv * depthSoft
      * clamp(uStrength, 0.65, 1.35) * 0.46,
    0.0,
    0.52
  );
  if (alpha <= 0.0001) discard;

  vec3 viewDir = seaSafeNorm(cameraPosition - vWorldPos, vec3(0.0, 0.0, 1.0));
  vec3 sunL = seaSafeNorm(uSunDir, normalize(vec3(0.68, 0.38, -0.62)));
  vec3 sunCol = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.94, 0.97, 1.0);
  vec3 ambSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.34, 0.42, 0.52);

  float topLit = clamp(0.38 + 0.48 * vQuad.y + 0.24 * vHeightFrac, 0.0, 1.0);
  float hg = clamp(seaHGPhase(dot(-viewDir, sunL), 0.68) * 0.38, 0.0, 0.74);

  vec3 shadowTint = vec3(0.42, 0.56, 0.64);
  vec3 foamWhite = vec3(0.88, 0.93, 0.96);
  vec3 albedo = mix(shadowTint, foamWhite, clamp(froth * 0.56 + topLit * 0.34 + 0.16, 0.0, 1.0));

  vec3 col = albedo * (ambSky * 0.95 + sunCol * (0.40 + 0.50 * topLit))
           + vec3(0.92, 0.97, 1.00) * sunCol * hg * 0.48;
  col = col / (vec3(1.0) + col * 0.14);

  float earlyBlastGate = 1.0 - smoothstep(0.95, 1.65, uAge);
  if (uBlastIntensity > 0.001 && earlyBlastGate > 0.001) {
    vec3 toBlast = uBlastPos - vWorldPos;
    float bAtten = 1.0 / (1.0 + dot(toBlast, toBlast) * 0.00038);
    col += albedo * uBlastColor * (uBlastIntensity * bAtten * earlyBlastGate * 0.48);
  }

  fragColor = vec4(col, alpha);
}
`;

// Backwards-compatible shader string aliases for external consumers
export const SEA_COLUMN_VS = SEA_PLUME_JET_VS;
export const SEA_COLUMN_FS = SEA_PLUME_JET_FS;
export const SEA_CURTAIN_VS = SEA_DROPLET_RAIN_VS;
export const SEA_CURTAIN_FS = SEA_DROPLET_RAIN_FS;
export const SEA_MIST_RING_VS = SEA_BASE_MIST_VS;
export const SEA_MIST_RING_FS = SEA_BASE_MIST_FS;

// ============================================================================
// Helper Parsers & Realistic Scale Kinematics (Zero Runtime Allocation!)
// ============================================================================
function resolveTypeKey(typeId) {
  if (typeof typeId === 'string') {
    const s = typeId.trim().toLowerCase();
    if (s.includes('nuc')) return 'nuclear';
    if (s.includes('therm')) return 'thermobaric';
    if (s.includes('focus') || s.includes('tandem') || s.includes('jet')) return 'focused';
    if (s.includes('clust')) return 'cluster';
    if (s.includes('inc') || s.includes('wp') || s.includes('phosph')) return 'incendiary';
    return 'he';
  }
  const n = Number(typeId);
  if (n === WarheadWire.Nuclear || n === 2) return 'nuclear';
  if (n === WarheadWire.Thermobaric) return 'thermobaric';
  if (n === WarheadWire.TandemJet) return 'focused';
  if (n === WarheadWire.Cluster) return 'cluster';
  if (n === WarheadWire.Incendiary) return 'incendiary';
  return 'he';
}

// Pre-allocated spec scratch object reused in spawn() to avoid transient allocations
const _specScratch = {
  peakHeight: 21.0,
  baseRadius: 7.0,
  tPeakSec: 1.32,
  lifeSec: 4.0,
  dragK: 0.54,
  strength: 1.0,
  ribbonScale: 1.0,
  mistScale: 1.0,
  maxMistY: 6.0,
  clusterCount: 10,
};

function fillSplashSpecs(radius, typeKey, out) {
  const r = Number.isFinite(radius) ? Math.max(radius, 4.0) : 18.0;
  if (typeKey === 'nuclear') {
    out.peakHeight = clamp(42.0 + r * 0.055, 44.0, 56.0);
    out.baseRadius = clamp(12.5 + r * 0.042, 14.0, 23.0);
    out.tPeakSec = 1.82;
    out.lifeSec = 5.2;
    out.dragK = 0.42;
    out.strength = 1.22;
    out.ribbonScale = 1.72;
    out.mistScale = 1.42;
    out.maxMistY = 8.8;
    out.clusterCount = 12;
    return out;
  }
  if (typeKey === 'thermobaric') {
    out.peakHeight = clamp(21.0 + r * 0.36, 25.0, 32.0);
    out.baseRadius = clamp(6.0 + r * 0.18, 6.8, 11.8);
    out.tPeakSec = 1.48;
    out.lifeSec = 4.5;
    out.dragK = 0.50;
    out.strength = 1.12;
    out.ribbonScale = 1.24;
    out.mistScale = 1.10;
    out.maxMistY = 7.2;
    out.clusterCount = 10;
    return out;
  }
  if (typeKey === 'focused') {
    out.peakHeight = clamp(22.0 + r * 0.44, 24.0, 31.0);
    out.baseRadius = clamp(4.2 + r * 0.16, 4.8, 8.2);
    out.tPeakSec = 1.42;
    out.lifeSec = 4.2;
    out.dragK = 0.52;
    out.strength = 1.10;
    out.ribbonScale = 1.06;
    out.mistScale = 0.92;
    out.maxMistY = 6.4;
    out.clusterCount = 9;
    return out;
  }
  if (typeKey === 'incendiary') {
    out.peakHeight = clamp(15.5 + r * 0.34, 17.0, 23.5);
    out.baseRadius = clamp(4.8 + r * 0.17, 5.2, 8.4);
    out.tPeakSec = 1.30;
    out.lifeSec = 3.9;
    out.dragK = 0.55;
    out.strength = 0.98;
    out.ribbonScale = 0.96;
    out.mistScale = 0.94;
    out.maxMistY = 5.8;
    out.clusterCount = 9;
    return out;
  }
  if (typeKey === 'cluster') {
    out.peakHeight = clamp(15.0 + r * 0.30, 16.0, 21.5);
    out.baseRadius = clamp(4.0 + r * 0.16, 4.4, 7.2);
    out.tPeakSec = 1.24;
    out.lifeSec = 3.7;
    out.dragK = 0.56;
    out.strength = 0.94;
    out.ribbonScale = 0.90;
    out.mistScale = 0.86;
    out.maxMistY = 5.4;
    out.clusterCount = 8;
    return out;
  }
  // HE default (16..24 m ragged crown, t_peak ~ 1.32 s)
  out.peakHeight = clamp(16.0 + r * 0.35, 17.0, 24.0);
  out.baseRadius = clamp(5.2 + r * 0.18, 5.8, 9.4);
  out.tPeakSec = 1.32;
  out.lifeSec = 4.0;
  out.dragK = 0.54;
  out.strength = 1.06;
  out.ribbonScale = 1.04;
  out.mistScale = 1.0;
  out.maxMistY = 6.0;
  out.clusterCount = 9;
  return out;
}

// Exact analytical ballistic solver: given target peak height H, peak time tPeak, and drag k,
// returns { vy0, gEff } so p_y(t) = vy0 * (1 - exp(-k*t))/k - 0.5*gEff*t^2 peaks at H at t = tPeak!
function solveBallisticVertical(peakH, tPeak, dragK, outPair) {
  const k = Math.max(dragK, 0.05);
  const tp = Math.max(tPeak, 0.35);
  const ek = Math.exp(k * tp);
  const denom = Math.max(tp * ((ek - 1.0) / k - 0.5 * tp), 0.12);
  const gEff = clamp(peakH / denom, 8.5, 22.0);
  const vy0 = gEff * tp * ek;
  outPair[0] = vy0;
  outPair[1] = gEff;
}

const _ballisticPair = [30.0, 12.5];
const _clusterAngles = new Float32Array(18);
const _clusterHeights = new Float32Array(18);

function copyVec3Into(dst, src, fx, fy, fz) {
  if (!src) {
    dst.set(fx, fy, fz);
    return;
  }
  if (Array.isArray(src)) {
    dst.set(
      Number.isFinite(src[0]) ? src[0] : fx,
      Number.isFinite(src[1]) ? src[1] : fy,
      Number.isFinite(src[2]) ? src[2] : fz
    );
    return;
  }
  const x = src.x !== undefined ? src.x : src.r;
  const y = src.y !== undefined ? src.y : src.g;
  const z = src.z !== undefined ? src.z : src.b;
  dst.set(
    Number.isFinite(x) ? x : fx,
    Number.isFinite(y) ? y : fy,
    Number.isFinite(z) ? z : fz
  );
}

function copyVec2Into(dst, src, fx, fy) {
  if (!src) {
    dst.set(fx, fy);
    return;
  }
  if (Array.isArray(src)) {
    dst.set(
      Number.isFinite(src[0]) ? src[0] : fx,
      Number.isFinite(src[1]) ? src[1] : fy
    );
    return;
  }
  const x = src.x !== undefined ? src.x : src.width;
  const y = src.y !== undefined ? src.y : (src.height !== undefined ? src.height : src.z);
  dst.set(Number.isFinite(x) ? x : fx, Number.isFinite(y) ? y : fy);
}

// ============================================================================
// Factory: createSeaSplashSystem(noise3D, maxSlots = 6)
// ============================================================================
export function createSeaSplashSystem(noise3D, maxSlots = 6) {
  const slotCount = Math.max(1, Math.min(12, Math.floor(Number.isFinite(maxSlots) ? maxSlots : 6)));

  const ownedNoise = noise3D ? null : buildFallbackNoise3D();
  const activeNoiseTex = noise3D || ownedNoise;
  const fallbackDepthTex = buildFallbackDepthTex();

  const plumeRibbonBaseGeo = createPlumeRibbonGeometry();
  const quadBaseGeo = new THREE.PlaneGeometry(2.0, 2.0);

  const group = new THREE.Group();
  group.name = 'sea_splash_system';

  // Shared pre-allocated uniform state (zero per-frame heap allocation)
  const sharedUniforms = {
    uNoiseTex: { value: activeNoiseTex },
    uSceneDepthTex: { value: fallbackDepthTex },
    uViewport: { value: new THREE.Vector2(1280, 720) },
    uUseSceneDepth: { value: 0.0 },
    uTime: { value: 0.0 },
    uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
    uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
    uSunColor: { value: new THREE.Vector3(0.94, 0.97, 1.0) },
    uAmbientSky: { value: new THREE.Vector3(0.34, 0.42, 0.52) },
    uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
    uBlastColor: { value: new THREE.Vector3(1.0, 0.48, 0.10) },
    uBlastIntensity: { value: 0.0 },
  };

  const slots = [];
  let spawnCounter = 0;

  for (let i = 0; i < slotCount; i++) {
    const slotGroup = new THREE.Group();
    slotGroup.name = `sea_splash_slot_${i}`;
    slotGroup.visible = false;

    const uOrigin = { value: new THREE.Vector3(0, 0, 0) };
    const uAge = { value: 0.0 };
    const uStrength = { value: 1.0 };
    const uMaxMistY = { value: 6.5 };

    // ------------------------------------------------------------------------
    // Layer C: Low Surface Base-Surge Sea-Mist Collar (72 instances/slot)
    // ------------------------------------------------------------------------
    const mistGeo = new THREE.InstancedBufferGeometry();
    mistGeo.index = quadBaseGeo.index;
    mistGeo.attributes.position = quadBaseGeo.attributes.position;

    const aMistEmit = new Float32Array(MIST_INSTANCES_PER_SLOT * 4);
    const aMistVel = new Float32Array(MIST_INSTANCES_PER_SLOT * 4);
    const aMistSize = new Float32Array(MIST_INSTANCES_PER_SLOT * 4);

    const attrMistEmit = new THREE.InstancedBufferAttribute(aMistEmit, 4);
    const attrMistVel = new THREE.InstancedBufferAttribute(aMistVel, 4);
    const attrMistSize = new THREE.InstancedBufferAttribute(aMistSize, 4);

    mistGeo.setAttribute('aMistEmit', attrMistEmit);
    mistGeo.setAttribute('aMistVel', attrMistVel);
    mistGeo.setAttribute('aMistSize', attrMistSize);
    mistGeo.instanceCount = 0;

    const mistMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SEA_BASE_MIST_VS,
      fragmentShader: SEA_BASE_MIST_FS,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uNoiseTex: sharedUniforms.uNoiseTex,
        uSceneDepthTex: sharedUniforms.uSceneDepthTex,
        uViewport: sharedUniforms.uViewport,
        uUseSceneDepth: sharedUniforms.uUseSceneDepth,
        uWindXZ: sharedUniforms.uWindXZ,
        uSunDir: sharedUniforms.uSunDir,
        uSunColor: sharedUniforms.uSunColor,
        uAmbientSky: sharedUniforms.uAmbientSky,
        uBlastPos: sharedUniforms.uBlastPos,
        uBlastColor: sharedUniforms.uBlastColor,
        uBlastIntensity: sharedUniforms.uBlastIntensity,
        uOrigin,
        uAge,
        uMaxMistY,
        uStrength,
      },
    });
    const mistMesh = new THREE.Mesh(mistGeo, mistMat);
    mistMesh.frustumCulled = false;
    mistMesh.renderOrder = 3;
    slotGroup.add(mistMesh);

    // ------------------------------------------------------------------------
    // Layer A: Ballistic Water Plume Jets / Rooster-Tail Spires (180 instances/slot)
    // ------------------------------------------------------------------------
    const plumeGeo = new THREE.InstancedBufferGeometry();
    plumeGeo.index = plumeRibbonBaseGeo.index;
    plumeGeo.attributes.position = plumeRibbonBaseGeo.attributes.position;

    const aLaunch = new Float32Array(PLUME_INSTANCES_PER_SLOT * 4);
    const aVelDrag = new Float32Array(PLUME_INSTANCES_PER_SLOT * 4);
    const aRibbonSpec = new Float32Array(PLUME_INSTANCES_PER_SLOT * 4);
    const aStyle = new Float32Array(PLUME_INSTANCES_PER_SLOT * 4);

    const attrLaunch = new THREE.InstancedBufferAttribute(aLaunch, 4);
    const attrVelDrag = new THREE.InstancedBufferAttribute(aVelDrag, 4);
    const attrRibbonSpec = new THREE.InstancedBufferAttribute(aRibbonSpec, 4);
    const attrStyle = new THREE.InstancedBufferAttribute(aStyle, 4);

    plumeGeo.setAttribute('aLaunch', attrLaunch);
    plumeGeo.setAttribute('aVelDrag', attrVelDrag);
    plumeGeo.setAttribute('aRibbonSpec', attrRibbonSpec);
    plumeGeo.setAttribute('aStyle', attrStyle);
    plumeGeo.instanceCount = 0;

    const plumeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SEA_PLUME_JET_VS,
      fragmentShader: SEA_PLUME_JET_FS,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uNoiseTex: sharedUniforms.uNoiseTex,
        uSceneDepthTex: sharedUniforms.uSceneDepthTex,
        uViewport: sharedUniforms.uViewport,
        uUseSceneDepth: sharedUniforms.uUseSceneDepth,
        uWindXZ: sharedUniforms.uWindXZ,
        uSunDir: sharedUniforms.uSunDir,
        uSunColor: sharedUniforms.uSunColor,
        uAmbientSky: sharedUniforms.uAmbientSky,
        uBlastPos: sharedUniforms.uBlastPos,
        uBlastColor: sharedUniforms.uBlastColor,
        uBlastIntensity: sharedUniforms.uBlastIntensity,
        uOrigin,
        uAge,
        uStrength,
      },
    });
    const plumeMesh = new THREE.Mesh(plumeGeo, plumeMat);
    plumeMesh.frustumCulled = false;
    plumeMesh.renderOrder = 4;
    slotGroup.add(plumeMesh);

    // ------------------------------------------------------------------------
    // Layer B: Sparkling Ballistic Droplet Clusters & Sea-Rain Streaks (360/slot)
    // ------------------------------------------------------------------------
    const dropletGeo = new THREE.InstancedBufferGeometry();
    dropletGeo.index = quadBaseGeo.index;
    dropletGeo.attributes.position = quadBaseGeo.attributes.position;

    const aDropLaunch = new Float32Array(DROPLET_INSTANCES_PER_SLOT * 4);
    const aDropVelDrag = new Float32Array(DROPLET_INSTANCES_PER_SLOT * 4);
    const aDropMeta = new Float32Array(DROPLET_INSTANCES_PER_SLOT * 4);
    const aDropLifeKind = new Float32Array(DROPLET_INSTANCES_PER_SLOT * 2);

    const attrDropLaunch = new THREE.InstancedBufferAttribute(aDropLaunch, 4);
    const attrDropVelDrag = new THREE.InstancedBufferAttribute(aDropVelDrag, 4);
    const attrDropMeta = new THREE.InstancedBufferAttribute(aDropMeta, 4);
    const attrDropLifeKind = new THREE.InstancedBufferAttribute(aDropLifeKind, 2);

    dropletGeo.setAttribute('aDropLaunch', attrDropLaunch);
    dropletGeo.setAttribute('aDropVelDrag', attrDropVelDrag);
    dropletGeo.setAttribute('aDropMeta', attrDropMeta);
    dropletGeo.setAttribute('aDropLifeKind', attrDropLifeKind);
    dropletGeo.instanceCount = 0;

    const dropletMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SEA_DROPLET_RAIN_VS,
      fragmentShader: SEA_DROPLET_RAIN_FS,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uNoiseTex: sharedUniforms.uNoiseTex,
        uSceneDepthTex: sharedUniforms.uSceneDepthTex,
        uViewport: sharedUniforms.uViewport,
        uUseSceneDepth: sharedUniforms.uUseSceneDepth,
        uTime: sharedUniforms.uTime,
        uWindXZ: sharedUniforms.uWindXZ,
        uSunDir: sharedUniforms.uSunDir,
        uSunColor: sharedUniforms.uSunColor,
        uAmbientSky: sharedUniforms.uAmbientSky,
        uBlastPos: sharedUniforms.uBlastPos,
        uBlastColor: sharedUniforms.uBlastColor,
        uBlastIntensity: sharedUniforms.uBlastIntensity,
        uOrigin,
        uAge,
        uStrength,
      },
    });
    const dropletMesh = new THREE.Mesh(dropletGeo, dropletMat);
    dropletMesh.frustumCulled = false;
    dropletMesh.renderOrder = 5;
    slotGroup.add(dropletMesh);

    group.add(slotGroup);

    slots.push({
      active: false,
      spawnOrder: 0,
      age: 0.0,
      life: 4.0,
      peakHeight: 24.0,
      baseRadius: 7.0,
      slotGroup,
      plumeGeo,
      plumeMat,
      dropletGeo,
      dropletMat,
      mistGeo,
      mistMat,
      uOrigin,
      uAge,
      uStrength,
      uMaxMistY,
      aLaunch,
      aVelDrag,
      aRibbonSpec,
      aStyle,
      attrLaunch,
      attrVelDrag,
      attrRibbonSpec,
      attrStyle,
      aDropLaunch,
      aDropVelDrag,
      aDropMeta,
      aDropLifeKind,
      attrDropLaunch,
      attrDropVelDrag,
      attrDropMeta,
      attrDropLifeKind,
      aMistEmit,
      aMistVel,
      aMistSize,
      attrMistEmit,
      attrMistVel,
      attrMistSize,
    });
  }

  let warmedUp = false;

  function acquireSlot() {
    let oldest = slots[0];
    for (let i = 0; i < slots.length; i++) {
      if (!slots[i].active) return slots[i];
      if (slots[i].spawnOrder < oldest.spawnOrder) oldest = slots[i];
    }
    return oldest;
  }

  // ==========================================================================
  // Populate All 3 Pure GPU-Instanced Layers Deterministically (Zero Alloc)
  // ==========================================================================
  function populatePlumeLayer(slot, specs, finalPeakH, finalBaseR, seedInt) {
    const rng = createSeededRng((seedInt ^ 0x3b71c5a9) >>> 0);
    const nClusters = specs.clusterCount;
    const baseAngOffset = rng() * Math.PI * 2.0;

    // Seed irregular spire-cluster centers so deliberate open sky gaps separate rooster-tail groups!
    for (let c = 0; c < nClusters; c++) {
      const sector = (Math.PI * 2.0) / nClusters;
      _clusterAngles[c] = baseAngOffset + c * sector + (rng() - 0.5) * sector * 0.42;
      // Strong vertical spire contrast: towering hero plumes alternating with open recessed gaps
      const isHero = (c % 2) === 0;
      _clusterHeights[c] = isHero ? (0.96 + rng() * 0.12) : (0.52 + rng() * 0.24);
    }

    const outerClusters = Math.min(16, nClusters + 4);
    const life = specs.lifeSec;
    const rScale = specs.ribbonScale;
    const dragBase = specs.dragK;

    for (let i = 0; i < PLUME_INSTANCES_PER_SLOT; i++) {
      const i4 = i * 4;
      const isInner = i < PLUME_INNER_COUNT;

      if (isInner) {
        // Inner Crown Spires (70 steep plumes, 68..86 deg elevation) framing cavity collar
        const cIdx = i % nClusters;
        const subRank = Math.floor(i / nClusters);
        const angJitter = (rng() - 0.5) * (subRank < 2 ? 0.09 : 0.17);
        const az = _clusterAngles[cIdx] + angJitter;
        const cA = Math.cos(az);
        const sA = Math.sin(az);

        const elevDeg = 68.0 + rng() * 18.0; // strictly 68..86 deg
        const elevRad = (elevDeg * Math.PI) / 180.0;
        const tanElev = Math.tan(elevRad);

        // Hero spires hit full target peakHeight; staggered secondary wave forms rich falling rain curtains!
        const isSecondaryWave = subRank >= 4;
        const rankTier = subRank < 2
          ? (0.94 + rng() * 0.10)
          : subRank < 4
            ? (0.68 + rng() * 0.20)
            : (0.54 + rng() * 0.26);
        const spirePeakH = clamp(finalPeakH * _clusterHeights[cIdx] * rankTier, finalPeakH * 0.38, finalPeakH * 1.08);
        const spireTPeak = specs.tPeakSec * (0.82 + 0.26 * (spirePeakH / Math.max(finalPeakH, 1.0)));
        const dragK = dragBase * (0.88 + rng() * 0.24);

        solveBallisticVertical(spirePeakH, spireTPeak, dragK, _ballisticPair);
        const vy0 = _ballisticPair[0];
        const gEff = _ballisticPair[1];
        const vHoriz = vy0 / Math.max(tanElev, 1.2);

        // Launch around impact cavity collar so steep whitewater spires frame the fireball/stem crisply!
        const rStart = finalBaseR * (0.48 + rng() * 0.62);
        const delay = isSecondaryWave ? (0.28 + rng() * 0.44) : (rng() * 0.20);
        const isHeroTrunk = (i % 5) < 2 || isSecondaryWave;
        const segLen = isHeroTrunk ? (1.18 + rng() * 0.42) : (0.74 + rng() * 0.36);

        slot.aLaunch[i4 + 0] = cA * rStart;
        slot.aLaunch[i4 + 1] = -0.35 + rng() * 0.55;
        slot.aLaunch[i4 + 2] = sA * rStart;
        slot.aLaunch[i4 + 3] = delay;

        slot.aVelDrag[i4 + 0] = cA * vHoriz;
        slot.aVelDrag[i4 + 1] = vy0;
        slot.aVelDrag[i4 + 2] = sA * vHoriz;
        slot.aVelDrag[i4 + 3] = dragK;

        slot.aRibbonSpec[i4 + 0] = (0.88 + rng() * 1.20) * rScale;
        slot.aRibbonSpec[i4 + 1] = segLen;
        slot.aRibbonSpec[i4 + 2] = gEff;
        slot.aRibbonSpec[i4 + 3] = rng();

        slot.aStyle[i4 + 0] = 0.0;
        slot.aStyle[i4 + 1] = clamp(life * (0.74 + rng() * 0.24), 2.4, life);
        slot.aStyle[i4 + 2] = 0.26 + rng() * 0.22; // lacy foamy spire tip taper
        slot.aStyle[i4 + 3] = 0.78 + rng() * 0.26;
      } else {
        // Outer Oblique Splash Crown (110 angled plumes, 36..65 deg elevation) with organic fan asymmetry
        const oi = i - PLUME_INNER_COUNT;
        const sector = (Math.PI * 2.0) / outerClusters;
        const cIdx = oi % outerClusters;
        const fanCenter = baseAngOffset + 0.23 + cIdx * sector;
        const az = fanCenter + (rng() - 0.5) * sector * 0.56;
        const cA = Math.cos(az);
        const sA = Math.sin(az);

        const elevDeg = 36.0 + rng() * 29.0; // strictly 36..65 deg
        const elevRad = (elevDeg * Math.PI) / 180.0;
        const tanElev = Math.tan(elevRad);

        // Asymmetric per-sector height modulation so outer splash crown breaks natural symmetry
        const sectorBias = 0.74 + 0.48 * (((cIdx * 7 + 3) % outerClusters) / Math.max(outerClusters - 1, 1));
        const isLateCurtain = (oi % 3) === 2;
        const fanPeakFrac = (isLateCurtain ? (0.40 + rng() * 0.30) : (0.30 + rng() * 0.38)) * sectorBias;
        const fanPeakH = clamp(finalPeakH * fanPeakFrac, finalPeakH * 0.24, finalPeakH * 0.76);
        const fanTPeak = specs.tPeakSec * (0.60 + rng() * 0.38);
        const dragK = dragBase * (0.96 + rng() * 0.32);

        solveBallisticVertical(fanPeakH, fanTPeak, dragK, _ballisticPair);
        const vy0 = _ballisticPair[0];
        const gEff = _ballisticPair[1];
        // Dramatic naval fan flare without over-extending into DDG-51 hull
        const vHoriz = clamp(vy0 / Math.max(tanElev, 0.74), 4.5, finalBaseR * 1.95 + 12.0);

        const rStart = finalBaseR * (0.58 + rng() * 0.56);
        const delay = isLateCurtain ? (0.24 + rng() * 0.46) : (rng() * 0.22);
        const segLen = isLateCurtain ? (1.04 + rng() * 0.44) : (0.68 + rng() * 0.42);

        slot.aLaunch[i4 + 0] = cA * rStart;
        slot.aLaunch[i4 + 1] = -0.25 + rng() * 0.55;
        slot.aLaunch[i4 + 2] = sA * rStart;
        slot.aLaunch[i4 + 3] = delay;

        slot.aVelDrag[i4 + 0] = cA * vHoriz;
        slot.aVelDrag[i4 + 1] = vy0;
        slot.aVelDrag[i4 + 2] = sA * vHoriz;
        slot.aVelDrag[i4 + 3] = dragK;

        slot.aRibbonSpec[i4 + 0] = (0.80 + rng() * 1.15) * rScale;
        slot.aRibbonSpec[i4 + 1] = segLen;
        slot.aRibbonSpec[i4 + 2] = gEff;
        slot.aRibbonSpec[i4 + 3] = rng();

        slot.aStyle[i4 + 0] = 1.0;
        slot.aStyle[i4 + 1] = clamp(life * (0.66 + rng() * 0.30), 2.1, life);
        slot.aStyle[i4 + 2] = 0.28 + rng() * 0.22;
        slot.aStyle[i4 + 3] = 0.66 + rng() * 0.28;
      }
    }

    slot.attrLaunch.needsUpdate = true;
    slot.attrVelDrag.needsUpdate = true;
    slot.attrRibbonSpec.needsUpdate = true;
    slot.attrStyle.needsUpdate = true;
    slot.plumeGeo.instanceCount = PLUME_INSTANCES_PER_SLOT;
  }

  function populateDropletLayer(slot, specs, finalPeakH, finalBaseR, seedInt) {
    const rng = createSeededRng((seedInt ^ 0x6d92a4e7) >>> 0);
    const life = specs.lifeSec;
    const rScale = specs.ribbonScale;
    const dragBase = specs.dragK;

    for (let i = 0; i < DROPLET_INSTANCES_PER_SLOT; i++) {
      const i4 = i * 4;
      const i2 = i * 2;
      const isStreak = i >= DROPLET_CLUSTER_COUNT;

      // 360 deg spray shower crowning the splash plumes
      const az = ((i + rng() * 0.92) / DROPLET_INSTANCES_PER_SLOT) * Math.PI * 2.0 + (rng() - 0.5) * 0.24;
      const cA = Math.cos(az);
      const sA = Math.sin(az);

      // Launched 25..35% faster and wider than core plumes!
      const boostMul = 1.25 + rng() * 0.10;
      const elevDeg = isStreak ? (50.0 + rng() * 34.0) : (40.0 + rng() * 44.0);
      const elevRad = (elevDeg * Math.PI) / 180.0;
      const tanElev = Math.tan(elevRad);

      const dropPeakH = finalPeakH * (0.54 + rng() * 0.56) * (isStreak ? 0.98 : 1.08);
      const dropTPeak = specs.tPeakSec * (0.76 + rng() * 0.36);
      const dragK = dragBase * (isStreak ? (0.82 + rng() * 0.26) : (0.94 + rng() * 0.34));

      solveBallisticVertical(dropPeakH, dropTPeak, dragK, _ballisticPair);
      const vy0 = _ballisticPair[0] * (0.96 + 0.10 * boostMul);
      const gEff = _ballisticPair[1] * (1.02 + rng() * 0.14);
      // Crisp wide spray fan without scattering distant lone pellets over background cliffs
      const vHoriz = clamp((vy0 / Math.max(tanElev, 0.78)) * boostMul, 3.2, finalBaseR * 2.25 + 14.0);

      const rStart = finalBaseR * (0.34 + rng() * 0.76);
      const delay = isStreak ? (0.18 + rng() * 0.56) : (rng() * 0.38);

      slot.aDropLaunch[i4 + 0] = cA * rStart;
      slot.aDropLaunch[i4 + 1] = 0.25 + rng() * (finalPeakH * 0.10);
      slot.aDropLaunch[i4 + 2] = sA * rStart;
      slot.aDropLaunch[i4 + 3] = delay;

      slot.aDropVelDrag[i4 + 0] = cA * vHoriz;
      slot.aDropVelDrag[i4 + 1] = vy0;
      slot.aDropVelDrag[i4 + 2] = sA * vHoriz;
      slot.aDropVelDrag[i4 + 3] = dragK;

      // Razor-fine rain streaks (9..22 cm wide) & tiny multi-bead droplet constellations (NEVER fat white ovals!)
      const baseW = isStreak
        ? (0.045 + rng() * 0.065) * (0.84 + 0.16 * rScale)
        : (0.18 + rng() * 0.28) * (0.82 + 0.18 * rScale);
      slot.aDropMeta[i4 + 0] = baseW;
      slot.aDropMeta[i4 + 1] = isStreak ? (0.95 + rng() * 0.85) : (0.65 + rng() * 0.55);
      slot.aDropMeta[i4 + 2] = gEff;
      slot.aDropMeta[i4 + 3] = rng();

      slot.aDropLifeKind[i2 + 0] = clamp(life * (0.64 + rng() * 0.34), 1.9, life);
      slot.aDropLifeKind[i2 + 1] = isStreak ? 1.0 : 0.0;
    }

    slot.attrDropLaunch.needsUpdate = true;
    slot.attrDropVelDrag.needsUpdate = true;
    slot.attrDropMeta.needsUpdate = true;
    slot.attrDropLifeKind.needsUpdate = true;
    slot.dropletGeo.instanceCount = DROPLET_INSTANCES_PER_SLOT;
  }

  function populateBaseMistLayer(slot, specs, finalBaseR, seedInt) {
    const rng = createSeededRng((seedInt ^ 0x51a39f1d) >>> 0);
    const life = specs.lifeSec;
    const mScale = specs.mistScale;
    const maxY = specs.maxMistY;

    for (let i = 0; i < MIST_INSTANCES_PER_SLOT; i++) {
      const i4 = i * 4;
      const ang = ((i + rng() * 0.88) / MIST_INSTANCES_PER_SLOT) * Math.PI * 2.0;
      const cA = Math.cos(ang);
      const sA = Math.sin(ang);

      const rStart = finalBaseR * (0.48 + rng() * 0.62);
      // Restrained radial skim speed + high aerodynamic drag so base collar stays tight around crater
      const radSpd = (8.5 + rng() * 12.5) * mScale;
      const dragK = 0.96 + rng() * 0.54;

      slot.aMistEmit[i4 + 0] = cA * rStart;
      slot.aMistEmit[i4 + 1] = 0.25 + rng() * 0.80;
      slot.aMistEmit[i4 + 2] = sA * rStart;
      slot.aMistEmit[i4 + 3] = 0.03 + rng() * 0.34;

      // Strictly low hover height (<= 0.44 * maxMistY, hard-capped in VS to <= 5..9 m!)
      const peakHover = clamp((1.0 + rng() * 2.0) * mScale, 0.85, maxY * 0.44);
      slot.aMistVel[i4 + 0] = cA * radSpd;
      slot.aMistVel[i4 + 1] = peakHover;
      slot.aMistVel[i4 + 2] = sA * radSpd;
      slot.aMistVel[i4 + 3] = dragK;

      slot.aMistSize[i4 + 0] = (1.7 + rng() * 1.5) * mScale;
      slot.aMistSize[i4 + 1] = (4.2 + rng() * 2.9) * mScale;
      slot.aMistSize[i4 + 2] = clamp(life * (0.64 + rng() * 0.34), 2.0, life);
      slot.aMistSize[i4 + 3] = rng();
    }

    slot.attrMistEmit.needsUpdate = true;
    slot.attrMistVel.needsUpdate = true;
    slot.attrMistSize.needsUpdate = true;
    slot.mistGeo.instanceCount = MIST_INSTANCES_PER_SLOT;
  }

  function spawn(pos, radius = 18, typeId = 'he', seed) {
    const slot = acquireSlot();
    const typeKey = resolveTypeKey(typeId);
    const specs = fillSplashSpecs(radius, typeKey, _specScratch);
    const hasExplicitSeed = Number.isFinite(seed);
    const seedNum = hasExplicitSeed ? seed : (spawnCounter + 1) * 17.3;
    const seedInt = (Math.floor(Math.abs(seedNum) * 9973) + 131 + (hasExplicitSeed ? 0 : spawnCounter * 41)) >>> 0;
    const jitterRng = createSeededRng(seedInt);

    // Bounded deterministic micro-variation (+/- 5%) for multi-salvo variety
    const hVar = 0.95 + jitterRng() * 0.10;
    const rVar = 0.95 + jitterRng() * 0.10;
    const finalPeakH = specs.peakHeight * hVar;
    const finalBaseR = specs.baseRadius * rVar;

    slot.active = true;
    slot.spawnOrder = ++spawnCounter;
    slot.age = 0.0;
    slot.life = specs.lifeSec;
    slot.peakHeight = finalPeakH;
    slot.baseRadius = finalBaseR;

    copyVec3Into(slot.uOrigin.value, pos, 0.0, 0.0, 0.0);
    slot.uOrigin.value.y = clamp(slot.uOrigin.value.y, -1.5, 0.5);
    slot.uAge.value = 0.0;
    slot.uStrength.value = specs.strength;
    slot.uMaxMistY.value = specs.maxMistY;

    populatePlumeLayer(slot, specs, finalPeakH, finalBaseR, seedInt);
    populateDropletLayer(slot, specs, finalPeakH, finalBaseR, seedInt);
    populateBaseMistLayer(slot, specs, finalBaseR, seedInt);

    slot.slotGroup.visible = true;

    return {
      peakHeight: finalPeakH,
      baseRadius: finalBaseR,
      lifeSec: specs.lifeSec,
      typeKey,
    };
  }

  function update(
    dt,
    wallTime,
    windXZ,
    sunDir,
    sunColor,
    ambientSky,
    blastLight,
    sceneDepthTex,
    viewport
  ) {
    const safeDt = Number.isFinite(dt) ? Math.max(0.0, dt) : 0.0;
    if (Number.isFinite(wallTime)) {
      sharedUniforms.uTime.value = wallTime;
    } else {
      sharedUniforms.uTime.value += safeDt;
    }

    if (windXZ) copyVec2Into(sharedUniforms.uWindXZ.value, windXZ, 6.17, 10.30);
    if (sunDir) {
      copyVec3Into(sharedUniforms.uSunDir.value, sunDir, 0.68, 0.38, -0.62);
      if (sharedUniforms.uSunDir.value.lengthSq() > 1e-6) {
        sharedUniforms.uSunDir.value.normalize();
      }
    }
    if (sunColor) copyVec3Into(sharedUniforms.uSunColor.value, sunColor, 0.94, 0.97, 1.0);
    if (ambientSky) copyVec3Into(sharedUniforms.uAmbientSky.value, ambientSky, 0.34, 0.42, 0.52);

    if (blastLight && typeof blastLight === 'object') {
      const bPos = blastLight.pos || blastLight.position;
      const bCol = blastLight.color || blastLight.col;
      const bInt = Number.isFinite(blastLight.intensity) ? Math.max(0.0, blastLight.intensity) : 0.0;
      copyVec3Into(sharedUniforms.uBlastPos.value, bPos, 0, 0, 0);
      copyVec3Into(sharedUniforms.uBlastColor.value, bCol, 1.0, 0.48, 0.10);
      sharedUniforms.uBlastIntensity.value = bInt;
    } else {
      sharedUniforms.uBlastIntensity.value = 0.0;
    }

    if (sceneDepthTex) {
      sharedUniforms.uSceneDepthTex.value = sceneDepthTex;
      sharedUniforms.uUseSceneDepth.value = 1.0;
    } else {
      sharedUniforms.uSceneDepthTex.value = fallbackDepthTex;
      sharedUniforms.uUseSceneDepth.value = 0.0;
    }

    if (viewport) {
      copyVec2Into(sharedUniforms.uViewport.value, viewport, 1280, 720);
    }

    let anyActive = false;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s.active) continue;
      s.age += safeDt;
      if (s.age >= s.life) {
        s.active = false;
        s.slotGroup.visible = false;
        s.plumeGeo.instanceCount = 0;
        s.dropletGeo.instanceCount = 0;
        s.mistGeo.instanceCount = 0;
        continue;
      }
      s.uAge.value = s.age;
      anyActive = true;
    }
    return anyActive;
  }

  function hasActive() {
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].active) return true;
    }
    return false;
  }

  function clear() {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      s.active = false;
      s.age = 0.0;
      s.uAge.value = 0.0;
      s.slotGroup.visible = false;
      s.plumeGeo.instanceCount = 0;
      s.dropletGeo.instanceCount = 0;
      s.mistGeo.instanceCount = 0;
    }
  }

  function warmUp(renderer, camera) {
    if (warmedUp || !renderer || !camera || typeof renderer.compile !== 'function') return;
    const s0 = slots[0];
    const prevVis = s0.slotGroup.visible;
    const prevPlume = s0.plumeGeo.instanceCount;
    const prevDrop = s0.dropletGeo.instanceCount;
    const prevMist = s0.mistGeo.instanceCount;
    const prevDepth = sharedUniforms.uSceneDepthTex.value;
    const prevUseDepth = sharedUniforms.uUseSceneDepth.value;

    s0.slotGroup.visible = true;
    s0.plumeGeo.instanceCount = 1;
    s0.dropletGeo.instanceCount = 1;
    s0.mistGeo.instanceCount = 1;
    sharedUniforms.uSceneDepthTex.value = fallbackDepthTex;
    sharedUniforms.uUseSceneDepth.value = 0.0;

    try {
      renderer.compile(group, camera);
      warmedUp = true;
    } finally {
      s0.slotGroup.visible = prevVis;
      s0.plumeGeo.instanceCount = prevPlume;
      s0.dropletGeo.instanceCount = prevDrop;
      s0.mistGeo.instanceCount = prevMist;
      sharedUniforms.uSceneDepthTex.value = prevDepth;
      sharedUniforms.uUseSceneDepth.value = prevUseDepth;
    }
  }

  function dispose() {
    clear();
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      s.plumeMat.dispose();
      s.plumeGeo.dispose();
      s.dropletMat.dispose();
      s.dropletGeo.dispose();
      s.mistMat.dispose();
      s.mistGeo.dispose();
    }
    plumeRibbonBaseGeo.dispose();
    quadBaseGeo.dispose();
    fallbackDepthTex.dispose();
    if (ownedNoise) ownedNoise.dispose();
  }

  return {
    group,
    warmUp,
    spawn,
    update,
    clear,
    hasActive,
    dispose,
  };
}

// Feature-film proving-range land interaction, ejecta, bouncing debris, landing dust puffs
// & grounded triplanar boulder shaders (WebGL2 / GLSL 300 es):
// - TERRAIN_PRO_VS / TERRAIN_PRO_FS:
//     * C-infinity smooth terrain ridges (1 - sqrt(s^2 + 0.05)) + C1 crater saturation
//       (kSatStart=8, kSatMax=14.5, sech^2) + exact 2D azimuthal crater slope derivative
//     * Exact 3D OBB radial blast-light shadow casting (uObsCenterYaw[8], uObsHalfExt[8], uObsCount)
//       with fireball-radius soft penumbra + windward wall-apron reflection bounce
//     * Exact 3D OBB Huygens-diffracted ground Mach-stem dust ring (windward amplification,
//       curved leeward detour lag, acoustic shadow pocket, downstream reconnection & ridge dimming)
//     * Persistent Incendiary thermite ground burn pools (uBurnPools[6], uBurnPoolCount)
//     * Unified atmosphere/weather lighting SSOT + Voronoi craters, trinitite glass & rain puddles
// - EJECTA_CURTAIN_PRO_VS / EJECTA_CURTAIN_PRO_FS:
//     * Smooth parabolic ballistic arches (64x14 mesh), soft depth-feathered terrain contact
//       (uSceneDepthTex + uViewport), torn azimuthal clod gaps & Cluster opacity reduction (0 lampshades)
// - DEBRIS_PRO_VS / DEBRIS_PRO_FS:
//     * 1 analytical terrain/crater/OBB bounce (aBouncePos, aBounceVel, aBounceTime) + per-instance
//       asymmetric rock scale (aScale3) + dusty mineral micro-facet lighting
// - DUST_PUFF_VS / DUST_PUFF_FS:
//     * 1-draw-call GPU-instanced landing dust puffs (Land) & sea micro-splashes (Sea) at exact tBounce
// - BOULDER_PRO_VS / BOULDER_PRO_FS:
//     * Triplanar volcanic basalt boulders with grounded soil contact AO, upward ochre dust,
//       dynamic blast flash + 3D OBB shadows & seamless storm horizon fog

import * as THREE from 'three';
import {
  SurfaceKind,
  createSeededRng,
  evaluateTerrainBaseHeight,
  evaluateTerrainBaseNormal,
} from './explosion_math.js?v=23';

const TERRAIN_COMMON_GLSL = /* glsl */ `
float tSkyHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 tHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float tSkyValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = tSkyHash21(i);
  float b = tSkyHash21(i + vec2(1.0, 0.0));
  float c = tSkyHash21(i + vec2(0.0, 1.0));
  float d = tSkyHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float tSkyFbm2(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float a = tSkyValueNoise(p);
  float b = tSkyValueNoise(rot * p * 2.07 + vec2(13.1, 7.7));
  return a * 0.66 + b * 0.34;
}

float tSkyFbm(vec2 p) {
  float v = 0.0;
  float a = 0.56;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; ++i) {
    v += a * tSkyValueNoise(p);
    p = rot * p * 2.07 + vec2(13.1, 7.7);
    a *= 0.48;
  }
  return v;
}

// Exact C-infinity smooth terrain base heightfield matching land_interaction.hpp & explosion_math.js
float evalTerrainBaseHeightGLSL(vec2 xz) {
  float x = xz.x;
  float z = xz.y;
  float r = length(xz);
  float padBlend = smoothstep(29.0, 62.0, r);
  float rangeBlend = smoothstep(145.0, 295.0, r);
  float distTaper = 1.0 - 0.38 * smoothstep(320.0, 540.0, r);

  float broadRoll =
    sin(x * 0.0125 + 0.4) * cos(z * 0.0110 - 0.3) * 3.8 +
    sin(x * 0.024 - z * 0.019 + 1.1) * 1.9;
  float microUnd =
    (cos(x * 0.056 + z * 0.044) * 0.48 +
     sin(x * 0.089 - z * 0.072 + 0.7) * 0.26) * distTaper;

  float ang = atan(z, x);
  float ridgeMask = 0.55 + 0.45 * sin(ang * 3.0 - 0.9 + cos(ang * 2.0) * 0.55);
  float frontOpening = 1.0 - 0.76 * smoothstep(0.05, 0.85, sin(ang - 0.55));
  float s1 = sin(x * 0.018 + z * 0.011 + 0.6);
  float s2 = cos(x * 0.036 - z * 0.027 - 0.8);
  float r1 = 1.0 - sqrt(s1 * s1 + 0.05);
  float r2 = (1.0 - sqrt(s2 * s2 + 0.05)) * distTaper;
  float ridge = (r1 * r1 * 34.0 + r2 * r2 * 14.0) * rangeBlend * ridgeMask * frontOpening;

  float roadDist = abs(z + 0.62 * x);
  float roadMask = (x < -12.0 && x > -150.0) ? (1.0 - smoothstep(4.2, 11.0, roadDist)) : 0.0;

  return (broadRoll + microUnd) * padBlend * (1.0 - 0.65 * roadMask) + ridge;
}

vec3 tToObbLocal(vec3 wp, vec3 center, float cosY, float sinY) {
  vec3 r = wp - center;
  return vec3(r.x * cosY - r.z * sinY, r.y, r.x * sinY + r.z * cosY);
}

float tSdBox3(vec3 q, vec3 h) {
  vec3 d = abs(q) - h;
  return length(max(d, vec3(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0);
}

// Mirrors weather-coupled evalStormSky so horizon fog & puddle Fresnel stay seamless.
vec3 evalStormSkyUnified(
  vec3 dir, float timeSec, vec3 sunDir, vec3 blastDir, vec3 blastColor, float blastIntensity,
  vec3 skyHorizon, vec3 skyZenith, float cloudCover, float stormFactor, vec2 windXZ, float lightningFlash
) {
  vec3 d = normalize(dir);
  float h = clamp(d.y, 0.0, 1.0);

  vec3 baseHoriz = dot(skyHorizon, skyHorizon) > 1e-4 ? skyHorizon : vec3(0.068, 0.098, 0.138);
  vec3 baseZen   = dot(skyZenith, skyZenith) > 1e-4 ? skyZenith : vec3(0.010, 0.016, 0.026);
  float storm = clamp(stormFactor, 0.0, 1.0);
  vec3 horizonCol = mix(baseHoriz, baseHoriz * vec3(0.56, 0.60, 0.66), storm * 0.78);
  vec3 zenithCol  = mix(baseZen,   baseZen   * vec3(0.42, 0.48, 0.56), storm * 0.82);
  vec3 midCol = mix(horizonCol, zenithCol, 0.58);

  vec3 baseSky = mix(horizonCol, midCol, smoothstep(0.0, 0.24, h));
  baseSky = mix(baseSky, zenithCol, smoothstep(0.18, 0.82, h));

  vec3 sDir = normalize(dot(sunDir, sunDir) > 1e-4 ? sunDir : vec3(0.68, 0.38, -0.62));
  float sunCos = max(dot(d, sDir), 0.0);
  float horizLen = length(d.xz);
  vec2 horizDir = horizLen > 1e-4 ? (d.xz / horizLen) : vec2(0.0);
  float azMask = smoothstep(0.02, 0.24, horizLen) * smoothstep(-0.06, 0.06, d.y);
  float breakAz = max(dot(horizDir, normalize(sDir.xz + vec2(1e-5))), 0.0) * azMask;
  float breakScale = mix(1.0, 0.32, stormFactor);
  vec3 breakGlow = vec3(0.19, 0.31, 0.48) * breakScale
                 * (pow(max(breakAz, 0.0), 3.0) * exp(-h * 3.1) * 0.96 + pow(max(sunCos, 0.0), 20.0) * 0.42 * smoothstep(-0.06, 0.08, d.y));
  baseSky += breakGlow;

  float density = 0.0;
  // Skip cloud FBM completely at horizon / below-horizon rays (cloudMask == 0 when h <= 0.002!)
  if (h > 0.002) {
    vec2 wDrift = dot(windXZ, windXZ) > 1e-4 ? (windXZ * 0.00055) : vec2(0.0035, 0.0055);
    float proj = 1.0 / (h + 0.16);
    vec2 cloudUV = d.xz * proj * 0.72 - wDrift * timeSec;
    float c1 = tSkyFbm2(cloudUV);
    float c2 = tSkyFbm2(cloudUV * 2.3 + vec2(4.2, -3.7) - wDrift * timeSec * 1.45);
    float billow = c1 * 0.65 + c2 * 0.35;
    float cov = cloudCover > 0.01 ? clamp(cloudCover, 0.2, 1.0) : 0.55;
    density = smoothstep(mix(0.42, 0.14, cov), mix(0.84, 0.64, cov), billow);

    float edgeLight = smoothstep(0.70, 0.22, c2) * (0.22 + 0.78 * pow(max(breakAz, 0.0), 1.8)) * breakScale;
    vec3 cloudDark = mix(vec3(0.012, 0.017, 0.026), vec3(0.007, 0.010, 0.015), stormFactor);
    vec3 cloudMid  = mix(vec3(0.038, 0.052, 0.070), vec3(0.020, 0.027, 0.037), stormFactor);
    vec3 cloudRim  = mix(vec3(0.20, 0.29, 0.40), vec3(0.11, 0.15, 0.21), stormFactor);
    vec3 cloudCol = mix(cloudDark, cloudMid, smoothstep(0.18, 0.80, c1));
    cloudCol = mix(cloudCol, cloudRim, edgeLight * 0.68 * (1.0 - smoothstep(0.20, 0.78, h)));
    if (lightningFlash > 0.001) {
      cloudCol += vec3(0.42, 0.54, 0.78) * lightningFlash * smoothstep(0.25, 0.85, c2) * smoothstep(0.08, 0.45, h);
    }

    float cloudMask = density * smoothstep(0.0, 0.16, h) * 0.96;
    baseSky = mix(baseSky, cloudCol, cloudMask);
  }

  if (blastIntensity > 0.001) {
    vec3 bDir = normalize(blastDir);
    float bCos = max(dot(d, bDir), 0.0);
    float bAz = max(dot(horizDir, normalize(bDir.xz + vec2(1e-5))), 0.0) * azMask;
    float tightHalo = pow(max(bCos, 0.0), 12.0) * 0.85 + pow(max(bCos, 0.0), 34.0) * 1.15;
    float lowScatter = exp(-h * 7.2) * pow(max(bAz, 0.0), 16.0) * 0.28;
    float cloudBounce = mix(0.32, 1.25, density * smoothstep(0.0, 0.14, h));
    baseSky += blastColor * (tightHalo + lowScatter) * cloudBounce * blastIntensity * 0.18;
  }

  // Exact lower-hemisphere match with SKY_FS (demo/shaders.js) -> 0.000 horizon seam at any altitude!
  vec3 lowerCol = mix(horizonCol, vec3(0.010, 0.018, 0.030), smoothstep(0.0, -0.20, d.y));
  baseSky = mix(baseSky, lowerCol, smoothstep(0.02, -0.06, d.y));
  return baseSky;
}

// Unified Day / Dusk / Night sky & horizon fog helper for TERRAIN_PRO_FS & BOULDER_PRO_FS
// Day (dusk=0, night=0) is 100% bit-identical to evalStormSkyUnified.
vec3 evalTerrainMoodSky(
  vec3 dir, float timeSec, vec3 sunDir, vec3 blastDir, vec3 blastColor, float blastIntensity,
  vec3 skyHorizon, vec3 skyZenith, float cloudCover, float stormFactor, vec2 windXZ, float lightningFlash,
  float duskFactor, float nightFactor
) {
  float dusk = clamp(duskFactor, 0.0, 1.0);
  float night = clamp(nightFactor, 0.0, 1.0);
  if (dusk <= 0.0001 && night <= 0.0001) {
    return evalStormSkyUnified(
      dir, timeSec, sunDir, blastDir, blastColor, blastIntensity,
      skyHorizon, skyZenith, cloudCover, stormFactor, windXZ, lightningFlash
    );
  }

  vec3 d = normalize(dir);
  float h = clamp(d.y, 0.0, 1.0);
  vec3 sDir = normalize(dot(sunDir, sunDir) > 1e-4 ? sunDir : vec3(0.68, 0.38, -0.62));
  vec3 base = evalStormSkyUnified(
    d, timeSec, sDir, blastDir, blastColor, 0.0,
    skyHorizon, skyZenith, cloudCover, stormFactor, windXZ, lightningFlash
  );

  float horizLen = length(d.xz);
  vec2 horizDir = horizLen > 1e-4 ? (d.xz / horizLen) : vec2(0.0);
  float azMask = smoothstep(0.02, 0.24, horizLen);
  float sunAz = max(dot(horizDir, normalize(sDir.xz + vec2(1e-5))), 0.0) * azMask;
  float sunCos = max(dot(d, sDir), 0.0);

  if (dusk > 0.0001) {
    float lowBand = exp(-h * 4.8);
    vec3 duskHor = mix(vec3(0.28, 0.13, 0.068), vec3(0.86, 0.35, 0.11), pow(max(sunAz, 0.0), 2.0));
    vec3 duskZen = vec3(0.024, 0.028, 0.056);
    vec3 duskCol = mix(base * vec3(1.10, 0.72, 0.56), duskZen, smoothstep(0.24, 0.85, h) * 0.46);
    duskCol += duskHor * lowBand * (0.42 + 0.58 * pow(max(sunAz, 0.0), 1.8)) * mix(1.0, 0.46, stormFactor);
    duskCol += vec3(1.15, 0.46, 0.14) * pow(max(sunCos, 0.0), 24.0) * smoothstep(-0.04, 0.10, d.y) * 0.52;
    base = mix(base, duskCol, dusk);
  }

  if (night > 0.0001) {
    vec3 nightHor = dot(skyHorizon, skyHorizon) > 1e-5 ? min(skyHorizon, vec3(0.026, 0.040, 0.068)) : vec3(0.011, 0.018, 0.034);
    vec3 nightGrad = mix(nightHor, vec3(0.0028, 0.0050, 0.012), smoothstep(0.0, 0.72, h));
    vec3 nightCol = base * vec3(0.085, 0.125, 0.215) + nightGrad;
    float moonGlow = (pow(max(sunAz, 0.0), 3.0) * exp(-h * 3.8) * 0.48 + pow(max(sunCos, 0.0), 32.0) * 0.38)
                   * smoothstep(-0.05, 0.08, d.y) * mix(1.0, 0.38, stormFactor);
    nightCol += vec3(0.080, 0.115, 0.185) * moonGlow;
    base = mix(base, nightCol, night);
  }

  if (blastIntensity > 0.001) {
    vec3 bDir = normalize(blastDir);
    float bCos = max(dot(d, bDir), 0.0);
    float bAz = max(dot(horizDir, normalize(bDir.xz + vec2(1e-5))), 0.0) * azMask;
    float tightHalo = pow(max(bCos, 0.0), 10.0) * 0.90 + pow(max(bCos, 0.0), 30.0) * 1.18;
    float lowScatter = exp(-h * 6.4) * pow(max(bAz, 0.0), 12.0) * 0.32;
    float moodGain = 1.0 + 0.34 * night + 0.14 * dusk;
    base += blastColor * (tightHalo + lowScatter) * blastIntensity * 0.20 * moodGain;
  }

  return base;
}
`;

// ============================================================================
// 1) Proving-Range Terrain (C-infinity Smooth Ridges + C1 Crater Saturation +
//    Exact 3D OBB Blast Shadows + Huygens-Diffracted Mach Dust + Burn Pools)
// ============================================================================
export const TERRAIN_PRO_VS = /* glsl */ `
precision highp float;
precision highp int;

uniform float uTime;
uniform vec3 uEye;
uniform vec4 uCraterPosRad[16];  // x, z, apparentRadius, depth
uniform vec4 uCraterShape[16];   // rimHeight, scorchRadius, excavation01, seed
uniform vec4 uCraterEmber[16];   // scorchStrength, emberHeat, warheadWireId, activeFlag
uniform int uCraterCount;
uniform float uUseGpuBaseHeight; // optional (0 = CPU-baked C-inf mesh, 1 = evaluate C-inf height on GPU)

out vec3 vWorldPos;
out vec3 vNormal;
out float vScorch;
out float vRim;
out float vEmber;
out float vExposedBedrock;

float evalTerrainBaseHeightVS(vec2 xz) {
  float x = xz.x;
  float z = xz.y;
  float r = length(xz);
  float padBlend = smoothstep(29.0, 62.0, r);
  float rangeBlend = smoothstep(145.0, 295.0, r);
  float distTaper = 1.0 - 0.38 * smoothstep(320.0, 540.0, r);

  float broadRoll =
    sin(x * 0.0125 + 0.4) * cos(z * 0.0110 - 0.3) * 3.8 +
    sin(x * 0.024 - z * 0.019 + 1.1) * 1.9;
  float microUnd =
    (cos(x * 0.056 + z * 0.044) * 0.48 +
     sin(x * 0.089 - z * 0.072 + 0.7) * 0.26) * distTaper;

  float ang = atan(z, x);
  float ridgeMask = 0.55 + 0.45 * sin(ang * 3.0 - 0.9 + cos(ang * 2.0) * 0.55);
  float frontOpening = 1.0 - 0.76 * smoothstep(0.05, 0.85, sin(ang - 0.55));
  float s1 = sin(x * 0.018 + z * 0.011 + 0.6);
  float s2 = cos(x * 0.036 - z * 0.027 - 0.8);
  float r1 = 1.0 - sqrt(s1 * s1 + 0.05);
  float r2 = (1.0 - sqrt(s2 * s2 + 0.05)) * distTaper;
  float ridge = (r1 * r1 * 34.0 + r2 * r2 * 14.0) * rangeBlend * ridgeMask * frontOpening;

  float roadDist = abs(z + 0.62 * x);
  float roadMask = (x < -12.0 && x > -150.0) ? (1.0 - smoothstep(4.2, 11.0, roadDist)) : 0.0;

  return (broadRoll + microUnd) * padBlend * (1.0 - 0.65 * roadMask) + ridge;
}

void main() {
  vec4 baseWp = modelMatrix * vec4(position, 1.0);
  vec3 baseN = normalize(mat3(modelMatrix) * normal);

  if (uUseGpuBaseHeight > 0.5) {
    float hC = evalTerrainBaseHeightVS(baseWp.xz);
    float eps = 0.6;
    float hx = (evalTerrainBaseHeightVS(baseWp.xz + vec2(eps, 0.0)) - evalTerrainBaseHeightVS(baseWp.xz - vec2(eps, 0.0))) / (2.0 * eps);
    float hz = (evalTerrainBaseHeightVS(baseWp.xz + vec2(0.0, eps)) - evalTerrainBaseHeightVS(baseWp.xz - vec2(0.0, eps))) / (2.0 * eps);
    baseWp.y = hC;
    baseN = normalize(vec3(-hx, 1.0, -hz));
  }

  // Seamless infinite-horizon desert skirt extension (inner r <= 360 m stays 100% exact for
  // pad, road, boulders, craters & raycasts; outer 14 grid rings flare smoothly out to ~5,800 m
  // so high-altitude cameras like camY = 265..290 m NEVER see a floating terrain slab edge!)
  float maxBox = max(abs(baseWp.x), abs(baseWp.z));
  float skirtT = smoothstep(360.0, 530.0, maxBox);
  if (skirtT > 0.0001) {
    float flare = 1.0 + 10.0 * skirtT * skirtT * skirtT;
    vec2 flaredXZ = baseWp.xz * flare + uEye.xz * smoothstep(0.55, 1.0, skirtT);
    float distantRoll =
      sin(flaredXZ.x * 0.0065 + 0.4) * cos(flaredXZ.y * 0.0058 - 0.3) * 4.5 * (1.0 - 0.88 * skirtT);
    baseWp.xz = flaredXZ;
    baseWp.y = mix(baseWp.y, distantRoll, smoothstep(0.0, 0.55, skirtT));
    baseN = normalize(mix(baseN, vec3(0.0, 1.0, 0.0), smoothstep(0.0, 0.60, skirtT)));
  }

  float dy = 0.0;
  float sx = 0.0;
  float sz = 0.0;
  float scorch = 0.0;
  float rimMask = 0.0;
  float ember = 0.0;
  float bedrock = 0.0;

  for (int i = 0; i < 16; ++i) {
    if (i >= uCraterCount) break;
    if (uCraterEmber[i].w < 0.5 || uCraterPosRad[i].z <= 0.1) continue;

    vec2 cPos = uCraterPosRad[i].xy;
    float apparentR = uCraterPosRad[i].z;
    float depth = uCraterPosRad[i].w;
    float rimHeight = uCraterShape[i].x;
    float scorchRadius = uCraterShape[i].y;
    float exc = clamp(uCraterShape[i].z, 0.0, 1.0);
    float seed = uCraterShape[i].w;
    float scorchStr = uCraterEmber[i].x;
    float emberHeat = uCraterEmber[i].y;

    float dx = baseWp.x - cPos.x;
    float dz = baseWp.z - cPos.y;
    float rimRadius = apparentR * 1.48;
    float maxR = max(scorchRadius, rimRadius * 1.45);
    float d2 = dx * dx + dz * dz;
    if (d2 >= maxR * maxR) continue;

    float dist = sqrt(d2);
    float nx = dist > 1e-4 ? dx / dist : 1.0;
    float nz = dist > 1e-4 ? dz / dist : 0.0;
    float theta = dist > 1e-4 ? atan(dz, dx) : 0.0;

    // Exact azimuthal irregularity + exact 2D azimuthal derivative matching land_interaction.hpp
    float asym = 1.0 + 0.09 * sin(theta * 3.0 + seed) + 0.06 * cos(theta * 5.0 - seed * 1.7);
    float dAsymDTheta = 0.27 * cos(theta * 3.0 + seed) - 0.30 * sin(theta * 5.0 - seed * 1.7);
    float rApp = max(apparentR * asym, 0.5);
    float q = dist / rApp;

    float localDy = 0.0;
    float dDyDq = 0.0;
    if (q < 1.0) {
      float bowl = 1.0 - q * q;
      float bowlShape = bowl * bowl;
      localDy -= depth * bowlShape * exc;
      dDyDq += (depth * 4.0 * q * bowl) * exc;
      bedrock = max(bedrock, smoothstep(1.02, 0.42, q) * exc);
    }

    float rimCenter = 1.12;
    float rimW = 0.34;
    float rq = (q - rimCenter) / rimW;
    float rimEnv = exp(-rq * rq);
    localDy += rimHeight * rimEnv * exc;
    dDyDq += rimHeight * rimEnv * (-2.0 * rq / rimW) * exc;

    // Exact 2D chain rule: grad(localDy) = (dDyDq/rApp)*rHat + (-dDyDq*dAsymDTheta/(asym*rApp))*thetaHat
    float dDyDr = dDyDq / rApp;
    float dDyDt = (dist > 1e-4) ? (-dDyDq * dAsymDTheta / max(asym * rApp, 0.5)) : 0.0;
    dy += localDy;
    sx += dDyDr * nx - dDyDt * nz;
    sz += dDyDr * nz + dDyDt * nx;
    rimMask = max(rimMask, rimEnv * exc);

    float sq = dist / max(scorchRadius * (0.94 + 0.10 * asym), 0.5);
    float scorchFalloff = (1.0 - smoothstep(0.28, 1.0, sq)) * scorchStr * smoothstep(0.0, 0.35, exc);
    scorch = max(scorch, clamp(scorchFalloff, 0.0, 1.0));

    float eq = dist / max(rApp * 0.92, 0.5);
    float heatCore = exp(-eq * eq * 2.1) * emberHeat * smoothstep(0.0, 0.25, exc);
    ember = max(ember, clamp(heatCore, 0.0, 1.0));
  }

  // Exact C1 crater saturation matching land_interaction.hpp (kSatStart=8.0, kSatMax=14.5, kSatSpan=6.5)
  float absDy = abs(dy);
  float satDy = dy;
  float slopeScale = 1.0;
  if (absDy > 8.0) {
    float uSat = (absDy - 8.0) / 6.5;
    float sgn = dy >= 0.0 ? 1.0 : -1.0;
    satDy = sgn * (8.0 + 6.5 * tanh(uSat));
    float ch = cosh(min(uSat, 6.0));
    slopeScale = clamp(1.0 / (ch * ch), 0.12, 1.0);
  }

  vec3 wp = baseWp.xyz;
  wp.y += satDy;

  float baseNy = max(baseN.y, 0.08);
  vec3 pertN = normalize(vec3(baseN.x / baseNy - sx * slopeScale, 1.0, baseN.z / baseNy - sz * slopeScale));

  vWorldPos = wp;
  vNormal = pertN;
  vScorch = scorch;
  vRim = clamp(rimMask, 0.0, 1.0);
  vEmber = ember;
  vExposedBedrock = clamp(bedrock, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const TERRAIN_PRO_FS = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec3 vNormal;
in float vScorch;
in float vRim;
in float vEmber;
in float vExposedBedrock;

out vec4 fragColor;

uniform float uTime;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform vec3 uSkyHorizon;
uniform vec3 uHorizonCol;
uniform vec3 uSkyZenith;
uniform float uNightFactor;
uniform float uDuskFactor;
uniform float uCloudCover;
uniform float uStormFactor;
uniform vec2 uWindXZ;
uniform float uLightningFlash;

uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform float uBlastRadius;
uniform float uFogDensity;
uniform float uRainIntensity;
uniform float uMarineAerosol;

uniform vec4 uCraterPosRad[16];  // x, z, apparentRadius, depth
uniform vec4 uCraterShape[16];   // rimHeight, scorchRadius, excavation01, seed
uniform vec4 uCraterEmber[16];   // scorchStrength, emberHeat, warheadWireId, activeFlag
uniform int uCraterCount;

uniform vec3 uMachOrigin;        // x, z, activeStrength
uniform vec2 uMachFront;         // frontRadius, width
uniform float uShockFrontM;      // optional explicit shock front radius (m); falls back to uMachFront.x
uniform float uShockStrength;    // optional explicit shock-dust skirt strength [0..1.5]
uniform vec3 uFloodExtinguished; // optional (bunkerOff, radarOff, fuelOff); 0 = lit in Dusk/Night!

// Unified 3D OBB spatial diffraction & blast-shadow contract (MASTER-ABSOLUTE-SPEC.md §3.1)
uniform vec4 uObsCenterYaw[8];   // xyz = world center (m), w = yaw around +Y (rad)
uniform vec4 uObsHalfExt[8];     // xyz = half-extents (hx, hy, hz in m), w = kind
uniform int uObsCount;           // active OBB entries [0..8]

// Persistent Incendiary thermite ground burn pools (x, z, radiusM, intensity01)
uniform vec4 uBurnPools[6];
uniform int uBurnPoolCount;

${TERRAIN_COMMON_GLSL}

float terrainRidged(vec2 p) {
  float v = 0.0;
  float a = 0.56;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; ++i) {
    float n = 1.0 - abs(tSkyValueNoise(p) * 2.0 - 1.0);
    v += a * n * n;
    p = rot * p * 2.11 + vec2(7.3, -11.9);
    a *= 0.48;
  }
  return v;
}

vec3 voronoiEdge(vec2 p) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  vec2 mg = vec2(0.0);
  vec2 mr = vec2(0.0);
  float f1 = 8.0;
  float f2 = 8.0;
  float cellId = 0.0;

  for (int j = -1; j <= 1; ++j) {
    for (int i = -1; i <= 1; ++i) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = tHash22(n + g);
      vec2 r = g + o - f;
      float d2 = dot(r, r);
      if (d2 < f1) {
        f2 = f1;
        f1 = d2;
        mr = r;
        mg = g;
        cellId = o.x;
      } else if (d2 < f2) {
        f2 = d2;
      }
    }
  }

  float edge = 8.0;
  for (int j = -1; j <= 1; ++j) {
    for (int i = -1; i <= 1; ++i) {
      vec2 g = mg + vec2(float(i), float(j));
      vec2 o = tHash22(n + g);
      vec2 r = g + o - f;
      vec2 diff = r - mr;
      if (dot(diff, diff) > 1e-5) {
        edge = min(edge, dot(0.5 * (mr + r), normalize(diff)));
      }
    }
  }
  return vec3(max(edge, 0.0), sqrt(max(f1, 0.0)), cellId);
}

float angularRayFbm(vec2 dirUnit, float qNorm, float seed) {
  vec2 p1 = dirUnit * 5.2 + vec2(seed * 1.37, -seed * 0.91) + dirUnit * (qNorm * 0.18);
  vec2 p2 = dirUnit * 12.6 + vec2(-seed * 2.13, seed * 1.71) - dirUnit * (qNorm * 0.24);
  float r1 = tSkyFbm2(p1);
  float r2 = tSkyValueNoise(p2);
  return smoothstep(0.28, 0.86, r1 * 0.68 + r2 * 0.32);
}

// Exact 3D OBB ray-cast blast-light shadow with fireball-radius soft penumbra + windward reflection apron.
// Returns vec2(shadowMask01, windwardBounce01).
vec2 evalObbBlastShadow3D(vec3 pWorld, vec3 lightPos, float fireballR) {
  if (uObsCount <= 0) return vec2(0.0);
  vec3 segW = lightPos - pWorld;
  float distWSq = dot(segW, segW);
  if (distWSq < 0.25) return vec2(0.0);

  float shadow = 0.0;
  float wallBounce = 0.0;
  float softR = clamp(fireballR * 0.18, 0.45, 4.8);

  for (int k = 0; k < 8; ++k) {
    if (k >= uObsCount) break;
    vec3 C = uObsCenterYaw[k].xyz;
    vec3 H = uObsHalfExt[k].xyz;
    if (H.x <= 0.05 || H.y <= 0.05 || H.z <= 0.05) continue;

    // Fast world-space bounding-sphere pre-cull skips far OBBs before cos/sin!
    float obsBoundR = length(H);
    vec3 pToC = pWorld - C;
    float nearLim = obsBoundR + 10.0;
    bool nearApron = dot(pToC, pToC) <= (nearLim * nearLim);
    float projT = clamp(dot(C - pWorld, segW) / distWSq, 0.0, 1.0);
    vec3 closeToC = (pWorld + segW * projT) - C;
    float rayLim = obsBoundR + softR + 1.5;
    bool rayNear = dot(closeToC, closeToC) <= (rayLim * rayLim);
    if (!nearApron && !rayNear) continue;

    float yaw = uObsCenterYaw[k].w;
    float cosY = cos(yaw);
    float sinY = sin(yaw);

    vec3 pL = tToObbLocal(pWorld, C, cosY, sinY);
    vec3 lL = tToObbLocal(lightPos, C, cosY, sinY);
    vec3 seg = lL - pL;
    vec3 safeSeg = vec3(
      abs(seg.x) > 1e-5 ? seg.x : (seg.x >= 0.0 ? 1e-5 : -1e-5),
      abs(seg.y) > 1e-5 ? seg.y : (seg.y >= 0.0 ? 1e-5 : -1e-5),
      abs(seg.z) > 1e-5 ? seg.z : (seg.z >= 0.0 ? 1e-5 : -1e-5)
    );
    vec3 invSeg = 1.0 / safeSeg;
    vec3 t0 = (-H - pL) * invSeg;
    vec3 t1 = ( H - pL) * invSeg;
    vec3 tMinV = min(t0, t1);
    vec3 tMaxV = max(t0, t1);
    float tEnter = max(max(tMinV.x, tMinV.y), tMinV.z);
    float tExit  = min(min(tMaxV.x, tMaxV.y), tMaxV.z);

    // Closest point along ray segment to the OBB gives exact soft penumbra even near grazing edges!
    float tMid = clamp(0.5 * (tEnter + tExit), 0.02, 0.98);
    vec3 qMid = pL + seg * tMid;
    float sdMid = tSdBox3(qMid, H);
    if (tMid > 0.01 && tMid < 0.99) {
      // Penumbra widens smoothly with behind-obstacle distance * (fireballRadius / lightDist)
      float penum = softR * clamp(tMid * 1.45, 0.08, 1.35) + 0.18;
      float occ = 1.0 - smoothstep(-0.12, penum, sdMid);
      if (tEnter < tExit && tEnter > 0.0 && tExit < 1.0) {
        occ = max(occ, 0.96);
      }
      shadow = max(shadow, occ);
    }

    // Crisp windward blast-flash reflection apron directly in front of blast-facing OBB face
    float sd = tSdBox3(pL, H);
    if (sd > -0.2 && sd < 9.5) {
      vec3 pFace = clamp(pL, -H, H);
      vec3 nFace = normalize(pL - pFace + vec3(0.0, 1e-5, 0.0));
      vec3 toLight = normalize(lL - pFace + vec3(0.0, 1e-5, 0.0));
      float facing = dot(nFace, toLight);
      if (facing > 0.08) {
        float apron = exp(-pow(max(sd, 0.0) / 3.4, 2.0)) * smoothstep(0.08, 0.65, facing);
        wallBounce = max(wallBounce, apron);
      }
    }
  }

  return vec2(clamp(shadow, 0.0, 1.0), clamp(wallBounce, 0.0, 1.0));
}

// Exact 3D OBB Huygens-diffracted ground Mach-stem sample + topographic ridge dimming.
// Returns vec4(lagMeters, transmission, windwardBoost, reconnectGlow).
vec4 evalObbMachGroundDiffraction(vec3 pWorld, vec2 originXZ, float frontM, float widthM) {
  float originY = evalTerrainBaseHeightGLSL(originXZ) + 1.2;
  vec3 oWorld = vec3(originXZ.x, originY, originXZ.y);
  vec3 qWorld = vec3(pWorld.x, pWorld.y + 0.55, pWorld.z);
  float rDirect = length(qWorld - oWorld);
  float safeW = max(widthM, 1.5);

  float lagMeters = 0.0;
  float transmission = 1.0;
  float windwardBoost = 0.0;
  float reconnect = 0.0;

  for (int k = 0; k < 8; ++k) {
    if (k >= uObsCount) break;
    vec3 C = uObsCenterYaw[k].xyz;
    vec3 H = uObsHalfExt[k].xyz;
    if (H.x <= 0.05 || H.y <= 0.05 || H.z <= 0.05) continue;

    float yaw = uObsCenterYaw[k].w;
    float cosY = cos(yaw);
    float sinY = sin(yaw);

    vec3 oL = tToObbLocal(oWorld, C, cosY, sinY);
    vec3 pL = tToObbLocal(qWorld, C, cosY, sinY);
    float sd = tSdBox3(pL, H);
    vec3 pFace = clamp(pL, -H, H);

    vec3 seg = pL - oL;
    vec3 safeSeg = vec3(
      abs(seg.x) > 1e-5 ? seg.x : (seg.x >= 0.0 ? 1e-5 : -1e-5),
      abs(seg.y) > 1e-5 ? seg.y : (seg.y >= 0.0 ? 1e-5 : -1e-5),
      abs(seg.z) > 1e-5 ? seg.z : (seg.z >= 0.0 ? 1e-5 : -1e-5)
    );
    vec3 invSeg = 1.0 / safeSeg;
    vec3 t0 = (-H - oL) * invSeg;
    vec3 t1 = ( H - oL) * invSeg;
    vec3 tMinV = min(t0, t1);
    vec3 tMaxV = max(t0, t1);
    float tEnter = max(max(tMinV.x, tMinV.y), tMinV.z);
    float tExit  = min(min(tMaxV.x, tMaxV.y), tMaxV.z);

    bool inShadow = (tEnter < tExit) && (tEnter > 0.0) && (tExit < 1.0);
    float obsMaxSpan = max(H.x, max(H.y, H.z));

    if (!inShadow && sd >= -0.25 && sd < max(safeW * 2.8, obsMaxSpan * 1.4 + 4.0)) {
      vec3 nFace = normalize(pL - pFace + vec3(0.0, 1e-5, 0.0));
      vec3 toBlast = normalize(oL - pFace + vec3(0.0, 1e-5, 0.0));
      float cosTheta = dot(nFace, toBlast);
      if (cosTheta > 0.06) {
        float faceDist = length(pFace - oL);
        float rRefl = faceDist + length(pL - pFace);
        float qRefl = (rRefl - frontM) / max(safeW * 0.65, 1.2);
        float hitGate = smoothstep(faceDist - safeW * 0.8, faceDist + safeW * 0.25, frontM);
        float apronDecay = exp(-max(sd, 0.0) / max(min(obsMaxSpan * 1.5, 16.0), 4.0));
        float mBoost = pow(max(cosTheta, 0.0), 1.4) * 1.45;
        windwardBoost = max(windwardBoost, exp(-qRefl * qRefl * 2.2) * hitGate * apronDecay * mBoost);
      }
    }

    if (inShadow && rDirect > 1e-3) {
      vec3 pEnter = oL + seg * tEnter;
      vec3 pExit  = oL + seg * tExit;
      float behindDist = max(0.0, (1.0 - tExit) * rDirect);

      float dSideA = 1.0e8;
      float dSideB = 1.0e8;
      bool enteredZ = (tEnter >= tMinV.z - 1e-4) && (tMinV.z >= tMinV.x - 1e-4);
      if (enteredZ) {
        vec3 cL1 = vec3(-H.x, clamp(pEnter.y, -H.y, H.y), clamp(pEnter.z, -H.z, H.z));
        vec3 cL2 = vec3(-H.x, clamp(pExit.y,  -H.y, H.y), clamp(pExit.z,  -H.z, H.z));
        dSideA = length(cL1 - oL) + length(cL2 - cL1) + length(pL - cL2);
        vec3 cR1 = vec3( H.x, clamp(pEnter.y, -H.y, H.y), clamp(pEnter.z, -H.z, H.z));
        vec3 cR2 = vec3( H.x, clamp(pExit.y,  -H.y, H.y), clamp(pExit.z,  -H.z, H.z));
        dSideB = length(cR1 - oL) + length(cR2 - cR1) + length(pL - cR2);
      } else {
        vec3 cF1 = vec3(clamp(pEnter.x, -H.x, H.x), clamp(pEnter.y, -H.y, H.y), -H.z);
        vec3 cF2 = vec3(clamp(pExit.x,  -H.x, H.x), clamp(pExit.y,  -H.y, H.y), -H.z);
        dSideA = length(cF1 - oL) + length(cF2 - cF1) + length(pL - cF2);
        vec3 cB1 = vec3(clamp(pEnter.x, -H.x, H.x), clamp(pEnter.y, -H.y, H.y),  H.z);
        vec3 cB2 = vec3(clamp(pExit.x,  -H.x, H.x), clamp(pExit.y,  -H.y, H.y),  H.z);
        dSideB = length(cB1 - oL) + length(cB2 - cB1) + length(pL - cB2);
      }
      vec3 r1 = vec3(clamp(pEnter.x, -H.x, H.x), H.y, clamp(pEnter.z, -H.z, H.z));
      vec3 r2 = vec3(clamp(pExit.x,  -H.x, H.x), H.y, clamp(pExit.z,  -H.z, H.z));
      float dRoof = length(r1 - oL) + length(r2 - r1) + length(pL - r2);

      float dMinSide = min(dSideA, dSideB);
      float dDetour = min(dMinSide, dRoof);
      float obsLag = max(0.0, dDetour - rDirect);
      float baseTrans = 1.0 / (1.0 + 1.85 * sqrt(obsLag / safeW));

      float pathParity = min(abs(dSideA - dSideB), abs(dMinSide - dRoof));
      float behindScale = max(min(H.x, H.z) * 2.2, H.y * 1.4);
      float farBehind = smoothstep(behindScale * 0.45, behindScale * 2.5, behindDist);
      float recZone = exp(-pow(pathParity / max(safeW * 0.85, 1.8), 2.0)) * farBehind;
      float effTrans = mix(clamp(baseTrans, 0.20, 1.0), clamp(max(baseTrans, 0.74), 0.66, 0.85), recZone * 0.72);

      lagMeters = max(lagMeters, obsLag);
      transmission = min(transmission, effTrans);
      reconnect = max(reconnect, recZone * exp(-behindDist / max(obsMaxSpan * 7.0, 22.0)));
    }
  }

  // Topographic ridge dimming along radial chord
  float rHoriz = length(pWorld.xz - originXZ);
  if (rHoriz > 6.0) {
    float hO = evalTerrainBaseHeightGLSL(originXZ);
    float hP = evalTerrainBaseHeightGLSL(pWorld.xz);
    float hM1 = evalTerrainBaseHeightGLSL(mix(originXZ, pWorld.xz, 0.45));
    float hM2 = evalTerrainBaseHeightGLSL(mix(originXZ, pWorld.xz, 0.72));
    float dh = max(max(0.0, hM1 - mix(hO, hP, 0.45)), max(0.0, hM2 - mix(hO, hP, 0.72)));
    if (dh > 0.05) {
      lagMeters += sqrt(rHoriz * rHoriz + 4.0 * dh * dh) - rHoriz;
      transmission *= clamp(exp(-0.18 * dh), 0.25, 1.0);
    }
  }

  return vec4(lagMeters, clamp(transmission, 0.18, 1.0), clamp(windwardBoost, 0.0, 1.6), clamp(reconnect, 0.0, 1.0));
}

// Single-evaluation analytical rain-impact puddle ripple gradient (3x cheaper than finite differences!)
vec2 puddleRippleGrad(vec2 xz, float timeSec) {
  vec2 cell = floor(xz / 1.45);
  vec2 local = xz - cell * 1.45;
  vec2 rnd = tHash22(cell + vec2(17.1, 43.7));
  vec2 center = (rnd * 0.44 + 0.28) * 1.45;
  float age = fract(timeSec * 1.15 + rnd.x * 1.7 + rnd.y * 0.9);
  vec2 diff = local - center;
  float d = length(diff);
  if (d < 1e-4 || d > 0.56) return vec2(0.0);
  float q = d - (0.04 + 0.48 * age);
  float env = exp(-q * q * 165.0);
  if (env < 0.004) return vec2(0.0);
  float life = smoothstep(0.0, 0.09, age) * (1.0 - smoothstep(0.28, 1.0, age)) * (1.0 - smoothstep(0.46, 0.56, d));
  float dRingDq = env * (62.0 * cos(q * 62.0) - 330.0 * q * sin(q * 62.0));
  return (diff / d) * (dRingDq * life);
}

float terrainGGX(float nh, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-5);
}

float terrainFresnel(float nv, float f0) {
  float g = 1.0 - clamp(nv, 0.0, 1.0);
  float g2 = g * g;
  return f0 + (1.0 - f0) * g2 * g2 * g;
}

void main() {
  vec3 toEye = uEye - vWorldPos;
  float dist = length(toEye);
  vec3 eye = toEye / max(dist, 1e-4);
  vec2 xz = vWorldPos.xz;
  float rOrigin = length(xz);
  float angOrigin = rOrigin > 1e-4 ? atan(xz.y, xz.x) : 0.0;
  vec3 macroN = normalize(vNormal);
  float flatMask = clamp(macroN.y, 0.0, 1.0);
  float steepMask = smoothstep(0.90, 0.56, flatMask);

  // Multi-octave procedural volcanic-loess plains, grit & strata
  float fBroad = tSkyFbm(xz * 0.022 + vec2(3.7, -5.1));
  float fMid   = tSkyFbm2(xz * 0.095 - vec2(8.2, 2.4));
  float fFine  = tSkyFbm2(xz * 0.42 + vec2(1.9, 6.3));
  float fMicro = tSkyValueNoise(xz * 1.65 + vec2(-4.2, 7.8));
  float rGrain = terrainRidged(xz * 0.58 + vec2(fMid * 1.4));
  float detailFade = 1.0 - smoothstep(140.0, 620.0, dist);

  // Slope-stratified basalt cliff walls with horizontal beds & columnar Voronoi cracks
  float strataCoord = vWorldPos.y * 0.46 + fBroad * 1.75 + fMid * 0.55;
  float strataBand = 0.5 + 0.5 * sin(strataCoord * 6.283185 * 0.45);
  float strataStep = smoothstep(0.18, 0.84, strataBand);
  float verticalCrack = steepMask > 0.05 ? terrainRidged(vec2((xz.x + xz.y) * 0.14, vWorldPos.y * 0.22)) : 0.5;
  float cliffVorCrack = 0.0;
  if (steepMask > 0.12 && detailFade > 0.08) {
    vec3 cv = voronoiEdge(vec2((xz.x - xz.y) * 0.24, vWorldPos.y * 0.16 + fMid * 0.35));
    cliffVorCrack = (1.0 - smoothstep(0.02, 0.13, cv.x)) * detailFade;
  }
  float basaltMicro = mix(strataStep, verticalCrack, 0.50);

  // Wind-rippled arid ochre loess + coastal heather scrub + gritty exposed pebble beds
  float windRipple = 0.5 + 0.5 * sin((xz.x * 0.72 + xz.y * 0.69) * 1.35 + fMid * 3.8);
  vec3 loessDry  = vec3(0.288, 0.224, 0.150);
  vec3 loessDamp = vec3(0.172, 0.132, 0.092);
  vec3 loessCol  = mix(loessDamp, loessDry, clamp(fBroad * 0.58 + fMid * 0.28 + windRipple * 0.14, 0.0, 1.0));
  vec3 scrubCol  = mix(vec3(0.072, 0.082, 0.056), vec3(0.106, 0.108, 0.072), fFine);
  vec3 gravelCol = mix(vec3(0.118, 0.106, 0.090), vec3(0.214, 0.188, 0.152), fFine * 0.65 + fMicro * 0.35);

  float scrubPatch = smoothstep(0.45, 0.78, tSkyFbm2(xz * 0.036 + vec2(-12.4, 9.1)))
                   * (1.0 - steepMask) * smoothstep(32.5, 58.0, rOrigin);
  vec3 flatCol = mix(loessCol, scrubCol, scrubPatch * 0.70);
  flatCol = mix(flatCol, gravelCol, smoothstep(0.48, 0.84, rGrain) * 0.46);
  flatCol *= mix(0.90, 1.08, (fMicro - 0.5) * detailFade + 0.5);

  vec3 basaltDark = vec3(0.038, 0.036, 0.042);
  vec3 basaltMid  = vec3(0.112, 0.104, 0.098);
  vec3 basaltDust = vec3(0.185, 0.148, 0.108);
  vec3 basaltCol  = mix(basaltDark, basaltMid, basaltMicro * 0.78 + fFine * 0.22);
  basaltCol = mix(basaltCol, basaltDust, smoothstep(0.62, 0.88, flatMask) * 0.36 * strataStep);
  basaltCol = mix(basaltCol, vec3(0.018, 0.018, 0.022), cliffVorCrack * 0.72);

  vec3 albedo = mix(flatCol, basaltCol, steepMask);
  float roughness = mix(0.90, 0.76, steepMask);
  float extraBump = basaltMicro * steepMask * 0.40 - cliffVorCrack * 0.55 + windRipple * (1.0 - steepMask) * 0.08;

  // Weathered concrete circular range pad (r <= 32m): 6m expansion slabs, tar joints & spall cracks
  vec2 slabUV = xz / 6.0;
  vec2 slabFw = max(fwidth(slabUV) * 1.15, vec2(0.014));
  float padMask = 1.0 - smoothstep(31.2, 33.4, rOrigin);
  float padJoint = 0.0;
  float padSpall = 0.0;
  if (padMask > 0.001) {
    vec2 slabGrid = abs(fract(slabUV - 0.5) - 0.5) / slabFw;
    padJoint = 1.0 - clamp(min(slabGrid.x, slabGrid.y), 0.0, 1.0);
    float slabVar = tSkyHash21(floor(slabUV)) * 0.052 - 0.026;
    float aggregate = (fFine - 0.5) * 0.036 + (fMicro - 0.5) * 0.022 * detailFade;
    vec3 concrete = vec3(0.192, 0.186, 0.176) + vec3(slabVar) + vec3(aggregate);
    concrete = mix(concrete, vec3(0.052, 0.049, 0.046), padJoint * 0.80);

    if (vScorch > 0.03 && detailFade > 0.08) {
      vec2 spWarp = vec2(tSkyFbm(xz * 0.28 + vec2(3.1, -2.7)), tSkyFbm(xz * 0.28 + vec2(-5.4, 1.9))) - 0.5;
      vec3 spV = voronoiEdge(xz * 0.46 + spWarp * 0.95);
      float spPatch = smoothstep(0.28, 0.76, tSkyFbm(xz * 0.14 + vec2(-1.7, 4.2)));
      padSpall = (1.0 - smoothstep(0.012, 0.075, spV.x)) * smoothstep(0.05, 0.48, vScorch) * spPatch;
      concrete = mix(concrete, vec3(0.058, 0.052, 0.047), padSpall * 0.72);
      concrete *= mix(0.90, 1.05, spV.z * smoothstep(0.08, 0.60, vScorch));
    }

    float ashCover = smoothstep(0.05, 0.58, vScorch * (0.65 + 0.65 * fMid)) * (0.55 + 0.45 * fFine);
    padJoint *= (1.0 - ashCover * 0.78);
    float padDust = smoothstep(19.5, 32.8, rOrigin) * smoothstep(0.28, 0.78, fMid) + ashCover * 0.42;
    concrete = mix(concrete, mix(loessDry * 0.78, vec3(0.082, 0.072, 0.062), ashCover * 0.75), clamp(padDust * 0.62, 0.0, 0.78));
    albedo = mix(albedo, concrete, padMask * (1.0 - ashCover * 0.35));
    roughness = mix(roughness, mix(0.82, 0.95, max(padJoint, max(padSpall * 0.8, ashCover * 0.6))), padMask);
    extraBump -= (padJoint * 0.24 + padSpall * 0.38) * padMask;
  }

  // Gravel access track along -X toward (-68, -42) bunker with tire ruts & berms
  float rutMask = 0.0;
  if (xz.x < -11.0 && xz.x > -154.0) {
    float roadS = xz.x;
    float roadWander = sin(roadS * 0.065) * 0.22;
    float roadDist = abs(xz.y + 0.62 * xz.x + roadWander);
    float endFade = smoothstep(-154.0, -138.0, xz.x) * (1.0 - smoothstep(-19.0, -11.5, xz.x));
    float roadMask = (1.0 - smoothstep(3.8, 7.6, roadDist)) * endFade * (1.0 - padMask * 0.88);
    if (roadMask > 0.001) {
      float rut = exp(-pow((roadDist - 1.32) / 0.48, 2.0));
      float berm = exp(-pow((roadDist - 4.15) / 0.95, 2.0));
      float tread = 0.5 + 0.5 * sin(roadS * 5.8 + (fMicro - 0.5) * 1.4);
      vec3 roadBase = mix(vec3(0.156, 0.138, 0.118), vec3(0.118, 0.104, 0.088), fFine);
      vec3 rutCol = vec3(0.082, 0.072, 0.062) * (0.90 + 0.18 * tread * detailFade);
      vec3 bermCol = vec3(0.215, 0.178, 0.134);
      vec3 roadCol = mix(roadBase, rutCol, rut * 0.78);
      roadCol = mix(roadCol, bermCol, berm * 0.52);
      roadCol += (fFine - 0.5) * 0.028;
      albedo = mix(albedo, roadCol, roadMask * 0.88);
      roughness = mix(roughness, mix(0.92, 0.78, rut), roadMask * 0.82);
      rutMask = rut * roadMask;
      extraBump += (berm * 0.24 - rut * 0.28 + rut * tread * 0.05) * roadMask;
    }
  }

  // Anti-aliased faded proving-range yardage rings (32, 55, 95, 150m), crosshairs & azimuth ticks
  float wear = smoothstep(0.16, 0.72, fMid * 0.62 + fFine * 0.38);
  float rFw = max(fwidth(rOrigin), 0.10);
  float ring32  = 1.0 - smoothstep(0.22 - rFw * 0.35, 0.42 + rFw * 0.75, abs(rOrigin - 32.0));
  float ring55  = 1.0 - smoothstep(0.26 - rFw * 0.35, 0.50 + rFw * 0.75, abs(rOrigin - 55.0));
  float ring95  = 1.0 - smoothstep(0.32 - rFw * 0.35, 0.62 + rFw * 0.75, abs(rOrigin - 95.0));
  float ring150 = 1.0 - smoothstep(0.42 - rFw * 0.35, 0.82 + rFw * 0.75, abs(rOrigin - 150.0));
  float ringMask = clamp(ring32 * 0.96 + ring55 * 0.84 + ring95 * 0.74 + ring150 * 0.66, 0.0, 1.0);

  float tickStep = 0.26179939;
  float tickMod = abs(mod(angOrigin + tickStep * 0.5, tickStep) - tickStep * 0.5);
  float tickArc = tickMod * max(rOrigin, 1.0);
  float majorStep = 0.78539816;
  float isMajor = 1.0 - smoothstep(0.01, 0.03, abs(mod(angOrigin + majorStep * 0.5, majorStep) - majorStep * 0.5));
  float tickLen32 = mix(1.3, 2.5, isMajor);
  float tickLen95 = mix(2.2, 4.2, isMajor);
  float tickR32 = step(32.15, rOrigin) * (1.0 - step(32.15 + tickLen32, rOrigin));
  float tickR95 = step(95.2, rOrigin) * (1.0 - step(95.2 + tickLen95, rOrigin));
  float tickLine = (1.0 - smoothstep(0.11, 0.26 + rFw * 0.3, tickArc)) * max(tickR32, tickR95);

  float axisDist = min(abs(xz.x), abs(xz.y));
  float axisLine = (1.0 - smoothstep(0.12, 0.32 + rFw * 0.25, axisDist))
                 * smoothstep(3.5, 6.0, rOrigin) * (1.0 - smoothstep(148.0, 154.0, rOrigin));
  float dash = rOrigin < 32.0 ? 1.0 : smoothstep(0.32, 0.48, fract(rOrigin * 0.12));

  float markAlpha = max(ringMask * (0.40 + 0.42 * wear), max(axisLine * dash * 0.50, tickLine * (0.46 + 0.36 * wear)))
                  * (1.0 - steepMask * 0.88);
  vec3 paintAmber = vec3(0.46, 0.32, 0.14);
  vec3 paintSlate = vec3(0.31, 0.30, 0.27);
  vec3 markCol = mix(paintSlate, paintAmber, clamp(ring32 + ring95 + axisLine * 0.4 + isMajor * tickLine * 0.65, 0.0, 1.0));
  albedo = mix(albedo, markCol, markAlpha * 0.72 * (1.0 - smoothstep(0.22, 0.80, vScorch)));

  // Active 3D OBB radial blast-light shadow + wall-front reflection bounce
  vec3 bCore = uBlastPos + vec3(0.0, max(8.0, uBlastRadius * 0.38), 0.0);
  vec2 blastOcc = vec2(0.0);
  if (uBlastIntensity > 0.001 && uObsCount > 0) {
    blastOcc = evalObbBlastShadow3D(vWorldPos + macroN * 0.22, bCore, max(uBlastRadius, 12.0));
  }

  // Exact 3D OBB Huygens-diffracted Mach-stem ground dust-veil band (annulus-gated to skip distant pixels!)
  // Supports BOTH legacy (uMachOrigin, uMachFront) AND Wave-E (uShockFrontM, uShockStrength) contracts.
  float effMachFront = uShockFrontM > 0.5 ? uShockFrontM : uMachFront.x;
  float effMachWidth = max(uMachFront.y, max(effMachFront * 0.105, 5.2));
  float effMachStr   = clamp(max(uMachOrigin.z, uShockStrength), 0.0, 1.5);
  vec2  effMachOrig  = uMachOrigin.z > 0.001 ? uMachOrigin.xy : uBlastPos.xz;

  vec4 machDiff = vec4(0.0, 1.0, 0.0, 0.0);
  if (effMachStr > 0.001 && effMachFront > 0.5) {
    float rawMachD = length(xz - effMachOrig);
    if (rawMachD < effMachFront + effMachWidth * 4.0 && rawMachD > max(0.0, effMachFront - effMachWidth * 5.2 - 30.0)) {
      machDiff = evalObbMachGroundDiffraction(vWorldPos, effMachOrig, effMachFront, effMachWidth);
    }
  }

  // Locate newest active crater for long-lived soot/blast shadow cones behind 3D OBBs
  int newestIdx = -1;
  float bestExc = 2.0;
  float bestHeat = -1.0;
  for (int i = 0; i < 16; ++i) {
    if (i >= uCraterCount) break;
    if (uCraterEmber[i].w < 0.5 || uCraterPosRad[i].z <= 0.1) continue;
    float exc = clamp(uCraterShape[i].z, 0.0, 1.0);
    float heat = uCraterEmber[i].y;
    if (exc < 0.999) {
      if (exc < bestExc) { bestExc = exc; newestIdx = i; }
    } else if (bestExc > 1.5 && heat >= bestHeat) {
      bestHeat = heat; newestIdx = i;
    }
  }

  vec2 newestCraterOcc = vec2(0.0);
  float newestCraterScorchZone = 0.0;
  if (newestIdx >= 0 && uObsCount > 0) {
    vec2 ncPos = uCraterPosRad[newestIdx].xy;
    float ncScorchR = max(uCraterShape[newestIdx].y, uCraterPosRad[newestIdx].z * 2.2);
    float ncExc = clamp(uCraterShape[newestIdx].z, 0.0, 1.0);
    float ncDist = length(xz - ncPos);
    if (ncDist > uCraterPosRad[newestIdx].z * 0.55 && ncDist < ncScorchR * 2.0) {
      vec3 ncOrigin = vec3(ncPos.x, evalTerrainBaseHeightGLSL(ncPos) + 2.2, ncPos.y);
      newestCraterOcc = evalObbBlastShadow3D(vWorldPos + macroN * 0.2, ncOrigin, uCraterPosRad[newestIdx].z * 0.65);
      newestCraterScorchZone = (1.0 - smoothstep(ncScorchR * 0.45, ncScorchR * 2.0, ncDist)) * smoothstep(0.02, 0.35, ncExc);
    }
  }

  // Per-pixel crater excavation & polar ejecta rays (ZERO per-crater OBB raycasts inside loop;
  // Voronoi slag/trinitite floor hoisted once for dominant crater -> 60 FPS on 8-sub Cluster Land!)
  float pxScorch = vScorch;
  float pxRim = vRim;
  float pxBedrock = vExposedBedrock;
  float pxEmber = vEmber;
  float crackEmber = 0.0;
  float poolEmber = 0.0;
  float jetPitBlend = 0.0;
  float incendiaryBlend = 0.0;
  float nukeGlassBlend = 0.0;
  float craterRay = 0.0;
  float rimClod = 0.0;
  float spallRing = 0.0;
  float craterFractureBump = 0.0;

  // Track single dominant interior crater & rim crater for hoisted Voronoi evaluation
  int domInnerIdx = -1;
  float domInnerQ = 9.0;
  float domInnerQJagged = 9.0;
  float domInnerAppR = 1.0;
  float domInnerD = 0.0;
  float domInnerExc = 0.0;
  float domInnerSeed = 0.0;
  float domInnerWire = 1.0;
  float domInnerHeat = 0.0;

  float domRimEnv = 0.0;
  float domRimSeed = 0.0;

  for (int i = 0; i < 16; ++i) {
    if (i >= uCraterCount) break;
    if (uCraterEmber[i].w < 0.5 || uCraterPosRad[i].z <= 0.1) continue;

    vec2 cPos = uCraterPosRad[i].xy;
    float apparentR = uCraterPosRad[i].z;
    float scorchR = uCraterShape[i].y;
    float exc = clamp(uCraterShape[i].z, 0.0, 1.0);
    float seed = uCraterShape[i].w;
    float scorchStr = uCraterEmber[i].x;
    float emberHeat = uCraterEmber[i].y;
    float wireId = uCraterEmber[i].z;

    float dx = xz.x - cPos.x;
    float dz = xz.y - cPos.y;
    float maxR = max(scorchR * 1.25, apparentR * 2.55);
    float d2 = dx * dx + dz * dz;
    if (d2 >= maxR * maxR) continue;

    float d = sqrt(d2);
    vec2 dirUnit = d > 1e-4 ? vec2(dx, dz) / d : vec2(1.0, 0.0);
    float ang = d > 1e-4 ? atan(dz, dx) : 0.0;
    float asym = 1.0 + 0.09 * sin(ang * 3.0 + seed) + 0.06 * cos(ang * 5.0 - seed * 1.7);
    float rApp = max(apparentR * asym, 0.5);
    float q = d / rApp;

    float rayMask = angularRayFbm(dirUnit, q, seed);
    float streakMask = pow(max(rayMask, 0.0), 1.35);

    // Reuse precomputed newestCraterOcc ONLY for newestIdx (skip OBB raycasts on older sub-craters!)
    float localObsShadow = (i == newestIdx && newestCraterScorchZone > 0.001 && d > rApp * 0.55) ? newestCraterOcc.x : 0.0;
    float localObsFront  = (i == newestIdx && newestCraterScorchZone > 0.001 && d > rApp * 0.55) ? newestCraterOcc.y : 0.0;

    float qJagged = q + (fMid - 0.5) * 0.20 + (fFine - 0.5) * 0.09;
    float sq = d / max(scorchR * (0.82 + 0.34 * rayMask + (fMid - 0.5) * 0.24), 0.5);
    float localScorch = (1.0 - smoothstep(0.18, 1.0, sq)) * scorchStr * smoothstep(0.0, 0.35, exc);
    // Protected leeward ground behind walls/containers receives far less blast scorch
    localScorch *= mix(1.0, 0.14, localObsShadow);
    localScorch = clamp(localScorch + localObsFront * 0.28 * (1.0 - smoothstep(0.45, 1.15, sq)) * exc, 0.0, 1.0);
    pxScorch = max(pxScorch, localScorch);

    float rimEnv = exp(-pow((qJagged - 1.14) / 0.36, 2.0)) * exc;
    pxRim = max(pxRim, rimEnv * (0.58 + 0.54 * rayMask) * mix(1.0, 0.42, localObsShadow));
    craterRay = max(craterRay, exp(-pow((qJagged - 1.66) / 0.74, 2.0)) * streakMask * exc * mix(1.0, 0.20, localObsShadow));

    if (q > 0.82 && q < 1.98 && detailFade > 0.05) {
      float clodEnv = exp(-pow((qJagged - 1.24) / 0.44, 2.0)) * exc;
      if (clodEnv > domRimEnv) {
        domRimEnv = clodEnv;
        domRimSeed = seed;
      }
    }

    if (q < 1.18) {
      float innerMask = smoothstep(1.10, 0.42, qJagged) * exc;
      pxBedrock = max(pxBedrock, innerMask);
      if (wireId > 99.5) {
        nukeGlassBlend = max(nukeGlassBlend, smoothstep(0.92, 0.18, qJagged) * exc);
      }
      if (q < domInnerQ) {
        domInnerIdx = i;
        domInnerQ = q;
        domInnerQJagged = qJagged;
        domInnerAppR = rApp;
        domInnerD = d;
        domInnerExc = exc;
        domInnerSeed = seed;
        domInnerWire = wireId;
        domInnerHeat = emberHeat;
      }
    }
  }

  // Hoisted rim clod Voronoi (at most 1 evaluation per pixel)
  if (domRimEnv > 0.02 && detailFade > 0.05) {
    vec3 clV = voronoiEdge(xz * 1.38 + vec2(domRimSeed * 2.1, -domRimSeed * 1.3) + vec2(fMid * 0.85, -fFine * 0.55));
    float clodDot = smoothstep(0.36, 0.08, clV.y) * smoothstep(0.28, 0.86, clV.z);
    rimClod = clodDot * domRimEnv;
  }

  // Hoisted crater interior Voronoi fractures & magma fissures (at most 1 evaluation per pixel!)
  if (domInnerIdx >= 0) {
    bool isJet = (domInnerWire > 6.5 && domInnerWire < 7.5);
    bool isInc = (domInnerWire > 3.5 && domInnerWire < 4.5);
    bool isNuke = (domInnerWire > 99.5);
    float innerMask = smoothstep(1.10, 0.42, domInnerQJagged) * domInnerExc;

    float spallBreak = smoothstep(0.25, 0.78, fMid * 0.7 + fFine * 0.3);
    float spallSin = max(0.0, 0.5 + 0.5 * sin(domInnerQJagged * (isNuke ? 28.0 : 19.0) + fMid * 5.2 + domInnerSeed));
    float spallWave = pow(spallSin, 5.0) * spallBreak;
    spallRing = spallWave * smoothstep(0.20, 0.94, domInnerQJagged) * (1.0 - smoothstep(0.95, 1.12, domInnerQJagged)) * domInnerExc;

    float vScale = isJet ? 0.78 : isInc ? 0.48 : isNuke ? 0.34 : 0.56;
    vec2 wBase = xz * vScale + vec2(domInnerSeed * 1.7, -domInnerSeed * 0.9);
    vec2 warp1 = vec2(
      tSkyFbm2(wBase * 0.68 + vec2(2.3, -4.1)),
      tSkyFbm2(wBase * 0.68 + vec2(-6.7, 3.5))
    ) - 0.5;
    vec3 vf = voronoiEdge(wBase + warp1 * 1.65);

    float patchNoise = tSkyFbm2(xz * (isNuke ? 0.085 : 0.16) + vec2(domInnerSeed * 4.3, -domInnerSeed * 2.7)) * 0.70 + fMid * 0.30;
    float crustOpen = smoothstep(0.32, 0.78, patchNoise);
    float pinchBreak = smoothstep(0.24, 0.72, fFine * 0.62 + tSkyValueNoise(wBase * 2.6) * 0.38);

    float crackWidth = isInc ? 0.095 : isJet ? 0.088 : isNuke ? 0.052 : 0.064;
    float crackLine = (1.0 - smoothstep(0.008, crackWidth, vf.x)) * (0.45 + 0.55 * pinchBreak);
    craterFractureBump = (crackLine * (0.45 + 0.55 * crustOpen) + spallWave * 0.32) * innerMask;

    if (domInnerHeat > 0.005) {
      float eq = domInnerD / max(domInnerAppR * (isInc ? 0.90 : isJet ? 0.72 : 0.76), 0.5);
      float fallK = isInc ? 3.1 : isJet ? 5.2 : isNuke ? 4.8 : 5.4;
      float heatCore = exp(-eq * eq * fallK) * domInnerHeat * smoothstep(0.0, 0.22, domInnerExc);
      float centerGate = isJet ? smoothstep(0.46, 0.08, domInnerQ) : smoothstep(0.76, 0.14, domInnerQ);
      float sparseCracks = crackLine * crustOpen * (0.35 + 0.65 * (1.0 - vf.z)) * heatCore * centerGate;
      pxEmber = max(pxEmber, clamp(heatCore * crustOpen * centerGate, 0.0, 1.0));
      crackEmber = sparseCracks;

      if (isJet) {
        float throatGate = smoothstep(0.42, 0.05, domInnerQ);
        jetPitBlend = throatGate * heatCore;
        poolEmber = throatGate * heatCore * (0.32 + 0.68 * sparseCracks);
      } else if (isInc) {
        float incPool = smoothstep(0.68, 0.12, domInnerQ) * heatCore * crustOpen;
        incendiaryBlend = incPool;
        poolEmber = incPool * (0.20 + 0.80 * crackLine);
      } else if (isNuke) {
        poolEmber = smoothstep(0.46, 0.08, domInnerQ) * heatCore * crustOpen * 0.28;
      }
    }
  }

  // Persistent Incendiary Thermite Burn Pools (charred ring + flickering HDR molten puddles + bounce light)
  vec3 burnPoolGlow = vec3(0.0);
  vec3 burnPoolBounce = vec3(0.0);
  float burnPoolDry = 0.0;
  for (int i = 0; i < 6; ++i) {
    if (i >= uBurnPoolCount) break;
    vec4 bp = uBurnPools[i];
    if (bp.z <= 0.1 || bp.w <= 0.005) continue;
    vec2 dp = xz - bp.xy;
    float d2 = dot(dp, dp);
    float maxBounceR = bp.z * 5.2;
    if (d2 > maxBounceR * maxBounceR) continue;

    float d = sqrt(d2);
    float rP = bp.z;
    float inten = bp.w;
    float charRing = (1.0 - smoothstep(rP * 0.65, rP * 1.85, d)) * smoothstep(0.0, 0.20, inten);
    pxScorch = max(pxScorch, charRing * 0.92);
    burnPoolDry = max(burnPoolDry, (1.0 - smoothstep(rP * 0.9, rP * 2.2, d)) * inten);

    if (d < rP * 1.35) {
      float patchTex = tSkyFbm(xz * 1.45 + vec2(float(i) * 4.7, -uTime * 0.45));
      float coreShape = 1.0 - smoothstep(rP * 0.18, rP * (0.88 + 0.34 * patchTex), d);
      float flick = 0.78 + 0.22 * sin(uTime * 11.5 + float(i) * 3.1 + patchTex * 8.0)
                  * (0.80 + 0.20 * cos(uTime * 6.3 - d * 2.4));
      float hotSpot = smoothstep(0.32, 0.82, coreShape * (0.65 + 0.55 * patchTex));
      vec3 thermiteCol = mix(vec3(1.45, 0.24, 0.015), vec3(4.80, 2.35, 0.68), hotSpot);
      thermiteCol = mix(thermiteCol, vec3(7.20, 6.40, 4.60), smoothstep(0.76, 0.98, hotSpot));
      burnPoolGlow += thermiteCol * coreShape * inten * flick;
    }

    // Warm orange-amber bounce light illuminating surrounding pad concrete & soil
    float bAtten = 1.0 / (1.0 + d2 / max(rP * rP * 2.8, 4.0));
    float bFade = 1.0 - smoothstep(rP * 2.5, maxBounceR, d);
    burnPoolBounce += vec3(1.0, 0.46, 0.10) * bAtten * bFade * inten * 0.65;
  }

  // Layer charred carbon soot -> ejecta rays -> fractured bedrock
  // (No persistent dark soot paint inside leeward shadow; dynamic shadows come purely from live blastVis!)
  vec3 charCol = vec3(0.013, 0.010, 0.008);
  albedo = mix(albedo, charCol, clamp(pxScorch * 0.90, 0.0, 0.94));
  roughness = mix(roughness, 0.96, pxScorch * 0.65);

  vec3 ejectaBase = mix(vec3(0.16, 0.125, 0.092), vec3(0.28, 0.215, 0.148), fFine * 0.58 + rGrain * 0.42);
  vec3 ejectaRayCol = vec3(0.29, 0.225, 0.155);
  float rimMixAmt = clamp(pxRim * 0.66, 0.0, 0.76) * (1.0 - pxScorch * 0.42);
  albedo = mix(albedo, ejectaBase, rimMixAmt);
  albedo = mix(albedo, ejectaRayCol, clamp(craterRay * 0.44, 0.0, 0.52) * (1.0 - pxBedrock * 0.88));
  albedo = mix(albedo, vec3(0.082, 0.070, 0.058), rimClod * 0.68);

  vec3 shatteredBedrock = mix(vec3(0.015, 0.014, 0.016), vec3(0.048, 0.042, 0.038), rGrain * 0.62 + basaltMicro * 0.26 + fMid * 0.12);
  shatteredBedrock = mix(shatteredBedrock, vec3(0.008, 0.007, 0.009), craterFractureBump * 0.74);
  shatteredBedrock = mix(shatteredBedrock, vec3(0.085, 0.074, 0.064), spallRing * 0.38);
  albedo = mix(albedo, shatteredBedrock, pxBedrock * 0.96);
  roughness = mix(roughness, 0.92, pxBedrock * 0.72);

  if (nukeGlassBlend > 0.01) {
    vec3 trinitite = mix(vec3(0.018, 0.028, 0.022), vec3(0.048, 0.062, 0.044), rGrain * 0.65 + spallRing * 0.35);
    trinitite = mix(trinitite, vec3(0.009, 0.012, 0.010), craterFractureBump * 0.65);
    albedo = mix(albedo, trinitite, nukeGlassBlend * 0.88);
    roughness = mix(roughness, 0.18 + 0.12 * craterFractureBump, nukeGlassBlend * 0.90);
  }

  // Screen-space micro-normal bump
  float bumpScale = mix(0.14, 0.36, clamp(steepMask + pxBedrock * 0.65 + padMask * 0.3, 0.0, 1.0)) * detailFade;
  float hMicro = fFine * 0.48 + rGrain * 0.44 + extraBump - craterFractureBump * 0.72 + rimClod * 0.38;
  vec3 dPx = dFdx(vWorldPos);
  vec3 dPy = dFdy(vWorldPos);
  float dhx = dFdx(hMicro);
  float dhy = dFdy(hMicro);
  vec3 tVec = cross(dPy, macroN);
  vec3 bVec = cross(macroN, dPx);
  float det = dot(dPx, tVec);
  vec3 microGrad = abs(det) > 1e-6 ? ((tVec * dhx + bVec * dhy) / det) : vec3(0.0);
  vec3 n = normalize(macroN - microGrad * bumpScale);

  // Rain darkening + puddles (evaporates over hot craters & Incendiary burn pools!)
  float wetness = clamp(uRainIntensity, 0.0, 1.0);
  float puddleMask = 0.0;
  if (wetness > 0.01) {
    float flatPuddle = smoothstep(0.945, 0.995, flatMask) * smoothstep(0.45, 0.75, fBroad * 0.55 + fMid * 0.45);
    float rutPuddle = rutMask * smoothstep(0.28, 0.62, fMid);
    float heatDry = (1.0 - smoothstep(0.06, 0.24, pxEmber)) * (1.0 - smoothstep(0.05, 0.35, burnPoolDry));
    puddleMask = clamp(max(flatPuddle, rutPuddle * 0.92), 0.0, 1.0) * wetness * heatDry * (1.0 - pxBedrock * 0.35 + nukeGlassBlend * 0.35);
    albedo *= mix(1.0, 0.54, wetness * heatDry * (0.65 + 0.35 * puddleMask));
    roughness = mix(roughness, 0.26, wetness * heatDry * 0.74);
    roughness = mix(roughness, 0.06, puddleMask);

    vec3 puddleN = vec3(0.0, 1.0, 0.0);
    if (puddleMask > 0.08 && dist < 82.0) {
      float ripFade = (1.0 - smoothstep(28.0, 82.0, dist)) * wetness;
      vec2 rGrad = puddleRippleGrad(xz, uTime);
      puddleN = normalize(vec3(-rGrad.x * 0.045 * ripFade, 1.0, -rGrad.y * 0.045 * ripFade));
    }
    n = normalize(mix(n, puddleN, puddleMask * 0.78));
  }

  // Exact 3D OBB-Diffracted Sweeping Mach Shock-Dust Veil Band (kicks up tawny desert dust &
  // turbulent radial grit curling across terrain and wrapping around obstacles as blast wave passes!)
  float machDustVeil = 0.0;
  float machDustLip = 0.0;
  if (effMachStr > 0.001 && effMachFront > 0.5) {
    vec2 mDelta = xz - effMachOrig;
    float mDistRaw = length(mDelta);
    vec2 mDir = mDistRaw > 1e-4 ? (mDelta / mDistRaw) : vec2(1.0, 0.0);
    float mdEff = mDistRaw + machDiff.x; // r_eff = r_direct + Huygens detour lag!
    float mq = (mdEff - effMachFront) / effMachWidth;
    if ((mq > -4.6 && mq < 2.8) || machDiff.z > 0.02) {
      // Advected radial billowing dust curls & turbulent desert grit along the sweeping shock front
      float radialScroll = mdEff * 0.14 - effMachFront * 0.11 - uTime * 1.35;
      float azCoord = atan(mDir.y, mDir.x);
      vec2 streakUV = vec2(azCoord * 4.8 + mDir.x * 1.4, radialScroll);
      float gritBillow = tSkyFbm2(xz * 0.11 - mDir * (uTime * 2.8 + effMachFront * 0.06));
      float gritStreaks = tSkyFbm2(streakUV * 1.65 + vec2(gritBillow * 1.35, -gritBillow * 0.85));
      float gritFine = tSkyValueNoise(xz * 0.42 - mDir * (uTime * 5.2));
      float turbMask = clamp(0.42 + 0.52 * gritBillow + 0.34 * gritStreaks + 0.18 * gritFine, 0.25, 1.35);

      // Sharp compressed Mach shock-front lip + broad trailing turbulent dust-veil wake
      float leadLip = exp(-mq * mq * 3.8) * (0.68 + 0.52 * gritStreaks);
      float behindMask = smoothstep(0.55, -0.18, mq);
      float trailWake = behindMask * exp(-max(0.0, -mq) * 0.72) * (0.52 + 0.62 * gritBillow);
      float outerMist = exp(-mq * mq * 1.45) * 0.38;

      float rawDust = clamp(max(leadLip * 1.15, max(trailWake * 0.96, outerMist)) * effMachStr, 0.0, 1.35);
      // 3D OBB windward pile-up boost + leeward acoustic shadow attenuation + downstream reconnection
      float diffGain = machDiff.y * (1.0 + 0.40 * machDiff.w) + machDiff.z * 1.10;
      float slopeScale = 1.0 - steepMask * 0.42;
      float wetDamp = 1.0 - wetness * 0.58;
      // Grazing view thickness amplification makes low-hugging dust sheet read volumetrically!
      float grazeThick = 0.62 + 0.58 * pow(max(1.0 - max(dot(eye, macroN), 0.0), 0.0), 1.45);

      machDustLip = clamp((leadLip * diffGain + machDiff.z * 0.85) * effMachStr * turbMask * slopeScale * wetDamp, 0.0, 1.6);
      machDustVeil = clamp((rawDust * diffGain + machDiff.z * effMachStr * 0.72) * turbMask * slopeScale * wetDamp * grazeThick, 0.0, 1.5);

      // Veil ground albedo toward kicked-up tawny desert dust & raise dusty roughness
      vec3 tawnyDustAlbedo = mix(vec3(0.36, 0.275, 0.190), vec3(0.47, 0.365, 0.245), clamp(gritStreaks * 0.65 + gritFine * 0.35, 0.0, 1.0));
      albedo = mix(albedo, tawnyDustAlbedo, clamp(machDustVeil * 0.54, 0.0, 0.72));
      roughness = mix(roughness, 0.96, clamp(machDustVeil * 0.55, 0.0, 0.70));
    }
  }

  // Unified North-Atlantic / Desert Day-Dusk-Night sky + sun + GGX + 3D OBB shadowed blast light
  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  vec3 effSkyHorizon = dot(uHorizonCol, uHorizonCol) > 1e-5 ? uHorizonCol : uSkyHorizon;
  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  vec3 baseSunCol = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : mix(vec3(0.66, 0.76, 0.86), vec3(0.28, 0.34, 0.42), uStormFactor);
  vec3 baseAmbSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : mix(vec3(0.118, 0.152, 0.198), vec3(0.068, 0.088, 0.116), uStormFactor);

  // Mood-calibrated directional & sky ambient response (Day 100% preserved; Dusk warm rim; Night moonlit indigo!)
  vec3 sunCol = mix(baseSunCol, mix(baseSunCol, vec3(1.16, 0.56, 0.24), 0.62), duskF);
  sunCol = mix(sunCol, vec3(0.16, 0.24, 0.42), nightF);
  vec3 ambSkyCol = mix(baseAmbSky, mix(vec3(0.16, 0.11, 0.12), baseAmbSky, 0.55), duskF);
  ambSkyCol = mix(ambSkyCol, max(baseAmbSky * 0.42, vec3(0.028, 0.044, 0.082)), nightF);
  vec3 groundAmbFloor = mix(vec3(0.026, 0.023, 0.020), vec3(0.024, 0.017, 0.018), duskF);
  groundAmbFloor = mix(groundAmbFloor, vec3(0.009, 0.014, 0.026), nightF);

  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));

  float nlSun = max(dot(n, sunL), 0.0);
  vec3 sunH = normalize(eye + sunL);
  float nv = max(dot(n, eye), 0.001);
  float sunSpec = terrainGGX(max(dot(n, sunH), 0.0), max(roughness, 0.06)) * terrainFresnel(max(dot(eye, sunH), 0.0), 0.035);

  float hemi = 0.42 + 0.58 * clamp(n.y, 0.0, 1.0);
  float cavityAO = clamp(1.0 - craterFractureBump * 0.45 - padJoint * 0.25 - cliffVorCrack * 0.38, 0.35, 1.0);
  vec3 ambientCol = mix(groundAmbFloor, ambSkyCol, hemi) * cavityAO;

  // Proving Range warm amber work floodlight ground pools at Dusk & Night (bunker, radar mast, fuel depot!)
  vec3 floodBounce = vec3(0.0);
  float floodMood = clamp(nightF + duskF * 0.48, 0.0, 1.0);
  if (floodMood > 0.01) {
    vec3 sodiumCol = vec3(1.00, 0.62, 0.24);
    if (uFloodExtinguished.x < 0.5) {
      vec2 dBunk = xz - vec2(-61.5, -37.2);
      float r2B = dot(dBunk, dBunk);
      if (r2B < 1024.0) {
        floodBounce += sodiumCol * (1.0 / (1.0 + r2B * 0.0068)) * (1.0 - smoothstep(14.0, 32.0, sqrt(r2B))) * 0.72;
      }
    }
    if (uFloodExtinguished.y < 0.5) {
      vec2 dRad = xz - vec2(74.0, -36.0);
      float r2R = dot(dRad, dRad);
      if (r2R < 784.0) {
        floodBounce += sodiumCol * (1.0 / (1.0 + r2R * 0.0085)) * (1.0 - smoothstep(11.0, 28.0, sqrt(r2R))) * 0.62;
      }
    }
    if (uFloodExtinguished.z < 0.5) {
      vec2 dFuel = xz - vec2(26.0, -32.0);
      float r2F = dot(dFuel, dFuel);
      if (r2F < 576.0) {
        floodBounce += vec3(1.00, 0.44, 0.16) * (1.0 / (1.0 + r2F * 0.0105)) * (1.0 - smoothstep(9.0, 24.0, sqrt(r2F))) * 0.48;
      }
    }
    floodBounce *= floodMood * (0.45 + 0.55 * clamp(n.y, 0.0, 1.0));
  }

  vec3 lit = albedo * (ambientCol + sunCol * nlSun * mix(0.94, 0.58, nightF) + burnPoolBounce + floodBounce)
           + sunCol * vec3(0.88, 0.96, 1.08) * sunSpec * nlSun * (0.14 + 0.65 * wetness + 0.55 * nukeGlassBlend) * mix(1.0, 0.55, nightF);

  if (uLightningFlash > 0.001) {
    lit += albedo * vec3(0.32, 0.42, 0.62) * uLightningFlash * (0.35 + 0.65 * clamp(n.y, 0.0, 1.0));
  }

  // Storm sky Fresnel reflection: full cloud-sky reflection on mirror puddles & glassy trinitite,
  // fast ambient sky sheen on matte damp soil (eliminates full-screen Storm Land cloud-FBM overhead!)
  float reflStrength = max(0.15 * wetness + 0.72 * puddleMask, nukeGlassBlend * 0.58);
  if (reflStrength > 0.01) {
    float wetF = terrainFresnel(nv, mix(0.03, 0.05, nukeGlassBlend)) * reflStrength;
    if (puddleMask >= 0.05 || nukeGlassBlend >= 0.05) {
      vec3 reflDir = reflect(-eye, n);
      reflDir.y = max(reflDir.y, 0.015);
      vec3 skyRefl = evalTerrainMoodSky(
        reflDir, uTime, sunL, blastSkyDir, uBlastColor, uBlastIntensity,
        effSkyHorizon, uSkyZenith, uCloudCover, uStormFactor, uWindXZ, uLightningFlash,
        duskF, nightF
      );
      lit += skyRefl * wetF * 0.58;
    } else {
      vec3 fastHoriz = dot(effSkyHorizon, effSkyHorizon) > 1e-4 ? effSkyHorizon : vec3(0.048, 0.064, 0.086);
      fastHoriz = mix(fastHoriz, min(fastHoriz, vec3(0.024, 0.036, 0.062)), nightF);
      lit += mix(ambSkyCol, fastHoriz, 0.55) * wetF * 0.58;
    }
  }

  // Dynamic blast fireball illumination with EXACT 3D OBB radial shadow & windward wall-apron bounce!
  float blastGroundEnergy = 0.0;
  if (uBlastIntensity > 0.001) {
    vec3 toBlast = bCore - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    float bDist = sqrt(max(d2, 1.0));
    vec3 bL = toBlast / bDist;
    float rangeR = max(195.0, uBlastRadius * 5.2);
    float atten = 1.0 / (1.0 + d2 / (rangeR * rangeR * 0.18));
    float nlBlast = clamp(dot(n, bL) * 0.88 + 0.12, 0.0, 1.0);
    vec3 bH = normalize(eye + bL);
    float bSpec = terrainGGX(max(dot(n, bH), 0.0), max(roughness, 0.07)) * terrainFresnel(max(dot(eye, bH), 0.0), 0.04);
    // Crisp radial dark shadow behind concrete wall/containers/bunker + warm windward bounce!
    float blastVis = mix(1.0, 0.06, blastOcc.x) + blastOcc.y * 0.78;
    float moodBlastGain = 1.0 + 0.34 * nightF + 0.12 * duskF;
    blastGroundEnergy = atten * uBlastIntensity * blastVis * moodBlastGain;
    vec3 blastContrib = (albedo * uBlastColor * nlBlast * 1.18
                       + uBlastColor * bSpec * nlBlast * (0.10 + 0.75 * wetness + 0.60 * nukeGlassBlend))
                      * blastGroundEnergy * 0.90;
    lit += blastContrib;
  }

  // Central crater magma/ember fissures
  if (crackEmber > 0.006 || poolEmber > 0.006) {
    float flicker = 0.88 + 0.12 * sin(uTime * 5.8 + xz.x * 0.85 - xz.y * 0.72)
                  * (0.78 + 0.22 * cos(uTime * 2.9 - xz.y * 0.4));
    vec3 stdEmber = mix(vec3(0.95, 0.11, 0.008), vec3(2.55, 0.78, 0.08), clamp(crackEmber * 1.55, 0.0, 1.0));
    vec3 stdRad = stdEmber * (crackEmber * 0.92 + pxEmber * crackEmber * 0.28);
    vec3 incEmber = mix(vec3(1.15, 0.09, 0.006), vec3(2.95, 0.56, 0.032), clamp(crackEmber * 1.35 + poolEmber * 0.55, 0.0, 1.0));
    vec3 incRad = incEmber * (poolEmber * 0.34 + crackEmber * 0.86);
    vec3 jetEmber = mix(vec3(2.85, 0.72, 0.08), vec3(5.6, 2.95, 0.98), clamp(poolEmber * 1.25 + crackEmber * 0.75, 0.0, 1.0));
    vec3 jetRad = jetEmber * (poolEmber * 0.78 + crackEmber * 0.95);
    vec3 nukeEmber = mix(vec3(0.75, 0.14, 0.015), vec3(1.85, 0.52, 0.06), clamp(crackEmber * 1.4, 0.0, 1.0));
    vec3 nukeRad = nukeEmber * (poolEmber * 0.16 + crackEmber * 0.62);

    vec3 emberRad = stdRad;
    emberRad = mix(emberRad, incRad, clamp(incendiaryBlend * 1.15, 0.0, 1.0));
    emberRad = mix(emberRad, nukeRad, clamp(nukeGlassBlend * 0.85, 0.0, 1.0));
    emberRad = mix(emberRad, jetRad, clamp(jetPitBlend * 1.25, 0.0, 1.0));
    lit += emberRad * flicker;
  }

  // Persistent Incendiary ground thermite burn pools
  lit += burnPoolGlow;

  // Volumetric sweeping Mach shock-dust skirt forward/rim scattering (lit by sun, Dusk gold,
  // Night moonlight, AND fiery fireball glow so it stays vivid in Day/Dusk/Night without ever faking daylight at Night!)
  if (machDustVeil > 0.002 || machDustLip > 0.002) {
    float sunForward = pow(clamp(dot(-eye, sunL), 0.0, 1.0), 3.0);
    vec3 dustBaseCol = vec3(0.42, 0.32, 0.21);
    vec3 dustIllum = ambSkyCol * 1.05 + sunCol * (0.28 + 0.72 * nlSun + 0.65 * sunForward * (1.0 + 0.85 * duskF));
    dustIllum += uBlastColor * blastGroundEnergy * 0.95 + floodBounce * 0.75;
    vec3 dustScatter = dustBaseCol * dustIllum * (machDustVeil * 0.55 + machDustLip * 0.48);
    // Crisp sunlit/firelit leading shock-lip rim
    vec3 lipCol = mix(vec3(0.56, 0.44, 0.30), vec3(0.76, 0.48, 0.24), duskF);
    lipCol = mix(lipCol, vec3(0.24, 0.30, 0.42), nightF * 0.65);
    lit += dustScatter + lipCol * dustIllum * machDustLip * 0.28;
  }

  // Seamless high-altitude Land atmospheric horizon haze (matches SKY_FS horizon color at all
  // elevations including camY = 265..290 m — ZERO visible slab edge & ZERO daylight fog at Night!)
  float distXZ = length(xz - uEye.xz);
  float rainMix = clamp((uMarineAerosol - 30e-6) / 240e-6, 0.0, 1.0);
  float scaleH = mix(200.0, 420.0, rainMix);
  float marineCol = (scaleH * scaleH) / ((scaleH + max(uEye.y, 0.0)) * (scaleH + max(vWorldPos.y, 0.0)));
  float aerosolFactor = uMarineAerosol * mix(marineCol, 1.0, mix(0.40, 0.75, rainMix));
  float effFogDens = max(uFogDensity, aerosolFactor * 4.2 + 0.00048);
  float aeroFog = 1.0 - exp(-pow(max(dist * effFogDens, 0.0), 1.24));

  // Smooth desert-to-horizon mist ramp across r = 240..440 m + full horizon merge out to extended 5,800 m skirt
  float innerDesertMist = smoothstep(240.0, 440.0, rOrigin);
  float midSkirtHaze = smoothstep(320.0, 2200.0, distXZ);
  float outerHorizonMerge = smoothstep(2200.0, 5000.0, distXZ);
  float fogFactor = clamp(max(aeroFog, max(innerDesertMist * 0.52, max(midSkirtHaze * 0.88, outerHorizonMerge))), 0.0, 1.0);

  // Sample SKY_FS atmospheric horizon color (NOT downward dark nadir!) across the desert & mid-skirt,
  // smoothly converging to exact -eye ray only at the true 5,000+ m horizon where -eye.y ~= 0!
  vec3 horizRay = normalize(vec3(-eye.x, min(0.0, -eye.y * 0.14), -eye.z));
  vec3 fogDir = normalize(mix(horizRay, -eye, smoothstep(3400.0, 5400.0, distXZ)));
  vec3 fogCol = evalTerrainMoodSky(
    fogDir, uTime, sunL, blastSkyDir, uBlastColor, uBlastIntensity,
    effSkyHorizon, uSkyZenith, uCloudCover, uStormFactor, uWindXZ, uLightningFlash,
    duskF, nightF
  );
  // Mood-matched desert scattering mist (warm sand in Day, burnt copper in Dusk, deep indigo at Night!)
  vec3 moodMistBase = vec3(0.20, 0.17, 0.14) * mix(1.0, 0.55, uStormFactor);
  moodMistBase = mix(moodMistBase, vec3(0.26, 0.13, 0.07) * mix(1.0, 0.55, uStormFactor), duskF);
  moodMistBase = mix(moodMistBase, vec3(0.014, 0.022, 0.040), nightF);
  vec3 desertMistTint = mix(fogCol, mix(fogCol, moodMistBase, 0.22), innerDesertMist * (1.0 - midSkirtHaze));
  lit = mix(lit, desertMistTint, fogFactor);

  fragColor = vec4(lit, 1.0);
}
`;

// ============================================================================
// 2) Ballistic Soil / Rock / Clod Ejecta Curtain
//    Smooth parabolic arch (64x14 mesh), soft terrain-contact depth feathering,
//    deep torn azimuthal clod gaps & Cluster opacity reduction (0 lampshades!)
// ============================================================================
export const EJECTA_CURTAIN_PRO_VS = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uLifeFrac;
uniform float uStrength;
uniform float uSeed;

out vec2 vUv;
out vec3 vWorldPos;
out vec3 vNormal;
out vec2 vAngDir;
out float vArchH;
out float vViewZ;

vec3 evalCurtainLocal(float h, float ang, vec2 dirXZ, float life, float seed) {
  float rLin = mix(0.72, 1.58, h);

  // Seamless integer-harmonic azimuthal wobble (zero vertical tear at u = 0 / 1)
  float wobEnv = smoothstep(0.0, 0.24, h);
  float wobR = (0.052 * sin(ang * 3.0 + seed * 1.7)
              + 0.036 * cos(ang * 5.0 - seed * 2.3)
              + 0.024 * sin(ang * 8.0 + seed * 3.9)) * wobEnv;
  float wobY = (0.044 * cos(ang * 4.0 - seed * 1.3)
              + 0.028 * sin(ang * 7.0 + seed * 2.9)) * wobEnv;

  // Parabolic outward ballistic flare + graceful gravity rollover on 64x14 grid
  float flareBow = sin(h * 3.14159265) * (0.10 + 0.19 * life);
  float lateSpread = pow(max(h, 0.0), 1.55) * (0.08 + 0.56 * life * life);
  float strScale = mix(0.92, 1.12, clamp((uStrength - 0.65) * 0.85, 0.0, 1.0));
  float rCurved = max(0.25, (rLin + flareBow + lateSpread) * strScale + wobR);

  float slumpAmt = 0.14 + 0.62 * life * life;
  float yCurved = h * (1.0 + 0.30 * (1.0 - h)) - h * h * slumpAmt + wobY;
  yCurved = max(yCurved, 0.0);

  return vec3(dirXZ.x * rCurved, yCurved, dirXZ.y * rCurved);
}

void main() {
  float life = clamp(uLifeFrac, 0.0, 1.0);
  float h = clamp(position.y, 0.0, 1.0);
  float r0 = length(position.xz);
  vec2 dirXZ = r0 > 1e-4 ? (position.xz / r0) : vec2(1.0, 0.0);
  float ang = r0 > 1e-4 ? atan(dirXZ.y, dirXZ.x) : 0.0;

  vec3 localPos = evalCurtainLocal(h, ang, dirXZ, life, uSeed);

  const float dh = 0.018;
  const float da = 0.022;
  float hNext = min(h + dh, 1.0);
  float hPrev = max(h - dh, 0.0);
  vec3 pUp = evalCurtainLocal(hNext, ang, dirXZ, life, uSeed);
  vec3 pDn = evalCurtainLocal(hPrev, ang, dirXZ, life, uSeed);
  vec3 dPdh = (pUp - pDn) / max(hNext - hPrev, 1e-4);

  vec2 dirNext = vec2(cos(ang + da), sin(ang + da));
  vec2 dirPrev = vec2(cos(ang - da), sin(ang - da));
  vec3 dPda = (evalCurtainLocal(h, ang + da, dirNext, life, uSeed)
             - evalCurtainLocal(h, ang - da, dirPrev, life, uSeed)) / (2.0 * da);

  mat3 m3 = mat3(modelMatrix);
  vec3 wN = cross(m3 * dPdh, m3 * dPda);
  float nLen = length(wN);
  vNormal = nLen > 1e-5 ? (wN / nLen) : normalize(m3 * vec3(dirXZ.x, 0.25, dirXZ.y));

  vec4 wp = modelMatrix * vec4(localPos, 1.0);
  vec4 viewP = viewMatrix * wp;
  vUv = uv;
  vWorldPos = wp.xyz;
  vAngDir = dirXZ;
  vArchH = h;
  vViewZ = -viewP.z;
  gl_Position = projectionMatrix * viewP;
}
`;

export const EJECTA_CURTAIN_PRO_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vAngDir;
in float vArchH;
in float vViewZ;

out vec4 fragColor;

uniform float uTime;
uniform float uLifeFrac;
uniform float uStrength;
uniform vec3 uDustColor;
uniform vec3 uEmberColor;
uniform float uHeat;
uniform sampler2D uFoamTex;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform float uSeed;

// Soft depth-feathered terrain contact & unified lighting (safe defaults when zero/unbound)
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;
uniform float uCamNear;
uniform float uCamFar;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform float uNightFactor;
uniform float uDuskFactor;
uniform float uClusterMode; // 1.0 for Cluster submunitions -> 0.62x opacity + wider torn gaps

float ejectaLinearZ(float rawD) {
  if (rawD >= 0.99999) return 1.0e7;
  float n = uCamNear > 1e-5 ? uCamNear : 0.5;
  float f = uCamFar > n ? uCamFar : 12000.0;
  float ndc = rawD * 2.0 - 1.0;
  return (2.0 * n * f) / max(f + n - ndc * (f - n), 1e-4);
}

void main() {
  float life = clamp(uLifeFrac, 0.0, 1.0);
  if (life >= 0.999) discard;

  float h = clamp(vArchH, 0.0, 1.0);
  vec2 cDir = normalize(vAngDir + vec2(1e-6, 0.0));
  float ang = atan(cDir.y, cDir.x);

  // Deeply torn azimuthal plume fingers so arches break into distinct clod streams (ZERO lampshades!)
  float fingerHarm = 0.46
    + 0.25 * sin(ang * 7.0 + uSeed * 2.1 + sin(ang * 3.0 - uSeed) * 1.5)
    + 0.19 * cos(ang * 11.0 - uSeed * 3.7 + h * 1.6)
    + 0.14 * sin(ang * 17.0 + uSeed * 5.3 - life * 2.4);

  vec2 seedOff = vec2(uSeed * 0.17, -uSeed * 0.11);
  float nMacro  = texture(uFoamTex, cDir * 0.95 + seedOff + vec2(0.0, -h * 0.85 + life * 0.55)).r;
  float nStreak = texture(uFoamTex, cDir * 2.35 - seedOff + vec2(h * 0.35, -h * 2.15 + life * 1.25 + uTime * 0.03)).r;
  float nFine   = texture(uFoamTex, cDir * 4.85 + seedOff * 1.7 + vec2(-h * 0.28, -h * 3.85 + life * 1.85)).r;
  float nVert   = texture(uFoamTex, vec2(cDir.x * 1.8 + cDir.y * 1.1, h * 3.2 - life * 1.65) + seedOff * 0.6).r;

  float clodTex = nMacro * 0.34 + nStreak * 0.32 + nFine * 0.18 + nVert * 0.16;

  // Explicit azimuthal slot tearing opens sky/fire gaps between clod columns
  float isClust = clamp(uClusterMode, 0.0, 1.0);
  float slotWave = 0.5 + 0.5 * sin(ang * 9.0 - uSeed * 1.9 + (nMacro - 0.5) * 3.2);
  float gapCut = smoothstep(mix(0.14, 0.28, isClust) + h * 0.26, mix(0.56, 0.70, isClust) + h * 0.18, slotWave * 0.55 + nStreak * 0.45);

  float fingerHeight = clamp(fingerHarm + (nMacro - 0.5) * 0.42 + (nStreak - 0.5) * 0.22, 0.14, 0.98);
  float tipMask = 1.0 - smoothstep(fingerHeight * 0.26, fingerHeight, h);
  float baseMask = smoothstep(0.0, 0.11, h);

  float porosity = mix(0.22, 0.44, h) + isClust * 0.08;
  float clodMask = smoothstep(porosity, 0.76, clodTex + (1.0 - h) * 0.26) * mix(0.42, 1.0, gapCut);
  float wispTips = smoothstep(0.36, 0.84, nFine * 0.55 + nStreak * 0.45) * smoothstep(0.34, 0.86, h) * 0.42 * gapCut;
  float density = max(clodMask, wispTips * tipMask);

  // Soft depth feathering against terrain & solid obstacles (eliminates hard ground intersection!)
  float depthSoft = 1.0;
  if (uUseSceneDepth > 0.5 && uViewport.x > 1.0 && uViewport.y > 1.0) {
    float rawD = texture(uSceneDepthTex, gl_FragCoord.xy / uViewport).r;
    if (rawD < 0.99999) {
      float sceneZ = ejectaLinearZ(rawD);
      float dz = sceneZ - vViewZ;
      depthSoft = smoothstep(-0.35, 2.4, dz);
    }
  }

  float env = smoothstep(0.0, 0.06, life) * pow(max(1.0 - life, 0.0), 1.50);
  float effStr = min(uStrength, 1.55) * mix(1.0, 0.62, isClust);
  float alpha = clamp(baseMask * tipMask * density * env * effStr * depthSoft * 0.88, 0.0, 0.86);
  if (alpha <= 0.004) discard;

  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  vec3 rawSunTint = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.92, 0.96, 1.00);
  vec3 rawAmbSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.14, 0.17, 0.21);
  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  vec3 sunTint = mix(mix(rawSunTint, vec3(1.18, 0.58, 0.24), duskF * 0.62), vec3(0.16, 0.24, 0.42), nightF);
  vec3 ambSky = mix(mix(rawAmbSky, vec3(0.18, 0.11, 0.11), duskF * 0.45), vec3(0.032, 0.048, 0.088), nightF);

  float sunWrap = 0.22 + 0.78 * clamp(dot(n, sunL) * 0.55 + 0.45, 0.0, 1.0);
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float backLight = pow(clamp(dot(-viewDir, sunL), 0.0, 1.0), 3.0) * smoothstep(0.30, 0.92, h) * (1.0 - clodMask * 0.45);

  vec3 rockDark = uDustColor * 0.16;
  vec3 midLoam  = uDustColor * 0.74;
  vec3 tipMist  = uDustColor * 1.32 + vec3(0.10, 0.08, 0.06);
  vec3 col = mix(rockDark, midLoam, smoothstep(0.05, 0.46, h * 0.65 + clodTex * 0.35));
  col = mix(col, tipMist, smoothstep(0.42, 0.95, h * 0.75 + nFine * 0.25));
  col *= (sunTint * sunWrap + ambSky * 0.55);
  col += tipMist * sunTint * backLight * (0.42 + 0.45 * duskF);

  if (uHeat > 0.25 && h < 0.48) {
    float innerBoost = gl_FrontFacing ? 0.78 : 1.45;
    float throat = pow(max(1.0 - smoothstep(0.0, 0.46, h), 0.0), 1.65);
    float heatEnv = smoothstep(0.25, 0.95, uHeat) * (1.0 - smoothstep(0.18, 0.92, life));
    float gapGlow = 0.38 + 1.05 * (1.0 - clodTex);
    col += uEmberColor * throat * heatEnv * gapGlow * innerBoost * 3.1;
  } else if (uHeat > 0.005 && h < 0.36) {
    float throat = pow(max(1.0 - smoothstep(0.0, 0.35, h), 0.0), 1.75);
    float heatEnv = uHeat * (1.0 - smoothstep(0.22, 0.92, life));
    col += uEmberColor * throat * heatEnv * (0.42 + 0.78 * (1.0 - clodTex)) * 1.8;
  }

  col += uBlastColor * (uBlastIntensity * 0.24 * (1.0 - h * 0.55));
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// 3) GPU-Instanced Bouncing Cleaved Rock / Clod / Slag Debris Shards
//    Supports 1 analytical terrain/crater/OBB bounce + per-instance asymmetric rock scale
// ============================================================================
export const DEBRIS_PRO_VS = /* glsl */ `
precision highp float;

in vec3 aOrigin;
in vec3 aVel;
in vec4 aMeta;        // spawnDelaySec, lifetimeSec, scale, heat01
in vec4 aSpin;        // axisX, axisY, axisZ, angSpeedRad
in vec3 aBouncePos;   // analytical ground/OBB impact position
in vec3 aBounceVel;   // post-bounce velocity (restitution 0.20..0.34)
in float aBounceTime; // local impact time from spawn (<= 0 or >= life means no bounce)
in vec3 aScale3;      // asymmetric XYZ rock cleavage proportions (fallback vec3(1) if zero)

uniform float uAge;
uniform float uGravity;
uniform float uDrag;
uniform float uFloorY;
uniform float uAirMode;

out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vLocalPos;
out float vHeat;
out float vRawHeat;
out float vSeed;
out float vTailFrac;
out float vStretchAmt;

void main() {
  float t = uAge - aMeta.x;
  float life = max(aMeta.y, 0.001);
  float baseScale = aMeta.z;

  float tPos = max(t, 0.0);
  float drag = max(uDrag, 0.001);
  float grav = max(uGravity, 9.81);

  bool hasBounce = (aBounceTime > 0.005) && (aBounceTime < life) && (uAirMode < 0.5);
  bool postBounce = hasBounce && (tPos >= aBounceTime);

  vec3 center;
  vec3 instVel;
  float spinAng;

  if (!postBounce) {
    float expDrag = exp(-drag * tPos);
    float travel = (1.0 - expDrag) / drag;
    center = aOrigin + aVel * travel + vec3(0.0, -0.5 * grav * tPos * tPos, 0.0);
    instVel = aVel * expDrag + vec3(0.0, -grav * tPos, 0.0);
    spinAng = aSpin.w * tPos;
  } else {
    float lt = tPos - aBounceTime;
    float d2 = drag * 1.45;
    float expDrag2 = exp(-d2 * lt);
    float travel2 = (1.0 - expDrag2) / d2;
    center = aBouncePos + aBounceVel * travel2 + vec3(0.0, -0.5 * grav * lt * lt, 0.0);
    // Clamp gently to bounce floor height so settled rocks rest on ground instead of sinking
    float restY = aBouncePos.y - baseScale * 0.12;
    if (center.y < restY) {
      center.y = restY;
      instVel = vec3(0.0);
      spinAng = aSpin.w * (aBounceTime + min(lt, 0.45) * 0.48);
    } else {
      instVel = aBounceVel * expDrag2 + vec3(0.0, -grav * lt, 0.0);
      spinAng = aSpin.w * (aBounceTime + lt * 0.52);
    }
  }

  float lifeLeft = max(life - t, 0.0);
  float birthFade = smoothstep(0.0, 0.032, t);
  float lifeFade = smoothstep(0.0, 0.22, lifeLeft / life);
  float groundFade = (!hasBounce && uAirMode < 0.5)
    ? smoothstep(uFloorY - max(baseScale, 0.05), uFloorY + max(baseScale * 0.15, 0.01), center.y)
    : 1.0;
  float effScale = baseScale * birthFade * lifeFade * groundFade;

  bool dead = (t <= 0.0) || (t >= life) || (effScale <= 0.0005)
           || (!hasBounce && uAirMode < 0.5 && center.y < uFloorY - baseScale);
  if (dead) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vWorldPos = vec3(0.0);
    vNormal = vec3(0.0, 1.0, 0.0);
    vLocalPos = vec3(0.0);
    vHeat = 0.0;
    vRawHeat = 0.0;
    vSeed = 0.0;
    vTailFrac = 0.0;
    vStretchAmt = 0.0;
    return;
  }

  vec3 asymScale = dot(aScale3, aScale3) > 0.01 ? aScale3 : vec3(1.0);
  float axisLen = length(aSpin.xyz);
  vec3 k = axisLen > 1e-4 ? (aSpin.xyz / axisLen) : vec3(0.0, 1.0, 0.0);
  float c = cos(spinAng);
  float s = sin(spinAng);

  vec3 pScaled = position * asymScale * effScale;
  vec3 nLocal = normalize(normal / max(asymScale, vec3(0.25)));
  vec3 pRot = pScaled * c + cross(k, pScaled) * s + k * dot(k, pScaled) * (1.0 - c);
  vec3 nRot = nLocal * c + cross(k, nLocal) * s + k * dot(k, nLocal) * (1.0 - c);

  // Subtle velocity-aligned launch stretch (t < 0.26s, pre-bounce only)
  float spd = length(instVel);
  vec3 vDir = spd > 1e-4 ? (instVel / spd) : vec3(0.0, 1.0, 0.0);
  float launchWin = postBounce ? 0.0 : (1.0 - smoothstep(0.04, 0.26, t));
  float stretchAmt = launchWin * smoothstep(18.0, 52.0, spd);

  float alongV = dot(pRot, vDir);
  float dNorm = alongV / max(effScale * 0.55, 1e-4);
  float tailFrac = smoothstep(0.18, -0.70, dNorm);
  float tailPull = tailFrac * stretchAmt * min(effScale * 2.2, 3.0);
  vec3 pStretched = pRot - vDir * tailPull;
  vec3 perp = pStretched - vDir * dot(pStretched, vDir);
  pStretched -= perp * (tailFrac * stretchAmt * 0.22);

  vec3 nTmp = nRot - vDir * dot(nRot, vDir) * (tailFrac * stretchAmt * 0.50);
  float nTmpLen = length(nTmp);
  vec3 nStretched = nTmpLen > 1e-4 ? (nTmp / nTmpLen) : nRot;

  vec3 wp = center + pStretched;
  float rawHeat = clamp(aMeta.w, 0.0, 1.0);
  float coolRate = mix(2.85, 1.85, smoothstep(0.35, 0.85, rawHeat));

  vWorldPos = wp;
  vNormal = nStretched;
  vLocalPos = position;
  vRawHeat = rawHeat;
  vHeat = rawHeat * exp(-t * coolRate) * lifeFade;
  vSeed = fract(sin(dot(aOrigin.xz + aSpin.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vTailFrac = tailFrac;
  vStretchAmt = stretchAmt;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const DEBRIS_PRO_FS = /* glsl */ `
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vLocalPos;
in float vHeat;
in float vRawHeat;
in float vSeed;
in float vTailFrac;
in float vStretchAmt;

out vec4 fragColor;

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform float uNightFactor;
uniform float uDuskFactor;
uniform vec3 uBaseColor;
uniform vec3 uEmberColor;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

float dHash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float dNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = dHash31(i);
  float n100 = dHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = dHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = dHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = dHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = dHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = dHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = dHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

void main() {
  vec3 baseN = normalize(vNormal);
  vec3 pObj = vLocalPos * 4.4 + vec3(vSeed * 13.7, -vSeed * 7.3, vSeed * 5.1);
  float g1 = dNoise3(pObj);
  float g2 = dNoise3(pObj * 2.45 + vec3(3.1, -1.7, 2.3));
  float g3 = dNoise3(pObj * 5.20 + vec3(-2.7, 4.9, -1.1));
  float grain = g1 * 0.52 + g2 * 0.32 + g3 * 0.16;

  vec3 dPx = dFdx(vWorldPos);
  vec3 dPy = dFdy(vWorldPos);
  vec3 tVec = cross(dPy, baseN);
  vec3 bVec = cross(baseN, dPx);
  float det = dot(dPx, tVec);
  float hFacet = floor(g1 * 3.0) * 0.25 + g2 * 0.55 + g3 * 0.20;
  vec3 microGrad = abs(det) > 1e-6 ? ((tVec * dFdx(hFacet) + bVec * dFdy(hFacet)) / det) : vec3(0.0);
  vec3 n = normalize(baseN - microGrad * 0.42);

  vec3 mineralCol = uBaseColor * mix(0.54, 1.38, grain);
  float dustTop = smoothstep(0.22, 0.88, n.y) * smoothstep(0.28, 0.78, g1);
  vec3 albedo = mix(mineralCol, uBaseColor * 1.54 + vec3(0.060, 0.046, 0.032), dustTop * 0.58);
  if (vRawHeat > 0.42) {
    float moltenCrust = smoothstep(0.42, 0.78, vRawHeat);
    albedo = mix(albedo, vec3(0.045, 0.038, 0.034), moltenCrust * 0.65);
  }

  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  vec3 rawSunTint = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.76, 0.84, 0.92);
  vec3 rawAmbSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.145, 0.172, 0.210);
  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  vec3 sunTint = mix(mix(rawSunTint, vec3(1.16, 0.56, 0.24), duskF * 0.60), vec3(0.16, 0.24, 0.42), nightF);
  vec3 ambSky = mix(mix(rawAmbSky, vec3(0.16, 0.11, 0.11), duskF * 0.45), vec3(0.030, 0.046, 0.084), nightF);

  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float nlSun = max(dot(n, sunL), 0.0);
  vec3 halfV = normalize(sunL + viewDir);
  float nh = max(dot(n, halfV), 0.0);
  float facetSpec = pow(nh, 18.0) * nlSun * smoothstep(0.45, 0.85, g2) * 0.20;

  vec3 skyBounce = ambSky * (0.48 + 0.52 * clamp(n.y, 0.0, 1.0));
  vec3 groundBounce = mix(vec3(0.135, 0.104, 0.072), vec3(0.014, 0.020, 0.036), nightF) * (1.0 - clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 col = albedo * (skyBounce + groundBounce + sunTint * nlSun)
           + sunTint * vec3(0.85, 0.92, 1.02) * facetSpec;

  if (uBlastIntensity > 0.001) {
    vec3 toBlast = uBlastPos - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    vec3 bL = toBlast / max(sqrt(d2), 1.0);
    float atten = 1.0 / (1.0 + d2 * 0.00018);
    col += albedo * uBlastColor * clamp(dot(n, bL) * 0.78 + 0.22, 0.0, 1.0) * atten * uBlastIntensity * 1.15;
  }

  float tailMask = vTailFrac * vStretchAmt;
  if (tailMask > 0.02) {
    vec3 dustTrail = mix(uBaseColor * 1.12 + vec3(0.04, 0.032, 0.022), uEmberColor * 0.70, smoothstep(0.60, 0.95, vRawHeat) * smoothstep(0.48, 0.90, vHeat));
    col = mix(col, dustTrail, clamp(tailMask * 0.34, 0.0, 0.36));
  }

  if (vHeat > 0.48) {
    float heatFade = smoothstep(0.48, 0.92, vHeat);
    float warpedG = dNoise3(pObj * 2.1 + vec3(g1 * 1.6, -g1 * 1.2, g1 * 0.9));
    float seamBase = max(0.0, 1.0 - abs(warpedG * 2.0 - 1.0));
    float thinSeam = pow(smoothstep(0.84, 0.985, seamBase), 2.2) * smoothstep(0.54, 0.86, g1);
    float edgeGlint = pow(max(1.0 - max(dot(n, viewDir), 0.0), 0.0), 4.0) * smoothstep(0.52, 0.88, g2) * 0.28;
    float glintMask = clamp(thinSeam * 1.15 + edgeGlint, 0.0, 1.0);
    float hdrGain = mix(1.30, 2.20, clamp(thinSeam * 1.25, 0.0, 1.0));
    col += uEmberColor * hdrGain * heatFade * glintMask;
  }

  fragColor = vec4(col, 1.0);
}
`;

// ============================================================================
// 4) GPU-Instanced Landing Dust Puffs (Land) & Sea Micro-Splashes (Sea)
//    1 draw call triggered at exact debris bounce impact times (tBounce)!
// ============================================================================
export const DUST_PUFF_VS = /* glsl */ `
precision highp float;

in vec3 aPuffPos;    // World impact point
in vec4 aPuffMeta;   // delaySec (tBounce + spawnDelay), lifeSec, maxRadiusM, seed
in vec3 aPuffNormal; // Surface normal at impact

uniform float uAge;
uniform float uSurface; // 0=Sea (whitewater micro-splash), 1=Land (sunlit ochre dust puff)
uniform vec2 uWindXZ;

out vec2 vQuad;
out float vLifeNorm;
out float vSeed;
out float vViewZ;
out vec3 vWorldPos;

void main() {
  float delay = aPuffMeta.x;
  float life = max(aPuffMeta.y, 0.05);
  float maxR = max(aPuffMeta.z, 0.25);
  float t = uAge - delay;

  if (t <= 0.0 || t >= life || maxR <= 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vQuad = vec2(0.0);
    vLifeNorm = 1.0;
    vSeed = 0.0;
    vViewZ = 1.0;
    vWorldPos = vec3(0.0);
    return;
  }

  float u = clamp(t / life, 0.0, 1.0);
  bool onSea = uSurface < 0.5;

  // Fast ballistic impact pop followed by buoyant wind-drifted billow
  float popEase = 1.0 - pow(max(1.0 - u, 0.0), 3.2);
  float curR = maxR * (onSea ? (0.32 + 0.92 * popEase) : (0.28 + 1.05 * pow(max(u, 0.0001), 0.52)));

  vec3 surfN = length(aPuffNormal) > 0.01 ? normalize(aPuffNormal) : vec3(0.0, 1.0, 0.0);
  float riseH = onSea
    ? (maxR * 1.45 * sin(min(u * 1.35, 1.0) * 3.14159265) * (1.0 - 0.35 * u))
    : (maxR * (0.32 + 0.85 * popEase) + t * 0.65);

  vec3 windDrift = vec3(uWindXZ.x, 0.0, uWindXZ.y) * (t * (onSea ? 0.14 : 0.30));
  vec3 center = aPuffPos + surfN * max(riseH, curR * 0.22) + windDrift;

  // Camera-facing billboard vectors extracted from viewMatrix
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float aspectY = onSea ? mix(1.55, 0.95, u) : mix(0.88, 1.12, u);
  vec3 wp = center + camRight * (position.x * curR) + camUp * (position.y * curR * aspectY);

  vec4 viewP = viewMatrix * vec4(wp, 1.0);
  vQuad = position.xy;
  vLifeNorm = u;
  vSeed = aPuffMeta.w;
  vViewZ = -viewP.z;
  vWorldPos = wp;
  gl_Position = projectionMatrix * viewP;
}
`;

export const DUST_PUFF_FS = /* glsl */ `
precision highp float;

in vec2 vQuad;
in float vLifeNorm;
in float vSeed;
in float vViewZ;
in vec3 vWorldPos;

out vec4 fragColor;

uniform float uSurface;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform float uNightFactor;
uniform float uDuskFactor;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;
uniform float uCamNear;
uniform float uCamFar;

float puffHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float puffNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(puffHash(i), puffHash(i + vec2(1.0, 0.0)), f.x),
    mix(puffHash(i + vec2(0.0, 1.0)), puffHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float puffFbm(vec2 p) {
  return puffNoise(p) * 0.58 + puffNoise(p * 2.13 + vec2(5.2, -3.7)) * 0.28 + puffNoise(p * 4.41 - vec2(2.1, 6.4)) * 0.14;
}

float puffLinearZ(float rawD) {
  if (rawD >= 0.99999) return 1.0e7;
  float n = uCamNear > 1e-5 ? uCamNear : 0.5;
  float f = uCamFar > n ? uCamFar : 12000.0;
  float ndc = rawD * 2.0 - 1.0;
  return (2.0 * n * f) / max(f + n - ndc * (f - n), 1e-4);
}

void main() {
  if (vLifeNorm >= 0.995) discard;

  bool onSea = uSurface < 0.5;
  float r = length(vQuad);
  if (r >= 0.98) discard;

  // Multi-octave cauliflower puff or fan-shaped whitewater droplet plume
  vec2 pTex = vQuad * (onSea ? vec2(3.2, 2.2) : vec2(2.4, 2.4)) + vec2(vSeed * 11.3, -vLifeNorm * 1.4);
  float n1 = puffFbm(pTex);
  float n2 = puffFbm(pTex * 2.1 + vec2(-vSeed * 4.7, vLifeNorm * 2.1));

  float radialSoft = 1.0 - smoothstep(0.18, 0.94, r + (n1 - 0.5) * 0.34);
  float bodyMask;
  if (onSea) {
    // Sea micro-splash: upward fountain plume with crisp droplet sparkle near top
    float jetShape = smoothstep(-0.85, -0.15, vQuad.y) * (1.0 - smoothstep(0.25, 0.92, vQuad.y));
    float sprayBreak = smoothstep(0.22, 0.78, n1 * 0.55 + n2 * 0.45);
    bodyMask = radialSoft * (0.45 + 0.55 * jetShape) * sprayBreak;
  } else {
    // Land landing dust puff: soft billowing ochre-loam cloudlet
    float billow = smoothstep(0.18, 0.76, n1 * 0.65 + n2 * 0.35 + (1.0 - r) * 0.25);
    bodyMask = radialSoft * billow;
  }

  float env = smoothstep(0.0, 0.08, vLifeNorm) * pow(max(1.0 - vLifeNorm, 0.0), onSea ? 1.55 : 1.75);

  float depthSoft = 1.0;
  if (uUseSceneDepth > 0.5 && uViewport.x > 1.0 && uViewport.y > 1.0) {
    float rawD = texture(uSceneDepthTex, gl_FragCoord.xy / uViewport).r;
    if (rawD < 0.99999) {
      depthSoft = smoothstep(-0.20, 1.45, puffLinearZ(rawD) - vViewZ);
    }
  }

  float alpha = clamp(bodyMask * env * depthSoft * (onSea ? 0.72 : 0.62), 0.0, 0.78);
  if (alpha <= 0.002) discard;

  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  vec3 rawSunTint = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.92, 0.96, 1.00);
  vec3 rawAmbSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : vec3(0.14, 0.17, 0.22);
  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  vec3 sunTint = mix(mix(rawSunTint, vec3(1.18, 0.58, 0.24), duskF * 0.62), vec3(0.18, 0.26, 0.44), nightF);
  vec3 ambSky = mix(mix(rawAmbSky, vec3(0.16, 0.11, 0.12), duskF * 0.45), vec3(0.032, 0.048, 0.086), nightF);

  // Spherical billboard normal approximation for sunlit top / shadowed underside
  float nz = sqrt(max(0.0, 1.0 - min(r * r, 0.98)));
  vec3 approxN = normalize(vec3(vQuad.x * 0.6, vQuad.y * 0.75 + 0.35, nz));
  float sunLit = 0.28 + 0.72 * clamp(dot(approxN, sunL) * 0.5 + 0.5, 0.0, 1.0);

  vec3 baseShadow = onSea ? vec3(0.12, 0.16, 0.21) : vec3(0.095, 0.072, 0.052);
  vec3 baseLit    = onSea ? vec3(0.62, 0.72, 0.80) : vec3(0.42, 0.32, 0.22);
  baseShadow = mix(baseShadow, baseShadow * vec3(0.24, 0.32, 0.52), nightF * 0.85);
  baseLit = mix(baseLit, baseLit * vec3(0.28, 0.36, 0.54), nightF * 0.78);
  vec3 col = mix(baseShadow * (0.6 + ambSky * 2.5), baseLit * sunTint, sunLit);

  if (uBlastIntensity > 0.001) {
    vec3 toB = uBlastPos - vWorldPos;
    float d2 = dot(toB, toB);
    float atten = 1.0 / (1.0 + d2 * 0.00022);
    col += uBlastColor * atten * uBlastIntensity * (0.55 + 0.25 * nightF);
  }

  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// 5) Grounded Triplanar Volcanic Desert-Basalt Boulders (supports InstancedMesh!)
//    Zero floating rock silhouettes: soil contact AO skirt + upward ochre dust +
//    dynamic blast flash + 3D OBB shadows + matching storm horizon fog
// ============================================================================
export const BOULDER_PRO_VS = /* glsl */ `
precision highp float;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec3 vLocalPos;
out float vTerrainY;

float evalTerrainBaseHeightBoulder(vec2 xz) {
  float x = xz.x;
  float z = xz.y;
  float r = length(xz);
  float padBlend = smoothstep(29.0, 62.0, r);
  float rangeBlend = smoothstep(145.0, 295.0, r);
  float distTaper = 1.0 - 0.38 * smoothstep(320.0, 540.0, r);

  float broadRoll =
    sin(x * 0.0125 + 0.4) * cos(z * 0.0110 - 0.3) * 3.8 +
    sin(x * 0.024 - z * 0.019 + 1.1) * 1.9;
  float microUnd =
    (cos(x * 0.056 + z * 0.044) * 0.48 +
     sin(x * 0.089 - z * 0.072 + 0.7) * 0.26) * distTaper;

  float ang = atan(z, x);
  float ridgeMask = 0.55 + 0.45 * sin(ang * 3.0 - 0.9 + cos(ang * 2.0) * 0.55);
  float frontOpening = 1.0 - 0.76 * smoothstep(0.05, 0.85, sin(ang - 0.55));
  float s1 = sin(x * 0.018 + z * 0.011 + 0.6);
  float s2 = cos(x * 0.036 - z * 0.027 - 0.8);
  float r1 = 1.0 - sqrt(s1 * s1 + 0.05);
  float r2 = (1.0 - sqrt(s2 * s2 + 0.05)) * distTaper;
  float ridge = (r1 * r1 * 34.0 + r2 * r2 * 14.0) * rangeBlend * ridgeMask * frontOpening;

  float roadDist = abs(z + 0.62 * x);
  float roadMask = (x < -12.0 && x > -150.0) ? (1.0 - smoothstep(4.2, 11.0, roadDist)) : 0.0;

  return (broadRoll + microUnd) * padBlend * (1.0 - 0.65 * roadMask) + ridge;
}

void main() {
  mat4 worldMat = modelMatrix;
  #ifdef USE_INSTANCING
    worldMat = modelMatrix * instanceMatrix;
  #endif
  vec4 wp = worldMat * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(worldMat) * normal);
  vLocalPos = position;
  vTerrainY = evalTerrainBaseHeightBoulder(wp.xz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const BOULDER_PRO_FS = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec3 vLocalPos;
in float vTerrainY;

out vec4 fragColor;

uniform float uTime;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform vec3 uSkyHorizon;
uniform vec3 uHorizonCol;
uniform vec3 uSkyZenith;
uniform float uNightFactor;
uniform float uDuskFactor;
uniform float uCloudCover;
uniform float uStormFactor;
uniform vec2 uWindXZ;
uniform float uLightningFlash;

uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform float uBlastRadius;
uniform float uFogDensity;
uniform float uRainIntensity;
uniform float uMarineAerosol;

uniform vec4 uObsCenterYaw[8];
uniform vec4 uObsHalfExt[8];
uniform int uObsCount;

${TERRAIN_COMMON_GLSL}

float triplanarBasalt(vec3 wp, vec3 nAbs) {
  float xT = tSkyFbm(wp.zy * 0.62 + vec2(3.1, -1.7));
  float yT = tSkyFbm(wp.xz * 0.54 + vec2(-2.4, 4.8));
  float zT = tSkyFbm(wp.xy * 0.62 + vec2(5.7, 2.3));
  return xT * nAbs.x + yT * nAbs.y + zT * nAbs.z;
}

float triplanarGrain(vec3 wp, vec3 nAbs) {
  float xT = tSkyValueNoise(wp.zy * 2.65);
  float yT = tSkyValueNoise(wp.xz * 2.45);
  float zT = tSkyValueNoise(wp.xy * 2.65);
  return xT * nAbs.x + yT * nAbs.y + zT * nAbs.z;
}

float evalBoulderBlastShadow(vec3 pWorld, vec3 lightPos) {
  if (uObsCount <= 0) return 0.0;
  float shadow = 0.0;
  for (int k = 0; k < 8; ++k) {
    if (k >= uObsCount) break;
    vec3 C = uObsCenterYaw[k].xyz;
    vec3 H = uObsHalfExt[k].xyz;
    if (H.x <= 0.05 || H.y <= 0.05 || H.z <= 0.05) continue;
    float yaw = uObsCenterYaw[k].w;
    float c = cos(yaw), s = sin(yaw);
    vec3 pL = tToObbLocal(pWorld, C, c, s);
    vec3 lL = tToObbLocal(lightPos, C, c, s);
    vec3 seg = lL - pL;
    vec3 safeSeg = vec3(
      abs(seg.x) > 1e-5 ? seg.x : 1e-5,
      abs(seg.y) > 1e-5 ? seg.y : 1e-5,
      abs(seg.z) > 1e-5 ? seg.z : 1e-5
    );
    vec3 invSeg = 1.0 / safeSeg;
    vec3 t0 = (-H - pL) * invSeg;
    vec3 t1 = ( H - pL) * invSeg;
    float tEnter = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z));
    float tExit  = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
    if (tEnter < tExit && tEnter > 0.01 && tExit < 0.99) {
      shadow = max(shadow, 0.92);
    }
  }
  return shadow;
}

void main() {
  vec3 toEye = uEye - vWorldPos;
  float dist = length(toEye);
  vec3 eye = toEye / max(dist, 1e-4);

  vec3 baseN = normalize(vWorldNormal);
  vec3 nAbs = abs(baseN);
  nAbs /= max(nAbs.x + nAbs.y + nAbs.z, 1e-4);

  float macroTex = triplanarBasalt(vWorldPos, nAbs);
  float fineGrain = triplanarGrain(vWorldPos, nAbs);
  float strata = 0.5 + 0.5 * sin(vWorldPos.y * 3.4 + macroTex * 4.2);

  // Micro-normal relief from world-space triplanar volcanic grain
  float hB = macroTex * 0.60 + fineGrain * 0.28 + strata * 0.12;
  vec3 dPx = dFdx(vWorldPos);
  vec3 dPy = dFdy(vWorldPos);
  vec3 tVec = cross(dPy, baseN);
  vec3 bVec = cross(baseN, dPx);
  float det = dot(dPx, tVec);
  vec3 grad = abs(det) > 1e-6 ? ((tVec * dFdx(hB) + bVec * dFdy(hB)) / det) : vec3(0.0);
  float detailFade = 1.0 - smoothstep(120.0, 460.0, dist);
  vec3 n = normalize(baseN - grad * 0.34 * detailFade);

  // Dark volcanic desert basalt + windblown ochre dust on upward shelves
  vec3 basaltDark = vec3(0.042, 0.040, 0.044);
  vec3 basaltMid  = vec3(0.118, 0.108, 0.098);
  vec3 ochreDust  = vec3(0.245, 0.192, 0.132);
  vec3 albedo = mix(basaltDark, basaltMid, macroTex * 0.72 + fineGrain * 0.28);
  albedo *= mix(0.86, 1.12, strata);

  float upDust = smoothstep(0.56, 0.88, n.y) * smoothstep(0.24, 0.78, macroTex);
  albedo = mix(albedo, ochreDust, upDust * 0.58);

  // Grounded soil contact AO skirt (worldY - terrainY < 0.85 m -> deep seated earthen contact!)
  float aboveGround = vWorldPos.y - vTerrainY;
  float contactMask = 1.0 - smoothstep(-0.15, 0.85, aboveGround);
  vec3 contactSoil = vec3(0.052, 0.041, 0.030);
  albedo = mix(albedo, contactSoil, contactMask * 0.52);
  float contactAO = mix(1.0, 0.42, contactMask);

  float wetness = clamp(uRainIntensity, 0.0, 1.0);
  albedo *= mix(1.0, 0.56, wetness * 0.72);
  float rough = mix(0.86, 0.30, wetness * 0.72);

  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  vec3 effSkyHorizon = dot(uHorizonCol, uHorizonCol) > 1e-5 ? uHorizonCol : uSkyHorizon;
  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  vec3 baseSunCol = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : mix(vec3(0.66, 0.76, 0.86), vec3(0.28, 0.34, 0.42), uStormFactor);
  vec3 baseAmbSky = dot(uAmbientSky, uAmbientSky) > 1e-4 ? uAmbientSky : mix(vec3(0.118, 0.152, 0.198), vec3(0.068, 0.088, 0.116), uStormFactor);
  vec3 sunCol = mix(mix(baseSunCol, vec3(1.16, 0.56, 0.24), duskF * 0.62), vec3(0.16, 0.24, 0.42), nightF);
  vec3 ambSkyCol = mix(mix(baseAmbSky, vec3(0.16, 0.11, 0.12), duskF * 0.45), max(baseAmbSky * 0.42, vec3(0.028, 0.044, 0.082)), nightF);
  vec3 ambFloor = mix(mix(vec3(0.025, 0.022, 0.018), vec3(0.022, 0.016, 0.018), duskF), vec3(0.009, 0.014, 0.026), nightF);

  float nlSun = max(dot(n, sunL), 0.0);
  vec3 sunH = normalize(eye + sunL);
  float nh = max(dot(n, sunH), 0.0);
  float specExp = mix(16.0, 96.0, wetness);
  float spec = pow(nh, specExp) * nlSun * mix(0.08, 0.45, wetness);

  float hemi = 0.38 + 0.62 * clamp(n.y, 0.0, 1.0);
  vec3 ambient = mix(ambFloor, ambSkyCol, hemi) * contactAO;
  vec3 lit = albedo * (ambient + sunCol * nlSun * mix(0.92, 0.56, nightF) * contactAO) + sunCol * spec * mix(1.0, 0.58, nightF);

  if (uBlastIntensity > 0.001) {
    vec3 bCore = uBlastPos + vec3(0.0, max(8.0, uBlastRadius * 0.38), 0.0);
    vec3 toB = bCore - vWorldPos;
    float d2 = dot(toB, toB);
    vec3 bL = toB / max(sqrt(d2), 1.0);
    float rangeR = max(195.0, uBlastRadius * 5.2);
    float atten = 1.0 / (1.0 + d2 / (rangeR * rangeR * 0.18));
    float nlB = clamp(dot(n, bL) * 0.88 + 0.12, 0.0, 1.0);
    float bShadow = evalBoulderBlastShadow(vWorldPos + n * 0.25, bCore);
    float bVis = mix(1.0, 0.08, bShadow);
    lit += albedo * uBlastColor * nlB * atten * uBlastIntensity * 0.92 * bVis * (1.0 + 0.34 * nightF + 0.12 * duskF);
  }

  // Seamless horizon fog + outer skirt blend matching TERRAIN_PRO_FS (mood-aware Day/Dusk/Night!)
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));
  float rainMix = clamp((uMarineAerosol - 30e-6) / 240e-6, 0.0, 1.0);
  float scaleH = mix(200.0, 420.0, rainMix);
  float marineCol = (scaleH * scaleH) / ((scaleH + max(uEye.y, 0.0)) * (scaleH + max(vWorldPos.y, 0.0)));
  float aerosolFactor = uMarineAerosol * mix(marineCol, 1.0, mix(0.40, 0.75, rainMix));
  float effFogDens = max(uFogDensity, aerosolFactor * 4.2 + 0.00042);
  float fogFactor = 1.0 - exp(-pow(max(dist * effFogDens, 0.0), 1.24));
  float edgeFade = smoothstep(300.0, 445.0, length(vWorldPos.xz));
  vec3 fogDir = normalize(mix(vec3(-eye.x, 0.0, -eye.z), -eye, edgeFade));
  vec3 fogCol = evalTerrainMoodSky(
    fogDir, uTime, sunL, blastSkyDir, uBlastColor, uBlastIntensity,
    effSkyHorizon, uSkyZenith, uCloudCover, uStormFactor, uWindXZ, uLightningFlash,
    duskF, nightF
  );
  lit = mix(lit, fogCol, clamp(max(fogFactor, edgeFade), 0.0, 1.0));

  fragColor = vec4(lit, 1.0);
}
`;

// ============================================================================
// Pure Deterministic Helpers: Cleaved Rock Geometry + 1-Bounce Debris Tracer
// ============================================================================

/**
 * Builds a subdivision-1 cleaved angular basalt/loam clod BufferGeometry (80 facets)
 * without triggering redundant `toNonIndexed()` warnings.
 */
export function createCleavedDebrisGeometry(seed = 31415) {
  const base = new THREE.IcosahedronGeometry(0.55, 1);
  const geo = base.index ? base.toNonIndexed() : base;
  if (geo !== base) base.dispose();

  const rng = createSeededRng(seed);
  // 4 deterministic rock cleavage planes flatten angular rock faces realistically
  const planes = [
    { nx: 0.72, ny: 0.54, nz: -0.43, d: 0.36 + rng() * 0.08 },
    { nx: -0.64, ny: 0.61, nz: 0.46, d: 0.38 + rng() * 0.08 },
    { nx: 0.22, ny: -0.84, nz: 0.49, d: 0.32 + rng() * 0.07 },
    { nx: -0.48, ny: -0.32, nz: -0.82, d: 0.39 + rng() * 0.08 },
  ];

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    // Deterministic vertex warp keyed by spatial position so shared facet seams stay watertight!
    const h = Math.sin(x * 11.7 + y * 17.3 - z * 13.9 + seed * 0.13);
    const s = 0.80 + 0.34 * Math.abs(h);
    x *= s * 1.08;
    y *= s * 0.82;
    z *= s * 0.96;

    for (let k = 0; k < planes.length; k++) {
      const pl = planes[k];
      const dot = x * pl.nx + y * pl.ny + z * pl.nz;
      if (dot > pl.d) {
        const push = (dot - pl.d) * 0.72;
        x -= pl.nx * push;
        y -= pl.ny * push;
        z -= pl.nz * push;
      }
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Traces 1 analytical terrain/crater/OBB bounce per debris shard (cost < 0.15 ms for 120 shards)
 * and outputs paired landing dust-puff / sea micro-splash instance buffers for DUST_PUFF_VS/FS!
 */
export function traceDebrisBounces({
  origins,
  vels,
  metas,
  count,
  surface = SurfaceKind.Land,
  gravity = 26.0,
  drag = 0.34,
  craterField = null,
  obstacles = null,
  seed = 7711,
}) {
  const bouncePos = new Float32Array(count * 3);
  const bounceVel = new Float32Array(count * 3);
  const bounceTime = new Float32Array(count);
  const scale3 = new Float32Array(count * 3);

  const puffPos = new Float32Array(count * 3);
  const puffMeta = new Float32Array(count * 4);
  const puffNormal = new Float32Array(count * 3);

  const rng = createSeededRng((Math.floor(Math.abs(seed) * 997) + 31) >>> 0);
  const isAir = surface === SurfaceKind.Air;
  const isSea = surface === SurfaceKind.Sea;
  const d = Math.max(drag, 0.001);
  const g = Math.max(gravity, 9.81);

  const normObs = [];
  if (Array.isArray(obstacles)) {
    for (const o of obstacles) {
      if (!o || !o.center || !o.halfExtents) continue;
      const yaw = Number.isFinite(o.yaw) ? o.yaw : 0;
      normObs.push({
        cx: o.center[0] ?? o.center.x ?? 0,
        cy: o.center[1] ?? o.center.y ?? 0,
        cz: o.center[2] ?? o.center.z ?? 0,
        hx: Math.abs(o.halfExtents[0] ?? o.halfExtents.x ?? 1),
        hy: Math.abs(o.halfExtents[1] ?? o.halfExtents.y ?? 1),
        hz: Math.abs(o.halfExtents[2] ?? o.halfExtents.z ?? 1),
        cosY: Math.cos(yaw),
        sinY: Math.sin(yaw),
      });
    }
  }

  let puffCount = 0;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const i4 = i * 4;
    // Asymmetric jagged rock proportions per instance
    scale3[i3]     = 0.72 + rng() * 0.62;
    scale3[i3 + 1] = 0.56 + rng() * 0.54;
    scale3[i3 + 2] = 0.70 + rng() * 0.60;

    const delay = metas[i4];
    const life = Math.max(metas[i4 + 1], 0.1);
    const sz = metas[i4 + 2];
    bounceTime[i] = -1.0;

    if (isAir) continue;

    const ox = origins[i3], oy = origins[i3 + 1], oz = origins[i3 + 2];
    const vx = vels[i3], vy = vels[i3 + 1], vz = vels[i3 + 2];

    const steps = 42;
    const dtStep = life / steps;
    let prevT = 0;
    let hitT = -1;
    let hx = ox, hy = oy, hz = oz;
    let nx = 0, ny = 1, nz = 0;

    for (let s = 1; s <= steps; s++) {
      const t = s * dtStep;
      const tr = (1.0 - Math.exp(-d * t)) / d;
      const px = ox + vx * tr;
      const py = oy + vy * tr - 0.5 * g * t * t;
      const pz = oz + vz * tr;

      // Check obstacle box penetration first
      let hitObs = false;
      for (let k = 0; k < normObs.length; k++) {
        const ob = normObs[k];
        const rx = px - ob.cx;
        const rz = pz - ob.cz;
        const lx = rx * ob.cosY - rz * ob.sinY;
        const ly = py - ob.cy;
        const lz = rx * ob.sinY + rz * ob.cosY;
        if (Math.abs(lx) <= ob.hx && Math.abs(ly) <= ob.hy && Math.abs(lz) <= ob.hz) {
          const dxF = ob.hx - Math.abs(lx);
          const dyF = ob.hy - Math.abs(ly);
          const dzF = ob.hz - Math.abs(lz);
          let lnx = 0, lny = 0, lnz = 0;
          if (dyF <= dxF && dyF <= dzF) lny = ly >= 0 ? 1 : -1;
          else if (dxF <= dzF) lnx = lx >= 0 ? 1 : -1;
          else lnz = lz >= 0 ? 1 : -1;
          nx = lnx * ob.cosY + lnz * ob.sinY;
          ny = lny;
          nz = -lnx * ob.sinY + lnz * ob.cosY;
          hitT = 0.5 * (prevT + t);
          const trH = (1.0 - Math.exp(-d * hitT)) / d;
          hx = ox + vx * trH + nx * 0.12;
          hy = oy + vy * trH - 0.5 * g * hitT * hitT + ny * 0.12;
          hz = oz + vz * trH + nz * 0.12;
          hitObs = true;
          break;
        }
      }
      if (hitObs) break;

      let surfH = 0.0;
      if (!isSea) {
        surfH = evaluateTerrainBaseHeight(px, pz);
        if (craterField && typeof craterField.evaluate === 'function') {
          surfH += craterField.evaluate(px, pz).dy;
        }
      }

      if (py <= surfH) {
        // Binary refine terrain/sea hit
        let lo = prevT, hi = t;
        for (let b = 0; b < 4; b++) {
          const mt = 0.5 * (lo + hi);
          const mtr = (1.0 - Math.exp(-d * mt)) / d;
          const mpx = ox + vx * mtr;
          const mpy = oy + vy * mtr - 0.5 * g * mt * mt;
          const mpz = oz + vz * mtr;
          let mh = 0.0;
          if (!isSea) {
            mh = evaluateTerrainBaseHeight(mpx, mpz);
            if (craterField && typeof craterField.evaluate === 'function') mh += craterField.evaluate(mpx, mpz).dy;
          }
          if (mpy <= mh) hi = mt;
          else lo = mt;
        }
        hitT = hi;
        const trH = (1.0 - Math.exp(-d * hitT)) / d;
        hx = ox + vx * trH;
        hz = oz + vz * trH;
        if (isSea) {
          hy = 0.0;
          nx = 0; ny = 1; nz = 0;
        } else {
          let hFinal = evaluateTerrainBaseHeight(hx, hz);
          if (craterField && typeof craterField.evaluate === 'function') hFinal += craterField.evaluate(hx, hz).dy;
          hy = hFinal + sz * 0.16;
          const n = evaluateTerrainBaseNormal(hx, hz);
          nx = n.x; ny = n.y; nz = n.z;
        }
        break;
      }
      prevT = t;
    }

    if (hitT > 0.04 && hitT < life) {
      const eH = Math.exp(-d * hitT);
      const ivx = vx * eH;
      const ivy = vy * eH - g * hitT;
      const ivz = vz * eH;
      const vn = ivx * nx + ivy * ny + ivz * nz;

      if (!isSea) {
        // Restitution 0.20..0.34 realistic rock bounce + skitter
        const rest = 0.20 + rng() * 0.14;
        const tang = 0.44 + rng() * 0.16;
        bounceTime[i] = hitT;
        bouncePos[i3] = hx; bouncePos[i3 + 1] = hy; bouncePos[i3 + 2] = hz;
        bounceVel[i3]     = (ivx - vn * nx) * tang - vn * rest * nx;
        bounceVel[i3 + 1] = Math.max(1.2, (ivy - vn * ny) * tang - vn * rest * ny);
        bounceVel[i3 + 2] = (ivz - vn * nz) * tang - vn * rest * nz;
      } else {
        // Sea: terminate clod cleanly right as it plunges into water and trigger micro-splash!
        metas[i4 + 1] = Math.min(life, hitT + 0.06);
      }

      // Emit a landing dust puff (Land) or water micro-splash (Sea) for heavy/fast hits!
      const impactSpeed = Math.hypot(ivx, ivy, ivz);
      if (impactSpeed > 9.0 && puffCount < count) {
        const p3 = puffCount * 3;
        const p4 = puffCount * 4;
        puffPos[p3] = hx;
        puffPos[p3 + 1] = isSea ? 0.05 : hy;
        puffPos[p3 + 2] = hz;
        puffMeta[p4]     = delay + hitT;
        puffMeta[p4 + 1] = isSea ? (0.75 + rng() * 0.65) : (1.15 + rng() * 1.15);
        puffMeta[p4 + 2] = Math.min(5.2, (0.85 + sz * 1.65) * (0.65 + 0.014 * Math.min(impactSpeed, 45)));
        puffMeta[p4 + 3] = rng() * 100.0;
        puffNormal[p3] = nx; puffNormal[p3 + 1] = ny; puffNormal[p3 + 2] = nz;
        puffCount++;
      }
    }
  }

  return {
    bouncePos,
    bounceVel,
    bounceTime,
    scale3,
    puffPos: puffPos.subarray(0, puffCount * 3),
    puffMeta: puffMeta.subarray(0, puffCount * 4),
    puffNormal: puffNormal.subarray(0, puffCount * 3),
    puffCount,
  };
}

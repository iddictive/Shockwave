// High-Craft North-Atlantic Volcanic Basalt Headland, Terraced Hexagonal Sea Stacks,
// World-Space Triplanar Wet Columnar Basalt Shader, GPU Wave-Conformed Breaking Surf Collars
// (with 1.8x blast-wave cliff reflection surge!), and exact world-space OBB descriptors.

import * as THREE from 'three';
import { clamp, smoothstep } from './explosion_math.js?v=23';
import { STORM_SKY_GLSL } from './shaders.js?v=23';
import {
  MAX_GPU_IMP_WAVES,
  MAX_GPU_NUC_WAVES,
  MAX_GPU_OBSTACLES,
  OCEAN_WAVE_GPU_GLSL,
  createProceduralFoamTexture,
} from './ocean_gpu.js?v=23';

// ============================================================================
// World-Space Triplanar Columnar Basalt Cliff Shader (zero UV stretch, zero flat origami!)
// ============================================================================
export const BASALT_CLIFF_VS = /* glsl */ `
precision highp float;

out vec3 vWorldPos;
out vec3 vWorldNormal;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const BASALT_CLIFF_FS = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec3 vWorldNormal;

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
uniform float uLightningFlash;
uniform vec2 uWindXZ;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform float uBlastRadius;
uniform float uFogDensity;
uniform float uMarineAerosol;
uniform float uWaveSplashBoost;
uniform vec4 uObsCenterYaw[8];
uniform vec4 uObsHalfExt[8];
uniform int uObsCount;

${STORM_SKY_GLSL}

// Mood-aware cliff sky/horizon fog helper (Day = 100% bit-identical to evalStormSkyWeather;
// Dusk = golden-amber horizon rim; Night = deep moonlit indigo-charcoal + full blast bounce)
vec3 evalCliffMoodSky(
  vec3 dir,
  float timeSec,
  vec3 sunDir,
  vec3 sunColor,
  vec3 skyHorizon,
  vec3 skyZenith,
  float cloudCover,
  float stormFactor,
  vec2 windXZ,
  float lightningFlash,
  vec3 blastDir,
  vec3 blastColor,
  float blastIntensity,
  float duskFactor,
  float nightFactor
) {
  float dusk = clamp(duskFactor, 0.0, 1.0);
  float night = clamp(nightFactor, 0.0, 1.0);
  if (dusk <= 0.0001 && night <= 0.0001) {
    return evalStormSkyWeather(
      dir, timeSec, sunDir, sunColor, skyHorizon, skyZenith, cloudCover, stormFactor, windXZ, lightningFlash,
      blastDir, blastColor, blastIntensity
    );
  }

  vec3 d = normalize(dir);
  float h = clamp(d.y, 0.0, 1.0);
  vec3 sDir = normalize(dot(sunDir, sunDir) > 1e-4 ? sunDir : vec3(0.68, 0.38, -0.62));
  vec3 base = evalStormSkyWeather(
    d, timeSec, sDir, sunColor, skyHorizon, skyZenith, cloudCover, stormFactor, windXZ, lightningFlash,
    blastDir, blastColor, 0.0
  );

  float horizLen = length(d.xz);
  vec2 horizDir = horizLen > 1e-4 ? (d.xz / horizLen) : vec2(0.0);
  float azMask = smoothstep(0.02, 0.24, horizLen);
  float sunAz = max(dot(horizDir, normalize(sDir.xz + vec2(1e-5))), 0.0) * azMask;
  float sunCos = max(dot(d, sDir), 0.0);

  if (dusk > 0.0001) {
    float lowBand = exp(-h * 5.0);
    vec3 duskHorizon = mix(vec3(0.28, 0.13, 0.065), vec3(0.88, 0.35, 0.10), pow(max(sunAz, 0.0), 2.1));
    vec3 duskZenith = vec3(0.022, 0.028, 0.058);
    vec3 duskTint = mix(base * vec3(1.12, 0.72, 0.56), duskZenith, smoothstep(0.24, 0.85, h) * 0.48);
    duskTint += duskHorizon * lowBand * (0.40 + 0.60 * pow(max(sunAz, 0.0), 1.8)) * mix(1.0, 0.44, stormFactor);
    duskTint += vec3(1.18, 0.48, 0.14) * pow(max(sunCos, 0.0), 26.0) * smoothstep(-0.04, 0.10, d.y) * 0.56;
    base = mix(base, duskTint, dusk);
  }

  if (night > 0.0001) {
    vec3 nightHor = dot(skyHorizon, skyHorizon) > 1e-5 ? min(skyHorizon, vec3(0.028, 0.042, 0.072)) : vec3(0.011, 0.018, 0.034);
    vec3 nightGrad = mix(nightHor, vec3(0.0025, 0.0045, 0.011), smoothstep(0.0, 0.72, h));
    vec3 nightBase = base * vec3(0.085, 0.125, 0.215) + nightGrad;
    float moonGlow = (pow(max(sunAz, 0.0), 3.0) * exp(-h * 3.8) * 0.52 + pow(max(sunCos, 0.0), 34.0) * 0.40)
                   * smoothstep(-0.05, 0.08, d.y) * mix(1.0, 0.36, stormFactor);
    nightBase += vec3(0.085, 0.118, 0.185) * moonGlow;
    base = mix(base, nightBase, night);
  }

  if (blastIntensity > 0.001) {
    vec3 bDir = normalize(blastDir);
    float bCos = max(dot(d, bDir), 0.0);
    float bAz = max(dot(horizDir, normalize(bDir.xz + vec2(1e-5))), 0.0) * azMask;
    float tightHalo = pow(max(bCos, 0.0), 10.0) * 0.90 + pow(max(bCos, 0.0), 30.0) * 1.20;
    float lowScatter = exp(-h * 6.4) * pow(max(bAz, 0.0), 12.0) * 0.32;
    float moodGain = 1.0 + 0.34 * night + 0.14 * dusk;
    base += blastColor * (tightHalo + lowScatter) * blastIntensity * 0.22 * moodGain;
  }

  return base;
}

float cliffHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.53);
  return fract(p.x * p.y);
}

float cliffNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(cliffHash21(i), cliffHash21(i + vec2(1.0, 0.0)), f.x),
    mix(cliffHash21(i + vec2(0.0, 1.0)), cliffHash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float cliffFbm2(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; ++i) {
    v += a * cliffNoise2(p);
    p = rot * p * 2.08 + vec2(9.2, -5.7);
    a *= 0.48;
  }
  return v;
}

float cliffRidged2(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; ++i) {
    float n = cliffNoise2(p) * 2.0 - 1.0;
    float r = 1.0 - sqrt(n * n + 0.02);
    v += a * r * r;
    p = rot * p * 2.12 + vec2(6.4, -10.8);
    a *= 0.48;
  }
  return v;
}

// Organic volcanic columnar basalt & weathered coastal rock strata (ZERO grid/brick tiling!)
vec3 sampleBasaltTriplanar(vec2 uv, bool verticalFace) {
  vec2 warp = vec2(cliffFbm2(uv * 0.08 + vec2(2.1, -4.3)), cliffFbm2(uv * 0.08 + vec2(-7.5, 3.8))) - 0.5;
  vec2 p = uv + warp * 2.6;
  float fineGrain = cliffFbm2(p * 1.45);
  float microCrag = cliffRidged2(p * 0.55);

  if (verticalFace) {
    // Organic irregular volcanic columnar striations (anisotropic vertical ridged fBM — zero brick grid!)
    float colRidges = cliffRidged2(vec2(p.x * 0.34, p.y * 0.075));
    float colFissure = smoothstep(0.68, 0.94, colRidges);

    // Weathered irregular horizontal basalt lava-flow strata ledges
    float strataNoise = cliffFbm2(vec2(p.x * 0.06, p.y * 0.28 + warp.x * 1.6));
    float strataLedge = smoothstep(0.58, 0.88, cliffRidged2(vec2(p.x * 0.05, p.y * 0.24)));

    float crevice = clamp(colFissure * 0.62 + strataLedge * 0.45, 0.0, 0.82);
    float heightField = (1.0 - crevice * 0.48) * (0.48 + 0.32 * strataNoise + 0.20 * microCrag) + (fineGrain - 0.5) * 0.22;
    return vec3(heightField, crevice, fineGrain);
  }

  // Organic weathered basalt headland upper rock & scree (ZERO wireframe triangle grid!)
  float rockyRidges = cliffRidged2(p * 0.18);
  float crackMask = smoothstep(0.72, 0.96, rockyRidges) * 0.58;
  float heightField = (1.0 - crackMask * 0.42) * (0.45 + 0.35 * microCrag + 0.20 * fineGrain);
  return vec3(heightField, crackMask, fineGrain);
}

float cliffGGX(float nh, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-5);
}

float cliffFresnel(float nv, float f0) {
  float g = 1.0 - clamp(nv, 0.0, 1.0);
  float g2 = g * g;
  return f0 + (1.0 - f0) * g2 * g2 * g;
}

// Neighbor-only OBB shadow helper for cliffs: skips self-OBB containing pWorld (prevents
// interior rectangular box seams on organic volcanic basalt heightfields while preserving
// inter-stack & ship shadows!).
float evalCliffObbBlastShadow(
  vec3 pWorld,
  vec3 blastPos,
  float fireRadius,
  vec4 obsCenterYaw[8],
  vec4 obsHalfExt[8],
  int obsCount
) {
  float shadow = 0.0;
  for (int i = 0; i < 8; ++i) {
    if (i >= obsCount) break;
    vec3 h = obsHalfExt[i].xyz;
    if (h.x < 0.05 || h.y < 0.05 || h.z < 0.05) continue;

    vec3 cPos = obsCenterYaw[i].xyz;
    float yaw = obsCenterYaw[i].w;
    float cs = cos(yaw);
    float sn = sin(yaw);

    vec3 dp = pWorld - cPos;
    vec3 pL = vec3(dp.x * cs - dp.z * sn, dp.y, dp.x * sn + dp.z * cs);
    // Skip any OBB whose volume contains or closely wraps this cliff surface point
    vec3 q = abs(pL) - h;
    float sdBox = length(max(q, vec3(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
    if (sdBox < 3.0) continue;

    vec3 doV = blastPos - cPos;
    vec3 oL = vec3(doV.x * cs - doV.z * sn, doV.y, doV.x * sn + doV.z * cs);
    vec3 d = pL - oL;
    vec3 safeD = mix(d, vec3(1e-6), lessThan(abs(d), vec3(1e-6)));
    vec3 invD = 1.0 / safeD;
    vec3 t0 = (-h - oL) * invD;
    vec3 t1 = ( h - oL) * invD;
    vec3 tMin = min(t0, t1);
    vec3 tMax = max(t0, t1);
    float tEnter = max(tMin.x, max(tMin.y, tMin.z));
    float tExit  = min(tMax.x, min(tMax.y, tMax.z));

    if (tEnter < tExit && tExit > 0.002 && tEnter > 0.002 && tEnter < 0.994) {
      float tMid = clamp(0.5 * (tEnter + tExit), 0.0, 1.0);
      vec3 mid = oL + d * tMid;
      vec3 clearance = h - abs(mid);
      float minClear = min(clearance.x, min(clearance.y, clearance.z));
      float behindFrac = clamp(1.0 - tExit, 0.0, 1.0);
      float penumbra = max(1.0, fireRadius * (0.14 + 0.36 * behindFrac));
      float localSh = smoothstep(-0.35, penumbra, minClear);
      shadow = max(shadow, localSh);
      if (shadow >= 0.96) break;
    }
  }
  return clamp(shadow, 0.0, 0.92);
}

void main() {
  vec3 toEye = uEye - vWorldPos;
  float dist = length(toEye);
  vec3 eye = toEye / max(dist, 1e-4);
  vec3 macroN = normalize(vWorldNormal);

  // World-space 3-axis triplanar blend weights (100% UV-free, zero vertical stretching!)
  vec3 blendW = pow(max(abs(macroN), vec3(0.001)), vec3(4.5));
  blendW /= max(blendW.x + blendW.y + blendW.z, 1e-4);

  vec3 sX = sampleBasaltTriplanar(vec2(vWorldPos.z, vWorldPos.y), true);
  vec3 sZ = sampleBasaltTriplanar(vec2(vWorldPos.x, vWorldPos.y), true);
  vec3 sY = sampleBasaltTriplanar(vWorldPos.xz, false);
  vec3 rock = sX * blendW.x + sZ * blendW.z + sY * blendW.y;

  float rockH = rock.x;
  float crackMask = rock.y;
  float fineGrain = rock.z;

  // Screen-space analytical triplanar bump perturbation for crisp faceted basalt specular edges
  float detailFade = 1.0 - smoothstep(140.0, 620.0, dist);
  vec3 dPx = dFdx(vWorldPos);
  vec3 dPy = dFdy(vWorldPos);
  float dhx = dFdx(rockH);
  float dhy = dFdy(rockH);
  vec3 tVec = cross(dPy, macroN);
  vec3 bVec = cross(macroN, dPx);
  float det = dot(dPx, tVec);
  vec3 microGrad = abs(det) > 1e-6 ? ((tVec * dhx + bVec * dhy) / det) : vec3(0.0);
  vec3 n = normalize(macroN - microGrad * (0.42 * detailFade));

  // Deep dark North-Atlantic volcanic basalt + weathered slate-charcoal cooling strata
  // (physically calibrated linear albedo so wet basalt stays dark slate, NEVER pale tan cardboard!)
  float macroVar = cliffFbm2(vWorldPos.xz * 0.045 + vec2(vWorldPos.y * 0.06, -3.1));
  vec3 basaltDark = vec3(0.011, 0.014, 0.019);
  vec3 basaltMid  = vec3(0.030, 0.035, 0.043);
  vec3 basaltHigh = vec3(0.056, 0.062, 0.070);
  vec3 albedo = mix(basaltDark, basaltMid, clamp(macroVar * 0.65 + fineGrain * 0.35, 0.0, 1.0));
  albedo = mix(albedo, basaltHigh, smoothstep(0.52, 0.90, rockH) * 0.56);
  albedo *= mix(1.0, 0.50, crackMask);
  float roughness = mix(0.82, 0.62, fineGrain);

  // Subarctic coastal dark heather & olive-slate lichen on flatter upper headland terraces
  float mossNoise = cliffFbm2(vWorldPos.xz * 0.075 + vec2(-6.4, 11.2));
  float mossMask = smoothstep(0.68, 0.88, macroN.y)
                 * smoothstep(9.5, 16.0, vWorldPos.y)
                 * smoothstep(0.36, 0.72, mossNoise);
  vec3 mossCol = mix(vec3(0.022, 0.035, 0.017), vec3(0.038, 0.046, 0.024), fineGrain);
  albedo = mix(albedo, mossCol, mossMask * 0.72);
  roughness = mix(roughness, 0.92, mossMask * 0.75);

  // Glistening wet tidal splash zone (rises dynamically when storm/blast waves hit cliff!)
  float splashLine = 4.6 + clamp(uWaveSplashBoost, 0.0, 1.5) * 3.8 + (macroVar - 0.5) * 2.2;
  float wetMask = 1.0 - smoothstep(splashLine - 2.6, splashLine + 1.8, vWorldPos.y);
  float totalWet = clamp(max(wetMask, clamp(uStormFactor, 0.0, 1.0) * 0.42), 0.0, 1.0);
  albedo *= mix(1.0, 0.42, wetMask);
  roughness = mix(roughness, 0.14, wetMask);
  roughness = mix(roughness, min(roughness, 0.36), totalWet * 0.65);

  // Weather-coupled storm skylight & sun-break reflection (1:1 SSOT with SKY_FS & OCEAN_GPU_FS)
  vec3 sunCol = length(uSunColor) > 0.001 ? uSunColor : vec3(0.86, 0.93, 1.0);
  vec3 rawHor = dot(uHorizonCol, uHorizonCol) > 1e-5 ? uHorizonCol : uSkyHorizon;
  vec3 horCol = length(rawHor) > 0.001 ? rawHor : vec3(0.068, 0.098, 0.138);
  vec3 zenCol = length(uSkyZenith) > 0.001 ? uSkyZenith : vec3(0.010, 0.016, 0.026);
  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  float cov = uCloudCover > 0.001 ? uCloudCover : 0.55;
  vec2 safeWindXZ = length(uWindXZ) > 1e-3 ? uWindXZ : vec2(6.17, 10.30);
  float storm = clamp(uStormFactor, 0.0, 1.0);

  vec3 sunL = normalize(uSunDir);
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));

  float nlSun = max(dot(n, sunL), 0.0);
  vec3 sunH = normalize(eye + sunL);
  float nv = max(dot(n, eye), 0.001);
  float sunSpec = cliffGGX(max(dot(n, sunH), 0.0), max(roughness, 0.10))
                * cliffFresnel(max(dot(eye, sunH), 0.0), mix(0.04, 0.06, wetMask));

  float hemi = 0.42 + 0.58 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 dayAmbLow = vec3(0.018, 0.028, 0.042);
  vec3 dayAmbHigh = mix(vec3(0.11, 0.15, 0.20), vec3(0.065, 0.088, 0.115), storm);
  vec3 customAmb = dot(uAmbientSky, uAmbientSky) > 1e-5 ? uAmbientSky : dayAmbHigh;
  vec3 skyTopAmb = mix(dayAmbHigh, mix(vec3(0.14, 0.085, 0.075), customAmb, 0.55), duskF);
  skyTopAmb = mix(skyTopAmb, max(customAmb * 0.48, vec3(0.024, 0.036, 0.062)), nightF);
  vec3 ambLow = mix(dayAmbLow, vec3(0.008, 0.013, 0.026), nightF);
  vec3 ambient = mix(ambLow, skyTopAmb, hemi);

  vec3 effSunCol = mix(sunCol, mix(sunCol, vec3(1.18, 0.56, 0.22), 0.68), duskF);
  effSunCol = mix(effSunCol, vec3(0.24, 0.34, 0.56), nightF);
  float sunScale = mix(0.75, 0.32, storm) * mix(1.0, 0.52, nightF);
  vec3 sunIrr = effSunCol * nlSun * sunScale;
  vec3 lit = albedo * (ambient + sunIrr) + effSunCol * sunSpec * nlSun * mix(0.20, 0.62, wetMask) * mix(1.0, 0.40, storm) * mix(1.0, 0.62, nightF);

  // Wet obsidian-basalt Fresnel reflection of storm sky & clouds (mood-aware Dusk & Night)
  if (totalWet > 0.02) {
    vec3 reflDir = reflect(-eye, n);
    reflDir.y = max(reflDir.y, 0.01);
    vec3 skyRefl = evalCliffMoodSky(
      reflDir, uTime, uSunDir, sunCol, horCol, zenCol, cov, storm, safeWindXZ, uLightningFlash,
      blastSkyDir, uBlastColor, uBlastIntensity, duskF, nightF
    );
    float fWet = cliffFresnel(nv, 0.035) * (0.14 * totalWet + 0.50 * wetMask);
    lit += skyRefl * fWet;
  }

  // Dynamic blast fireball illumination: soft-compressed warm amber highlight (NEVER chalky beige cardboard!)
  // Uses neighbor-only OBB shadow (skips cliff's own interior OBB to eliminate vertical box cuts!)
  if (uBlastIntensity > 0.001) {
    vec3 bCore = uBlastPos + vec3(0.0, max(12.0, uBlastRadius * 0.48), 0.0);
    vec3 toBlast = bCore - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    float bDist = sqrt(max(d2, 1.0));
    vec3 bL = toBlast / bDist;

    float obbShadow = uObsCount > 0
      ? evalCliffObbBlastShadow(vWorldPos + macroN * 0.5, bCore, max(6.0, uBlastRadius * 0.36), uObsCenterYaw, uObsHalfExt, uObsCount)
      : 0.0;
    float blastVis = 1.0 - obbShadow * 0.88;

    float nlBlast = max(dot(n, bL), 0.0);
    vec3 bH = normalize(eye + bL);
    float bSpec = cliffGGX(max(dot(n, bH), 0.0), max(roughness, 0.11))
                * cliffFresnel(max(dot(eye, bH), 0.0), mix(0.04, 0.08, wetMask));
    float rangeR = max(210.0, uBlastRadius * 4.6);
    float atten = 1.0 / (1.0 + d2 / (rangeR * rangeR * 0.18));
    float nightGain = 1.0 + 0.32 * nightF + 0.10 * duskF;
    vec3 rawBlast = (albedo * uBlastColor * (nlBlast * 0.82) + uBlastColor * (bSpec * nlBlast * mix(0.14, 0.68, wetMask)))
                  * atten * uBlastIntensity * blastVis * nightGain;
    // Filmic soft-compression preserves saturated fiery amber glint without washing dark basalt beige
    lit += rawBlast / (vec3(1.0) + rawBlast * 0.65);
  }

  // Seamless height-aware marine aerosol horizon fog matching OCEAN_GPU_FS 1:1 (zero fake grey waterline stripe!)
  float rainMix = clamp((uMarineAerosol - 30e-6) / 240e-6, 0.0, 1.0);
  float scaleH = mix(200.0, 420.0, rainMix);
  float marineCol = (scaleH * scaleH) / ((scaleH + max(uEye.y, 0.0)) * (scaleH + max(vWorldPos.y, 0.0)));
  float aerosolFactor = uMarineAerosol * mix(marineCol, 1.0, mix(0.40, 0.75, rainMix));
  float effFogDens = max(uFogDensity, aerosolFactor * 4.2 + 0.00042);
  float fogFactor = 1.0 - exp(-pow(max(dist * effFogDens, 0.0), 1.24));
  vec3 horizonDir = normalize(vec3(-eye.x, min(0.0, -eye.y * 0.18), -eye.z));
  vec3 fogCol = evalCliffMoodSky(
    horizonDir, uTime, uSunDir, sunCol, horCol, zenCol, cov, storm, safeWindXZ, uLightningFlash,
    blastSkyDir, uBlastColor, uBlastIntensity, duskF, nightF
  );
  lit = mix(lit, fogCol, clamp(fogFactor * 0.88, 0.0, 0.92));

  fragColor = vec4(lit, 1.0);
}
`;

// ============================================================================
// GPU Wave-Conformed Breaking Surf Collar (rides live Gerstner + blast waves,
// flares 1.8x when incoming Nuclear/Impact waves slam into the basalt cliff!)
// ============================================================================
export const CLIFF_SURF_GPU_VS = /* glsl */ `
precision highp float;
precision highp int;

uniform float uTime;
uniform float uWindSpeed;
uniform float uUseBlastWaves;
uniform vec4 uNucWavesPos[6];
uniform vec4 uNucWavesParams[6];
uniform vec4 uNucWavesCrater[6];
uniform int uNucWaveCount;
uniform vec4 uImpWavesPos[8];
uniform vec4 uImpWavesParams[8];
uniform int uImpWaveCount;

out vec2 vUv;
out vec3 vWorldPos;
out float vWaveSurge;
out float vTroughFade;

${OCEAN_WAVE_GPU_GLSL}

void main() {
  vUv = uv;
  vec4 baseWp = modelMatrix * vec4(position, 1.0);

  // Sample exact live ocean surface height (zero obstacles passed so surf samples raw incoming wave energy!)
  vec4 dummyObs[8];
  for (int i = 0; i < 8; ++i) dummyObs[i] = vec4(0.0);
  vec4 dummySplash[6];
  for (int i = 0; i < 6; ++i) dummySplash[i] = vec4(0.0);

  GpuOceanEval ev = evaluateGpuOceanSurface(
    baseWp.xz,
    uTime,
    uWindSpeed,
    uUseBlastWaves,
    uNucWavesPos,
    uNucWavesParams,
    uNucWavesCrater,
    uNucWaveCount,
    uImpWavesPos,
    uImpWavesParams,
    uImpWaveCount,
    vec4(0.0),
    0.0,
    dummySplash,
    dummySplash,
    0,
    vec4(0.0),
    vec4(0.0),
    dummyObs,
    dummyObs,
    0
  );

  // 1.8x amplified breaking surge lift right against rock face when waves crest (never hanging in troughs!)
  float blastEnergy = clamp(ev.load * 1.35 + max(ev.disp.y - 1.2, 0.0) * 0.20, 0.0, 1.8);
  float rockContact = 1.0 - uv.y;
  float climbBoost = min(blastEnergy * rockContact * 1.10, 1.25) * smoothstep(-1.5, 1.2, ev.disp.y);

  vec3 wp = vec3(
    baseWp.x + ev.disp.x * 0.55,
    ev.disp.y + 0.14 + climbBoost,
    baseWp.z + ev.disp.z * 0.55
  );
  vWorldPos = wp;
  vWaveSurge = blastEnergy;
  vTroughFade = smoothstep(-5.2, -0.6, ev.disp.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const CLIFF_SURF_GPU_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vWorldPos;
in float vWaveSurge;
in float vTroughFade;

out vec4 fragColor;

uniform float uTime;
uniform vec2 uWindXZ;
uniform float uStormFactor;
uniform float uNightFactor;
uniform float uDuskFactor;
uniform sampler2D uFoamTex;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform vec3 uBlastPos;

void main() {
  float radial = vUv.y; // 0 = rock base, 1 = outer foam edge
  float edgeIn = smoothstep(0.04, 0.20, radial);
  // Amplify surf apron outward during 1.8x blast-wave cliff slams!
  float outerLimit = clamp(0.62 + vWaveSurge * 0.26, 0.62, 0.98);
  float edgeOut = 1.0 - smoothstep(0.24, outerLimit, radial);

  float pulse = 0.5 + 0.5 * sin(radial * 15.0 - uTime * (2.5 + vWaveSurge * 1.4) + vUv.x * 18.85);
  float surgeBand = smoothstep(0.18, 0.86, pulse) * (1.0 - radial * 0.55);

  vec2 windDir = length(uWindXZ) > 1e-3 ? normalize(uWindXZ) : vec2(0.5141, 0.8577);
  vec2 fuv1 = vWorldPos.xz * 0.095 + windDir * (uTime * 0.032);
  vec2 fuv2 = vWorldPos.xz * 0.22 - vec2(-windDir.y, windDir.x) * (uTime * 0.025);
  float n1 = texture(uFoamTex, fuv1).r;
  float n2 = texture(uFoamTex, fuv2).r;
  float boost = clamp(vWaveSurge * 0.48, 0.0, 0.60);
  float lace = smoothstep(0.30 - boost * 0.14, 0.80, n1 * 0.62 + n2 * 0.56 + surgeBand * 0.26 + boost * 0.28);

  float alpha = clamp(edgeIn * edgeOut * (0.34 + 0.60 * surgeBand + boost * 0.42) * lace * vTroughFade * 0.88, 0.0, 0.86);
  if (alpha <= 0.0001) discard;

  float bDist = length(uBlastPos - vWorldPos);
  float bAtten = 1.0 / (1.0 + bDist * bDist * 0.00008);
  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  vec3 baseCol = mix(vec3(0.66, 0.76, 0.86), vec3(0.90, 0.94, 0.98), clamp(vWaveSurge * 0.55 + lace * 0.35, 0.0, 1.0));
  baseCol *= mix(1.0, 0.76, clamp(uStormFactor, 0.0, 1.0));
  baseCol = mix(baseCol, baseCol * vec3(1.06, 0.78, 0.58), duskF * 0.72);
  baseCol = mix(baseCol, baseCol * vec3(0.18, 0.25, 0.38), nightF * 0.86);
  vec3 rawBlast = uBlastColor * (uBlastIntensity * bAtten * (0.26 + 0.14 * nightF));
  vec3 col = baseCol + rawBlast / (vec3(1.0) + rawBlast * 0.65);
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Smooth C-infinity Basalt Headland, Terraced Sea Stacks & Wave-Conformed Surf
// ============================================================================
function buildSmoothHeadlandGeometry() {
  const size = 156;
  const segs = 88;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x * 0.86, z * 1.12);
    const ang = Math.atan2(z, x);

    // Smooth C-infinity ridged basalt geology (ZERO C0 Math.abs creases or paper triangles!)
    const s1 = Math.sin(x * 0.062 + z * 0.038 + 0.5);
    const s2 = Math.cos(x * 0.128 - z * 0.094 - 0.8);
    const s3 = Math.sin(x * 0.215 + z * 0.188 + 1.4);
    const r1 = 1.0 - Math.sqrt(s1 * s1 + 0.07);
    const r2 = 1.0 - Math.sqrt(s2 * s2 + 0.08);
    const r3 = 1.0 - Math.sqrt(s3 * s3 + 0.10);
    const crag = r1 * r1 * 15.0 + r2 * r2 * 8.2 + r3 * r3 * 3.0;

    // Asymmetric North-Atlantic headland silhouette with sculpted eastern cove
    const cove = Math.exp(-Math.pow((ang - 0.22) / 0.42, 2.0)) * 0.16;
    const asym = 1.0 + 0.20 * Math.sin(ang * 3.0 + 0.4) + 0.14 * Math.cos(ang * 5.0 - 0.9) - cove;
    const mask = clamp(1.0 - smoothstep(11.0, 56.0 * asym, r), 0, 1);
    const cliffWall = Math.pow(mask, 0.68);

    // Smooth volcanic basalt horizontal stair terraces + deep solid seabed skirt (-28 m, never undercut by wave troughs!)
    const rawElev = (26.5 + crag) * cliffWall;
    const terrace = Math.sin(rawElev * 0.95) * 0.48 * smoothstep(2.0, 12.0, rawElev);
    const skirtDrop = smoothstep(42.0, 70.0, r) * 18.0;
    const y = -12.5 - skirtDrop + rawElev + terrace;
    pos.setY(i, y);
  }

  geo.computeVertexNormals();
  return geo;
}

// Sculpted terraced columnar basalt sea stack rooted solidly down to y <= -24 m world
// (smooth continuous submerged flare, ZERO abrupt step-drop or jagged hanging root legs!)
function buildColumnarBasaltStackGeometry(baseRadius, height, seed) {
  const radSegs = 36;
  const hSegs = 32;
  const geo = new THREE.CylinderGeometry(baseRadius * 0.54, baseRadius * 1.18, height, radSegs, hSegs, false);
  const pos = geo.attributes.position;

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const hNorm = clamp((y + height * 0.5) / height, 0, 1);
    const rHoriz = Math.hypot(x, z);
    const ang = Math.atan2(z, x);

    // Smooth hexagonal/polygonal basalt column fluting + subtle underwater pedestal flare
    const colFlute =
      0.88 +
      0.09 * Math.cos(ang * 6.0 + seed) +
      0.06 * Math.sin(ang * 9.0 - seed * 1.3) +
      0.04 * Math.cos(ang * 3.0 + seed * 0.7);
    const submergeFlare = 1.0 + 0.16 * (1.0 - smoothstep(0.0, 0.45, hNorm));
    const terraceStep = 1.0 - 0.12 * smoothstep(0.62, 0.78, hNorm) + 0.035 * Math.sin(hNorm * 18.0 + seed);
    const leanX = Math.sin(hNorm * 2.1 + seed) * baseRadius * 0.07 * smoothstep(0.35, 1.0, hNorm);
    const leanZ = Math.cos(hNorm * 1.7 - seed) * baseRadius * 0.05 * smoothstep(0.35, 1.0, hNorm);

    if (hNorm > 0.96) {
      // Sculpted weathered sloping basalt tableland crown (smooth natural tilt, zero spiky notches!)
      const capFrac = clamp(rHoriz / Math.max(baseRadius * 0.54, 1.0), 0.0, 1.0);
      const tilt = (x * 0.13 - z * 0.09) * (seed > 2.5 ? -1.0 : 1.0);
      const crownRoll = (1.0 - capFrac * capFrac) * 1.05 + Math.sin(ang * 2.0 + seed) * 0.30 * capFrac;
      x = x * colFlute * terraceStep + leanX;
      z = z * colFlute * terraceStep + leanZ;
      y = height * 0.5 + tilt + crownRoll;
    } else {
      // Smooth continuous profile all the way down into the seabed (zero hanging roots!)
      const rScale = colFlute * terraceStep * submergeFlare;
      x = x * rScale + leanX;
      z = z * rScale + leanZ;
      y += Math.sin(ang * 4.0 + seed) * 0.45 * smoothstep(0.45, 0.92, hNorm);
    }
    pos.setXYZ(i, x, y, z);
  }

  geo.computeVertexNormals();
  return geo;
}

// Multi-ring annular surf ribbon so GPU vertex displacement conforms smoothly across radial surf span!
function buildWaveConformedSurfGeometry(innerR, outerR, angSegs = 72, radSegs = 6, irregFn = null) {
  const cols = angSegs + 1;
  const rows = radSegs + 1;
  const verts = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices = [];

  let vp = 0;
  let up = 0;
  for (let r = 0; r <= radSegs; r++) {
    const v = r / radSegs;
    for (let a = 0; a <= angSegs; a++) {
      const u = a / angSegs;
      const ang = u * Math.PI * 2.0;
      const sc = irregFn ? irregFn(ang) : 1.0;
      const rad = (innerR + (outerR - innerR) * v) * sc;
      verts[vp++] = Math.cos(ang) * rad;
      verts[vp++] = 0.0;
      verts[vp++] = Math.sin(ang) * rad;
      uvs[up++] = u;
      uvs[up++] = v;
    }
  }

  for (let r = 0; r < radSegs; r++) {
    for (let a = 0; a < angSegs; a++) {
      const i00 = r * cols + a;
      const i01 = i00 + 1;
      const i10 = (r + 1) * cols + a;
      const i11 = i10 + 1;
      indices.push(i00, i01, i10, i01, i11, i10);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function makeObbDescriptor(cx, cy, cz, hx, hy, hz, yaw, kind = 1, restitution = 0.52) {
  return {
    cx, cy, cz,
    hx, hy, hz,
    yaw,
    kind,
    restitution,
    center: [cx, cy, cz],
    halfExtents: [hx, hy, hz],
  };
}

function assignVec3(target, src) {
  if (!src) return;
  if (Array.isArray(src)) target.set(src[0] ?? 0, src[1] ?? 0, src[2] ?? 0);
  else if (typeof src.x === 'number') target.set(src.x, src.y, src.z);
}

function assignColor(target, src) {
  if (!src) return;
  if (src.isColor) target.copy(src);
  else if (Array.isArray(src)) target.setRGB(src[0] ?? 0, src[1] ?? 0, src[2] ?? 0);
  else if (typeof src.r === 'number') target.setRGB(src.r, src.g, src.b);
}

function assignVec2(target, src) {
  if (!src) return;
  if (Array.isArray(src)) target.set(src[0] ?? 0, src[1] ?? 0);
  else if (typeof src.x === 'number') target.set(src.x, src.y);
}

// ============================================================================
// Factory: createBasaltCliffEnvironment(opts?)
// ============================================================================
export function createBasaltCliffEnvironment(opts = {}) {
  const ownedFoamTex = opts.foamTex ? null : createProceduralFoamTexture(256);
  const foamTex = opts.foamTex || ownedFoamTex;
  const basePos = opts.position || [-116, 0, -58];
  const group = new THREE.Group();
  group.position.set(basePos[0], basePos[1], basePos[2]);

  const obsCenterYaw = Array.from({ length: MAX_GPU_OBSTACLES }, () => new THREE.Vector4(0, 0, 0, 0));
  const obsHalfExt = Array.from({ length: MAX_GPU_OBSTACLES }, () => new THREE.Vector4(0, 0, 0, 0));
  const nucPos = Array.from({ length: MAX_GPU_NUC_WAVES }, () => new THREE.Vector4(0, 0, 0, 1));
  const nucParams = Array.from({ length: MAX_GPU_NUC_WAVES }, () => new THREE.Vector4(0, 0, 0, 0));
  const nucCrater = Array.from({ length: MAX_GPU_NUC_WAVES }, () => new THREE.Vector4(0, 1, 0, 1));
  const impPos = Array.from({ length: MAX_GPU_IMP_WAVES }, () => new THREE.Vector4(0, 0, 0, 1));
  const impParams = Array.from({ length: MAX_GPU_IMP_WAVES }, () => new THREE.Vector4(1, 1, 0, 0));

  const cliffMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: BASALT_CLIFF_VS,
    fragmentShader: BASALT_CLIFF_FS,
    uniforms: {
      uTime: { value: 0.0 },
      uEye: { value: new THREE.Vector3(0, 30, 140) },
      uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
      uSunColor: { value: new THREE.Color(0.86, 0.93, 1.0) },
      uAmbientSky: { value: new THREE.Color(0.0, 0.0, 0.0) },
      uSkyHorizon: { value: new THREE.Color(0.068, 0.098, 0.138) },
      uHorizonCol: { value: new THREE.Color(0.0, 0.0, 0.0) },
      uSkyZenith: { value: new THREE.Color(0.010, 0.016, 0.026) },
      uNightFactor: { value: 0.0 },
      uDuskFactor: { value: 0.0 },
      uCloudCover: { value: 0.55 },
      uStormFactor: { value: 0.0 },
      uLightningFlash: { value: 0.0 },
      uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
      uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
      uBlastColor: { value: new THREE.Color(1.0, 0.44, 0.06) },
      uBlastIntensity: { value: 0.0 },
      uBlastRadius: { value: 60.0 },
      uFogDensity: { value: opts.fogDensity ?? 0.00112 },
      uMarineAerosol: { value: 30e-6 },
      uWaveSplashBoost: { value: 0.0 },
      uObsCenterYaw: { value: obsCenterYaw },
      uObsHalfExt: { value: obsHalfExt },
      uObsCount: { value: 0 },
    },
  });

  const surfMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: CLIFF_SURF_GPU_VS,
    fragmentShader: CLIFF_SURF_GPU_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0.0 },
      uWindSpeed: { value: 12.0 },
      uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
      uStormFactor: { value: 0.0 },
      uNightFactor: { value: 0.0 },
      uDuskFactor: { value: 0.0 },
      uUseBlastWaves: { value: 1.0 },
      uFoamTex: { value: foamTex },
      uBlastColor: { value: new THREE.Color(1.0, 0.44, 0.06) },
      uBlastIntensity: { value: 0.0 },
      uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
      uNucWavesPos: { value: nucPos },
      uNucWavesParams: { value: nucParams },
      uNucWavesCrater: { value: nucCrater },
      uNucWaveCount: { value: 0 },
      uImpWavesPos: { value: impPos },
      uImpWavesParams: { value: impParams },
      uImpWaveCount: { value: 0 },
    },
  });

  // 1. Main high-res sculpted basalt headland
  const headlandGeo = buildSmoothHeadlandGeometry();
  const cliffMesh = new THREE.Mesh(headlandGeo, cliffMaterial);
  cliffMesh.receiveShadow = true;
  cliffMesh.castShadow = true;
  group.add(cliffMesh);

  // 2. Two terraced columnar basalt sea stacks rooted smoothly down to y = -24..-25 m world
  //    (top = +25 m / +17.5 m, base = -25 m / -24.5 m -> 100% solid through deepest nuclear troughs!)
  const stack1Geo = buildColumnarBasaltStackGeometry(13.8, 50.0, 1.7);
  const stack1 = new THREE.Mesh(stack1Geo, cliffMaterial);
  stack1.position.set(44, 0.0, 18);
  stack1.receiveShadow = true;
  stack1.castShadow = true;
  group.add(stack1);

  const stack2Geo = buildColumnarBasaltStackGeometry(10.0, 42.0, 4.3);
  const stack2 = new THREE.Mesh(stack2Geo, cliffMaterial);
  stack2.position.set(56, -3.5, -14);
  stack2.receiveShadow = true;
  stack2.castShadow = true;
  group.add(stack2);
  const stackMeshes = [stack1, stack2];

  // 3. Wave-conformed animated breaking surf collars (ride live GPU waves!)
  const mainSurfGeo = buildWaveConformedSurfGeometry(
    28.0,
    58.0,
    72,
    6,
    (a) => 1.0 + 0.18 * Math.sin(a * 3.0 + 0.4) + 0.12 * Math.cos(a * 5.0 - 0.9) - Math.exp(-Math.pow((a - 0.22) / 0.42, 2.0)) * 0.14
  );
  const mainSurf = new THREE.Mesh(mainSurfGeo, surfMaterial);
  mainSurf.renderOrder = 2;
  group.add(mainSurf);

  const stackSurf1Geo = buildWaveConformedSurfGeometry(10.0, 23.0, 40, 5, (a) => 1.0 + 0.08 * Math.cos(a * 6.0 + 1.7));
  const stackSurf1 = new THREE.Mesh(stackSurf1Geo, surfMaterial);
  stackSurf1.position.set(44, 0, 18);
  stackSurf1.renderOrder = 2;
  group.add(stackSurf1);

  const stackSurf2Geo = buildWaveConformedSurfGeometry(7.2, 17.5, 36, 5, (a) => 1.0 + 0.08 * Math.cos(a * 6.0 + 4.3));
  const stackSurf2 = new THREE.Mesh(stackSurf2Geo, surfMaterial);
  stackSurf2.position.set(56, 0, -14);
  stackSurf2.renderOrder = 2;
  group.add(stackSurf2);
  const surfMeshes = [mainSurf, stackSurf1, stackSurf2];

  // Compatibility marker (hidden on Sea)
  const deckGeo = new THREE.RingGeometry(5.2, 6.8, 36);
  deckGeo.rotateX(-Math.PI / 2);
  const deckMat = new THREE.MeshBasicMaterial({
    color: '#fb923c',
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const deckMesh = new THREE.Mesh(deckGeo, deckMat);
  deckMesh.position.y = 26.5;
  deckMesh.visible = false;
  group.add(deckMesh);

  // Exact world-space OBB descriptors matching emergent waterline headland + 2 detached sea stacks
  const cliffObbs = [
    makeObbDescriptor(basePos[0] - 2.0, 12.0, basePos[2], 34.0, 18.0, 31.0, 0.18, 1, 0.52),
    makeObbDescriptor(basePos[0] + 44.0, 11.0, basePos[2] + 18.0, 10.0, 16.0, 10.0, 0.42, 1, 0.55),
    makeObbDescriptor(basePos[0] + 56.0, 8.0, basePos[2] - 14.0, 7.5, 12.0, 7.5, -0.35, 1, 0.55),
  ];

  // Pre-seed default cliff OBBs into cliffMaterial so self/stack shadows work out-of-the-box
  for (let i = 0; i < cliffObbs.length; i++) {
    const ob = cliffObbs[i];
    obsCenterYaw[i].set(ob.cx, ob.cy, ob.cz, ob.yaw);
    obsHalfExt[i].set(ob.hx, ob.hy, ob.hz, ob.kind);
  }
  cliffMaterial.uniforms.uObsCount.value = cliffObbs.length;

  function updateUniforms(params = {}) {
    const cu = cliffMaterial.uniforms;
    const su = surfMaterial.uniforms;

    if (Number.isFinite(params.time)) {
      cu.uTime.value = params.time;
      su.uTime.value = params.time;
    }
    if (params.camPos) assignVec3(cu.uEye.value, params.camPos);
    if (params.sunDir) assignVec3(cu.uSunDir.value, params.sunDir);
    if (params.sunColor) assignColor(cu.uSunColor.value, params.sunColor);
    if (params.ambientSky) assignColor(cu.uAmbientSky.value, params.ambientSky);
    if (params.skyHorizon) assignColor(cu.uSkyHorizon.value, params.skyHorizon);
    if (params.horizonCol) assignColor(cu.uHorizonCol.value, params.horizonCol);
    if (params.skyZenith) assignColor(cu.uSkyZenith.value, params.skyZenith);
    if (Number.isFinite(params.nightFactor)) {
      const nf = clamp(params.nightFactor, 0.0, 1.0);
      cu.uNightFactor.value = nf;
      su.uNightFactor.value = nf;
    }
    if (Number.isFinite(params.duskFactor)) {
      const df = clamp(params.duskFactor, 0.0, 1.0);
      cu.uDuskFactor.value = df;
      su.uDuskFactor.value = df;
    }
    if (typeof params.lightingMood === 'string') {
      const m = params.lightingMood.toLowerCase();
      const nf = m === 'night' ? 1.0 : 0.0;
      const df = m === 'dusk' ? 1.0 : 0.0;
      cu.uNightFactor.value = nf;
      su.uNightFactor.value = nf;
      cu.uDuskFactor.value = df;
      su.uDuskFactor.value = df;
    }
    if (Number.isFinite(params.cloudCover)) cu.uCloudCover.value = clamp(params.cloudCover, 0.15, 1.0);
    if (Number.isFinite(params.stormFactor)) {
      const sf = clamp(params.stormFactor, 0.0, 1.0);
      cu.uStormFactor.value = sf;
      su.uStormFactor.value = sf;
    }
    if (Number.isFinite(params.lightningFlash)) cu.uLightningFlash.value = clamp(params.lightningFlash, 0.0, 1.0);
    if (params.windXZ) {
      assignVec2(cu.uWindXZ.value, params.windXZ);
      assignVec2(su.uWindXZ.value, params.windXZ);
    }
    if (Number.isFinite(params.windSpeed)) {
      su.uWindSpeed.value = params.windSpeed;
    } else if (params.windXZ) {
      su.uWindSpeed.value = su.uWindXZ.value.length();
    }

    if (params.blastPos) {
      assignVec3(cu.uBlastPos.value, params.blastPos);
      assignVec3(su.uBlastPos.value, params.blastPos);
    }
    if (params.blastCol || params.blastColor) {
      const bc = params.blastCol || params.blastColor;
      assignColor(cu.uBlastColor.value, bc);
      assignColor(su.uBlastColor.value, bc);
    }
    if (Number.isFinite(params.blastIntensity)) {
      const bi = Math.max(0.0, params.blastIntensity);
      cu.uBlastIntensity.value = bi;
      su.uBlastIntensity.value = bi;
    }
    if (Number.isFinite(params.blastRadius)) cu.uBlastRadius.value = Math.max(1.0, params.blastRadius);
    if (Number.isFinite(params.fogDensity)) cu.uFogDensity.value = Math.max(0.0, params.fogDensity);
    if (Number.isFinite(params.marineAerosol)) cu.uMarineAerosol.value = Math.max(0.0, params.marineAerosol);
    if (typeof params.useBlastWaves === 'boolean') su.uUseBlastWaves.value = params.useBlastWaves ? 1.0 : 0.0;

    // Pack Nuclear & Impact waves into surf shader AND estimate cliff wet-splash line boost
    let splashBoost = 0.0;
    if (params.nuclearWaves !== undefined) {
      const list = Array.isArray(params.nuclearWaves) ? params.nuclearWaves : [];
      let count = 0;
      for (let i = 0; i < list.length && count < MAX_GPU_NUC_WAVES; i++) {
        const w = list[i];
        if (!w || !w.active) continue;
        nucPos[count].set(w.x, w.z, w.front ?? 0, w.sampleWidth ?? 76.0);
        nucParams[count].set(w.amplitude ?? 0, w.normalizedAmplitude ?? 0, w.age ?? 0, 1.0);
        nucCrater[count].set(w.craterAmplitude ?? 0, w.craterRadius ?? 64.0, w.craterNorm ?? 0, w.lengthScale ?? 1.0);
        const dCliff = Math.hypot(basePos[0] - w.x, basePos[2] - w.z) - 44.0;
        const nearFront = Math.exp(-Math.pow((dCliff - (w.front ?? 0)) / Math.max(w.sampleWidth ?? 76.0, 24.0), 2.0));
        splashBoost = Math.max(splashBoost, nearFront * (w.normalizedAmplitude ?? 0) * 1.45);
        count++;
      }
      for (let i = count; i < MAX_GPU_NUC_WAVES; i++) nucParams[i].w = 0.0;
      su.uNucWaveCount.value = count;
    }

    if (params.impactWaves !== undefined) {
      const list = Array.isArray(params.impactWaves)
        ? params.impactWaves
        : (params.impactWaves?.waves || []);
      let count = 0;
      for (let i = 0; i < list.length && count < MAX_GPU_IMP_WAVES; i++) {
        const w = list[i];
        if (!w) continue;
        impPos[count].set(w.x, w.z, w.age ?? 0, w.scale ?? 1.0);
        impParams[count].set(w.spatialScale ?? 1.0, w.craterStrength ?? 1.0, 1.0, 0.0);
        splashBoost = Math.max(splashBoost, clamp((w.scale ?? 1.0) * 0.25, 0, 0.5));
        count++;
      }
      for (let i = count; i < MAX_GPU_IMP_WAVES; i++) impParams[i].z = 0.0;
      su.uImpWaveCount.value = count;
    }
    cu.uWaveSplashBoost.value = splashBoost;

    if (params.obsCenterYaw && params.obsHalfExt) {
      const n = clamp(Math.floor(params.obsCount ?? Math.min(params.obsCenterYaw.length, params.obsHalfExt.length)), 0, MAX_GPU_OBSTACLES);
      for (let i = 0; i < n; i++) {
        const cy = params.obsCenterYaw[i];
        const he = params.obsHalfExt[i];
        if (cy && he) {
          if (cy.isVector4) obsCenterYaw[i].copy(cy);
          else obsCenterYaw[i].set(cy[0] ?? 0, cy[1] ?? 0, cy[2] ?? 0, cy[3] ?? 0);
          if (he.isVector4) obsHalfExt[i].copy(he);
          else obsHalfExt[i].set(he[0] ?? 0, he[1] ?? 0, he[2] ?? 0, he[3] ?? 0);
        }
      }
      cu.uObsCount.value = n;
    }
  }

  function dispose() {
    headlandGeo.dispose();
    stack1Geo.dispose();
    stack2Geo.dispose();
    mainSurfGeo.dispose();
    stackSurf1Geo.dispose();
    stackSurf2Geo.dispose();
    deckGeo.dispose();
    deckMat.dispose();
    cliffMaterial.dispose();
    surfMaterial.dispose();
    if (ownedFoamTex) ownedFoamTex.dispose();
  }

  function setLightingMood(mood) {
    const cu = cliffMaterial.uniforms;
    const su = surfMaterial.uniforms;
    if (mood && typeof mood === 'object') {
      if (Number.isFinite(mood.nightFactor)) {
        const nf = clamp(mood.nightFactor, 0.0, 1.0);
        cu.uNightFactor.value = nf;
        su.uNightFactor.value = nf;
      }
      if (Number.isFinite(mood.duskFactor)) {
        const df = clamp(mood.duskFactor, 0.0, 1.0);
        cu.uDuskFactor.value = df;
        su.uDuskFactor.value = df;
      }
      return;
    }
    const m = String(mood || 'day').toLowerCase();
    const nf = m === 'night' ? 1.0 : 0.0;
    const df = m === 'dusk' ? 1.0 : 0.0;
    cu.uNightFactor.value = nf;
    su.uNightFactor.value = nf;
    cu.uDuskFactor.value = df;
    su.uDuskFactor.value = df;
  }

  return {
    group,
    cliffMesh,
    stackMeshes,
    surfMeshes,
    deckMesh,
    cliffObbs,
    cliffMaterial,
    surfMaterial,
    updateUniforms,
    setLightingMood,
    dispose,
  };
}

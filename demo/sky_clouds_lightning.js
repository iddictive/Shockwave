// Volumetric Raymarched Stratocumulus Cloud Deck (y = 650..1,350 m), Day/Dusk/Night Moods,
// Live Blast Under-Lighting, Nuclear Cloud Punch-Hole & Procedural 3D Forked Storm Lightning
// (WebGL2 / GLSL 300 es, 100% Pre-Allocated, Deterministic Seeded PRNG, >= 60 FPS Retina 2x).
//
// Pure leaf module importing ONLY 'three' and './explosion_math.js?v=23'.
// Zero unseeded Math.random(), zero runtime geometry/material allocations.

import * as THREE from 'three';
import {
  clamp,
  createSeededRng,
} from './explosion_math.js?v=23';

const MAX_BOLT_SLOTS = 4;
const MAX_SEGMENTS_PER_BOLT = 256;
const TRUNK_MACRO_SPANS = 3;
const TRUNK_SUB_SPAN = 32; // 3 * 32 = 96 fine fractal segments along main trunk
const TRUNK_STEPS = TRUNK_MACRO_SPANS * TRUNK_SUB_SPAN;
const FORK_STEPS = 16;     // 2^4 fractal segments per secondary fork
const TWIG_STEPS = 8;      // 2^3 fractal segments per micro-twig sub-branch
const BOLT_DURATION_SEC = 0.18;
const MAX_PENDING_THUNDER = 8;
const SPEED_OF_SOUND_MPS = 343.0;

// Calibrated Day / Dusk / Night atmospheric palettes (Linear HDR, zero Tailwind cool-gray hexes)
export const LIGHTING_MOOD_PRESETS = Object.freeze({
  day: Object.freeze({
    sunDir: Object.freeze([0.68, 0.38, -0.62]),
    sunColor: Object.freeze([0.94, 0.97, 1.00]),
    ambientSky: Object.freeze([0.34, 0.42, 0.52]),
    skyHorizon: Object.freeze([0.095, 0.138, 0.192]),
    skyZenith: Object.freeze([0.014, 0.024, 0.044]),
    hemiIntensity: 1.65,
    sunIntensity: 2.45,
    fillIntensity: 1.35,
    envIntensity: 0.85,
  }),
  dusk: Object.freeze({
    sunDir: Object.freeze([0.82, 0.125, -0.558]),
    sunColor: Object.freeze([1.28, 0.62, 0.28]),
    ambientSky: Object.freeze([0.26, 0.19, 0.24]),
    skyHorizon: Object.freeze([0.38, 0.155, 0.058]),
    skyZenith: Object.freeze([0.011, 0.015, 0.036]),
    hemiIntensity: 1.15,
    sunIntensity: 2.10,
    fillIntensity: 0.85,
    envIntensity: 0.62,
  }),
  night: Object.freeze({
    sunDir: Object.freeze([-0.56, 0.42, -0.71]),
    sunColor: Object.freeze([0.34, 0.44, 0.62]),
    ambientSky: Object.freeze([0.055, 0.078, 0.122]),
    skyHorizon: Object.freeze([0.014, 0.022, 0.038]),
    skyZenith: Object.freeze([0.0022, 0.0038, 0.0085]),
    hemiIntensity: 0.48,
    sunIntensity: 0.68,
    fillIntensity: 0.34,
    envIntensity: 0.28,
  }),
});

// ============================================================================
// Deterministic Fallback 3D Noise (only created if caller omits noise3D)
// ============================================================================
function buildFallbackCloudNoise3D() {
  const side = 16;
  const data = new Uint8Array(side * side * side * 4);
  const rng = createSeededRng(90317);
  let p = 0;
  for (let z = 0; z < side; z++) {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const u = x / side;
        const v = y / side;
        const w = z / side;
        const s1 = 0.5 + 0.5 * Math.sin((u + w) * Math.PI * 2.0);
        const s2 = 0.5 + 0.5 * Math.cos((v * 2.0 - u) * Math.PI * 2.0);
        const r1 = rng();
        const r2 = rng();
        data[p++] = Math.round(clamp(s1 * 0.55 + r1 * 0.45, 0, 1) * 255);
        data[p++] = Math.round(clamp(s2 * 0.52 + r2 * 0.48, 0, 1) * 255);
        data[p++] = Math.round(clamp(r1 * 0.65 + s2 * 0.35, 0, 1) * 255);
        data[p++] = Math.round(clamp(Math.abs(s1 - s2) * 0.65 + r2 * 0.35, 0, 1) * 255);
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

// ============================================================================
// 1) Volumetric Stratocumulus Sky Dome Shader (GLSL 300 es)
// ============================================================================
export const SKY_CLOUD_PRO_VS = /* glsl */ `
out vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const SKY_CLOUD_PRO_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

in vec3 vDir;
out vec4 fragColor;

uniform sampler3D uNoiseTex;
uniform float uTime;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;
uniform float uCloudCover;
uniform float uStormFactor;
uniform vec2 uWindXZ;
uniform float uLightningFlash;

uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

uniform vec3 uMoodWeights;        // (dayW, duskW, nightW), normalized sum = 1
uniform float uUseExternalColors; // 1 = blend external uSkyHorizon/uSkyZenith in Day
uniform vec2 uPunchCenterXZ;      // Nuclear cloud punch-hole center XZ (world meters)
uniform float uPunchRadiusM;      // Punch-hole radius in meters (0 when inactive)
uniform float uPunchGlow;         // Luminous shock-ring glow intensity (0..1.5)

uniform vec3 uLightningPos;       // Active 3D bolt center world pos
uniform vec3 uLightningColor;     // Active bolt electric blue-white color
uniform float uLightningIntensity;// Active bolt flicker intensity (0..1.5)

#define saturate(x) clamp(x, 0.0, 1.0)

vec3 skySafeNorm(vec3 v, vec3 fb) {
  float l2 = dot(v, v);
  return l2 > 1e-10 ? (v * inversesqrt(l2)) : fb;
}

vec3 hash33Sky(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

float screenDitherHash(vec2 fragXY) {
  return fract(52.9829189 * fract(dot(fragXY, vec2(0.06711056, 0.00583715))));
}

float hgPhaseCloud(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.005);
  return (1.0 - g2) / (denom * sqrt(denom));
}

// Crisp direction-space 2-layer starfield (zero polar pinching, occluded by clouds!)
vec3 evalNightStars(vec3 dir, float timeSec) {
  vec3 acc = vec3(0.0);

  // Layer 1: bright navigation stars
  vec3 p1 = dir * 165.0;
  vec3 c1 = floor(p1);
  vec3 f1 = fract(p1) - 0.5;
  vec3 r1 = hash33Sky(c1);
  if (r1.x > 0.875) {
    vec3 off1 = (r1 - 0.5) * 0.58;
    float d1 = length(f1 - off1);
    float mag1 = pow(clamp((r1.x - 0.875) / 0.125, 0.0, 1.0), 1.85);
    float twk1 = 0.84 + 0.16 * sin(timeSec * (1.8 + r1.z * 3.4) + r1.y * 62.8318);
    float spot1 = exp(-d1 * d1 * 110.0) * mag1 * twk1;
    vec3 col1 = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.90, 0.74), r1.z);
    acc += col1 * spot1 * 2.25;
  }

  // Layer 2: fainter dense star dust
  vec3 p2 = dir * 310.0 + vec3(17.3, -9.1, 23.7);
  vec3 c2 = floor(p2);
  vec3 f2 = fract(p2) - 0.5;
  vec3 r2 = hash33Sky(c2);
  if (r2.y > 0.895) {
    vec3 off2 = (r2 - 0.5) * 0.56;
    float d2 = length(f2 - off2);
    float mag2 = pow(clamp((r2.y - 0.895) / 0.105, 0.0, 1.0), 2.1);
    float spot2 = exp(-d2 * d2 * 135.0) * mag2;
    vec3 col2 = mix(vec3(0.72, 0.82, 0.98), vec3(0.96, 0.95, 0.92), r2.x);
    acc += col2 * spot2 * 0.95;
  }

  return acc;
}

// Evaluates 3D stratocumulus cloud density at world-meter point pWorld inside y = [650..1350 m]
float sampleStratocumulusDensity(
  vec3 pWorld,
  float yBot,
  float yTop,
  vec2 windDrift,
  float cover,
  float punchRadiusM,
  vec2 punchCenterXZ,
  out float outHeightFrac,
  out float outPunchRim,
  out float outBillow
) {
  float hFrac = clamp((pWorld.y - yBot) / max(yTop - yBot, 1.0), 0.0, 1.0);
  outHeightFrac = hFrac;
  outPunchRim = 0.0;

  // Stratocumulus vertical envelope: crisp flat convective underside, billowy rounded crowns
  float vertEnv = smoothstep(0.0, 0.18, hFrac) * (1.0 - smoothstep(0.64, 1.0, hFrac));
  if (vertEnv <= 0.001) {
    outBillow = 0.5;
    return 0.0;
  }

  vec2 sampleXZ = pWorld.xz;
  float punchOpen = 1.0;
  float punchBoost = 0.0;
  float pNormRaw = 9.0;
  if (punchRadiusM > 1.0) {
    vec2 dp = pWorld.xz - punchCenterXZ;
    float rPunch = length(dp);
    pNormRaw = rPunch / punchRadiusM;
    // Radial outward advection of cloud texture near the punched opening
    if (rPunch > 0.5 && pNormRaw < 1.95) {
      float push = (1.0 - smoothstep(0.75, 1.95, pNormRaw)) * punchRadiusM * 0.42;
      sampleXZ -= (dp / rPunch) * push;
    }
  }

  // 2-octave 3D periodic RGBA FBM + Worley cauliflower erosion
  vec2 adv1 = (sampleXZ - windDrift) * 0.00024;
  vec2 adv2 = (sampleXZ - windDrift * 1.38) * 0.00068;
  vec4 n0 = texture(uNoiseTex, vec3(adv1.x, hFrac * 0.42 + 0.13, adv1.y));
  vec4 n1 = texture(uNoiseTex, vec3(adv2.x + 0.31, hFrac * 0.88 + 0.47, adv2.y - 0.19));

  if (punchRadiusM > 1.0) {
    // Sculpt torn turbulent Worley cauliflower walls along the punched circular opening!
    float edgeWarp = (n0.g - 0.5) * 0.28 + (n1.b - 0.5) * 0.14;
    float pNorm = pNormRaw + edgeWarp;
    punchOpen = smoothstep(0.62, 1.06, pNorm);
    float collarQ = (pNorm - 1.15) / 0.25;
    float collar = exp(-(collarQ * collarQ));
    punchBoost = collar * 0.46;
    float rimQ = (pNorm - 1.02) / 0.15;
    outPunchRim = exp(-(rimQ * rimQ)) * (0.65 + 0.55 * n1.g);
    if (punchOpen <= 0.001) {
      outBillow = 0.5;
      return 0.0;
    }
  }

  float macroShape = n0.r * 0.54 + n0.g * 0.46;
  float detailBillow = n1.g * 0.62 + n1.b * 0.38;
  outBillow = detailBillow;

  float sculpted = macroShape * vertEnv - (1.0 - detailBillow) * 0.24 * (0.45 + 0.55 * hFrac) + punchBoost * vertEnv;
  float covLow = mix(0.46, 0.12, cover);
  float covHigh = mix(0.76, 0.46, cover);
  float d = smoothstep(covLow, covHigh, sculpted) * punchOpen;
  return d;
}

void main() {
  vec3 dir = skySafeNorm(vDir, vec3(0.0, 1.0, 0.0));
  float h = clamp(dir.y, 0.0, 1.0);
  float storm = clamp(uStormFactor, 0.0, 1.0);
  float cover = clamp(uCloudCover, 0.18, 1.0);

  vec3 mw = max(uMoodWeights, vec3(0.0));
  float mwSum = max(mw.x + mw.y + mw.z, 1e-4);
  float wDay   = mw.x / mwSum;
  float wDusk  = mw.y / mwSum;
  float wNight = mw.z / mwSum;

  // Mood-calibrated sky gradient (Day / Golden Dusk / Moonlit Night)
  vec3 dayHoriz = uUseExternalColors > 0.5 ? uSkyHorizon : vec3(0.095, 0.138, 0.192);
  vec3 dayZen   = uUseExternalColors > 0.5 ? uSkyZenith  : vec3(0.014, 0.024, 0.044);
  vec3 dayMid   = mix(dayHoriz, dayZen, 0.56);

  vec3 duskHoriz = vec3(0.46, 0.145, 0.036);
  vec3 duskMid   = vec3(0.068, 0.034, 0.072);
  vec3 duskZen   = vec3(0.006, 0.009, 0.028);

  vec3 nightHoriz = vec3(0.013, 0.021, 0.038);
  vec3 nightMid   = vec3(0.0055, 0.0095, 0.019);
  vec3 nightZen   = vec3(0.0018, 0.0032, 0.0078);

  vec3 horizonCol = dayHoriz * wDay + duskHoriz * wDusk + nightHoriz * wNight;
  vec3 midCol     = dayMid   * wDay + duskMid   * wDusk + nightMid   * wNight;
  vec3 zenithCol  = dayZen   * wDay + duskZen   * wDusk + nightZen   * wNight;

  horizonCol = mix(horizonCol, horizonCol * vec3(0.56, 0.60, 0.68), storm * 0.72);
  midCol     = mix(midCol,     midCol     * vec3(0.48, 0.52, 0.60), storm * 0.76);
  zenithCol  = mix(zenithCol,  zenithCol  * vec3(0.42, 0.48, 0.58), storm * 0.78);

  vec3 baseSky = mix(horizonCol, midCol, smoothstep(0.0, 0.24, h));
  baseSky = mix(baseSky, zenithCol, smoothstep(0.18, 0.80, h));

  vec3 sunDir = skySafeNorm(uSunDir, normalize(vec3(0.68, 0.38, -0.62)));
  vec3 sunCol = dot(uSunColor, uSunColor) > 1e-4 ? uSunColor : vec3(0.94, 0.97, 1.0);
  vec3 moonDir = normalize(vec3(-0.56, 0.42, -0.71));

  float sunCos = max(dot(dir, sunDir), 0.0);
  float moonCos = max(dot(dir, moonDir), 0.0);
  float horizLen = length(dir.xz);
  vec2 horizDir = horizLen > 1e-4 ? (dir.xz / horizLen) : vec2(0.0, 1.0);
  float azMask = smoothstep(0.02, 0.22, horizLen) * smoothstep(-0.05, 0.06, dir.y);
  float sunAz = max(dot(horizDir, normalize(sunDir.xz + vec2(1e-5))), 0.0) * azMask;
  float breakVis = mix(1.0, 0.28, storm);

  // Day solar storm break & Dusk molten sunset horizon wedge
  vec3 dayGlow = mix(vec3(0.18, 0.30, 0.46), sunCol * 0.34, 0.45)
               * (pow(max(sunAz, 0.0), 3.0) * exp(-h * 3.1) * 0.88 + pow(sunCos, 22.0) * 0.42 * smoothstep(-0.04, 0.08, dir.y))
               * wDay * breakVis;
  vec3 duskGlow = vec3(1.15, 0.42, 0.11) * pow(max(sunAz, 0.0), 2.2) * exp(-h * 3.8) * 0.85 * wDusk * mix(1.0, 0.38, storm)
                + vec3(1.65, 0.78, 0.32) * pow(sunCos, 32.0) * 0.65 * wDusk * breakVis * smoothstep(-0.04, 0.06, dir.y);
  float sunDisk = smoothstep(0.99945, 0.99972, sunCos) * (wDay * 0.85 + wDusk * 1.45) * breakVis * smoothstep(-0.01, 0.04, dir.y);
  baseSky += dayGlow + duskGlow + sunCol * sunDisk * 2.2;

  // Night crisp stars + subtle limb-darkened silver Moon with lunar maria & soft corona
  vec3 celestialCol = vec3(0.0);
  if (wNight > 0.01 || wDusk > 0.25) {
    float starGate = smoothstep(0.03, 0.20, h) * (wNight + wDusk * 0.12 * smoothstep(0.32, 0.72, h));
    if (starGate > 0.005) {
      celestialCol += evalNightStars(dir, uTime) * starGate * mix(1.0, 0.45, storm);
    }

    if (wNight > 0.01 && dir.y > -0.02) {
      float mDisk = smoothstep(0.99940, 0.99956, moonCos);
      if (mDisk > 0.001) {
        float limb = sqrt(clamp((moonCos - 0.99940) / 0.00060, 0.0, 1.0));
        float maria = texture(uNoiseTex, dir * 16.0 + vec3(0.27, 0.61, 0.19)).r;
        vec3 moonAlbedo = mix(vec3(0.56, 0.62, 0.72), vec3(1.18, 1.24, 1.34), smoothstep(0.28, 0.74, maria));
        celestialCol += moonAlbedo * (0.45 + 0.55 * limb) * mDisk * wNight * 1.85;
      }
      vec3 moonHalo = vec3(0.24, 0.34, 0.52) * (pow(moonCos, 46.0) * 0.36 + pow(moonCos, 9.0) * 0.065)
                    * wNight * mix(1.0, 0.35, storm);
      celestialCol += moonHalo;
    }
  }

  // ==========================================================================
  // Volumetric Raymarched 3D Stratocumulus Cloud Deck (y = 650..1,350 m)
  // ==========================================================================
  vec3 cloudAccum = vec3(0.0);
  float cloudTrans = 1.0;

  if (dir.y > 0.012) {
    const float Y_BOT = 650.0;
    const float Y_TOP = 1350.0;
    float eyeY = uEye.y;
    float invDy = 1.0 / max(dir.y, 0.012);
    float t0 = max(0.0, (Y_BOT - eyeY) * invDy);
    float t1 = max(t0 + 1.0, (Y_TOP - eyeY) * invDy);

    // Clamp far horizon ray extent so grazing angles stay crisp and fast
    float maxCloudDist = 14800.0;
    if (t0 < maxCloudDist) {
      t1 = min(t1, maxCloudDist);
      float span = max(t1 - t0, 1.0);
      const int CLOUD_STEPS = 12;
      float dt = span / float(CLOUD_STEPS);
      float jitter = (screenDitherHash(gl_FragCoord.xy) - 0.5) * 0.72 + 0.5;
      float t = t0 + jitter * dt;

      vec2 windDrift = uWindXZ * (uTime * 1.45);
      vec3 primaryLightDir = wNight > 0.5 ? moonDir : sunDir;
      float lightCos = dot(dir, primaryLightDir);
      float hgFwd = clamp(hgPhaseCloud(lightCos, 0.58), 0.1, 3.6);
      float hgBack = clamp(hgPhaseCloud(lightCos, -0.22), 0.1, 1.8);
      float phaseW = 0.36 + 0.64 * (0.68 * hgFwd + 0.32 * hgBack);

      // Base mood cloud shadow & sunlit palettes
      vec3 dayDark = mix(vec3(0.016, 0.024, 0.036), vec3(0.006, 0.009, 0.016), storm);
      vec3 dayLit  = mix(vec3(0.46, 0.52, 0.60), vec3(0.14, 0.17, 0.22), storm) * sunCol;

      vec3 duskDark = mix(vec3(0.012, 0.010, 0.024), vec3(0.006, 0.005, 0.012), storm);
      vec3 duskLit  = mix(vec3(0.95, 0.36, 0.10), vec3(0.30, 0.12, 0.06), storm);
      vec3 duskBelly = mix(vec3(1.55, 0.54, 0.11), vec3(0.46, 0.18, 0.06), storm);

      vec3 nightDark = vec3(0.0028, 0.0044, 0.0082);
      vec3 nightLit  = mix(vec3(0.055, 0.082, 0.132), vec3(0.022, 0.032, 0.052), storm);

      vec3 cDarkBase = dayDark * wDay + duskDark * wDusk + nightDark * wNight;
      vec3 cLitBase  = dayLit  * wDay + duskLit  * wDusk + nightLit  * wNight;

      float activeBoltInt = max(uLightningIntensity, uLightningFlash * 0.65);

      for (int i = 0; i < CLOUD_STEPS; ++i) {
        if (cloudTrans < 0.025) break;
        vec3 pWorld = uEye + dir * t;

        float hFrac = 0.0;
        float punchRim = 0.0;
        float billow = 0.5;
        float dens = sampleStratocumulusDensity(
          pWorld, Y_BOT, Y_TOP, windDrift, cover, uPunchRadiusM, uPunchCenterXZ,
          hFrac, punchRim, billow
        );

        if (dens > 0.004) {
          // 1-tap directional sun/moon self-shadowing through the stratocumulus slab
          vec3 pLight = pWorld + primaryLightDir * 195.0;
          float dummyH = 0.0;
          float dummyRim = 0.0;
          float dummyB = 0.5;
          float dLight = sampleStratocumulusDensity(
            pLight, Y_BOT, Y_TOP, windDrift, cover, uPunchRadiusM, uPunchCenterXZ,
            dummyH, dummyRim, dummyB
          );

          float tau = dLight * 2.15 + dens * 0.45;
          float multiScatter = (exp(-tau) + 0.52 * exp(-tau * 0.42)) * 0.68;
          float powder = 1.0 - 0.58 * exp(-2.4 * dens);
          float litFactor = clamp(multiScatter * phaseW * mix(0.62, 1.24, powder), 0.04, 1.85);

          // Vertical cloud gradient: dark brooding base -> bright sunlit billowy top
          float topMix = smoothstep(0.10, 0.86, hFrac * 0.72 + billow * 0.28);
          vec3 sampleCol = mix(cDarkBase, cDarkBase * 2.1 + zenithCol * 0.45, topMix)
                         + cLitBase * litFactor * (0.38 + 0.62 * topMix);

          // Dusk golden sunlit cloud undersides!
          if (wDusk > 0.01) {
            float underBelly = (1.0 - smoothstep(0.05, 0.72, hFrac));
            float duskSunSide = 0.32 + 0.68 * pow(max(sunAz, 0.0), 1.4);
            sampleCol += duskBelly * underBelly * duskSunSide * (0.45 + 0.55 * (1.0 - dLight * 0.65)) * wDusk * 0.68;
          }

          // Night moonlit cloud silhouette silver edges!
          if (wNight > 0.01) {
            float moonEdge = pow(moonCos, 5.0) * (1.0 - smoothstep(0.25, 0.85, dens)) * (0.45 + 0.55 * topMix);
            sampleCol += vec3(0.32, 0.46, 0.72) * moonEdge * wNight * mix(1.0, 0.40, storm) * 0.75;
          }

          // Live Blast Under-Lighting: physically illuminates stratocumulus bellies from below!
          if (uBlastIntensity > 0.001) {
            vec3 toCloud = pWorld - uBlastPos;
            float dB2 = dot(toCloud, toCloud);
            float bAtten = 1.0 / (1.0 + dB2 / (920.0 * 920.0));
            float underWeight = 0.26 + 1.38 * (1.0 - smoothstep(0.06, 0.82, hFrac));
            float dirMatch = 0.55 + 0.45 * pow(max(dot(dir, normalize(uBlastPos + vec3(0.0, 420.0, 0.0) - uEye)), 0.0), 3.0);
            sampleCol += uBlastColor * (uBlastIntensity * bAtten * underWeight * dirMatch * 0.92);
          }

          // Nuclear Cloud Punch-Hole luminous glowing shock-compression ring!
          if (punchRim > 0.01 && uPunchRadiusM > 1.0) {
            float rimGlow = punchRim * max(uPunchGlow, 0.65);
            vec3 shockRimCol = mix(vec3(0.85, 0.92, 1.0), uBlastColor * 1.45 + vec3(0.45, 0.32, 0.16), clamp(uBlastIntensity * 0.45 + 0.35, 0.0, 1.0));
            sampleCol += shockRimCol * rimGlow * (0.65 + 0.55 * (1.0 - hFrac * 0.5)) * 1.35;
          }

          // Live 3D Forked Lightning thunderhead cloud internal scatter!
          if (activeBoltInt > 0.001) {
            vec2 dL = pWorld.xz - uLightningPos.xz;
            float boltProx = 1.0 / (1.0 + dot(dL, dL) / (680.0 * 680.0));
            float boltCloudGlow = uLightningIntensity * boltProx * (0.45 + 0.95 * (1.0 - hFrac * 0.65)) * 1.65;
            float sheetGlow = uLightningFlash * 0.42 * smoothstep(0.30, 0.85, billow);
            sampleCol += uLightningColor * (boltCloudGlow + sheetGlow);
          }

          float stepExt = dens * dt * 0.00245 * mix(0.88, 1.25, cover);
          float stepAlpha = clamp(1.0 - exp(-stepExt), 0.0, 0.96);
          cloudAccum += cloudTrans * stepAlpha * sampleCol;
          cloudTrans *= (1.0 - stepAlpha);
        }

        t += dt;
      }

      // Smooth aerial-perspective fade near far horizon so cloud deck melts seamlessly into sky
      float horizonBlend = smoothstep(0.012, 0.135, dir.y) * exp(-t0 * 0.000072);
      float effCloudOpacity = clamp((1.0 - cloudTrans) * horizonBlend, 0.0, 1.0);
      vec3 cloudColorOut = effCloudOpacity > 0.0005 ? (cloudAccum / max(1.0 - cloudTrans, 0.0005)) : vec3(0.0);

      baseSky += celestialCol * mix(1.0, cloudTrans, horizonBlend);
      baseSky = mix(baseSky, cloudColorOut, effCloudOpacity);
    } else {
      baseSky += celestialCol;
    }
  } else {
    baseSky += celestialCol;
  }

  // Subtle lower-hemisphere blast scatter column below the cloud deck
  if (uBlastIntensity > 0.001) {
    vec3 bDir = skySafeNorm(vec3(uBlastPos.x - uEye.x, max(32.0, uBlastPos.y + 52.0 - uEye.y), uBlastPos.z - uEye.z), vec3(0.0, 0.2, -1.0));
    float bCos = max(dot(dir, bDir), 0.0);
    float bAz = max(dot(horizDir, normalize(bDir.xz + vec2(1e-5))), 0.0) * azMask;
    float tightHalo = pow(bCos, 10.0) * 0.65 + pow(bCos, 28.0) * 0.85;
    float lowHaze = exp(-h * 6.4) * pow(max(bAz, 0.0), 12.0) * 0.24;
    baseSky += uBlastColor * (tightHalo + lowHaze) * uBlastIntensity * 0.18;
  }

  // Smooth lower hemisphere seamlessly matches storm horizon (zero horizon seam from high cameras!)
  vec3 lowerFloor = mix(vec3(0.010, 0.018, 0.030), vec3(0.003, 0.005, 0.010), wNight);
  vec3 lowerCol = mix(horizonCol, lowerFloor, smoothstep(0.0, -0.20, dir.y));
  baseSky = mix(baseSky, lowerCol, smoothstep(0.02, -0.06, dir.y));

  fragColor = vec4(baseSky, 1.0);
}
`;

// ============================================================================
// 2) Procedural 3D Forked Storm Lightning Bolt Shaders (GLSL 300 es)
// ============================================================================
export const LIGHTNING_BOLT_VS = /* glsl */ `
precision highp float;

in vec3 aSegDir;   // Normalized direction along this jagged bolt segment
in vec4 aMeta;     // (sideSign -1/+1, halfWidthM, branchBrightness 0..1, heightFrac01 0=top..1=bottom)

uniform float uLeaderProg; // 0..1 downward return-stroke snap

out vec2 vBoltUv;      // x = across [-1..+1], y = heightFrac [0..1]
out float vBrightness;
out float vLeaderMask;

void main() {
  vec3 toCam = cameraPosition - position;
  float dist = length(toCam);
  vec3 viewDir = dist > 1e-4 ? (toCam / dist) : vec3(0.0, 0.0, 1.0);

  vec3 sideVec = cross(aSegDir, viewDir);
  float sLen = length(sideVec);
  if (sLen > 1e-4) {
    sideVec /= sLen;
  } else {
    sideVec = normalize(cross(aSegDir, abs(aSegDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  }

  // Distance-aware minimum ribbon width scaled by branch hierarchy preserves delicate twig taper
  float minWidth = dist * 0.00145 * clamp(aMeta.z * 0.72 + 0.28, 0.28, 1.0);
  float halfW = max(aMeta.y, minWidth);
  vec3 wp = position + sideVec * (aMeta.x * halfW);

  vBoltUv = vec2(aMeta.x, aMeta.w);
  vBrightness = aMeta.z;
  vLeaderMask = 1.0 - smoothstep(uLeaderProg - 0.06, uLeaderProg + 0.02, aMeta.w);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const LIGHTNING_BOLT_FS = /* glsl */ `
precision highp float;

in vec2 vBoltUv;
in float vBrightness;
in float vLeaderMask;
out vec4 fragColor;

uniform float uFlicker;      // 0..1.35 double-flicker temporal envelope
uniform vec3 uBoltColor;     // Electric violet-blue corona tint

void main() {
  if (uFlicker <= 0.001 || vLeaderMask <= 0.001) discard;

  float across = abs(vBoltUv.x);
  // Razor-sharp incandescent white-hot plasma core wrapped in soft electric violet-blue HDR corona
  float core = exp(-across * across * 28.0);
  float corona = exp(-across * across * 4.0) * (1.0 - smoothstep(0.68, 1.0, across));
  float cloudFade = smoothstep(0.0, 0.04, vBoltUv.y);
  float envelope = vBrightness * uFlicker * vLeaderMask * cloudFade;
  if (envelope * (core + corona) <= 0.0005) discard;

  // Premultiplied HDR additive output (alpha = 1.0 prevents quadratic dimming of forks & micro-twigs!)
  float coreWeight = mix(0.45, 1.0, smoothstep(0.15, 0.85, vBrightness));
  vec3 coreCol = vec3(6.8, 8.2, 13.5) * (core * coreWeight);
  vec3 coronaTint = mix(vec3(0.42, 0.48, 1.55), uBoltColor, clamp(vBrightness, 0.0, 1.0));
  vec3 coronaCol = coronaTint * (corona * 2.45);
  vec3 col = (coreCol + coronaCol) * envelope;

  fragColor = vec4(col, 1.0);
}
`;

// ============================================================================
// Helper: Double-Flicker Bolt Envelope over 0.18 s
// ============================================================================
function evaluateLightningFlicker(ageSec) {
  if (ageSec < 0.0 || ageSec >= BOLT_DURATION_SEC) return 0.0;
  // Primary blinding return stroke (0..0.068 s) -> brief dip (~0.076 s) -> sharp restrike (0.095..0.14 s) -> decay
  const rise = clamp(ageSec / 0.009, 0.0, 1.0);
  const s1 = Math.exp(-Math.pow((ageSec - 0.022) / 0.024, 2.0));
  const s2 = 0.88 * Math.exp(-Math.pow((ageSec - 0.106) / 0.026, 2.0));
  const afterglow = 0.14 * Math.exp(-ageSec * 14.0);
  const tailCut = ageSec > 0.145 ? clamp((BOLT_DURATION_SEC - ageSec) / 0.035, 0.0, 1.0) : 1.0;
  return clamp((Math.max(s1, s2) + afterglow) * rise * tailCut, 0.0, 1.25);
}

// ============================================================================
// Pre-Allocated 3D Forked Lightning Bolt Geometry Builder (Zero Runtime Alloc!)
// ============================================================================
function createPreallocatedBoltSlot(slotIdx) {
  const maxVerts = MAX_SEGMENTS_PER_BOLT * 4;
  const maxIndices = MAX_SEGMENTS_PER_BOLT * 6;

  const positions = new Float32Array(maxVerts * 3);
  const segDirs = new Float32Array(maxVerts * 3);
  const metas = new Float32Array(maxVerts * 4);
  const indices = new Uint16Array(maxIndices);

  for (let s = 0; s < MAX_SEGMENTS_PER_BOLT; s++) {
    const v0 = s * 4;
    const i0 = s * 6;
    indices[i0 + 0] = v0 + 0;
    indices[i0 + 1] = v0 + 1;
    indices[i0 + 2] = v0 + 2;
    indices[i0 + 3] = v0 + 1;
    indices[i0 + 4] = v0 + 3;
    indices[i0 + 5] = v0 + 2;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const dirAttr = new THREE.BufferAttribute(segDirs, 3);
  const metaAttr = new THREE.BufferAttribute(metas, 4);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  dirAttr.setUsage(THREE.DynamicDrawUsage);
  metaAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute('position', posAttr);
  geo.setAttribute('aSegDir', dirAttr);
  geo.setAttribute('aMeta', metaAttr);
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.setDrawRange(0, 0);

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: LIGHTNING_BOLT_VS,
    fragmentShader: LIGHTNING_BOLT_FS,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uFlicker: { value: 0.0 },
      uLeaderProg: { value: 1.0 },
      uBoltColor: { value: new THREE.Vector3(0.52, 0.68, 1.45) },
    },
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = `storm_lightning_bolt_${slotIdx}`;
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;

  // Scratch coordinate arrays for fractal trunk, forks & twigs (zero runtime heap alloc!)
  const trunkX = new Float32Array(TRUNK_STEPS + 1);
  const trunkY = new Float32Array(TRUNK_STEPS + 1);
  const trunkZ = new Float32Array(TRUNK_STEPS + 1);
  const branchX = new Float32Array(FORK_STEPS + 1);
  const branchY = new Float32Array(FORK_STEPS + 1);
  const branchZ = new Float32Array(FORK_STEPS + 1);
  const twigX = new Float32Array(TWIG_STEPS + 1);
  const twigY = new Float32Array(TWIG_STEPS + 1);
  const twigZ = new Float32Array(TWIG_STEPS + 1);

  return {
    active: false,
    age: 0.0,
    duration: BOLT_DURATION_SEC,
    intensity: 0.0,
    originX: 0.0,
    originY: 320.0,
    originZ: 0.0,
    geo,
    mat,
    mesh,
    positions,
    segDirs,
    metas,
    posAttr,
    dirAttr,
    metaAttr,
    trunkX,
    trunkY,
    trunkZ,
    branchX,
    branchY,
    branchZ,
    twigX,
    twigY,
    twigZ,
  };
}

function writeBoltSegment(slot, segIndex, ax, ay, az, bx, by, bz, wA, wB, brightA, brightB, hA, hB) {
  if (segIndex >= MAX_SEGMENTS_PER_BOLT) return segIndex;
  let dx = bx - ax;
  let dy = by - ay;
  let dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len > 1e-4) {
    dx /= len;
    dy /= len;
    dz /= len;
  } else {
    dx = 0;
    dy = -1;
    dz = 0;
  }

  // Subtle endpoint miter overlap welds crisp high-frequency fractal elbows with zero hairline gaps
  const padA = Math.min(wA * 0.16, len * 0.18);
  const padB = Math.min(wB * 0.16, len * 0.18);
  const pax = ax - dx * padA;
  const pay = ay - dy * padA;
  const paz = az - dz * padA;
  const pbx = bx + dx * padB;
  const pby = by + dy * padB;
  const pbz = bz + dz * padB;

  const vBase = segIndex * 4;
  const p = slot.positions;
  const d = slot.segDirs;
  const m = slot.metas;

  // 4 vertices: (A, -1), (A, +1), (B, -1), (B, +1)
  const vi0 = vBase * 3;
  const m0 = vBase * 4;

  p[vi0 + 0] = pax; p[vi0 + 1] = pay; p[vi0 + 2] = paz;
  p[vi0 + 3] = pax; p[vi0 + 4] = pay; p[vi0 + 5] = paz;
  p[vi0 + 6] = pbx; p[vi0 + 7] = pby; p[vi0 + 8] = pbz;
  p[vi0 + 9] = pbx; p[vi0 + 10] = pby; p[vi0 + 11] = pbz;

  d[vi0 + 0] = dx; d[vi0 + 1] = dy; d[vi0 + 2] = dz;
  d[vi0 + 3] = dx; d[vi0 + 4] = dy; d[vi0 + 5] = dz;
  d[vi0 + 6] = dx; d[vi0 + 7] = dy; d[vi0 + 8] = dz;
  d[vi0 + 9] = dx; d[vi0 + 10] = dy; d[vi0 + 11] = dz;

  m[m0 + 0] = -1.0; m[m0 + 1] = wA; m[m0 + 2] = brightA; m[m0 + 3] = hA;
  m[m0 + 4] =  1.0; m[m0 + 5] = wA; m[m0 + 6] = brightA; m[m0 + 7] = hA;
  m[m0 + 8] = -1.0; m[m0 + 9] = wB; m[m0 + 10] = brightB; m[m0 + 11] = hB;
  m[m0 + 12] = 1.0; m[m0 + 13] = wB; m[m0 + 14] = brightB; m[m0 + 15] = hB;

  return segIndex + 1;
}

/**
 * Deterministic in-place dyadic midpoint displacement (zero runtime heap allocation!)
 * Produces authentic multi-scale fractal stepped-leader lightning kinks from macro bends
 * (~25 m) down to fine electric crackles (2-4 m) with zero rigid straight wireframe lines.
 */
function displaceMidpointsSpan(xs, ys, zs, startIdx, spanLen, initAmp, decay, yJitterFrac, minY, rng) {
  let amp = initAmp;
  for (let stride = spanLen; stride >= 2; stride >>= 1) {
    const half = stride >> 1;
    for (let i = startIdx; i < startIdx + spanLen; i += stride) {
      const mid = i + half;
      const jx = (rng() - 0.5) * 2.0 * amp;
      const jz = (rng() - 0.5) * 2.0 * amp;
      const jy = (rng() - 0.5) * 2.0 * amp * yJitterFrac;
      xs[mid] = 0.5 * (xs[i] + xs[i + stride]) + jx;
      zs[mid] = 0.5 * (zs[i] + zs[i + stride]) + jz;
      const midY = 0.5 * (ys[i] + ys[i + stride]) + jy;
      const hiY = Math.max(ys[i], ys[i + stride]) - 0.25;
      const loY = Math.max(minY, Math.min(ys[i], ys[i + stride]) + 0.25);
      ys[mid] = hiY > loY ? clamp(midY, loY, hiY) : Math.max(minY, midY);
    }
    amp *= decay;
  }
}

function rebuildForkedBoltGeometry(slot, strikeX, strikeZ, seedInt) {
  const rng = createSeededRng((seedInt ^ 0x6c21a93b) >>> 0);
  const topY = 740.0 + rng() * 110.0;
  const botY = -4.0;
  const topOffX = (rng() - 0.5) * 120.0;
  const topOffZ = (rng() - 0.5) * 120.0;

  const tx = slot.trunkX;
  const ty = slot.trunkY;
  const tz = slot.trunkZ;

  // 1. Seed 4 macro trunk anchors (top, 1/3, 2/3, ground) then subdivide each 32-step span
  //    via 5-level recursive midpoint displacement -> 96 high-frequency fractal segments!
  tx[0] = strikeX + topOffX;
  ty[0] = topY;
  tz[0] = strikeZ + topOffZ;
  tx[TRUNK_STEPS] = strikeX;
  ty[TRUNK_STEPS] = botY;
  tz[TRUNK_STEPS] = strikeZ;

  for (let s = 1; s < TRUNK_MACRO_SPANS; s++) {
    const idx = s * TRUNK_SUB_SPAN;
    const f = idx / TRUNK_STEPS;
    tx[idx] = tx[0] + (tx[TRUNK_STEPS] - tx[0]) * f + (rng() - 0.5) * 56.0;
    ty[idx] = topY + (botY - topY) * f + (rng() - 0.5) * 24.0;
    tz[idx] = tz[0] + (tz[TRUNK_STEPS] - tz[0]) * f + (rng() - 0.5) * 56.0;
  }
  for (let s = 0; s < TRUNK_MACRO_SPANS; s++) {
    // 25 m macro bends -> 16.0 m -> 10.2 m -> 6.6 m -> 4.2 m crisp electric crackles
    displaceMidpointsSpan(tx, ty, tz, s * TRUNK_SUB_SPAN, TRUNK_SUB_SPAN, 25.0, 0.64, 0.24, botY, rng);
  }
  // Fine 2..3.5 m stepped-leader crackle micro-kinks on interior trunk vertices (ZERO smooth curves!)
  for (let i = 1; i < TRUNK_STEPS; i++) {
    tx[i] += (rng() - 0.5) * 4.6;
    tz[i] += (rng() - 0.5) * 4.6;
  }

  let segCount = 0;
  const trunkBaseW = 1.95 + rng() * 0.45;

  // Emit 96 finely jagged primary trunk segments with smooth exponential width taper (1.0 scale)
  for (let i = 0; i < TRUNK_STEPS; i++) {
    const hA = i / TRUNK_STEPS;
    const hB = (i + 1) / TRUNK_STEPS;
    const wA = trunkBaseW * Math.exp(-0.32 * hA);
    const wB = trunkBaseW * Math.exp(-0.32 * hB);
    segCount = writeBoltSegment(
      slot,
      segCount,
      tx[i], ty[i], tz[i],
      tx[i + 1], ty[i + 1], tz[i + 1],
      wA, wB,
      1.0, 1.0,
      hA, hB
    );
  }

  // 2. 4..5 organic crooked secondary forks distributed across cloud-to-mid-sky (h = 0.28..0.82)
  //    + 2..3 delicate micro-twig sub-branches (trunk 1.0 -> fork 0.42 -> twig 0.18)
  const bx = slot.branchX;
  const by = slot.branchY;
  const bz = slot.branchZ;
  const wx = slot.twigX;
  const wy = slot.twigY;
  const wz = slot.twigZ;

  const forkCount = 4 + (seedInt & 1); // 4..5 organic forks (within 3..5)
  const twigTarget = 2 + ((seedInt >> 1) & 1); // 2..3 micro-twigs
  let twigsBuilt = 0;
  const baseAz = rng() * Math.PI * 2.0;

  for (let f = 0; f < forkCount; f++) {
    if (segCount >= MAX_SEGMENTS_PER_BOLT - FORK_STEPS) break;
    // Spread forks down into visible mid/lower storm sky (28%..82% down from cloud base)
    const bandFrac = 0.28 + ((f + 0.15 + rng() * 0.55) / forkCount) * 0.54;
    const startIdx = clamp(Math.floor(bandFrac * TRUNK_STEPS), 20, TRUNK_STEPS - 14);
    const startH = startIdx / TRUNK_STEPS;

    const az = baseAz + f * 2.24 + (rng() - 0.5) * 0.65;
    const horizReach = 48.0 + rng() * 64.0;
    const vertDrop = 95.0 + rng() * 135.0;

    bx[0] = tx[startIdx];
    by[0] = ty[startIdx];
    bz[0] = tz[startIdx];
    bx[FORK_STEPS] = bx[0] + Math.cos(az) * horizReach;
    by[FORK_STEPS] = Math.max(14.0, by[0] - vertDrop);
    bz[FORK_STEPS] = bz[0] + Math.sin(az) * horizReach;

    displaceMidpointsSpan(bx, by, bz, 0, FORK_STEPS, 14.0 + rng() * 5.0, 0.64, 0.24, 10.0, rng);
    for (let s = 1; s < FORK_STEPS; s++) {
      bx[s] += (rng() - 0.5) * 3.0;
      bz[s] += (rng() - 0.5) * 3.0;
    }

    const trunkWAtStart = trunkBaseW * Math.exp(-0.32 * startH);
    const forkBaseW = trunkWAtStart * 0.42;
    const forkBaseBright = 0.68 + rng() * 0.16;

    for (let s = 0; s < FORK_STEPS; s++) {
      if (segCount >= MAX_SEGMENTS_PER_BOLT) break;
      const f0 = s / FORK_STEPS;
      const f1 = (s + 1) / FORK_STEPS;
      const hA = clamp(startH + f0 * 0.26, 0.0, 1.0);
      const hB = clamp(startH + f1 * 0.26, 0.0, 1.0);
      segCount = writeBoltSegment(
        slot,
        segCount,
        bx[s], by[s], bz[s],
        bx[s + 1], by[s + 1], bz[s + 1],
        forkBaseW * Math.exp(-1.35 * f0),
        forkBaseW * Math.exp(-1.35 * f1),
        forkBaseBright * Math.exp(-1.15 * f0),
        forkBaseBright * Math.exp(-1.15 * f1),
        hA, hB
      );
    }

    // Spawn 2..3 micro-twig sub-branches off visible mid/lower secondary forks (0.18x width taper)
    if (f >= 1 && twigsBuilt < twigTarget && segCount <= MAX_SEGMENTS_PER_BOLT - TWIG_STEPS) {
      twigsBuilt++;
      const twigIdx = clamp(4 + Math.floor(rng() * 6), 3, FORK_STEPS - 5);
      const twigStartH = clamp(startH + (twigIdx / FORK_STEPS) * 0.26, 0.0, 1.0);
      const twigSign = (f & 1) === 0 ? 1.0 : -1.0;
      const twigAz = az + twigSign * (0.62 + rng() * 0.48);
      const twigReach = 24.0 + rng() * 30.0;
      const twigDrop = 45.0 + rng() * 55.0;

      wx[0] = bx[twigIdx];
      wy[0] = by[twigIdx];
      wz[0] = bz[twigIdx];
      wx[TWIG_STEPS] = wx[0] + Math.cos(twigAz) * twigReach;
      wy[TWIG_STEPS] = Math.max(8.0, wy[0] - twigDrop);
      wz[TWIG_STEPS] = wz[0] + Math.sin(twigAz) * twigReach;

      displaceMidpointsSpan(wx, wy, wz, 0, TWIG_STEPS, 6.2 + rng() * 2.5, 0.64, 0.24, 6.0, rng);
      for (let k = 1; k < TWIG_STEPS; k++) {
        wx[k] += (rng() - 0.5) * 1.8;
        wz[k] += (rng() - 0.5) * 1.8;
      }

      const twigBaseW = trunkWAtStart * 0.18;
      const twigBaseBright = 0.46 + rng() * 0.12;
      for (let k = 0; k < TWIG_STEPS; k++) {
        if (segCount >= MAX_SEGMENTS_PER_BOLT) break;
        const tf0 = k / TWIG_STEPS;
        const tf1 = (k + 1) / TWIG_STEPS;
        const thA = clamp(twigStartH + tf0 * 0.14, 0.0, 1.0);
        const thB = clamp(twigStartH + tf1 * 0.14, 0.0, 1.0);
        segCount = writeBoltSegment(
          slot,
          segCount,
          wx[k], wy[k], wz[k],
          wx[k + 1], wy[k + 1], wz[k + 1],
          twigBaseW * Math.exp(-1.45 * tf0),
          twigBaseW * Math.exp(-1.45 * tf1),
          twigBaseBright * Math.exp(-1.20 * tf0),
          twigBaseBright * Math.exp(-1.20 * tf1),
          thA, thB
        );
      }
    }
  }

  slot.posAttr.needsUpdate = true;
  slot.dirAttr.needsUpdate = true;
  slot.metaAttr.needsUpdate = true;
  slot.geo.setDrawRange(0, segCount * 6);
  slot.originX = strikeX;
  slot.originY = topY * 0.42;
  slot.originZ = strikeZ;
}

// ============================================================================
// Helper Vector Readers (Zero Runtime Allocation!)
// ============================================================================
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

function copyVec2XZInto(dst, src, fx, fz) {
  if (!src) {
    dst.set(fx, fz);
    return;
  }
  if (Array.isArray(src)) {
    dst.set(
      Number.isFinite(src[0]) ? src[0] : fx,
      Number.isFinite(src[1]) ? src[1] : fz
    );
    return;
  }
  const x = src.x;
  const z = src.z !== undefined ? src.z : src.y;
  dst.set(Number.isFinite(x) ? x : fx, Number.isFinite(z) ? z : fz);
}

function normalizeMoodName(mood) {
  if (typeof mood !== 'string') return 'day';
  const s = mood.trim().toLowerCase();
  if (s === 'dusk' || s === 'sunset' || s === 'golden') return 'dusk';
  if (s === 'night' || s === 'midnight' || s === 'moon') return 'night';
  return 'day';
}

// ============================================================================
// Factory: createDynamicSkySystem(noise3D)
// ============================================================================
export function createDynamicSkySystem(noise3D) {
  const ownedNoise = noise3D ? null : buildFallbackCloudNoise3D();
  const activeNoiseTex = noise3D || ownedNoise;

  const group = new THREE.Group();
  group.name = 'dynamic_sky_clouds_lightning';

  const skyGeo = new THREE.SphereGeometry(3400, 48, 28);
  const skyUniforms = {
    uNoiseTex: { value: activeNoiseTex },
    uTime: { value: 0.0 },
    uEye: { value: new THREE.Vector3(0, 56, 0) },
    uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
    uSunColor: { value: new THREE.Color(0.94, 0.97, 1.0) },
    uSkyHorizon: { value: new THREE.Color(0.095, 0.138, 0.192) },
    uSkyZenith: { value: new THREE.Color(0.014, 0.024, 0.044) },
    uCloudCover: { value: 0.56 },
    uStormFactor: { value: 0.0 },
    uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
    uLightningFlash: { value: 0.0 },
    uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
    uBlastColor: { value: new THREE.Color(1.0, 0.48, 0.10) },
    uBlastIntensity: { value: 0.0 },
    uMoodWeights: { value: new THREE.Vector3(1.0, 0.0, 0.0) },
    uUseExternalColors: { value: 0.0 },
    uPunchCenterXZ: { value: new THREE.Vector2(0.0, 0.0) },
    uPunchRadiusM: { value: 0.0 },
    uPunchGlow: { value: 0.0 },
    uLightningPos: { value: new THREE.Vector3(0, 320, -400) },
    uLightningColor: { value: new THREE.Color(0.62, 0.82, 1.38) },
    uLightningIntensity: { value: 0.0 },
  };

  const skyMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    uniforms: skyUniforms,
    vertexShader: SKY_CLOUD_PRO_VS,
    fragmentShader: SKY_CLOUD_PRO_FS,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.name = 'volumetric_sky_dome';
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -10;
  group.add(skyMesh);

  // Pre-allocated 3D Forked Lightning Bolt Pool
  const boltSlots = [];
  for (let i = 0; i < MAX_BOLT_SLOTS; i++) {
    const slot = createPreallocatedBoltSlot(i);
    boltSlots.push(slot);
    group.add(slot.mesh);
  }

  // Pre-allocated pending delayed thunder queue (zero runtime alloc!)
  const pendingThunder = [];
  for (let i = 0; i < MAX_PENDING_THUNDER; i++) {
    pendingThunder.push({
      active: false,
      remainingSec: 0.0,
      originalDelaySec: 0.0,
      distM: 0.0,
      intensity: 1.0,
      seed: 1,
      pos: new THREE.Vector3(),
    });
  }

  // Reusable lightning light output object (zero GC!)
  const lightningLightOut = {
    pos: new THREE.Vector3(0, 320, -400),
    intensity: 0.0,
    color: new THREE.Color(0.68, 0.84, 1.0),
  };

  // Reusable palette readout object
  const paletteOut = {
    mood: 'day',
    sunDir: new THREE.Vector3(0.68, 0.38, -0.62).normalize(),
    sunColor: new THREE.Color(0.94, 0.97, 1.0),
    ambientSky: new THREE.Color(0.34, 0.42, 0.52),
    skyHorizon: new THREE.Color(0.095, 0.138, 0.192),
    skyZenith: new THREE.Color(0.014, 0.024, 0.044),
    hemiIntensity: 1.65,
    sunIntensity: 2.45,
    fillIntensity: 1.35,
    envIntensity: 0.85,
  };

  // Mood state & smooth transition weights
  let currentMood = 'day';
  const targetMoodWeights = new THREE.Vector3(1.0, 0.0, 0.0);
  const currentMoodWeights = new THREE.Vector3(1.0, 0.0, 0.0);
  const lastCamPos = new THREE.Vector3(110, 56, 145);

  // Deterministic storm auto-lightning scheduler
  const stormRng = createSeededRng(20270511);
  let nextStormBoltCountdown = 2.4;
  let boltCounter = 0;
  let onThunderCb = null;
  let onLightningStrikeCb = null;
  let warmedUp = false;

  function setLightingMood(mood, immediate = true) {
    const resolved = normalizeMoodName(mood);
    currentMood = resolved;
    if (resolved === 'dusk') {
      targetMoodWeights.set(0.0, 1.0, 0.0);
    } else if (resolved === 'night') {
      targetMoodWeights.set(0.0, 0.0, 1.0);
    } else {
      targetMoodWeights.set(1.0, 0.0, 0.0);
    }
    if (immediate) {
      currentMoodWeights.copy(targetMoodWeights);
      skyUniforms.uMoodWeights.value.copy(currentMoodWeights);
    }
    return currentMood;
  }

  function getLightingMood() {
    return currentMood;
  }

  function getMoodPalette(stormFactor = 0.0) {
    const st = clamp(Number.isFinite(stormFactor) ? stormFactor : 0.0, 0.0, 1.0);
    const wD = currentMoodWeights.x;
    const wK = currentMoodWeights.y;
    const wN = currentMoodWeights.z;
    const pD = LIGHTING_MOOD_PRESETS.day;
    const pK = LIGHTING_MOOD_PRESETS.dusk;
    const pN = LIGHTING_MOOD_PRESETS.night;

    const flash = Math.max(lightningLightOut.intensity, skyUniforms.uLightningFlash.value * 0.7);

    paletteOut.mood = currentMood;
    paletteOut.sunDir
      .set(
        pD.sunDir[0] * wD + pK.sunDir[0] * wK + pN.sunDir[0] * wN,
        pD.sunDir[1] * wD + pK.sunDir[1] * wK + pN.sunDir[1] * wN,
        pD.sunDir[2] * wD + pK.sunDir[2] * wK + pN.sunDir[2] * wN
      )
      .normalize();

    const stormDim = 1.0 - 0.56 * st;
    paletteOut.sunColor.setRGB(
      (pD.sunColor[0] * wD + pK.sunColor[0] * wK + pN.sunColor[0] * wN) * stormDim + flash * 0.58,
      (pD.sunColor[1] * wD + pK.sunColor[1] * wK + pN.sunColor[1] * wN) * stormDim + flash * 0.68,
      (pD.sunColor[2] * wD + pK.sunColor[2] * wK + pN.sunColor[2] * wN) * (1.0 - 0.48 * st) + flash * 0.86
    );
    paletteOut.ambientSky.setRGB(
      (pD.ambientSky[0] * wD + pK.ambientSky[0] * wK + pN.ambientSky[0] * wN) * (1.0 - 0.52 * st) + flash * 0.26,
      (pD.ambientSky[1] * wD + pK.ambientSky[1] * wK + pN.ambientSky[1] * wN) * (1.0 - 0.50 * st) + flash * 0.34,
      (pD.ambientSky[2] * wD + pK.ambientSky[2] * wK + pN.ambientSky[2] * wN) * (1.0 - 0.46 * st) + flash * 0.48
    );
    paletteOut.skyHorizon.setRGB(
      (pD.skyHorizon[0] * wD + pK.skyHorizon[0] * wK + pN.skyHorizon[0] * wN) * (1.0 - 0.58 * st) + flash * 0.08,
      (pD.skyHorizon[1] * wD + pK.skyHorizon[1] * wK + pN.skyHorizon[1] * wN) * (1.0 - 0.58 * st) + flash * 0.10,
      (pD.skyHorizon[2] * wD + pK.skyHorizon[2] * wK + pN.skyHorizon[2] * wN) * (1.0 - 0.56 * st) + flash * 0.14
    );
    paletteOut.skyZenith.setRGB(
      (pD.skyZenith[0] * wD + pK.skyZenith[0] * wK + pN.skyZenith[0] * wN) * (1.0 - 0.56 * st) + flash * 0.03,
      (pD.skyZenith[1] * wD + pK.skyZenith[1] * wK + pN.skyZenith[1] * wN) * (1.0 - 0.56 * st) + flash * 0.04,
      (pD.skyZenith[2] * wD + pK.skyZenith[2] * wK + pN.skyZenith[2] * wN) * (1.0 - 0.54 * st) + flash * 0.06
    );
    paletteOut.hemiIntensity = (pD.hemiIntensity * wD + pK.hemiIntensity * wK + pN.hemiIntensity * wN) * (1.0 - 0.46 * st) + flash * 0.85;
    paletteOut.sunIntensity = (pD.sunIntensity * wD + pK.sunIntensity * wK + pN.sunIntensity * wN) * (1.0 - 0.58 * st) + flash * 1.15;
    paletteOut.fillIntensity = (pD.fillIntensity * wD + pK.fillIntensity * wK + pN.fillIntensity * wN) * (1.0 - 0.44 * st);
    paletteOut.envIntensity = (pD.envIntensity * wD + pK.envIntensity * wK + pN.envIntensity * wN) * (1.0 - 0.38 * st) + flash * 0.35;
    return paletteOut;
  }

  function acquireBoltSlot() {
    let oldest = boltSlots[0];
    for (let i = 0; i < boltSlots.length; i++) {
      if (!boltSlots[i].active) return boltSlots[i];
      if (boltSlots[i].age > oldest.age) oldest = boltSlots[i];
    }
    return oldest;
  }

  function enqueuePendingThunder(x, y, z, distM, delaySec, intensity, seed) {
    let target = pendingThunder[0];
    for (let i = 0; i < pendingThunder.length; i++) {
      if (!pendingThunder[i].active) {
        target = pendingThunder[i];
        break;
      }
      if (pendingThunder[i].remainingSec < target.remainingSec) {
        target = pendingThunder[i];
      }
    }
    target.active = true;
    target.pos.set(x, y, z);
    target.distM = distM;
    target.originalDelaySec = delaySec;
    target.remainingSec = delaySec;
    target.intensity = intensity;
    target.seed = seed;
  }

  // Supports BOTH triggerLightning(x, z, seed) AND triggerLightning(posXZ, seed)!
  function triggerLightning(xOrPos, zOrSeed, seedMaybe) {
    let sx = 0.0;
    let sz = -480.0;
    let seedVal = 1;

    if (xOrPos && typeof xOrPos === 'object') {
      if (Array.isArray(xOrPos)) {
        sx = Number.isFinite(xOrPos[0]) ? xOrPos[0] : 0.0;
        sz = Number.isFinite(xOrPos[1]) ? xOrPos[1] : -480.0;
      } else {
        sx = Number.isFinite(xOrPos.x) ? xOrPos.x : 0.0;
        const zVal = xOrPos.z !== undefined ? xOrPos.z : xOrPos.y;
        sz = Number.isFinite(zVal) ? zVal : -480.0;
      }
      seedVal = Number.isFinite(zOrSeed) ? zOrSeed : (boltCounter + 1) * 73;
    } else {
      sx = Number.isFinite(xOrPos) ? xOrPos : 0.0;
      sz = Number.isFinite(zOrSeed) ? zOrSeed : -480.0;
      seedVal = Number.isFinite(seedMaybe) ? seedMaybe : (boltCounter + 1) * 73;
    }

    const slot = acquireBoltSlot();
    boltCounter++;
    const seedInt = (Math.floor(Math.abs(seedVal) * 4099) + boltCounter * 97 + 19) >>> 0;

    rebuildForkedBoltGeometry(slot, sx, sz, seedInt);
    slot.active = true;
    slot.age = 0.0;
    slot.duration = BOLT_DURATION_SEC;
    slot.intensity = 1.0;
    slot.mat.uniforms.uFlicker.value = 1.0;
    slot.mat.uniforms.uLeaderProg.value = 0.25;
    slot.mesh.visible = true;

    const dx = slot.originX - lastCamPos.x;
    const dy = slot.originY - lastCamPos.y;
    const dz = slot.originZ - lastCamPos.z;
    const distM = Math.max(80.0, Math.hypot(dx, dy, dz));
    const delaySec = clamp(distM / SPEED_OF_SOUND_MPS, 0.20, 4.5);

    // Immediately expose peak lightning light so frame-0 queries see active flash
    lightningLightOut.pos.set(slot.originX, slot.originY, slot.originZ);
    lightningLightOut.intensity = 1.0;
    skyUniforms.uLightningPos.value.copy(lightningLightOut.pos);
    skyUniforms.uLightningIntensity.value = 1.0;

    enqueuePendingThunder(slot.originX, slot.originY, slot.originZ, distM, delaySec, 1.0, seedInt);

    if (typeof onLightningStrikeCb === 'function') {
      onLightningStrikeCb({
        pos: { x: slot.originX, y: slot.originY, z: slot.originZ },
        distM,
        delaySec,
        intensity: 1.0,
        seed: seedInt,
      });
    }

    return {
      pos: { x: slot.originX, y: slot.originY, z: slot.originZ },
      distM,
      delaySec,
      durationSec: BOLT_DURATION_SEC,
      seed: seedInt,
    };
  }

  function setOnThunder(cb) {
    onThunderCb = typeof cb === 'function' ? cb : null;
  }

  function setOnLightningStrike(cb) {
    onLightningStrikeCb = typeof cb === 'function' ? cb : null;
  }

  function update(dt, wallTime, camera, opts = null) {
    const safeDt = Number.isFinite(dt) ? Math.max(0.0, dt) : 0.0;
    const o = opts && typeof opts === 'object' ? opts : null;

    if (Number.isFinite(wallTime)) {
      skyUniforms.uTime.value = wallTime;
    } else {
      skyUniforms.uTime.value += safeDt;
    }

    if (camera && camera.position) {
      lastCamPos.copy(camera.position);
      skyUniforms.uEye.value.copy(camera.position);
      skyMesh.position.copy(camera.position);
    }

    if (o) {
      if (typeof o.lightingMood === 'string') {
        setLightingMood(o.lightingMood, Boolean(o.snapMood));
      }
      if (typeof o.onThunder === 'function') onThunderCb = o.onThunder;
      if (typeof o.onLightningStrike === 'function') onLightningStrikeCb = o.onLightningStrike;
    }

    // Smooth exponential mood damping when non-immediate transitions are used
    const moodAlpha = safeDt > 0 ? (1.0 - Math.exp(-safeDt * 6.5)) : 1.0;
    currentMoodWeights.lerp(targetMoodWeights, moodAlpha);
    skyUniforms.uMoodWeights.value.copy(currentMoodWeights);

    const stormFactor = o && Number.isFinite(o.stormFactor) ? clamp(o.stormFactor, 0.0, 1.0) : skyUniforms.uStormFactor.value;
    skyUniforms.uStormFactor.value = stormFactor;

    if (o && Number.isFinite(o.cloudCover)) {
      skyUniforms.uCloudCover.value = clamp(o.cloudCover, 0.15, 1.0);
    }
    if (o && o.windXZ) {
      copyVec2XZInto(skyUniforms.uWindXZ.value, o.windXZ, 6.17, 10.30);
    }

    // Resolve mood-coupled sun & sky colors (respecting explicit caller overrides)
    const pal = getMoodPalette(stormFactor);
    if (o && o.sunDir) {
      copyVec3Into(skyUniforms.uSunDir.value, o.sunDir, pal.sunDir.x, pal.sunDir.y, pal.sunDir.z);
      if (skyUniforms.uSunDir.value.lengthSq() > 1e-6) skyUniforms.uSunDir.value.normalize();
    } else {
      skyUniforms.uSunDir.value.copy(pal.sunDir);
    }

    if (o && o.sunColor) {
      copyVec3Into(skyUniforms.uSunColor.value, o.sunColor, pal.sunColor.r, pal.sunColor.g, pal.sunColor.b);
    } else {
      skyUniforms.uSunColor.value.copy(pal.sunColor);
    }

    if (o && o.skyHorizon && o.skyZenith && currentMood === 'day') {
      copyVec3Into(skyUniforms.uSkyHorizon.value, o.skyHorizon, pal.skyHorizon.r, pal.skyHorizon.g, pal.skyHorizon.b);
      copyVec3Into(skyUniforms.uSkyZenith.value, o.skyZenith, pal.skyZenith.r, pal.skyZenith.g, pal.skyZenith.b);
      skyUniforms.uUseExternalColors.value = 1.0;
    } else {
      skyUniforms.uSkyHorizon.value.copy(pal.skyHorizon);
      skyUniforms.uSkyZenith.value.copy(pal.skyZenith);
      skyUniforms.uUseExternalColors.value = 0.0;
    }

    // Live Blast Under-Lighting (accepts flat fields OR opts.blastLight object)
    if (o) {
      const bl = o.blastLight && typeof o.blastLight === 'object' ? o.blastLight : null;
      const bPos = o.blastPos || (bl ? (bl.pos || bl.position) : null);
      const bCol = o.blastColor || (bl ? (bl.color || bl.col) : null);
      const bInt = Number.isFinite(o.blastIntensity)
        ? o.blastIntensity
        : (bl && Number.isFinite(bl.intensity) ? bl.intensity : skyUniforms.uBlastIntensity.value);
      if (bPos) copyVec3Into(skyUniforms.uBlastPos.value, bPos, 0, 0, 0);
      if (bCol) copyVec3Into(skyUniforms.uBlastColor.value, bCol, 1.0, 0.48, 0.10);
      skyUniforms.uBlastIntensity.value = Math.max(0.0, bInt);

      // Nuclear Cloud Punch-Hole
      if (o.punchCenterXZ) {
        copyVec2XZInto(skyUniforms.uPunchCenterXZ.value, o.punchCenterXZ, 0.0, 0.0);
      }
      if (Number.isFinite(o.punchRadiusM)) {
        const pr = Math.max(0.0, o.punchRadiusM);
        skyUniforms.uPunchRadiusM.value = pr;
        skyUniforms.uPunchGlow.value = Number.isFinite(o.punchGlow)
          ? Math.max(0.0, o.punchGlow)
          : (pr > 1.0 ? clamp(0.85 + skyUniforms.uBlastIntensity.value * 0.25, 0.65, 1.45) : 0.0);
      }
    }

    // Automatic Storm-Mode 3D Forked Lightning Scheduler
    const autoLightning = o ? o.autoLightning !== false : true;
    if (autoLightning && stormFactor > 0.45 && safeDt > 0.0) {
      nextStormBoltCountdown -= safeDt * (0.65 + 0.85 * stormFactor);
      if (nextStormBoltCountdown <= 0.0) {
        const strikeAng = stormRng() * Math.PI * 2.0;
        const strikeDist = 320.0 + stormRng() * 680.0;
        const sx = Math.cos(strikeAng) * strikeDist;
        const sz = Math.sin(strikeAng) * strikeDist;
        triggerLightning(sx, sz, Math.floor(stormRng() * 100000) + 17);
        nextStormBoltCountdown = 3.2 + stormRng() * 4.8;
      }
    }

    // Step Active 3D Lightning Bolts & Compute Peak Instantaneous Lightning Light
    let peakIntensity = 0.0;
    let peakSlot = null;
    for (let i = 0; i < boltSlots.length; i++) {
      const s = boltSlots[i];
      if (!s.active) continue;
      s.age += safeDt;
      if (s.age >= s.duration) {
        s.active = false;
        s.intensity = 0.0;
        s.mat.uniforms.uFlicker.value = 0.0;
        s.mesh.visible = false;
        continue;
      }
      const flk = evaluateLightningFlicker(s.age);
      s.intensity = flk;
      s.mat.uniforms.uFlicker.value = flk;
      s.mat.uniforms.uLeaderProg.value = clamp(s.age / 0.014, 0.15, 1.0);
      if (flk > peakIntensity) {
        peakIntensity = flk;
        peakSlot = s;
      }
    }

    const extFlash = o && Number.isFinite(o.lightningFlash) ? clamp(o.lightningFlash, 0.0, 1.5) : 0.0;
    skyUniforms.uLightningFlash.value = Math.max(extFlash, peakIntensity * 0.72);
    skyUniforms.uLightningIntensity.value = peakIntensity;

    if (peakSlot) {
      lightningLightOut.pos.set(peakSlot.originX, peakSlot.originY, peakSlot.originZ);
      lightningLightOut.intensity = peakIntensity;
      skyUniforms.uLightningPos.value.copy(lightningLightOut.pos);
    } else {
      lightningLightOut.intensity = 0.0;
    }

    // Step Delayed Thunder Queue (speed of sound = 343 m/s)
    if (safeDt > 0.0) {
      for (let i = 0; i < pendingThunder.length; i++) {
        const pt = pendingThunder[i];
        if (!pt.active) continue;
        pt.remainingSec -= safeDt;
        if (pt.remainingSec <= 0.0) {
          pt.active = false;
          if (typeof onThunderCb === 'function') {
            onThunderCb({
              pos: { x: pt.pos.x, y: pt.pos.y, z: pt.pos.z },
              distM: pt.distM,
              delaySec: 0.0,
              originalDelaySec: pt.originalDelaySec,
              intensity: pt.intensity,
              seed: pt.seed,
            });
          }
        }
      }
    }
  }

  function getLightningLight() {
    return lightningLightOut;
  }

  function hasActiveLightning() {
    for (let i = 0; i < boltSlots.length; i++) {
      if (boltSlots[i].active) return true;
    }
    return false;
  }

  function clear() {
    for (let i = 0; i < boltSlots.length; i++) {
      const s = boltSlots[i];
      s.active = false;
      s.age = 0.0;
      s.intensity = 0.0;
      s.mat.uniforms.uFlicker.value = 0.0;
      s.mesh.visible = false;
    }
    for (let i = 0; i < pendingThunder.length; i++) {
      pendingThunder[i].active = false;
    }
    lightningLightOut.intensity = 0.0;
    skyUniforms.uLightningIntensity.value = 0.0;
    skyUniforms.uLightningFlash.value = 0.0;
    skyUniforms.uBlastIntensity.value = 0.0;
    skyUniforms.uPunchRadiusM.value = 0.0;
    skyUniforms.uPunchGlow.value = 0.0;
  }

  function warmUp(renderer, camera) {
    if (warmedUp || !renderer || !camera || typeof renderer.compile !== 'function') return;
    const b0 = boltSlots[0];
    const prevVis = b0.mesh.visible;
    const prevDraw = b0.geo.drawRange.count;
    b0.mesh.visible = true;
    if (prevDraw === 0) {
      rebuildForkedBoltGeometry(b0, 0, -450, 777);
    }
    try {
      renderer.compile(group, camera);
      warmedUp = true;
    } finally {
      b0.mesh.visible = prevVis;
      if (!b0.active) b0.geo.setDrawRange(0, prevDraw);
    }
  }

  function dispose() {
    clear();
    skyGeo.dispose();
    skyMat.dispose();
    for (let i = 0; i < boltSlots.length; i++) {
      boltSlots[i].geo.dispose();
      boltSlots[i].mat.dispose();
    }
    if (ownedNoise) ownedNoise.dispose();
  }

  return {
    group,
    skyMesh,
    warmUp,
    setLightingMood,
    getLightingMood,
    getMoodPalette,
    update,
    triggerLightning,
    getLightningLight,
    setOnThunder,
    setOnLightningStrike,
    hasActiveLightning,
    clear,
    dispose,
  };
}

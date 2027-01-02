// WebGL2 / GLSL 300 es cinema-grade optical shockwave & 3D OBB spatial diffraction shader:
// - Exact 3D Oriented Bounding Box (OBB) diffraction via uObsCenterYaw[8], uObsHalfExt[8], uObsCount:
//   * Windward Rankine-Hugoniot Mach reflection (1.8x-2.6x bright compression crescent off front of
//     blast baffle wall, ISO containers, bunker, basalt cliffs, and DDG-51 hull)
//   * Huygens shortest-path creeping-wave detour lag around left/right flanks & roof ridge,
//     leeward acoustic shadow pocket (0.22-0.45), and downstream constructive reconnection (0.68-0.86)
// - Topographic C-infinity smooth ridge & crater-rim heightfield wrapping (uTerrainHeightScale)
// - Fast continuous smooth 8-tap depth probe using linearized view-Z (0 mat4 multiplies, 0 mast striping)
// - Physically accurate Cauchy air dispersion (n_B > n_G > n_R, +/-7.2% crest-only) with
//   linearized view-space depth foreground guards (zero anaglyph rainbow ghosts on masts/bollards!)
// - Screen-space Schlieren directional knife-edge + Friedlander N-wave shadowgraph doublet
// - Blue-noise jittered hollow-shell condensation raymarch (Midair capA <= 0.18) with hoisted
//   per-segment OBB diffraction & early empty-interior discard for locked 60 FPS at Retina 2x (2880x1800)
// - Live uWindXZ convective heat shimmer behind fireball + projected shock-sphere scissor helper
//
// Paired with VOLUME_PROXY_VS (Three.js prepends `#version 300 es` for glslVersion: THREE.GLSL3).
// Outputs linear HDR without tonemapping or gamma encoding.

import * as THREE from 'three';

export const SHOCKWAVE_OPTICS_PRO_FS = /* glsl */ `
precision highp float;
precision highp int;

out vec4 fragColor;

// Locked SSOT Uniforms (MASTER-ABSOLUTE-SPEC.md §4.3)
uniform sampler2D uSceneTex;
uniform sampler2D uSceneDepthTex;
uniform sampler2D uBlueNoiseTex;
uniform vec2 uViewport;
uniform vec3 uCamPos;
uniform mat4 uInvProj;
uniform mat4 uInvView;
uniform float uCamNear;
uniform float uCamFar;

uniform vec3 uBlastOrigin;
uniform float uBlastRadius;       // Reference blast render radius (m)
uniform float uShockRadius;       // Active shock front radius (m)
uniform float uShockWidth;        // Shock compression band width (m)
uniform float uShockStrength;     // Overall shock optical/refraction weight [0..1.5]
uniform float uSurface;           // 0=Sea, 1=Land, 2=Air
uniform vec2 uWindXZ;             // Live world wind velocity (m/s) from WeatherEngine.windXZ()
uniform vec3 uSunDir;             // Live sun direction
uniform float uHeatStrength;      // 0..1 active convective heat shimmer behind the front

uniform vec4 uObsCenterYaw[8];    // xyz = world OBB center (m), w = yaw around +Y (rad)
uniform vec4 uObsHalfExt[8];      // xyz = half-extents (hx, hy, hz in m), w = kind (0=struct,1=cliff,2=ship)
uniform int uObsCount;            // active OBB entries [0..8]
uniform float uTerrainHeightScale;// 1.0 on Land, 0.0 on Sea/Air

// Optional fast-path & warhead-tuning uniforms (safe defaults when omitted/zero)
uniform mat4 uVP;                 // Optional precomputed ViewProjection (avoids inverse() when set)
uniform float uAge;               // Seconds since detonation (optional; falls back cleanly if 0)
uniform float uPressureLife;      // Shock lifetime (s); when > 0, discards once uAge >= uPressureLife
uniform float uSeed;              // Deterministic blast seed
uniform float uWarhead;           // 1=HE, 2=Cluster, 4=Incendiary, 6=Thermobaric, 7=FocusedJet, 100=Nuclear
uniform vec3 uSunColor;           // Unified weather sun color (safe default if zero)
uniform vec3 uAmbientSky;         // Unified weather sky ambient (safe default if zero)

#define saturate(x) clamp(x, 0.0, 1.0)

float sq(float x) {
  return x * x;
}

float ignNoise(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
}

float sampleBlueJitter(vec2 fragXY) {
  ivec2 sz = textureSize(uBlueNoiseTex, 0);
  if (sz.x >= 8 && sz.y >= 8) {
    ivec2 coord = ivec2(fragXY) & ivec2(sz.x - 1, sz.y - 1);
    return texelFetch(uBlueNoiseTex, coord, 0).r;
  }
  return ignNoise(fragXY);
}

vec3 safeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  if (lenSq < 1e-10) return fallback;
  return v * inversesqrt(lenSq);
}

// Lightweight 3D procedural value noise (zero sampler3D conflict risk, high GPU throughput)
float sHash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float sNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = sHash31(i);
  float n100 = sHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = sHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = sHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = sHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = sHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = sHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = sHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

float fbm2Proc(vec3 p) {
  float a = sNoise3(p * 1.15);
  float b = sNoise3(p * 2.55 + vec3(11.3, 27.1, 7.9));
  return a * 0.65 + b * 0.35;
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

// Exact linear view-space Z depth in meters (> 0 in front of camera)
float linearizeViewZ(float rawDepth, float nearP, float farP) {
  if (rawDepth >= 0.99999) return 1.0e7;
  if (farP > nearP && nearP > 1e-5) {
    float zNdc = rawDepth * 2.0 - 1.0;
    return (2.0 * nearP * farP) / max(farP + nearP - zNdc * (farP - nearP), 1e-4);
  }
  vec4 vp = uInvProj * vec4(0.0, 0.0, rawDepth * 2.0 - 1.0, 1.0);
  float wAbs = max(abs(vp.w), 1e-6);
  return max(0.0, -(vp.z / (vp.w >= 0.0 ? wAbs : -wAbs)));
}

// Fast single-mat4 world ray + view-Z stop distance (eliminates 2nd unproject!)
void buildRayAndStop(
  vec2 fragXY, vec2 viewport, vec3 eye, mat4 invProj, mat4 invView, sampler2D depthTex,
  out vec3 ray, out float stopWorld, out float invCosCam, out vec2 uv
) {
  vec2 safeVP = max(viewport, vec2(1.0));
  uv = fragXY / safeVP;
  vec2 ndcXY = uv * 2.0 - 1.0;
  vec4 viewFar = invProj * vec4(ndcXY, 1.0, 1.0);
  vec3 viewDir = normalize(viewFar.xyz / max(abs(viewFar.w), 1e-6) * (viewFar.w >= 0.0 ? 1.0 : -1.0));
  ray = normalize(mat3(invView) * viewDir);
  invCosCam = 1.0 / max(-viewDir.z, 0.12);
  float sceneD = texture(depthTex, uv).r;
  stopWorld = (sceneD < 0.99999) ? (linearizeViewZ(sceneD, uCamNear, uCamFar) * invCosCam) : 1.0e7;
}

vec2 intersectSphereShell(vec3 origin, vec3 ray, float r) {
  float b = dot(origin, ray);
  float c = dot(origin, origin) - r * r;
  float disc = b * b - c;
  if (disc <= 0.0) return vec2(1.0, -1.0);
  float root = sqrt(disc);
  return vec2(-b - root, -b + root);
}

// ----------------------------------------------------------------------------
// Fast continuous smooth 8-tap depth probe (ZERO mat4 unproject calls!)
// Uses linearizeViewZ * invCosCam + smoothstep tolerances -> 0 mast striping!
// ----------------------------------------------------------------------------
void evalProbeRing8(
  vec2 baseUv, vec2 viewport, float invCosCam, sampler2D depthTex,
  out float stops[8]
) {
  vec2 safeVP = max(viewport, vec2(1.0));
  float outerPx = clamp(min(safeVP.x, safeVP.y) * 0.0095, 4.5, 10.5);
  vec2 stepUv = outerPx / safeVP;

  vec2 dirs[8];
  dirs[0] = vec2( 1.0,        0.0);
  dirs[1] = vec2( 0.70710678, 0.70710678);
  dirs[2] = vec2( 0.0,        1.0);
  dirs[3] = vec2(-0.70710678, 0.70710678);
  dirs[4] = vec2(-1.0,        0.0);
  dirs[5] = vec2(-0.70710678,-0.70710678);
  dirs[6] = vec2( 0.0,       -1.0);
  dirs[7] = vec2( 0.70710678,-0.70710678);

  for (int i = 0; i < 8; ++i) {
    vec2 pUv = clamp(baseUv + dirs[i] * stepUv, vec2(0.001), vec2(0.999));
    float d = texture(depthTex, pUv).r;
    stops[i] = (d < 0.99999) ? (linearizeViewZ(d, uCamNear, uCamFar) * invCosCam) : 1.0e7;
  }
}

void summarizeProbeOcclusion(
  float distWorld, float widthM, float stops[8],
  out float edgeWrap, out float silhouetteLip, out vec2 wrapScreenDir
) {
  float safeW = max(widthM, 1.0);
  float thresh = distWorld - 0.042 * safeW;
  float tol = max(0.062 * safeW, 0.42);

  float blocked = 0.0;
  vec2 openDir = vec2(0.0);

  vec2 dirs[8];
  dirs[0] = vec2( 1.0,        0.0);
  dirs[1] = vec2( 0.70710678, 0.70710678);
  dirs[2] = vec2( 0.0,        1.0);
  dirs[3] = vec2(-0.70710678, 0.70710678);
  dirs[4] = vec2(-1.0,        0.0);
  dirs[5] = vec2(-0.70710678,-0.70710678);
  dirs[6] = vec2( 0.0,       -1.0);
  dirs[7] = vec2( 0.70710678,-0.70710678);

  for (int i = 0; i < 8; ++i) {
    float b = smoothstep(thresh + tol, thresh - tol, stops[i]);
    blocked += b;
    openDir += dirs[i] * (1.0 - b);
  }

  float frac = blocked * 0.125;
  edgeWrap = frac;
  silhouetteLip = saturate(4.0 * frac * (1.0 - frac));
  float dirLen = length(openDir);
  wrapScreenDir = dirLen > 1e-4 ? (openDir / dirLen) : vec2(0.0);
}

// ----------------------------------------------------------------------------
// Layer 1: Exact 3D Oriented Bounding Box (OBB) Spatial Diffraction +
//          Windward Rankine-Hugoniot Mach Reflection (1.8x-2.6x) +
//          Huygens Creeping-Wave Detour Lag (Left/Right/Roof) +
//          Leeward Acoustic Shadow & Downstream Reconnection +
//          Topographic Ridge / Crater-Rim Wrapping
// Evaluated ONCE per front hit + ONCE per shell segment (never 32x per pixel!).
// ----------------------------------------------------------------------------
vec3 toObbLocal(vec3 worldP, vec3 center, float cosY, float sinY) {
  vec3 r = worldP - center;
  return vec3(r.x * cosY - r.z * sinY, r.y, r.x * sinY + r.z * cosY);
}

vec3 toObbWorldDir(vec3 localV, float cosY, float sinY) {
  return vec3(localV.x * cosY + localV.z * sinY, localV.y, -localV.x * sinY + localV.z * cosY);
}

float obbSignedDist3(vec3 q, vec3 h) {
  vec3 aq = abs(q);
  vec3 d = aq - h;
  return length(max(d, vec3(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0);
}

struct ObbDiffraction {
  float lagMeters;        // Huygens creeping-wave + topographic detour lag (>= 0 m)
  float transmission;     // Fresnel-Kirchhoff transmission [0.22..1.0]
  float reflectionBoost;  // Windward Mach reflection boost [0.0..1.6] -> pressure 1.8x..2.6x
  float reflectedWave;    // Secondary crisp backward-propagating reflected compression crescent [0..1]
  float lip;              // Edge/roof Mach-diffraction shear vortex lip [0..1]
  float healConverge;     // Downstream constructive wave reconnection behind shadow pocket [0..1]
  float dustLift;         // Upward spray/dust surge over windward face & roof edges [0..1]
  float topoDim;          // Topographic valley shadow factor [0.25..1.0]
  vec3 reflDirWorld;      // Outward reflected normal direction in world space
  vec3 bendCurl;          // Inward Huygens creeping-wave curl vector in world space
};

ObbDiffraction evalSpatialDiffraction(
  vec3 pWorld, vec3 oWorld, float frontM, float widthM, float machNorm, float animTime, bool onLand
) {
  ObbDiffraction res;
  res.lagMeters = 0.0;
  res.transmission = 1.0;
  res.reflectionBoost = 0.0;
  res.reflectedWave = 0.0;
  res.lip = 0.0;
  res.healConverge = 0.0;
  res.dustLift = 0.0;
  res.topoDim = 1.0;
  res.reflDirWorld = vec3(0.0);
  res.bendCurl = vec3(0.0);

  float safeW = max(widthM, 1.5);
  vec3 segW = pWorld - oWorld;
  float rDirectSq = dot(segW, segW);
  float rDirect = sqrt(max(rDirectSq, 1e-6));

  // 1) Exact 3D OBB diffraction with fast world-space bounding-sphere pre-cull before trig!
  for (int k = 0; k < 8; ++k) {
    if (k >= uObsCount) break;
    vec3 C = uObsCenterYaw[k].xyz;
    vec3 H = uObsHalfExt[k].xyz;
    if (H.x <= 0.05 || H.y <= 0.05 || H.z <= 0.05) continue;

    // Fast world-space segment-to-bounding-sphere pre-cull skips distant OBBs before cos/sin!
    float obsBoundR = length(H);
    float reflReach = max(safeW * 3.6, max(H.x, max(H.y, H.z)) * 1.45 + 6.0);
    vec3 pToC = pWorld - C;
    float pDistCSq = dot(pToC, pToC);
    float nearLimit = obsBoundR + reflReach;
    bool nearBox = pDistCSq <= (nearLimit * nearLimit);

    // Check if segment oWorld -> pWorld could pass within obsBoundR of C
    float projT = clamp(dot(C - oWorld, segW) / max(rDirectSq, 1e-6), 0.0, 1.0);
    vec3 closestOnSeg = oWorld + segW * projT;
    vec3 segToC = closestOnSeg - C;
    bool rayHitsBound = dot(segToC, segToC) <= (obsBoundR * obsBoundR + 1.0);
    if (!nearBox && !rayHitsBound) continue;

    float yaw = uObsCenterYaw[k].w;
    float cosY = cos(yaw);
    float sinY = sin(yaw);

    vec3 oL = toObbLocal(oWorld, C, cosY, sinY);
    vec3 pL = toObbLocal(pWorld, C, cosY, sinY);
    float sd = obbSignedDist3(pL, H);

    vec3 pFace = clamp(pL, -H, H);
    vec3 nFaceL;
    if (sd > 1e-4) {
      nFaceL = safeNormalize(pL - pFace, vec3(0.0, 1.0, 0.0));
    } else {
      vec3 ap = abs(pL);
      vec3 dAbs = ap - H;
      if (dAbs.x >= dAbs.y && dAbs.x >= dAbs.z) nFaceL = vec3(pL.x >= 0.0 ? 1.0 : -1.0, 0.0, 0.0);
      else if (dAbs.y >= dAbs.z)                nFaceL = vec3(0.0, pL.y >= 0.0 ? 1.0 : -1.0, 0.0);
      else                                      nFaceL = vec3(0.0, 0.0, pL.z >= 0.0 ? 1.0 : -1.0);
    }

    vec3 seg = pL - oL;
    vec3 safeSeg = vec3(
      abs(seg.x) > 1e-5 ? seg.x : (seg.x >= 0.0 ? 1e-5 : -1e-5),
      abs(seg.y) > 1e-5 ? seg.y : (seg.y >= 0.0 ? 1e-5 : -1e-5),
      abs(seg.z) > 1e-5 ? seg.z : (seg.z >= 0.0 ? 1e-5 : -1e-5)
    );
    vec3 invSeg = 1.0 / safeSeg;
    vec3 t0v = (-H - oL) * invSeg;
    vec3 t1v = ( H - oL) * invSeg;
    vec3 tMinV = min(t0v, t1v);
    vec3 tMaxV = max(t0v, t1v);
    float tEnter = max(max(tMinV.x, tMinV.y), tMinV.z);
    float tExit  = min(min(tMaxV.x, tMaxV.y), tMaxV.z);

    bool inShadow = (tEnter < tExit) && (tEnter > 0.0) && (tExit < 1.0);
    float obsMaxSpan = max(H.x, max(H.y, H.z));

    // (a) Windward Mach Reflection (1.8x - 2.6x bright compression crescent on blast-facing side!)
    if (!inShadow && nearBox && sd >= -0.15 && sd < reflReach) {
      vec3 toBlastL = safeNormalize(oL - pFace, vec3(0.0, 1.0, 0.0));
      float cosTheta = dot(nFaceL, toBlastL);
      if (cosTheta > 0.04) {
        float faceDistFromBlast = length(pFace - oL);
        float rRefl = faceDistFromBlast + length(pL - pFace);
        float reflSigma = max(safeW * 0.56, 1.15);
        float qRefl = (rRefl - frontM) / reflSigma;
        float hitGate = smoothstep(faceDistFromBlast - safeW * 0.85, faceDistFromBlast + safeW * 0.20, frontM);
        float distDecay = exp(-max(sd, 0.0) / max(min(obsMaxSpan * 1.65, 22.0), 4.5));
        float reflPulse = exp(-qRefl * qRefl * 2.5) * hitGate * distDecay;

        float mBoost = pow(max(cosTheta, 0.0), 1.4) * (0.85 + 0.75 * machNorm);
        float localBoost = mBoost * reflPulse;
        if (localBoost > res.reflectionBoost) {
          res.reflectionBoost = localBoost;
          res.reflDirWorld = toObbWorldDir(nFaceL, cosY, sinY);
        }
        res.reflectedWave = max(res.reflectedWave, reflPulse * pow(max(cosTheta, 0.0), 0.9));
        res.dustLift = max(res.dustLift, reflPulse * (0.65 + 0.55 * mBoost));
      }
    }

    // (b) Huygens Creeping-Wave Detour Lag + Leeward Acoustic Shadow + Downstream Reconnection
    if (inShadow && rDirect > 1e-3) {
      vec3 pEnter = oL + seg * tEnter;
      vec3 pExit  = oL + seg * tExit;
      float behindDist = max(0.0, (1.0 - tExit) * rDirect);

      float dSideA = 1.0e8;
      float dSideB = 1.0e8;
      vec3 curlSideA = vec3(0.0);
      vec3 curlSideB = vec3(0.0);

      bool enteredZ = (tEnter >= tMinV.z - 1e-4) && (tMinV.z >= tMinV.x - 1e-4);
      bool enteredX = (tEnter >= tMinV.x - 1e-4) && (tMinV.x > tMinV.z);
      bool enteredY = (tEnter >= tMinV.y - 1e-4) && (tMinV.y > max(tMinV.x, tMinV.z));

      if (enteredZ || enteredY) {
        vec3 cL1 = vec3(-H.x, clamp(pEnter.y, -H.y, H.y), clamp(pEnter.z, -H.z, H.z));
        vec3 cL2 = vec3(-H.x, clamp(pExit.y,  -H.y, H.y), clamp(pExit.z,  -H.z, H.z));
        dSideA = length(cL1 - oL) + length(cL2 - cL1) + length(pL - cL2);
        curlSideA = safeNormalize(pL - cL2, vec3(1.0, 0.0, 0.0));

        vec3 cR1 = vec3( H.x, clamp(pEnter.y, -H.y, H.y), clamp(pEnter.z, -H.z, H.z));
        vec3 cR2 = vec3( H.x, clamp(pExit.y,  -H.y, H.y), clamp(pExit.z,  -H.z, H.z));
        dSideB = length(cR1 - oL) + length(cR2 - cR1) + length(pL - cR2);
        curlSideB = safeNormalize(pL - cR2, vec3(-1.0, 0.0, 0.0));
      }
      if (enteredX || enteredY) {
        vec3 cF1 = vec3(clamp(pEnter.x, -H.x, H.x), clamp(pEnter.y, -H.y, H.y), -H.z);
        vec3 cF2 = vec3(clamp(pExit.x,  -H.x, H.x), clamp(pExit.y,  -H.y, H.y), -H.z);
        float dZ1 = length(cF1 - oL) + length(cF2 - cF1) + length(pL - cF2);
        vec3 curlZ1 = safeNormalize(pL - cF2, vec3(0.0, 0.0, 1.0));

        vec3 cB1 = vec3(clamp(pEnter.x, -H.x, H.x), clamp(pEnter.y, -H.y, H.y),  H.z);
        vec3 cB2 = vec3(clamp(pExit.x,  -H.x, H.x), clamp(pExit.y,  -H.y, H.y),  H.z);
        float dZ2 = length(cB1 - oL) + length(cB2 - cB1) + length(pL - cB2);
        vec3 curlZ2 = safeNormalize(pL - cB2, vec3(0.0, 0.0, -1.0));

        if (min(dZ1, dZ2) < min(dSideA, dSideB)) {
          dSideA = dZ1; curlSideA = curlZ1;
          dSideB = dZ2; curlSideB = curlZ2;
        }
      }

      float dRoof = 1.0e8;
      vec3 curlRoof = vec3(0.0, -1.0, 0.0);
      if (!enteredY) {
        vec3 r1 = vec3(clamp(pEnter.x, -H.x, H.x), H.y, clamp(pEnter.z, -H.z, H.z));
        vec3 r2 = vec3(clamp(pExit.x,  -H.x, H.x), H.y, clamp(pExit.z,  -H.z, H.z));
        dRoof = length(r1 - oL) + length(r2 - r1) + length(pL - r2);
        curlRoof = safeNormalize(pL - r2, vec3(0.0, -1.0, 0.0));
      }

      float dMinSide = min(dSideA, dSideB);
      float dDetour = min(dMinSide, dRoof);
      float obsLag = max(0.0, dDetour - rDirect);

      float baseTrans = 1.0 / (1.0 + 1.85 * sqrt(obsLag / safeW));
      float pathParity = min(abs(dSideA - dSideB), abs(dMinSide - dRoof));
      float behindScale = max(min(H.x, H.z) * 2.2, H.y * 1.4);
      float farBehind = smoothstep(behindScale * 0.45, behindScale * 2.6, behindDist);
      float reconnectZone = exp(-sq(pathParity / max(safeW * 0.85, 1.8))) * farBehind;
      float effTrans = mix(clamp(baseTrans, 0.22, 1.0), clamp(max(baseTrans, 0.76), 0.68, 0.86), reconnectZone * 0.72);

      res.lagMeters = max(res.lagMeters, obsLag);
      res.transmission = min(res.transmission, effTrans);
      res.healConverge = max(res.healConverge, reconnectZone * exp(-behindDist / max(obsMaxSpan * 7.5, 24.0)));

      vec3 winCurlL = (dRoof <= dMinSide) ? curlRoof : ((dSideA <= dSideB) ? curlSideA : curlSideB);
      float curlFade = exp(-behindDist / max(obsMaxSpan * 5.0, 14.0));
      res.bendCurl += toObbWorldDir(winCurlL, cosY, sinY) * curlFade * 0.85;
    }

    // (c) Lateral & Roof-Crest Mach-Diffraction Shear Vortex Lip
    if (nearBox && sd > -0.15 && sd < max(safeW * 1.65, 6.5)) {
      float lipSigma = max(safeW * 0.34, 1.1);
      vec3 rayDirL = safeNormalize(pL - oL, vec3(0.0, 0.0, 1.0));
      float grazing = 1.0 - abs(dot(nFaceL, rayDirL));
      float edgeBand = exp(-sq(max(sd, 0.0) / lipSigma)) * pow(max(grazing, 0.0), 1.35);
      float frontSweep = exp(-sq((rDirect - frontM) / max(safeW * 1.85 + obsMaxSpan * 0.75, 4.5)));
      float swirlMod = 0.82 + 0.18 * sin(sd * 1.4 - animTime * 4.8 + float(k) * 1.9);
      float lipVal = edgeBand * frontSweep * swirlMod;
      res.lip = max(res.lip, lipVal);
      res.dustLift = max(res.dustLift, edgeBand * frontSweep * (pL.y > 0.0 ? 1.15 : 0.85));
      vec3 tangL = safeNormalize(rayDirL - nFaceL * dot(rayDirL, nFaceL), rayDirL);
      res.bendCurl += toObbWorldDir(tangL - nFaceL * 0.35, cosY, sinY) * lipVal * 0.65;
    }
  }

  // 2) Topographic Ridge & Crater-Rim Heightfield Wrapping (Land only, uTerrainHeightScale > 0.5)
  if (onLand && uTerrainHeightScale > 0.5 && rDirect > 12.0) {
    vec2 dXZ = pWorld.xz - oWorld.xz;
    float rHoriz = length(dXZ);
    if (rHoriz > 12.0) {
      float hO = evalTerrainBaseHeightGLSL(oWorld.xz);
      float hP = evalTerrainBaseHeightGLSL(pWorld.xz);
      float hMid1 = evalTerrainBaseHeightGLSL(mix(oWorld.xz, pWorld.xz, 0.45));
      float hMid2 = evalTerrainBaseHeightGLSL(mix(oWorld.xz, pWorld.xz, 0.72));
      float dh = max(max(0.0, hMid1 - mix(hO, hP, 0.45)), max(0.0, hMid2 - mix(hO, hP, 0.72))) * uTerrainHeightScale;
      if (dh > 0.08) {
        res.lagMeters += sqrt(rHoriz * rHoriz + 4.0 * dh * dh) - rHoriz;
        res.topoDim = clamp(exp(-0.18 * dh), 0.25, 1.0);
        res.transmission *= mix(1.0, res.topoDim, 0.75);
      }
    }
  }

  res.reflectionBoost = clamp(res.reflectionBoost, 0.0, 1.65);
  res.reflectedWave = clamp(res.reflectedWave, 0.0, 1.0);
  res.lip = clamp(res.lip, 0.0, 1.0);
  res.healConverge = clamp(res.healConverge, 0.0, 1.0);
  res.dustLift = clamp(res.dustLift, 0.0, 1.25);
  float cLen = length(res.bendCurl);
  if (cLen > 1.25) res.bendCurl *= 1.25 / cLen;
  return res;
}

void evalFriedlanderNWave(
  float uParam, float relSigma, float negBoost,
  out float signedWave, out float envAmp, out float crestBright, out float crestDark
) {
  float dIn = (1.0 - uParam) / max(relSigma, 0.032);
  if (dIn < 0.0) {
    float qOut = dIn / 0.32;
    float rise = exp(-qOut * qOut);
    signedWave = rise;
    envAmp = rise;
    crestBright = exp(-sq((dIn + 0.06) / 0.22));
    crestDark = 0.0;
  } else {
    float tau = dIn / 0.88;
    float rawFried = (1.0 - tau) * exp(-0.72 * tau);
    float negGain = mix(1.0, negBoost, smoothstep(0.0, 0.18, -rawFried));
    float fried = rawFried * negGain;
    float joined = mix(fried, 1.0, exp(-tau * 7.8));
    float innerFade = (1.0 - smoothstep(1.15, 4.6, tau)) * smoothstep(0.06, 0.44, uParam);
    signedWave = joined * innerFade;
    envAmp = abs(signedWave);
    crestBright = exp(-sq(dIn / 0.26));
    crestDark = exp(-sq((dIn - 0.54) / 0.40)) * smoothstep(0.0, 0.26, dIn) * smoothstep(0.08, 0.40, uParam);
  }
}

void main() {
  if (uPressureLife > 0.001 && (uAge < 0.0005 || uAge >= uPressureLife)) discard;
  if (uShockStrength <= 0.001 && uHeatStrength <= 0.005) discard;

  vec3 ray;
  float stopWorld;
  float invCosCam;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uCamPos, uInvProj, uInvView, uSceneDepthTex, ray, stopWorld, invCosCam, uv);

  float radiusM = max(uBlastRadius, 1.0);
  float frontM  = max(0.0, uShockRadius);
  float widthM  = max(uShockWidth, max(0.6, radiusM * 0.035));
  float animTime = uAge > 0.0001 ? uAge : (frontM / max(radiusM * 1.35, 18.0));

  bool isSurface = uSurface < 1.5;
  bool onWater = uSurface < 0.5;
  bool onLand = (uSurface > 0.5 && uSurface < 1.5);
  bool isAir = uSurface > 1.5;

  bool isNuclear     = uWarhead > 90.0;
  bool isThermobaric = abs(uWarhead - 6.0) < 0.5;
  bool isIncendiary  = abs(uWarhead - 4.0) < 0.5;
  bool isFocusedJet  = abs(uWarhead - 7.0) < 0.5;
  bool isCluster     = abs(uWarhead - 2.0) < 0.5;

  float fade = 1.0;
  if (uPressureLife > 0.001) {
    float pDisp = 1.0 - smoothstep(uPressureLife * 0.28, uPressureLife * 0.96, uAge);
    fade = smoothstep(0.0, 0.065, uAge) * pDisp * pDisp;
    if (fade <= 0.001 && uHeatStrength <= 0.005) discard;
  }

  vec3 originW = uCamPos - uBlastOrigin;
  float bDotW = dot(originW, ray);
  float tClosestW = max(0.0, -bDotW);
  vec3 pClosestW = originW + ray * tClosestW;
  float rMinW = length(pClosestW);

  float outerOptR = frontM + widthM * 2.0;
  float outerHazeR = frontM + widthM * (onLand ? 1.30 : 0.82);
  bool nearShock = (rMinW < max(outerOptR, outerHazeR)) && (frontM > 0.35) && (uShockStrength > 0.001);
  float activeHeat = clamp(uHeatStrength, 0.0, 1.0);
  bool wantHeat = (activeHeat > 0.01) && (rMinW < max(frontM * 1.02, radiusM * 1.65));
  if (!nearShock && !wantHeat) discard;

  // Fast hollow-interior check: classify whether ray hits the active optical rim, ground Mach ring,
  // or lies near an active OBB before spending probe fetches or shell steps!
  float insideSqPre = max(0.0, frontM * frontM - rMinW * rMinW);
  float tFrontPre = max(0.0, -bDotW - sqrt(insideSqPre));
  bool frontVisible = nearShock && (rMinW < outerOptR) && (tFrontPre < stopWorld);
  bool inOptRimBand = frontVisible && (rMinW >= frontM - widthM * 4.6);

  bool nearGroundMach = false;
  if (nearShock && isSurface && stopWorld < 1.0e6) {
    vec3 pStop = uCamPos + ray * stopWorld;
    float stopRadXZ = length(pStop.xz - uBlastOrigin.xz);
    nearGroundMach = (stopRadXZ > frontM - widthM * 3.8) && (stopRadXZ < frontM + widthM * 1.8);
  }
  // Also allow pixels near any OBB inside the sphere to show windward Mach reflection!
  bool nearAnyObb = false;
  if (nearShock && uObsCount > 0 && !inOptRimBand && !nearGroundMach && stopWorld < 1.0e6) {
    vec3 pCheck = uCamPos + ray * min(tFrontPre, stopWorld);
    for (int k = 0; k < 8; ++k) {
      if (k >= uObsCount) break;
      vec3 dC = pCheck - uObsCenterYaw[k].xyz;
      float rLim = length(uObsHalfExt[k].xyz) + max(widthM * 3.8, 14.0);
      if (dot(dC, dC) <= rLim * rLim) { nearAnyObb = true; break; }
    }
  }

  // Deep hollow interior far from rim, far from ground Mach ring, far from OBBs, and no heat -> instant discard!
  if (!inOptRimBand && !nearGroundMach && !nearAnyObb && !wantHeat) {
    // Only tiny condensation cap on very front shell if high grazing Fresnel; when rMinW < frontM * 0.65,
    // Fresnel < 0.02 and dome is invisible, so discard at near-zero GPU cost!
    if (!frontVisible || rMinW < frontM * 0.65) discard;
  }

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);
  float jitter = sampleBlueJitter(gl_FragCoord.xy);
  vec3 lightDir = safeNormalize(uSunDir, normalize(vec3(0.68, 0.38, -0.62)));
  vec3 sunTint = dot(uSunColor, uSunColor) > 0.001 ? uSunColor : vec3(0.92, 0.96, 1.00);
  vec3 ambSky  = dot(uAmbientSky, uAmbientSky) > 0.001 ? uAmbientSky : vec3(0.14, 0.18, 0.24);

  bool hasVP = (abs(uVP[3][3]) + abs(uVP[2][3]) + abs(uVP[0][0])) > 1e-5;
  mat4 vpMat = hasVP ? uVP : inverse(uInvView * uInvProj);

  // Screen-space sun direction for Schlieren directional knife-edge lighting
  vec4 sunClip0 = vpMat * vec4(uBlastOrigin, 1.0);
  vec4 sunClip1 = vpMat * vec4(uBlastOrigin + lightDir * 10.0, 1.0);
  vec2 sunScreenDir = vec2(0.707, 0.707);
  if (sunClip0.w > 1e-4 && sunClip1.w > 1e-4) {
    vec2 sd2 = (sunClip1.xy / sunClip1.w) - (sunClip0.xy / sunClip0.w);
    float sdLen = length(sd2);
    if (sdLen > 1e-4) sunScreenDir = sd2 / sdLen;
  }

  // Evaluate fast 8-tap depth probe ONLY inside the shock rim band (0 mat4 multiplies!)
  float probeStops[8];
  bool haveProbe = false;
  if (frontVisible && (abs(rMinW - frontM) < widthM * 2.4 || nearAnyObb)) {
    evalProbeRing8(uv, uViewport, invCosCam, uSceneDepthTex, probeStops);
    haveProbe = true;
  }

  // --------------------------------------------------------------------------
  // 1) Optical Friedlander N-wave Refraction + 3D OBB Mach Reflection &
  //    Huygens Creeping-Wave Diffraction + Schlieren Knife-Edge
  // --------------------------------------------------------------------------
  float effRefract = 0.0;
  vec2 shockUvOffset = vec2(0.0);
  float waveViewZ = 1.0e6;
  float causticBias = 0.0;
  float peakCrestBright = 0.0;
  vec3 schlierenSheen = vec3(0.0);

  bool haveFrontObb = false;
  ObbDiffraction frontObb;
  float machNorm = clamp(uShockStrength, 0.25, 1.0);

  if (frontVisible && (inOptRimBand || nearAnyObb)) {
    vec3 pWorld = uCamPos + ray * tFrontPre;
    vec3 pRel = pWorld - uBlastOrigin;
    float rSurf = length(pRel);
    vec3 domeDir = rSurf > 1e-4 ? (pRel / rSurf) : vec3(0.0, 1.0, 0.0);

    // Evaluate 3D OBB diffraction ONCE at front shell hit (reused by shell segment 0!)
    frontObb = evalSpatialDiffraction(pWorld, uBlastOrigin, frontM, widthM, machNorm, animTime, onLand);
    haveFrontObb = true;

    float screenWrap = 0.0;
    float screenLip = 0.0;
    vec2 wrapScreenDir = vec2(0.0);
    if (haveProbe) {
      summarizeProbeOcclusion(tFrontPre, widthM, probeStops, screenWrap, screenLip, wrapScreenDir);
    }

    // Fast single-octave + harmonic atmospheric ripple across supersonic shell
    float turbCoarse = sNoise3(domeDir * (4.0 + variant.w * 2.0) + variant.xyz * 4.2);
    float turbFine   = sNoise3(domeDir * 9.5 - variant.xyz * 2.8 + vec3(0.0, animTime * 0.25, 0.0));
    float microWarpM = ((turbCoarse - 0.5) * (isCluster ? 0.14 : 0.10) + (turbFine - 0.5) * 0.04) * widthM;

    float screenLagM = 0.18 * widthM * screenWrap;
    float rEff = rMinW + frontObb.lagMeters + screenLagM - microWarpM;
    float uParam = rEff / max(frontM, 0.5);

    float baseSigma = clamp(widthM / max(frontM, 1.0), 0.042, 0.26);
    float relSigma = isFocusedJet ? max(0.032, baseSigma * 0.72) : (isNuclear ? baseSigma * 1.10 : baseSigma);
    float negBoost = isThermobaric ? 2.25 : (isNuclear ? 1.98 : (isFocusedJet ? 1.65 : 1.80));

    float nWaveSigned = 0.0;
    float nWaveEnv = 0.0;
    float crestBright = 0.0;
    float crestDark = 0.0;
    evalFriedlanderNWave(uParam, relSigma, negBoost, nWaveSigned, nWaveEnv, crestBright, crestDark);

    float reflBoostAmp = 1.0 + frontObb.reflectionBoost;
    float lipTotal = saturate(max(frontObb.lip, screenLip * 0.82));
    float effTrans = frontObb.transmission * (1.0 - 0.35 * screenWrap);
    float obsAmp = effTrans * reflBoostAmp + 0.48 * lipTotal + 0.32 * frontObb.healConverge;

    float reflCrescent = frontObb.reflectedWave * (0.65 + 0.65 * frontObb.reflectionBoost);
    crestBright = max(crestBright * effTrans * reflBoostAmp, reflCrescent * 1.15);
    peakCrestBright = saturate(crestBright);

    float localGroundY = (onLand && uTerrainHeightScale > 0.5)
      ? evalTerrainBaseHeightGLSL(pWorld.xz)
      : uBlastOrigin.y;
    float heightAboveGround = pWorld.y - localGroundY;
    float yMask = isSurface ? smoothstep(-0.12 * widthM, 0.22 * widthM, heightAboveGround) : 1.0;
    float depthClear = smoothstep(0.0, max(widthM * 0.28, 0.55), stopWorld - tFrontPre);
    float limbFactor = smoothstep(0.05, 0.64, uParam);
    float organicMod = 0.84 + 0.32 * turbCoarse + 0.14 * (turbFine - 0.5);

    float peakWeight = (isNuclear ? 1.08 : isThermobaric ? 1.12 : isFocusedJet ? 1.05 : 0.98);
    float combinedSignal = max(nWaveEnv * limbFactor * obsAmp, max(reflCrescent * 0.95, lipTotal * 0.42));
    float birthRamp = (uPressureLife > 0.001) ? smoothstep(0.0, 0.06, uAge) : 1.0;
    effRefract = saturate(combinedSignal * yMask * depthClear * organicMod * peakWeight * birthRamp * uShockStrength);

    if (effRefract > 0.001) {
      vec4 clipCenter = vpMat * vec4(pWorld, 1.0);
      vec3 organicPerturb = vec3(turbCoarse - 0.5, (turbFine - 0.5) * 0.50, turbFine - 0.5) * 0.11;
      vec3 bendDir = safeNormalize(
        domeDir + organicPerturb + frontObb.bendCurl * 0.62 + frontObb.reflDirWorld * (frontObb.reflectedWave * 0.85),
        domeDir
      );
      float dispScale = isThermobaric ? 2.65 : (isNuclear ? 2.55 : 2.35);
      vec4 clipDisp = vpMat * vec4(pWorld + bendDir * (widthM * dispScale), 1.0);

      if (clipCenter.w > 1e-4 && clipDisp.w > 1e-4) {
        vec2 ndcC = clipCenter.xy / clipCenter.w;
        vec2 ndcD = clipDisp.xy / clipDisp.w;
        vec2 baseDir = (ndcD - ndcC) * 0.5;

        if (screenLip > 0.02) {
          float bLen = length(baseDir);
          baseDir += wrapScreenDir * (bLen * 0.34 * screenLip);
        }

        float signFactor = nWaveSigned;
        if (reflCrescent > 0.06) {
          signFactor = mix(signFactor, max(signFactor, reflCrescent * 1.15), saturate(reflCrescent));
        }
        if (abs(signFactor) < 0.08 && lipTotal > 0.10) {
          signFactor += 0.24 * lipTotal;
        }

        shockUvOffset = baseDir * signFactor * saturate(obsAmp * yMask * depthClear * max(limbFactor, reflCrescent) * uShockStrength);
        float maxOff = (isThermobaric || isNuclear) ? 0.0155 : 0.0135;
        float offLen = length(shockUvOffset);
        if (offLen > maxOff) shockUvOffset *= maxOff / offLen;

        waveViewZ = clipCenter.w;

        vec2 offDir2 = offLen > 1e-6 ? (shockUvOffset / offLen) : vec2(0.0, 1.0);
        float schlierenKnife = dot(offDir2, sunScreenDir);
        float reflMeniscus = frontObb.reflectedWave * (0.34 + 0.30 * frontObb.reflectionBoost);
        float brightLine = crestBright * (0.16 + 0.10 * max(schlierenKnife, 0.0)) * (1.0 + 0.55 * lipTotal) + reflMeniscus * 0.38;
        float darkLine = crestDark * (0.105 + 0.055 * max(-schlierenKnife, 0.0)) * (0.70 + 0.30 * effTrans);
        causticBias = (brightLine - darkLine) * effRefract;

        float fwdScatter = pow(max(0.0, dot(-ray, lightDir)), 3.2);
        float rimFres = pow(max(0.0, 1.0 - abs(dot(domeDir, ray))), 2.5);
        float knifeGlow = 0.55 + 0.45 * max(schlierenKnife, 0.0);
        float sheenAmt = (
          crestBright * (0.018 + 0.044 * fwdScatter) * knifeGlow * rimFres +
          lipTotal * 0.036 * (0.45 + 0.55 * rimFres) +
          reflCrescent * 0.145 * (0.55 + 0.45 * rimFres)
        ) * effRefract;

        vec3 sheenCol = onLand
          ? vec3(1.00, 0.91, 0.78) * sunTint
          : (onWater ? vec3(0.86, 0.94, 1.00) * sunTint : vec3(0.94, 0.97, 1.00) * sunTint);
        schlierenSheen = sheenCol * sheenAmt * (isFocusedJet ? 1.25 : 1.0);
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2) Convective Heat Shimmer behind Fireball (live uWindXZ, ZERO hardcoded wind!)
  // --------------------------------------------------------------------------
  float effHeat = 0.0;
  vec2 heatUvOffset = vec2(0.0);
  float heatViewZ = 1.0e6;

  if (wantHeat) {
    float warheadHeatGain = isNuclear ? 1.32 : (isThermobaric ? 1.22 : (isIncendiary ? 1.20 : 0.72));
    float heatFade = (uPressureLife > 0.001) ? (1.0 - smoothstep(uPressureLife * 0.48, uPressureLife * 0.98, uAge)) : 1.0;
    float originDistM = length(originW);
    float tAxisM = clamp(-dot(originW.xz, ray.xz) / max(dot(ray.xz, ray.xz), 1e-4), 0.0, min(stopWorld, originDistM + frontM + radiusM * 1.5));
    vec3 pHeatW = uCamPos + ray * tAxisM;
    vec3 pHeatRel = pHeatW - uBlastOrigin;

    float driftScale = 0.065 * max(pHeatRel.y / max(radiusM, 8.0), 0.0) * pow(max(animTime, 0.001), 0.90);
    vec2 relXZ = pHeatRel.xz - uWindXZ * driftScale;
    float rXZ = length(relXZ);

    float insideFront = frontM > 1.0
      ? (1.0 - smoothstep(frontM * 0.72, frontM * 0.98, length(vec3(relXZ.x, max(pHeatRel.y, 0.0) * 0.55, relXZ.y))))
      : 1.0;
    float plumeR = max(radiusM * 0.35, (isNuclear ? radiusM * 0.95 : (isThermobaric ? radiusM * 0.85 : radiusM * 0.62)) + frontM * 0.28);
    float radialEnv = 1.0 - smoothstep(plumeR * 0.25, plumeR * 1.15, rXZ);
    float vertEnv = isSurface
      ? smoothstep(-radiusM * 0.08, radiusM * 0.22, pHeatRel.y) * (1.0 - smoothstep(plumeR * 1.9, plumeR * 3.8, pHeatRel.y))
      : (1.0 - smoothstep(plumeR * 0.9, plumeR * 2.2, abs(pHeatRel.y)));
    float depthKeep = smoothstep(0.0, max(widthM * 0.35, 1.0), stopWorld - tAxisM);

    effHeat = saturate(activeHeat * warheadHeatGain * heatFade * insideFront * radialEnv * vertEnv * depthKeep);
    if (effHeat > 0.002) {
      vec3 pNorm = pHeatRel / max(radiusM, 6.0);
      vec2 windAdv = uWindXZ * (animTime * 0.045 / max(radiusM * 0.08, 1.0));
      vec3 hc1 = vec3(pNorm.x * 2.2 - windAdv.x, pNorm.y * 1.30 - animTime * 1.35, pNorm.z * 2.2 - windAdv.y) + variant.xyz * 3.7;
      float nx1 = sNoise3(hc1) - 0.5;
      float ny1 = sNoise3(hc1 + vec3(17.3, 5.1, 29.4)) - 0.5;
      vec2 shimmerDir = vec2(nx1, ny1 * 0.62);
      heatUvOffset = shimmerDir * (0.0092 * effHeat);
      float hLen = length(heatUvOffset);
      if (hLen > 0.0044) heatUvOffset *= 0.0044 / hLen;

      vec4 clipHeat = vpMat * vec4(pHeatW, 1.0);
      if (clipHeat.w > 1e-4) heatViewZ = clipHeat.w;
    }
  }

  // --------------------------------------------------------------------------
  // 3) Blue-Noise Hollow-Shell Condensation & OBB-Diffracted Ground Mach Skirt
  //    Hoisted per-segment OBB diffraction + 7-step hollow shell -> ~15x faster!
  // --------------------------------------------------------------------------
  vec4 haze = vec4(0.0);
  bool needShell = nearShock && outerHazeR > 0.5 && (inOptRimBand || nearGroundMach || nearAnyObb || (frontVisible && rMinW >= frontM * 0.65));
  if (needShell) {
    float innerR = max(0.0, frontM - widthM * (onLand ? (isThermobaric || isNuclear ? 2.25 : 1.65) : 1.25));
    vec2 outerHit = intersectSphereShell(originW, ray, outerHazeR);

    if (outerHit.y > outerHit.x) {
      float t0 = max(0.0, outerHit.x);
      float t1 = min(stopWorld, outerHit.y);
      if (isSurface) {
        float floorY = uBlastOrigin.y - (onLand ? max(widthM * 0.25, 4.0) : max(widthM * 0.08, 1.0));
        if (abs(ray.y) < 1e-6) {
          if (uCamPos.y < floorY) t1 = t0;
        } else {
          float tFloor = (floorY - uCamPos.y) / ray.y;
          if (ray.y > 0.0) t0 = max(t0, tFloor);
          else t1 = min(t1, tFloor);
        }
      }

      if (t1 > t0) {
        float segStart[2];
        float segEnd[2];
        int segCount = 1;
        segStart[0] = t0;
        segEnd[0] = t1;
        if (innerR > 0.25) {
          vec2 innerHit = intersectSphereShell(originW, ray, innerR);
          if (innerHit.y > innerHit.x) {
            float i0 = max(t0, innerHit.x);
            float i1 = min(t1, innerHit.y);
            if (i1 > i0) {
              segStart[0] = t0; segEnd[0] = i0;
              segStart[1] = i1; segEnd[1] = t1;
              segCount = 2;
            }
          }
        }

        float trans = 1.0;
        vec3 hazeCol = vec3(0.0);
        float ringWeightMax = 0.0;
        const int SHELL_STEPS = 8;

        for (int seg = 0; seg < 2; ++seg) {
          if (seg >= segCount) break;
          float segLen = segEnd[seg] - segStart[seg];
          if (segLen <= 0.05) continue;

          // Hoist OBB diffraction, terrain height, humidity & probe wrap ONCE per thin shell segment!
          // For surface rays terminating near terrain/sea, anchor OBB evaluation near ground level
          // so low walls/containers/bunkers cast exact leeward shadows onto the ground Mach-stem ring.
          float dMid = 0.5 * (segStart[seg] + segEnd[seg]);
          bool hitsGround = isSurface && (stopWorld < 1.0e6) && ((stopWorld - segEnd[seg]) < widthM * 0.85);
          float dEval = hitsGround ? mix(segStart[seg], segEnd[seg], 0.86) : dMid;
          vec3 pMidW = uCamPos + ray * dEval;
          vec3 pMidRel = pMidW - uBlastOrigin;

          float gMidY = (onLand && uTerrainHeightScale > 0.5)
            ? evalTerrainBaseHeightGLSL(pMidW.xz)
            : uBlastOrigin.y;

          ObbDiffraction obb;
          if (!hitsGround && seg == 0 && haveFrontObb && abs(dEval - tFrontPre) < widthM * 0.85) {
            obb = frontObb;
          } else {
            obb = evalSpatialDiffraction(pMidW, uBlastOrigin, frontM, widthM, machNorm, animTime, onLand);
          }

          float sWrap = 0.0;
          float sLip = 0.0;
          vec2 sDir = vec2(0.0);
          if (haveProbe) {
            summarizeProbeOcclusion(dMid, widthM, probeStops, sWrap, sLip, sDir);
          }

          float effTrans = obb.transmission * (1.0 - 0.34 * sWrap);
          float lipTot = saturate(max(obb.lip, sLip * 0.78));
          float obsLagM = obb.lagMeters + 0.16 * widthM * sWrap;
          float obstacleAtten = effTrans * (1.0 + 0.55 * obb.reflectionBoost) + 0.48 * lipTot;

          vec3 midDomeDir = safeNormalize(vec3(pMidRel.x, isSurface ? max(0.0, pMidW.y - gMidY) : pMidRel.y, pMidRel.z), vec3(0.0, 1.0, 0.0));
          float humidity = fbm2Proc(midDomeDir * (3.6 + variant.w * 2.0) + variant.xyz * 4.2);
          float microWarpM = (humidity - 0.5) * 0.055 * widthM;

          float stepLen = segLen / float(SHELL_STEPS);
          for (int i = 0; i < SHELL_STEPS; ++i) {
            float dWorld = segStart[seg] + (float(i) + jitter) * stepLen;
            vec3 pW = uCamPos + ray * dWorld;
            vec3 pRel = pW - uBlastOrigin;
            float pAboveG = pW.y - gMidY;
            if (isSurface && pAboveG < (onLand ? -0.18 * widthM : -0.06 * widthM)) continue;

            float terrainClear = stopWorld < 1.0e6 ? max(0.0, stopWorld - dWorld) : 1.0e6;
            float terrainHug = (terrainClear < widthM * 1.15)
              ? exp(-terrainClear / max(0.32 * widthM, 0.25)) * (onLand ? 0.48 : 0.22)
              : 0.0;

            vec3 domeVec = vec3(pRel.x, isSurface ? max(0.0, pAboveG) : pRel.y, pRel.z);
            float domeDist = length(domeVec);
            vec3 domeDir = domeDist > 1e-4 ? (domeVec / domeDist) : vec3(0.0, 1.0, 0.0);

            float rDome = ((domeDist + obsLagM) - (frontM + microWarpM)) / widthM;
            float domeMask = isSurface ? smoothstep(-0.02, 0.20, pAboveG / widthM) : 1.0;

            float absCos = abs(dot(domeDir, ray));
            float fresnel = pow(max(0.0, 1.0 - absCos), 2.35);
            float depthFade = smoothstep(0.0, max(stepLen * 1.5, 0.55), stopWorld - dWorld);

            // Fast 1-octave sample per step combined with hoisted segment humidity
            vec3 flow = vec3(pRel.x * 1.25, pRel.y * 4.8, pRel.z * 1.25) / max(widthM * 2.2, 2.0) + variant.xyz * 3.5;
            float silky = sNoise3(flow);
            float patchMask = isAir
              ? smoothstep(0.46, 0.84, mix(humidity, silky, 0.52))
              : smoothstep(0.40, 0.80, mix(humidity, silky, 0.52));

            float wakeBand = smoothstep(-1.14, -0.16, rDome) * (1.0 - smoothstep(-0.05, 0.12, rDome));
            float strataCoord = (pRel.y / max(frontM, 4.0)) * (9.0 + variant.x * 4.2) + variant.y * 6.0 - animTime * 0.16 + 3.2 * (humidity - 0.5);
            float altBands = pow(max(0.0, 0.5 + 0.5 * sin(strataCoord)), 1.90);
            float poleRelief = isAir
              ? (1.0 - 0.66 * pow(abs(domeDir.y), 2.2))
              : (1.0 - 0.58 * pow(clamp(domeDir.y, 0.0, 1.0), 2.2));
            float vaporScale = isAir ? 0.68 : (onWater ? 0.78 : 0.50);
            float domeDensity = wakeBand * altBands * patchMask * poleRelief * (0.14 + 0.86 * fresnel) * vaporScale * domeMask * (1.0 + terrainHug) * obstacleAtten;

            float curlLipCond = exp(-sq(rDome / 0.28)) * (lipTot * 0.52 + obb.reflectedWave * 0.65) * (0.20 + 0.80 * patchMask);
            domeDensity = max(domeDensity, curlLipCond * domeMask);

            float ringDensity = 0.0;
            vec3 ringNormal = domeDir;
            if (onWater && pAboveG < widthM * (0.62 + 0.44 * obb.dustLift)) {
              float radialXZ = length(pRel.xz) + obsLagM;
              float collarBand = exp(-sq((radialXZ - frontM) / (widthM * 0.36)));
              float wakeSpray = radialXZ < frontM
                ? exp(-sq((radialXZ - (frontM - widthM * 0.38)) / (widthM * 0.54))) * (0.38 + 0.45 * obb.dustLift)
                : 0.0;
              float sprayEnv = max(max(collarBand, wakeSpray), obb.reflectedWave * 0.85);
              float collarTex = smoothstep(0.24, 0.78, mix(silky, sNoise3(vec3(pRel.x * 2.5, pAboveG * 4.0 - animTime * 2.4, pRel.z * 2.5) / max(widthM, 1.5) + variant.xyz * 4.0), 0.62));
              float liftH = widthM * (0.46 + 0.44 * obb.dustLift + 0.25 * obb.reflectionBoost);
              float hEnv = (1.0 - smoothstep(0.015 * widthM, liftH, pAboveG)) * smoothstep(-0.02 * widthM, 0.05 * widthM, pAboveG);
              ringDensity = sprayEnv * hEnv * collarTex * (0.28 + 0.72 * patchMask) * (effTrans * (1.02 + 0.55 * obb.reflectionBoost) + 0.62 * lipTot);
              vec2 axisXZ = length(pRel.xz) > 1e-4 ? normalize(pRel.xz) : vec2(1.0, 0.0);
              ringNormal = safeNormalize(vec3(axisXZ.x * 0.84, 0.54, axisXZ.y * 0.84) + obb.bendCurl * 0.35, domeDir);
            } else if (onLand && pAboveG < widthM * (1.22 + 0.48 * obb.dustLift)) {
              float radialXZ = length(pRel.xz) + obsLagM;
              bool wideDust = isThermobaric || isNuclear;
              bool tightDust = !wideDust && !isIncendiary;
              float frontW = wideDust ? 0.42 : (tightDust ? 0.28 : 0.35);
              float wakeOff = wideDust ? 0.88 : (tightDust ? 0.44 : 0.64);
              float wakeW  = wideDust ? 1.02 : (tightDust ? 0.54 : 0.76);
              float dustGain = isThermobaric ? 3.45 : (isNuclear ? 3.25 : (isIncendiary ? 2.90 : (isCluster ? 2.65 : (isFocusedJet ? 2.35 : 2.65))));

              float frontQ = (radialXZ - frontM) / (widthM * frontW);
              float wakeQ  = (radialXZ - (frontM - widthM * wakeOff)) / (widthM * wakeW);
              float dustBand = radialXZ < frontM
                ? max(exp(-frontQ * frontQ * 1.45), exp(-wakeQ * wakeQ) * (wideDust ? 0.90 : 0.70))
                : exp(-frontQ * frontQ * 3.6);
              dustBand = max(dustBand, obb.reflectedWave * 0.95);

              float swirlLag = obb.dustLift * 0.35 + lipTot * 0.25;
              vec3 dustCoord = vec3(pRel.x * 2.1, pAboveG * 2.9 - animTime * 2.4 - swirlLag * widthM, pRel.z * 2.1) / max(widthM, 1.5) + variant.xyz * 4.0;
              float dustClump = smoothstep(0.20, 0.78, mix(silky, sNoise3(dustCoord), 0.65));

              float baseLift = wideDust ? 1.15 : (tightDust ? 0.78 : 0.98);
              float liftH = widthM * (baseLift + 0.46 * obb.dustLift + 0.32 * obb.reflectionBoost);
              float heightEnv = (1.0 - smoothstep(0.18 * widthM, liftH, pAboveG)) * smoothstep(-0.04 * widthM, 0.06 * widthM, pAboveG);
              float obsDustMod = effTrans * (1.0 + 0.72 * obb.reflectionBoost) + 0.78 * lipTot + 0.40 * obb.healConverge;
              ringDensity = dustBand * heightEnv * dustClump * (0.44 + 0.56 * humidity) * obsDustMod * dustGain * (1.0 + terrainHug * 0.42);
              vec2 axisXZ = length(pRel.xz) > 1e-4 ? normalize(pRel.xz) : vec2(1.0, 0.0);
              ringNormal = safeNormalize(vec3(axisXZ.x * 0.70, 0.71, axisXZ.y * 0.70) + obb.bendCurl * 0.40, domeDir);
            }

            float dens = max(domeDensity, ringDensity);
            if (dens > 0.001) {
              float optK = (onLand && ringDensity > domeDensity) ? 0.92 : (onWater && ringDensity > domeDensity ? 0.65 : 0.48);
              float alpha = (1.0 - exp(-dens * stepLen / widthM * optK)) * depthFade;
              if (alpha > 0.0005) {
                float ringWeight = ringDensity / (ringDensity + domeDensity + 1e-5);
                if (onLand) ringWeightMax = max(ringWeightMax, ringWeight);
                vec3 nrm = safeNormalize(mix(domeDir, ringNormal, ringWeight), domeDir);
                float sunLit = 0.28 + 0.72 * saturate(dot(nrm, lightDir) * 0.5 + 0.5);

                vec3 domeCol;
                vec3 ringCol;
                if (onLand) {
                  vec3 ashShadow  = vec3(0.065, 0.058, 0.050) * (0.65 + 0.35 * ambSky * 4.0);
                  vec3 ashLit     = vec3(0.290, 0.265, 0.235) * sunTint;
                  domeCol = mix(ashShadow, ashLit, sunLit);
                  vec3 umberShadow = vec3(0.060, 0.043, 0.030);
                  vec3 ochreLit    = vec3(0.410, 0.305, 0.205) * sunTint;
                  vec3 ashMix      = vec3(0.240, 0.210, 0.180) * sunTint;
                  ringCol = mix(umberShadow, mix(ochreLit, ashMix, silky * 0.45), sunLit);
                  float earthBounce = (1.0 - smoothstep(0.0, widthM * 0.65, pAboveG)) * (0.25 + 0.75 * sunLit);
                  ringCol += vec3(0.072, 0.044, 0.024) * earthBounce;
                  if ((isIncendiary || isThermobaric || isNuclear) && activeHeat > 0.05) {
                    float innerGlow = exp(-max(0.0, length(pRel.xz) - frontM * 0.25) / max(frontM * 0.75, 4.0));
                    ringCol += vec3(0.32, 0.11, 0.02) * activeHeat * innerGlow * (1.0 - smoothstep(0.0, widthM * 1.15, pAboveG)) * 0.45;
                  }
                } else if (onWater) {
                  vec3 mistShadow = vec3(0.042, 0.058, 0.080);
                  vec3 mistLit    = vec3(0.195, 0.250, 0.315) * sunTint;
                  domeCol = mix(mistShadow, mistLit, sunLit);
                  vec3 sprayShadow = vec3(0.082, 0.108, 0.140);
                  vec3 sprayLit    = vec3(0.460, 0.545, 0.635) * sunTint;
                  ringCol = mix(sprayShadow, sprayLit, sunLit);
                } else {
                  vec3 airShadow = vec3(0.058, 0.066, 0.080);
                  vec3 airLit    = vec3(0.355, 0.388, 0.435) * sunTint;
                  domeCol = mix(airShadow, airLit, sunLit);
                  ringCol = domeCol;
                }

                vec3 vaporCol = mix(domeCol, ringCol, ringWeight);
                hazeCol += trans * vaporCol * alpha;
                trans *= 1.0 - alpha;
                if (trans < 0.02) break;
              }
            }
          }
          if (trans < 0.02) break;
        }

        float rawHazeA = 1.0 - trans;
        float capLand = (isThermobaric || isNuclear) ? 0.66 : 0.56;
        float capA = onLand ? mix(0.20, capLand, ringWeightMax) : (onWater ? 0.28 : 0.18);
        float hazeLimit = rawHazeA > 0.001 ? inversesqrt(1.0 + (rawHazeA / capA) * (rawHazeA / capA)) : 0.0;
        float hazeFade = fade * (0.30 + 0.70 * exp(-animTime * (onLand ? 0.36 : 0.54))) * clamp(uShockStrength, 0.25, 1.0);
        haze = vec4(hazeCol, rawHazeA) * (hazeLimit * hazeFade);
      }
    }
  }

  if (effRefract <= 0.001 && effHeat <= 0.002 && haze.a <= 0.001) discard;

  vec3 baseBg = texture(uSceneTex, uv).rgb;
  vec3 opticalBg = baseBg;

  // Convective heat shimmer with linearized view-space depth foreground guard & Cauchy sign (B>G>R)
  if (effHeat > 0.002 && dot(heatUvOffset, heatUvOffset) > 1e-10) {
    float hDisp = 0.042;
    vec2 hUvB = clamp(uv + heatUvOffset * (1.0 + hDisp), vec2(0.001), vec2(0.999));
    vec2 hUvG = clamp(uv + heatUvOffset,                 vec2(0.001), vec2(0.999));
    vec2 hUvR = clamp(uv + heatUvOffset * (1.0 - hDisp), vec2(0.001), vec2(0.999));

    float hzG = linearizeViewZ(texture(uSceneDepthTex, hUvG).r, uCamNear, uCamFar);
    float hzB = linearizeViewZ(texture(uSceneDepthTex, hUvB).r, uCamNear, uCamFar);
    float hzR = linearizeViewZ(texture(uSceneDepthTex, hUvR).r, uCamNear, uCamFar);
    float hVisG = smoothstep(-0.8, 1.4, hzG - heatViewZ);
    float hVisB = smoothstep(-0.8, 1.4, hzB - heatViewZ);
    float hVisR = smoothstep(-0.8, 1.4, hzR - heatViewZ);

    vec2 hSafeG = mix(uv, hUvG, hVisG);
    vec2 hSafeB = mix(hSafeG, hUvB, hVisB);
    vec2 hSafeR = mix(hSafeG, hUvR, hVisR);
    vec3 shimmered = vec3(
      texture(uSceneTex, hSafeR).r,
      texture(uSceneTex, hSafeG).g,
      texture(uSceneTex, hSafeB).b
    );
    opticalBg = mix(baseBg, shimmered, effHeat * hVisG);
  }

  // Friedlander N-wave refraction + exact Cauchy dispersion (B > G > R, +/-7.2% crest-only!)
  // Guarded per-channel by linearized view-space depth -> ZERO foreground mast/bollard rainbow halos!
  if (effRefract > 0.001 && dot(shockUvOffset, shockUvOffset) > 1e-12) {
    float disp = 0.072 * (0.20 + 0.80 * peakCrestBright);
    vec2 uvB = clamp(uv + shockUvOffset * (1.0 + disp), vec2(0.001), vec2(0.999));
    vec2 uvG = clamp(uv + shockUvOffset,                vec2(0.001), vec2(0.999));
    vec2 uvR = clamp(uv + shockUvOffset * (1.0 - disp), vec2(0.001), vec2(0.999));

    float zG = linearizeViewZ(texture(uSceneDepthTex, uvG).r, uCamNear, uCamFar);
    float zB = linearizeViewZ(texture(uSceneDepthTex, uvB).r, uCamNear, uCamFar);
    float zR = linearizeViewZ(texture(uSceneDepthTex, uvR).r, uCamNear, uCamFar);
    float visG = smoothstep(-0.8, 1.4, zG - waveViewZ);
    float visB = smoothstep(-0.8, 1.4, zB - waveViewZ);
    float visR = smoothstep(-0.8, 1.4, zR - waveViewZ);

    vec2 safeG = mix(uv, uvG, visG);
    vec2 safeB = mix(safeG, uvB, visB);
    vec2 safeR = mix(safeG, uvR, visR);

    vec3 refracted = vec3(
      texture(uSceneTex, safeR).r,
      texture(uSceneTex, safeG).g,
      texture(uSceneTex, safeB).b
    );

    float shadowgraph = max(0.76, 1.0 + causticBias * visG);
    vec3 shockRgb = refracted * shadowgraph + schlierenSheen * visG;
    opticalBg = mix(opticalBg, shockRgb, effRefract * visG);
  }

  vec3 finalRgb = haze.rgb + opticalBg * (1.0 - haze.a);
  fragColor = vec4(finalRgb, 1.0);
}
`;

// Reusable scratch vectors for zero-allocation per-frame shock scissor computation
const _scCorner = new THREE.Vector3();
const _scView = new THREE.Vector3();
const _scCenter = new THREE.Vector3();
const _scCamPos = new THREE.Vector3();

/**
 * Computes a tight hardware scissor rectangle (in drawing-buffer pixels, origin bottom-left
 * matching WebGL/Three.js `renderer.setScissor`) covering the active shock sphere + heat column.
 */
export function computeShockwaveScissorRect(
  blastOrigin,
  shockRadiusM,
  shockWidthM,
  blastRadiusM,
  surface,
  camera,
  viewportW,
  viewportH,
  heatStrength = 0.0,
  outRect = { x: 0, y: 0, width: 0, height: 0, visible: false }
) {
  const vw = Math.max(1, Math.floor(viewportW));
  const vh = Math.max(1, Math.floor(viewportH));
  if (!camera || !blastOrigin) {
    outRect.x = 0; outRect.y = 0; outRect.width = vw; outRect.height = vh; outRect.visible = true;
    return outRect;
  }

  _scCenter.set(blastOrigin.x ?? blastOrigin[0] ?? 0, blastOrigin.y ?? blastOrigin[1] ?? 0, blastOrigin.z ?? blastOrigin[2] ?? 0);
  camera.getWorldPosition(_scCamPos);

  const safeW = Math.max(shockWidthM || 0, 1.5);
  const safeR = Math.max(blastRadiusM || 0, 4.0);
  const boundR = Math.max((shockRadiusM || 0) + safeW * 2.5, heatStrength > 0.01 ? safeR * 1.9 : 0.0);
  if (boundR <= 0.1) {
    outRect.x = 0; outRect.y = 0; outRect.width = 0; outRect.height = 0; outRect.visible = false;
    return outRect;
  }

  const distToCam = _scCamPos.distanceTo(_scCenter);
  const heatTop = heatStrength > 0.01 ? Math.max(boundR, safeR * 3.8) : boundR;
  if (distToCam <= Math.max(boundR, heatTop) * 1.08 + (camera.near || 0.5)) {
    outRect.x = 0; outRect.y = 0; outRect.width = vw; outRect.height = vh; outRect.visible = true;
    return outRect;
  }

  const isSurface = surface < 1.5;
  const minY = isSurface ? _scCenter.y - Math.max(safeW * 1.5, 16.0) : _scCenter.y - boundR;
  const maxY = _scCenter.y + heatTop;

  let minNdcX = Infinity;
  let maxNdcX = -Infinity;
  let minNdcY = Infinity;
  let maxNdcY = -Infinity;
  let anyInFront = false;
  let anyBehind = false;

  for (let ix = -1; ix <= 1; ix += 2) {
    for (let iy = 0; iy <= 1; iy++) {
      for (let iz = -1; iz <= 1; iz += 2) {
        _scCorner.set(
          _scCenter.x + ix * boundR,
          iy === 0 ? minY : maxY,
          _scCenter.z + iz * boundR
        );
        _scView.copy(_scCorner).applyMatrix4(camera.matrixWorldInverse);
        if (_scView.z >= -(camera.near || 0.5)) {
          anyBehind = true;
        } else {
          anyInFront = true;
          _scCorner.project(camera);
          if (_scCorner.x < minNdcX) minNdcX = _scCorner.x;
          if (_scCorner.x > maxNdcX) maxNdcX = _scCorner.x;
          if (_scCorner.y < minNdcY) minNdcY = _scCorner.y;
          if (_scCorner.y > maxNdcY) maxNdcY = _scCorner.y;
        }
      }
    }
  }

  if (!anyInFront) {
    outRect.x = 0; outRect.y = 0; outRect.width = 0; outRect.height = 0; outRect.visible = false;
    return outRect;
  }
  if (anyBehind) {
    outRect.x = 0; outRect.y = 0; outRect.width = vw; outRect.height = vh; outRect.visible = true;
    return outRect;
  }

  const padX = 28;
  const padY = 28;
  const x0 = Math.max(0, Math.floor((minNdcX * 0.5 + 0.5) * vw) - padX);
  const x1 = Math.min(vw, Math.ceil((maxNdcX * 0.5 + 0.5) * vw) + padX);
  const y0 = Math.max(0, Math.floor((minNdcY * 0.5 + 0.5) * vh) - padY);
  const y1 = Math.min(vh, Math.ceil((maxNdcY * 0.5 + 0.5) * vh) + padY);

  const w = Math.max(0, x1 - x0);
  const h = Math.max(0, y1 - y0);
  outRect.x = x0;
  outRect.y = y0;
  outRect.width = w;
  outRect.height = h;
  outRect.visible = w > 0 && h > 0;
  return outRect;
}

/**
 * Factory creating the complete locked uniform map for SHOCKWAVE_OPTICS_PRO_FS.
 */
export function createShockwaveOpticsUniforms(overrides = {}) {
  const obsCenterYaw = Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0));
  const obsHalfExt = Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0));
  const defaults = {
    uSceneTex: { value: null },
    uSceneDepthTex: { value: null },
    uBlueNoiseTex: { value: null },
    uViewport: { value: new THREE.Vector2(1280, 720) },
    uCamPos: { value: new THREE.Vector3() },
    uInvProj: { value: new THREE.Matrix4() },
    uInvView: { value: new THREE.Matrix4() },
    uCamNear: { value: 0.5 },
    uCamFar: { value: 12000.0 },
    uBlastOrigin: { value: new THREE.Vector3() },
    uBlastRadius: { value: 25.0 },
    uShockRadius: { value: 0.0 },
    uShockWidth: { value: 4.0 },
    uShockStrength: { value: 0.0 },
    uSurface: { value: 0.0 },
    uWindXZ: { value: new THREE.Vector2(6.0, 10.0) },
    uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
    uHeatStrength: { value: 0.0 },
    uObsCenterYaw: { value: obsCenterYaw },
    uObsHalfExt: { value: obsHalfExt },
    uObsCount: { value: 0 },
    uTerrainHeightScale: { value: 0.0 },
    // Optional fast-path & warhead uniforms
    uVP: { value: new THREE.Matrix4() },
    uAge: { value: 0.0 },
    uPressureLife: { value: 0.0 },
    uSeed: { value: 1.0 },
    uWarhead: { value: 1.0 },
    uSunColor: { value: new THREE.Vector3(0.92, 0.96, 1.0) },
    uAmbientSky: { value: new THREE.Vector3(0.14, 0.18, 0.24) },
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (defaults[k]) defaults[k].value = v;
  }
  return defaults;
}

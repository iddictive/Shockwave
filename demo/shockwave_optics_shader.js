// WebGL2 / GLSL 300 es cinema-grade optical shockwave shader:
// - 8-tap dual-ring screen-space depth probing + analytical 3D obstacle diffraction (uObstacles[8])
//   with leeward shadow pockets, curved lag, lateral & roof-crest Mach-diffraction lips, and bow reflection
// - True Friedlander N-wave double-gradient refraction (outward compression + inward rarefaction trough)
// - Per-channel RGB Cauchy chromatic dispersion (R:+26%, G:0%, B:-26%) with foreground depth guards
// - Second-derivative shadowgraph bright/dark crest doublet + forward-scattered Schlieren lip glint
// - Buoyant convective heat shimmer behind the fireball (uBlastHeat)
// - Environment-specific ground coupling: Sea whitewater spray, Land ochre/umber/ash Mach-stem dust,
//   Air 3D spherical Prandtl-Glauert condensation strata
//
// Paired with VOLUME_PROXY_VS (no varyings; Three.js prepends `#version 300 es` for glslVersion: THREE.GLSL3).
// Outputs linear HDR without tonemapping or gamma encoding.

export const SHOCKWAVE_OPTICS_PRO_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

out vec4 fragColor;

// Existing uniforms (full drop-in compatibility with SHOCKWAVE_OPTICS_FS)
uniform mat4 uVP;
uniform mat4 uInvVP;
uniform vec3 uEye;
uniform vec2 uViewport;
uniform sampler2D uDepthTex;
uniform sampler2D uSceneTex;
uniform sampler3D uNoiseTex;

uniform vec3 uCenter;
uniform float uRadius;
uniform float uAge;
uniform float uSeed;
uniform float uPressureFront;
uniform float uBandWidth;
uniform float uPressureLife;
uniform float uRefractWeight;
uniform float uSurface;   // 0=Sea, 1=Land, 2=Air
uniform vec3 uSunDir;

// Optional obstacle-aware & warhead-aware uniforms (safe defaults when absent/zero)
uniform float uWarhead;       // 1=HE, 2=Cluster, 4=Incendiary, 6=Thermobaric, 7=FocusedJet, 100=Nuclear
uniform float uBlastHeat;     // 0..1 active convective heat-shimmer intensity behind the front
uniform vec4 uObstacles[8];   // xyz = world position, w = effective diffraction radius (m)
uniform int uObstacleCount;   // active entries in uObstacles [0..8]

#define saturate(x) clamp(x, 0.0, 1.0)

float sq(float x) {
  return x * x;
}

float ignNoise(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
}

float fbm2Smooth(vec3 p, sampler3D noiseTex) {
  float a = texture(noiseTex, p * 0.38).r;
  float b = texture(noiseTex, p * 0.88 + vec3(0.31, 0.67, 0.19)).r;
  return a * 0.65 + b * 0.35;
}

float fbm3Smooth(vec3 p, sampler3D noiseTex) {
  float a = texture(noiseTex, p * 0.38).r;
  float b = texture(noiseTex, p * 0.88 + vec3(0.31, 0.67, 0.19)).r;
  float c = texture(noiseTex, p * 1.82 + vec3(0.73, 0.11, 0.53)).b;
  return a * 0.54 + b * 0.30 + c * 0.16;
}

vec3 safeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  if (lenSq < 1e-10) return fallback;
  return v * inversesqrt(lenSq);
}

vec3 unprojectWorld(vec2 uv, float depthVal, mat4 invVP) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 wp = invVP * ndc;
  float signW = wp.w >= 0.0 ? 1.0 : -1.0;
  float denom = max(abs(wp.w), 1e-6) * signW;
  return wp.xyz / denom;
}

void buildRayAndStop(
  vec2 fragXY, vec2 viewport, vec3 eye, mat4 invVP, sampler2D depthTex,
  out vec3 ray, out float stopDist, out vec2 uv
) {
  vec2 safeVP = max(viewport, vec2(1.0));
  uv = fragXY / safeVP;
  float sceneD = texture(depthTex, uv).r;
  vec3 farPt = unprojectWorld(uv, 1.0, invVP);
  ray = safeNormalize(farPt - eye, vec3(0.0, 0.0, -1.0));
  if (sceneD < 0.99999) {
    vec3 hitPt = unprojectWorld(uv, sceneD, invVP);
    stopDist = max(0.0, dot(hitPt - eye, ray));
  } else {
    stopDist = 1.0e7;
  }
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
// 8-tap dual-ring screen-space depth probing (upgraded from Metal's 4-tap probe)
// Detects solid silhouettes (bunker, blast walls, radar lattice, cliff crags,
// DDG-51 superstructure) near the shock front without missing narrow masts.
// ----------------------------------------------------------------------------
float probeSingleStop(vec2 baseUv, vec2 deltaUv, vec3 eye, vec3 ray, mat4 invVP, float radius, sampler2D depthTex) {
  vec2 pUv = clamp(baseUv + deltaUv, vec2(0.001), vec2(0.999));
  float d = texture(depthTex, pUv).r;
  if (d >= 0.99999) return 1.0e7;
  vec3 hitPt = unprojectWorld(pUv, d, invVP);
  return max(0.0, dot(hitPt - eye, ray)) / radius;
}

void evalProbeRing8(
  vec2 baseUv, vec2 viewport, vec3 eye, vec3 ray, mat4 invVP, float radius, sampler2D depthTex,
  out float outerStops[8], out float innerStops[8]
) {
  vec2 safeVP = max(viewport, vec2(1.0));
  float outerPx = max(7.0, min(safeVP.x, safeVP.y) * 0.018);
  float innerPx = max(3.0, outerPx * 0.42);
  vec2 outerStep = outerPx / safeVP;
  vec2 innerStep = innerPx / safeVP;

  // 4 cardinal + 4 diagonal directions (0.70710678 = 1/sqrt(2))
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
    outerStops[i] = probeSingleStop(baseUv, dirs[i] * outerStep, eye, ray, invVP, radius, depthTex);
    innerStops[i] = probeSingleStop(baseUv, dirs[i] * innerStep, eye, ray, invVP, radius, depthTex);
  }
}

void summarizeProbeOcclusion(
  float distNorm, float width, float outerStops[8], float innerStops[8],
  out float edgeWrap, out float silhouetteLip, out vec2 wrapScreenDir
) {
  float outerThresh = distNorm - 0.045 * width;
  float innerThresh = distNorm - 0.032 * width;
  float oBlocked = 0.0;
  float iBlocked = 0.0;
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
    float bO = outerStops[i] < outerThresh ? 1.0 : 0.0;
    float bI = innerStops[i] < innerThresh ? 1.0 : 0.0;
    oBlocked += bO;
    iBlocked += bI;
    // Push refraction curl away from blocked taps toward open air around obstacle edge
    float openW = (1.0 - bI) * 0.65 + (1.0 - bO) * 0.35;
    openDir += dirs[i] * openW;
  }

  float oFrac = oBlocked * 0.125;
  float iFrac = iBlocked * 0.125;
  edgeWrap = oFrac * 0.55 + iFrac * 0.45;
  // Peaks sharply where roughly half of the 8-tap ring grazes a solid obstacle edge
  float oLip = 4.0 * oFrac * (1.0 - oFrac);
  float iLip = 4.0 * iFrac * (1.0 - iFrac);
  silhouetteLip = saturate(max(iLip * 1.05, oLip * 0.85));
  float dirLen = length(openDir);
  wrapScreenDir = dirLen > 1e-4 ? (openDir / dirLen) : vec2(0.0);
}

// ----------------------------------------------------------------------------
// Analytical 3D obstacle diffraction, acoustic shadow cone, wave lag,
// bow reflection, and lateral + roof-crest Mach-diffraction vortex lips.
// Works even when an obstacle is partially behind another object in depth!
// ----------------------------------------------------------------------------
struct ObstacleDiff {
  float shadow;      // [0..1] leeward acoustic shadow pocket attenuation
  float lag;         // negative front offset (<= 0) curving shock behind obstacle
  float lip;         // [0..1] lateral + roof-crest Mach diffraction vortex lip
  float bowReflect;  // [0..1] windward compression pileup facing the blast
  float healConverge;// [0..1] leeward re-convergence pinch behind shadow cone
  float dustLift;    // extra spray/dust surge curling up and over obstacle edges
  vec3 bendCurl;     // world-normalized tangent pull bending wave around flanks/roof
};

ObstacleDiff evalObstacleDiffraction(vec3 p, float front, float width, float age, bool isSurface, vec4 variant) {
  ObstacleDiff res;
  res.shadow = 0.0;
  res.lag = 0.0;
  res.lip = 0.0;
  res.bowReflect = 0.0;
  res.healConverge = 0.0;
  res.dustLift = 0.0;
  res.bendCurl = vec3(0.0);

  if (uObstacleCount <= 0) return res;
  float radius = max(uRadius, 1.0);
  float safeW = max(width, 0.035);

  for (int k = 0; k < 8; ++k) {
    if (k >= uObstacleCount) break;
    vec4 obs = uObstacles[k];
    if (obs.w <= 0.001) continue;

    vec3 oPos = (obs.xyz - uCenter) / radius;
    float oR = obs.w / radius;

    if (isSurface) {
      vec2 obsXZ = oPos.xz;
      float obsDist = length(obsXZ);
      if (obsDist < 1e-4) continue;

      // Smooth activation once shock front approaches and sweeps past obstacle
      float frontReach = smoothstep(obsDist - oR * 1.35 - safeW * 0.45, obsDist + oR * 0.45, front);
      float pastFade = 1.0 - smoothstep(obsDist + oR * 7.5 + safeW * 4.5, obsDist + oR * 14.0 + safeW * 8.0, front);
      float activeW = frontReach * pastFade;
      if (activeW <= 0.001) continue;

      vec2 dirXZ = obsXZ / obsDist;
      vec2 relXZ = p.xz - obsXZ;
      float along = dot(relXZ, dirXZ);               // + leeward, - windward
      vec2 perpXZ = relXZ - dirXZ * along;
      float latDist = length(perpXZ);
      vec2 latDir = latDist > 1e-4 ? (perpXZ / latDist) : vec2(-dirXZ.y, dirXZ.x);

      // Dome-shaped effective height profile over the obstacle top
      float rClamped = min(latDist, oR * 0.99);
      float domeCap = sqrt(max(0.0, oR * oR - rClamped * rClamped));
      float oTopY = oPos.y + mix(oR * 0.85, domeCap, 0.68);
      float roofMargin = max(oR * 0.42 + safeW * 0.35, 0.04);
      float heightMask = 1.0 - smoothstep(oTopY - roofMargin * 0.25, oTopY + roofMargin * 1.05, p.y);
      float roofBand = exp(-sq((p.y - oTopY) / max(safeW * 0.34 + oR * 0.16, 0.03)))
                     * (1.0 - smoothstep(oR * 0.65, oR * 1.48, latDist));

      // Windward bow reflection / pile-up right on blast-facing side
      float bowQ = (along + oR * 0.82) / max(safeW * 0.42 + oR * 0.22, 0.03);
      float bowLat = 1.0 - smoothstep(oR * 0.72, oR * 1.42, latDist);
      float bow = exp(-bowQ * bowQ) * bowLat * (1.0 - smoothstep(oTopY - 0.02, oTopY + safeW * 0.55, p.y))
                * smoothstep(obsDist - oR * 1.35, obsDist - oR * 0.35, front)
                * (1.0 - smoothstep(obsDist + oR * 1.65, obsDist + oR * 4.5, front));
      res.bowReflect = max(res.bowReflect, bow * activeW);

      // Leeward acoustic shadow cone (narrows as flanking waves bend back in behind obstacle)
      if (along > -oR * 0.20) {
        float behind = max(0.0, along);
        float behindNorm = behind / max(oR, 0.04);
        float wakeLen = max(oR * 4.6 + safeW * 2.0, 0.18);
        float wakeEnv = smoothstep(-oR * 0.20, oR * 0.32, along) * exp(-behind / wakeLen);

        // Shadow narrows inward smoothly as wave heals over ~5 obstacle radii
        float shadowHalfW = max(oR * 0.14, oR * (1.04 - 0.17 * behindNorm));
        float shadowLat = 1.0 - smoothstep(shadowHalfW * 0.42, shadowHalfW * 1.15, latDist);
        float sh = wakeEnv * shadowLat * heightMask * activeW;

        // Curve front smoothly backward inside shadow pocket (clamped for stability)
        float lagAmp = safeW * (0.48 + 0.48 * clamp(oR / safeW, 0.25, 1.65));
        float obsLag = -lagAmp * wakeEnv * (1.0 - smoothstep(shadowHalfW * 0.30, shadowHalfW * 1.45, latDist)) * heightMask * activeW;
        res.shadow = max(res.shadow, sh * 0.88);
        res.lag += obsLag;

        // Lateral Mach-diffraction shear lips flaring along BOTH flanks with slight swirl curl
        float shearRadius = oR * (0.94 + 0.12 * min(behindNorm, 3.5));
        float lipSigma = max(safeW * 0.30 + oR * 0.17, 0.035);
        float latSwirl = sin(behindNorm * 4.2 - age * 5.2 + variant.x * 6.28318 + float(k) * 1.7) * 0.08 * oR;
        float flankLip = exp(-sq((latDist + latSwirl - shearRadius) / lipSigma)) * heightMask;
        float crestLip = roofBand * smoothstep(-oR * 0.35, oR * 0.25, along) * exp(-behind / (wakeLen * 0.90));
        float lipVal = max(flankLip, crestLip * 1.08) * wakeEnv * activeW;
        // Also gate near active shock passage so lips flare cleanly around the passing front
        float frontProx = exp(-sq((length(p.xz) - front) / max(safeW * 1.35 + oR * 0.95, 0.08)));
        res.lip = max(res.lip, lipVal * (0.42 + 0.58 * frontProx));

        // Leeward healing/re-convergence ridge where left and right bent arcs collide
        float healDist = oR * 2.45;
        float healAxial = exp(-sq((along - healDist) / max(oR * 1.35 + safeW * 0.65, 0.08)));
        float healCenter = 1.0 - smoothstep(0.0, max(oR * 0.62, 0.05), latDist);
        res.healConverge = max(res.healConverge, healAxial * healCenter * heightMask * frontProx * activeW);

        // Inward tangent bend curl pulling refraction/dust inward behind flanks & down over roof
        vec3 sideCurl = vec3(-latDir.x, 0.0, -latDir.y) * flankLip;
        vec3 overCurl = vec3(dirXZ.x * 0.45, -0.88, dirXZ.y * 0.45) * crestLip;
        res.bendCurl += (sideCurl * 0.72 + overCurl * 0.85) * wakeEnv * activeW;

        // Extra spray/dust billowing upward over obstacle roof & flanks
        res.dustLift = max(res.dustLift, max(flankLip * 0.85, max(crestLip * 1.15, bow * 0.95)) * activeW);
      } else {
        // Still apply roof-crest & bow dust lift on windward side
        res.dustLift = max(res.dustLift, max(bow * 0.95, roofBand * 0.70) * activeW);
      }
    } else {
      // Full 3D spherical diffraction for Air surface mode
      float obsDist = length(oPos);
      if (obsDist < 1e-4) continue;
      float frontReach = smoothstep(obsDist - oR * 1.30 - safeW * 0.45, obsDist + oR * 0.45, front);
      float pastFade = 1.0 - smoothstep(obsDist + oR * 7.0 + safeW * 4.0, obsDist + oR * 13.0 + safeW * 7.5, front);
      float activeW = frontReach * pastFade;
      if (activeW <= 0.001) continue;

      vec3 dir3 = oPos / obsDist;
      vec3 rel3 = p - oPos;
      float along = dot(rel3, dir3);
      vec3 perp3 = rel3 - dir3 * along;
      float latDist = length(perp3);
      vec3 latDir = latDist > 1e-4 ? (perp3 / latDist) : vec3(0.0, 1.0, 0.0);

      float bowQ = (along + oR * 0.82) / max(safeW * 0.42 + oR * 0.22, 0.03);
      float bow = exp(-bowQ * bowQ) * (1.0 - smoothstep(oR * 0.70, oR * 1.38, latDist))
                * smoothstep(obsDist - oR * 1.3, obsDist - oR * 0.3, front)
                * (1.0 - smoothstep(obsDist + oR * 1.6, obsDist + oR * 4.2, front));
      res.bowReflect = max(res.bowReflect, bow * activeW);

      if (along > -oR * 0.20) {
        float behind = max(0.0, along);
        float behindNorm = behind / max(oR, 0.04);
        float wakeLen = max(oR * 4.2 + safeW * 1.8, 0.16);
        float wakeEnv = smoothstep(-oR * 0.20, oR * 0.30, along) * exp(-behind / wakeLen);
        float shadowHalfW = max(oR * 0.15, oR * (1.02 - 0.18 * behindNorm));
        float shadowLat = 1.0 - smoothstep(shadowHalfW * 0.42, shadowHalfW * 1.15, latDist);
        float sh = wakeEnv * shadowLat * activeW;
        res.shadow = max(res.shadow, sh * 0.85);
        res.lag += -safeW * (0.45 + 0.42 * clamp(oR / safeW, 0.25, 1.5)) * wakeEnv * (1.0 - smoothstep(shadowHalfW * 0.30, shadowHalfW * 1.4, latDist)) * activeW;

        float shearR = oR * (0.94 + 0.11 * min(behindNorm, 3.2));
        float lipSigma = max(safeW * 0.28 + oR * 0.16, 0.032);
        float lipRing = exp(-sq((latDist - shearR) / lipSigma)) * wakeEnv * activeW;
        res.lip = max(res.lip, lipRing);
        res.bendCurl += -latDir * lipRing * 0.78;
      }
    }
  }

  res.shadow = clamp(res.shadow, 0.0, 0.90);
  res.lag = clamp(res.lag, -safeW * 1.45, 0.0);
  res.lip = clamp(res.lip, 0.0, 1.0);
  res.bowReflect = clamp(res.bowReflect, 0.0, 1.0);
  res.healConverge = clamp(res.healConverge, 0.0, 1.0);
  res.dustLift = clamp(res.dustLift, 0.0, 1.0);
  float curlLen = length(res.bendCurl);
  if (curlLen > 1.25) res.bendCurl *= 1.25 / curlLen;
  return res;
}

// ----------------------------------------------------------------------------
// Friedlander N-wave double-gradient profile (positive compression crest +
// inward negative rarefaction trough + smooth relaxation with zero inner seam)
// ----------------------------------------------------------------------------
void evalFriedlanderNWave(
  float uParam, float relSigma, float negBoost,
  out float signedWave, out float envAmp, out float crestBright, out float crestDark
) {
  // dIn > 0 inside the dome (behind leading shock), dIn < 0 ahead of shock
  float dIn = (1.0 - uParam) / max(relSigma, 0.036);

  if (dIn < 0.0) {
    // Sharp outer bow rise ahead of the supersonic discontinuity
    float qOut = dIn / 0.34;
    float rise = exp(-qOut * qOut);
    signedWave = rise;
    envAmp = rise;
    crestBright = exp(-sq((dIn + 0.08) / 0.24));
    crestDark = 0.0;
  } else {
    float tau = dIn / 0.88;
    // Exact Friedlander form: (1 - tau) * exp(-b * tau)
    float rawFried = (1.0 - tau) * exp(-0.72 * tau);
    // Boost rarefaction suction trough (stronger for thermobaric & nuclear waves)
    float negGain = mix(1.0, negBoost, smoothstep(0.0, 0.18, -rawFried));
    float fried = rawFried * negGain;
    // Smooth crest continuity at tau=0 without harsh derivative kink
    float joined = mix(fried, 1.0, exp(-tau * 7.8));
    // Smooth decay deep inside blast interior — zero inner-pipe seam!
    float innerFade = (1.0 - smoothstep(1.15, 4.6, tau)) * smoothstep(0.06, 0.44, uParam);
    signedWave = joined * innerFade;
    envAmp = abs(signedWave);
    // Second-derivative shadowgraph bright/dark doublet along the compression crest
    crestBright = exp(-sq(dIn / 0.28));
    crestDark = exp(-sq((dIn - 0.56) / 0.42)) * smoothstep(0.0, 0.28, dIn) * smoothstep(0.08, 0.40, uParam);
  }
}

void main() {
  if (uAge < 0.001 || uAge >= uPressureLife) discard;

  vec3 ray;
  float stopWorld;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  vec3 origin = (uEye - uCenter) / radius;
  float stopNorm = stopWorld / radius;
  float front = max(0.0, uPressureFront / radius);
  float width = max(uBandWidth, 0.045);

  bool isSurface = uSurface < 1.5;
  bool onWater = uSurface < 0.5;
  bool onLand = (uSurface > 0.5 && uSurface < 1.5);
  bool isAir = uSurface > 1.5;

  // Warhead classification (safe defaults when uWarhead is omitted / 0.0)
  bool isNuclear     = uWarhead > 90.0;
  bool isThermobaric = abs(uWarhead - 6.0) < 0.5;
  bool isIncendiary  = abs(uWarhead - 4.0) < 0.5;
  bool isFocusedJet  = abs(uWarhead - 7.0) < 0.5;
  bool isCluster     = abs(uWarhead - 2.0) < 0.5;

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);
  // Full-range [0, 1) IGN ray-start dithering eliminates volumetric wood-grain banding
  float jitter = ignNoise(gl_FragCoord.xy);
  vec3 lightDir = safeNormalize(uSunDir, normalize(vec3(0.68, 0.42, -0.62)));

  float pressureDisperse = 1.0 - smoothstep(uPressureLife * 0.28, uPressureLife * 0.96, uAge);
  float fade = smoothstep(0.0, 0.085, uAge) * pressureDisperse * pressureDisperse;
  if (fade <= 0.001) discard;

  float bDot = dot(origin, ray);
  float tClosest = max(0.0, -bDot);
  vec3 pClosest = origin + ray * tClosest;
  float rMin = length(pClosest);
  float outerOptR = front + width * 1.65;
  float outerHazeR = front + width * (onLand ? 1.15 : 0.72);
  bool nearShock = (rMin < max(outerOptR, outerHazeR)) && (front > 0.03);
  float activeHeatInput = clamp(uBlastHeat, 0.0, 1.0);
  bool wantHeat = (activeHeatInput > 0.01) && (rMin < max(front * 1.02, 0.35));

  if (!nearShock && !wantHeat) discard;

  // Compute 8-tap dual-ring depth probe ONCE per active shock pixel
  float outerStops[8];
  float innerStops[8];
  bool haveProbe = false;
  if (nearShock && (uRefractWeight > 0.001 || outerHazeR > 0.03)) {
    evalProbeRing8(uv, uViewport, uEye, ray, uInvVP, radius, uDepthTex, outerStops, innerStops);
    haveProbe = true;
  }

  // --------------------------------------------------------------------------
  // 1) Optical Friedlander N-wave refraction + shadowgraph doublet +
  //    8-tap & 3D obstacle diffraction curling around solid silhouettes
  // --------------------------------------------------------------------------
  float effRefract = 0.0;
  vec2 shockUvOffset = vec2(0.0);
  float waveDepth = 1.0;
  float causticBias = 0.0;
  vec3 schlierenSheen = vec3(0.0);
  float dispStrength = 0.26; // RGB Cauchy dispersion (+/- 26%)

  if (uRefractWeight > 0.001 && rMin < outerOptR && front > 0.04) {
    float insideSq = max(0.0, front * front - rMin * rMin);
    float tFront = max(0.0, -bDot - sqrt(insideSq));

    if (tFront < stopNorm) {
      vec3 pSurf = origin + ray * tFront;
      float surfLen = length(pSurf);
      vec3 domeDir = surfLen > 1e-4 ? (pSurf / surfLen) : vec3(0.0, 1.0, 0.0);

      // Evaluate analytical 3D obstacle diffraction & screen-space 8-tap silhouette wrap
      ObstacleDiff obsD = evalObstacleDiffraction(pSurf, front, width, uAge, isSurface, variant);
      float screenWrap = 0.0;
      float screenLip = 0.0;
      vec2 wrapScreenDir = vec2(0.0);
      if (haveProbe) {
        summarizeProbeOcclusion(tFront, width, outerStops, innerStops, screenWrap, screenLip, wrapScreenDir);
      }

      // Organic atmospheric micro-ripple across supersonic pressure surface
      float turbCoarse = fbm2Smooth(domeDir * (3.8 + variant.w * 2.0) + variant.xyz * 4.2, uNoiseTex);
      float turbFine   = fbm2Smooth(domeDir * 9.8 - variant.xyz * 2.8 + vec3(0.0, uAge * 0.25, 0.0), uNoiseTex);
      float microWarp  = (turbCoarse - 0.5) * (isCluster ? 0.16 : 0.12) + (turbFine - 0.5) * (isCluster ? 0.065 : 0.045);

      // Combine analytical 3D lag + screen-space diffraction lag behind solid silhouettes
      float screenLag = -0.26 * width * screenWrap;
      float rPerturbed = max(0.05, front + width * microWarp + obsD.lag + screenLag);

      float uParam = rMin / rPerturbed;
      float baseSigma = clamp(width / max(rPerturbed, 0.12), 0.052, 0.28);
      float relSigma = isFocusedJet ? max(0.038, baseSigma * 0.72) : (isNuclear ? baseSigma * 1.12 : baseSigma);
      float negBoost = isThermobaric ? 2.25 : (isNuclear ? 1.98 : (isFocusedJet ? 1.65 : 1.80));

      float nWaveSigned = 0.0;
      float nWaveEnv = 0.0;
      float crestBright = 0.0;
      float crestDark = 0.0;
      evalFriedlanderNWave(uParam, relSigma, negBoost, nWaveSigned, nWaveEnv, crestBright, crestDark);

      // Amplify compression near windward bow reflection & lateral/roof Mach-diffraction lips
      float lipTotal = saturate(max(obsD.lip, screenLip * 0.92));
      float shadowTotal = saturate(max(obsD.shadow, screenWrap * 0.72));
      float obsAmp = (1.0 - 0.54 * shadowTotal) + 0.58 * lipTotal + 0.42 * obsD.bowReflect + 0.30 * obsD.healConverge;

      float yMask = isSurface ? smoothstep(-0.10, 0.20, pSurf.y / max(width, 0.04)) : 1.0;
      float depthClear = smoothstep(0.0, max(width * 0.32, 0.035), stopNorm - tFront);
      // Head-on center rays bend minimally; grazing limb rays refract crisply
      float limbFactor = smoothstep(0.06, 0.68, uParam);
      float organicMod = 0.80 + 0.38 * turbCoarse + 0.16 * (turbFine - 0.5);

      float peakWeight = (isNuclear ? 1.08 : isThermobaric ? 1.12 : isFocusedJet ? 1.05 : 0.96);
      float rawEnv = max(nWaveEnv, max(lipTotal * 0.38, obsD.bowReflect * 0.34) * smoothstep(0.20, 0.85, uParam));
      effRefract = saturate(rawEnv * obsAmp * yMask * depthClear * limbFactor * organicMod * peakWeight * smoothstep(0.0, 0.07, uAge) * uRefractWeight);

      if (effRefract > 0.001) {
        vec3 worldPos = uEye + ray * (tFront * radius);
        vec4 clipCenter = uVP * vec4(worldPos, 1.0);

        // Bend direction combines radial dome normal + subtle organic curl + 3D obstacle wrap curl
        vec3 organicPerturb = vec3(turbCoarse - 0.5, (turbFine - 0.5) * 0.55, turbFine - 0.5) * 0.13;
        vec3 bendDir = safeNormalize(domeDir + organicPerturb + obsD.bendCurl * 0.58, domeDir);
        float dispScale = isThermobaric ? 2.85 : (isNuclear ? 2.75 : 2.55);
        float dispWorld = width * radius * dispScale;
        vec4 clipDisp = uVP * vec4(worldPos + bendDir * dispWorld, 1.0);

        if (clipCenter.w > 1e-4 && clipDisp.w > 1e-4) {
          vec2 ndcC = clipCenter.xy / clipCenter.w;
          vec2 ndcD = clipDisp.xy / clipDisp.w;
          vec2 baseDir = (ndcD - ndcC) * 0.5;

          // Blend subtle screen-space tangential curl around 8-tap silhouettes
          if (screenLip > 0.02) {
            float bLen = length(baseDir);
            baseDir += wrapScreenDir * (bLen * 0.42 * screenLip);
          }

          // Signed N-wave deflection: outward at crest (+), inward in rarefaction trough (-)
          float signFactor = nWaveSigned;
          if (abs(signFactor) < 0.08 && (lipTotal > 0.1 || obsD.bowReflect > 0.1)) {
            signFactor += 0.25 * (lipTotal + obsD.bowReflect);
          }
          shockUvOffset = baseDir * signFactor * saturate(obsAmp * yMask * depthClear * limbFactor * uRefractWeight);

          // Cinema-grade physical deflection cap (~19-21 px peak at 1280 px wide)
          float maxOff = isThermobaric || isNuclear ? 0.0165 : 0.0145;
          float offLen = length(shockUvOffset);
          if (offLen > maxOff) {
            shockUvOffset *= maxOff / offLen;
          }

          waveDepth = clipCenter.z / clipCenter.w * 0.5 + 0.5;

          // Shadowgraph bright/dark crest doublet (multiplies refracted background)
          float lipBoost = 1.0 + 0.72 * lipTotal + 0.48 * obsD.bowReflect + 0.35 * obsD.healConverge;
          float brightLine = crestBright * 0.19 * lipBoost;
          float darkLine = crestDark * 0.115 * (0.75 + 0.35 * (1.0 - shadowTotal));
          causticBias = (brightLine - darkLine) * effRefract;

          // Whisper-thin forward-scattered sun Schlieren sheen so the supersonic dome rim
          // & curling obstacle Mach lips read sharply against dark storm clouds/basalt
          // without ANY milky soap-bubble glow!
          float fwdScatter = pow(max(0.0, dot(-ray, lightDir)), 3.2);
          float rimFres = pow(max(0.0, 1.0 - abs(dot(domeDir, ray))), 2.6);
          float sheenAmt = (crestBright * (0.018 + 0.048 * fwdScatter) + lipTotal * 0.042 * (0.45 + 0.55 * rimFres) + obsD.bowReflect * 0.028)
                         * effRefract * rimFres * (1.0 - 0.55 * shadowTotal);
          vec3 sheenCol = onLand
            ? vec3(1.00, 0.90, 0.76)
            : (onWater ? vec3(0.84, 0.93, 1.00) : vec3(0.92, 0.96, 1.00));
          schlierenSheen = sheenCol * sheenAmt * (isFocusedJet ? 1.25 : 1.0);
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2) Convective Heat Shimmer behind the shock front (when uBlastHeat > 0.01)
  //    Rising turbulent thermal mirage behind fireball/stem for Nuclear,
  //    Thermobaric, and Incendiary blasts — guarded by foreground depth!
  // --------------------------------------------------------------------------
  float effHeat = 0.0;
  vec2 heatUvOffset = vec2(0.0);
  float heatDepth = 1.0;

  if (wantHeat) {
    float warheadHeatGain = isNuclear ? 1.35 : (isThermobaric ? 1.25 : (isIncendiary ? 1.20 : 0.70));
    float heatFade = 1.0 - smoothstep(uPressureLife * 0.48, uPressureLife * 0.98, uAge);
    float heatOriginD = length(origin);
    // Approximate ray intersection with convective plume vertical axis plane facing camera
    float tAxis = clamp(-dot(origin.xz, ray.xz) / max(dot(ray.xz, ray.xz), 1e-4), 0.0, min(stopNorm, heatOriginD + front + 1.5));
    vec3 pHeat = origin + ray * tAxis;

    // Slight wind drift matching NUCLEAR_VOLUME_FS storm shear
    vec2 windDir = vec2(0.86016, 0.51002);
    float driftAmt = 0.042 * max(pHeat.y, 0.0) * pow(max(uAge, 0.001), 0.92);
    vec2 relXZ = pHeat.xz - windDir * driftAmt;
    float rXZ = length(relXZ);

    // Buoyant envelope: inside front, concentrated in column rising above blast ground zero
    float insideFront = 1.0 - smoothstep(front * 0.72, front * 0.98, length(vec3(relXZ.x, max(pHeat.y, 0.0) * 0.55, relXZ.y)));
    float plumeR = max(0.35, (isNuclear ? 0.95 : (isThermobaric ? 0.85 : 0.62)) + front * 0.34);
    float radialEnv = 1.0 - smoothstep(plumeR * 0.25, plumeR * 1.15, rXZ);
    float vertEnv = isSurface
      ? smoothstep(-0.08, 0.22, pHeat.y) * (1.0 - smoothstep(plumeR * 1.9, plumeR * 3.8, pHeat.y))
      : (1.0 - smoothstep(plumeR * 0.9, plumeR * 2.2, abs(pHeat.y)));
    float depthKeep = smoothstep(0.0, max(width * 0.35, 0.05), stopNorm - tAxis);

    effHeat = saturate(activeHeatInput * warheadHeatGain * heatFade * insideFront * radialEnv * vertEnv * depthKeep);
    if (effHeat > 0.002) {
      vec3 hc1 = vec3(pHeat.x * 2.4, pHeat.y * 1.35 - uAge * 1.35, pHeat.z * 2.4) + variant.xyz * 3.7;
      vec3 hc2 = vec3(pHeat.x * 5.2, pHeat.y * 2.90 - uAge * 2.55, pHeat.z * 5.2) - variant.xyz * 2.1;
      vec2 turbA = texture(uNoiseTex, hc1 * 0.36).rg - 0.5;
      vec2 turbB = texture(uNoiseTex, hc2 * 0.36).ba - 0.5;
      // Realistic mirage bends mostly horizontally across rising thermal sheets
      vec2 shimmerDir = vec2(turbA.x * 0.68 + turbB.x * 0.32, (turbA.y * 0.42 + turbB.y * 0.28) * 0.65);
      float heatScale = 0.0095 * effHeat;
      heatUvOffset = shimmerDir * heatScale;
      float hLen = length(heatUvOffset);
      if (hLen > 0.0046) heatUvOffset *= 0.0046 / hLen;

      vec3 worldHeatPos = uEye + ray * (tAxis * radius);
      vec4 clipHeat = uVP * vec4(worldHeatPos, 1.0);
      if (clipHeat.w > 1e-4) {
        heatDepth = clipHeat.z / clipHeat.w * 0.5 + 0.5;
      }
    }
  }

  // --------------------------------------------------------------------------
  // 3) Volumetric condensation strata & environment-specific Mach-stem skirt
  //    - Sea: crisp whitewater vapor spray curling up DDG-51 / basalt obstacles
  //    - Land: dense billowing ochre/umber/ash dust wall (zero blue tint!)
  //            wider for Thermobaric/Nuclear, tighter for HE/Cluster/FocusedJet
  //    - Air: zero ground ring; patchy Prandtl-Glauert flank dew-point strata
  // --------------------------------------------------------------------------
  float outerR = outerHazeR;
  float innerR = max(0.0, front - width * (onLand ? (isThermobaric || isNuclear ? 2.45 : 1.75) : 1.30));
  vec2 outerHit = intersectSphereShell(origin, ray, outerR);

  vec4 haze = vec4(0.0);
  if (outerHit.y > outerHit.x && front > 0.03) {
    float t0 = max(0.0, outerHit.x);
    float t1 = min(stopNorm, outerHit.y);
    if (isSurface) {
      float floorY = onLand ? (-0.14 * width) : (-0.06 * width);
      if (abs(ray.y) < 1e-6) {
        if (origin.y < floorY) t1 = t0;
      } else {
        float tFloor = (floorY - origin.y) / ray.y;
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
      if (innerR > 0.015) {
        vec2 innerHit = intersectSphereShell(origin, ray, innerR);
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
      const int SHELL_STEPS = 12;

      for (int seg = 0; seg < 2; ++seg) {
        if (seg >= segCount) break;
        float segLen = segEnd[seg] - segStart[seg];
        if (segLen <= 1e-4) continue;
        float stepLen = segLen / float(SHELL_STEPS);

        for (int i = 0; i < SHELL_STEPS; ++i) {
          float d = segStart[seg] + (float(i) + jitter) * stepLen;
          vec3 p = origin + ray * d;
          if (isSurface && p.y < (onLand ? -0.12 * width : -0.05 * width)) continue;

          // Obstacle diffraction at volumetric sample point
          ObstacleDiff obs = evalObstacleDiffraction(p, front, width, uAge, isSurface, variant);
          float sWrap = 0.0;
          float sLip = 0.0;
          vec2 sDir = vec2(0.0);
          if (haveProbe) {
            summarizeProbeOcclusion(d, width, outerStops, innerStops, sWrap, sLip, sDir);
          }
          float wrapTot = saturate(max(obs.shadow, sWrap * 0.78));
          float lipTot = saturate(max(obs.lip, sLip * 0.85));
          float obsLag = obs.lag - 0.22 * width * sWrap;
          float terrainClear = stopNorm < 1.0e6 ? max(0.0, stopNorm - d) : 1.0e6;
          float terrainHug = (terrainClear < width * 1.15)
            ? exp(-terrainClear / max(0.32 * width, 1e-4)) * (onLand ? 0.52 : 0.24)
            : 0.0;

          vec3 domeVec = vec3(p.x, isSurface ? max(0.0, p.y) : p.y, p.z);
          float domeDist = length(domeVec);
          vec3 domeDir = domeDist > 1e-4 ? (domeVec / domeDist) : vec3(0.0, 1.0, 0.0);

          float humidity = fbm2Smooth(domeDir * (3.6 + variant.w * 2.4) + variant.xyz * 4.2, uNoiseTex);
          float microWarp = (humidity - 0.5) * 0.06;
          float perturbedFront = max(0.02 * width, front + obsLag + width * microWarp);
          float rDome = (domeDist - perturbedFront) / width;
          float domeMask = isSurface ? smoothstep(-0.02, 0.20, p.y / width) : 1.0;

          float absCos = abs(dot(domeDir, ray));
          float fresnel = pow(max(0.0, 1.0 - absCos), 2.35);
          float depthFade = smoothstep(0.0, max(stepLen * 1.5, 0.035), stopNorm - d);
          float obstacleAtten = (1.0 - 0.48 * wrapTot) * (1.0 + 0.52 * lipTot + 0.35 * obs.bowReflect);

          // Patchy horizontal Prandtl-Glauert dew-point condensation strata across dome flanks
          float wakeBand = smoothstep(-1.18, -0.18, rDome) * (1.0 - smoothstep(-0.06, 0.12, rDome));
          float strataCoord = (p.y / max(front, 0.25)) * (9.2 + variant.x * 4.5) + variant.y * 6.0 - uAge * 0.16 + 3.4 * (humidity - 0.5);
          float altBands = pow(max(0.0, 0.5 + 0.5 * sin(strataCoord)), 1.85);
          vec3 flow = vec3(p.x * 1.15, p.y * 5.2, p.z * 1.15) / max(width * 2.2, 0.2) + variant.xyz * 3.5;
          float silky = fbm2Smooth(flow, uNoiseTex);
          float patchMask = smoothstep(0.40, 0.80, mix(humidity, silky, 0.54));
          // Keep bands patchy on dome flanks rather than painting an opaque cap on zenith/nadir
          float poleRelief = isAir
            ? (1.0 - 0.62 * pow(abs(domeDir.y), 2.2))
            : (1.0 - 0.58 * pow(clamp(domeDir.y, 0.0, 1.0), 2.2));
          float vaporScale = isAir ? 0.88 : (onWater ? 0.82 : 0.56);
          float vaporVeil = wakeBand * altBands * patchMask * poleRelief * (0.16 + 0.84 * fresnel) * vaporScale;
          float domeDensity = vaporVeil * domeMask * (1.0 + terrainHug) * obstacleAtten;

          // Subtle condensation lip boost directly where shock curls past obstacles
          float curlLipCond = exp(-sq(rDome / 0.28)) * lipTot * (0.18 + 0.82 * patchMask) * 0.55;
          domeDensity = max(domeDensity, curlLipCond * domeMask);

          // Environment-specific ground Mach-stem ring (strictly ZERO in Air!)
          float ringDensity = 0.0;
          vec3 ringNormal = domeDir;
          if (onWater && p.y < width * (0.62 + 0.42 * obs.dustLift)) {
            float radialXZ = length(p.xz);
            float collarBand = exp(-sq((radialXZ - perturbedFront) / (width * 0.36)));
            // Spray curls sharply upward around DDG-51 hull & cliff boulders
            float wakeSpray = radialXZ < perturbedFront
              ? exp(-sq((radialXZ - (perturbedFront - width * 0.38)) / (width * 0.54))) * (0.38 + 0.45 * obs.dustLift)
              : 0.0;
            float sprayEnv = max(collarBand, wakeSpray);
            vec3 sprayCoord = vec3(p.x * 2.8, p.y * 4.5 - uAge * 0.45, p.z * 2.8) / max(width, 0.1) + variant.xyz * 4.0;
            float collarTex = smoothstep(0.24, 0.78, fbm3Smooth(sprayCoord, uNoiseTex));
            float liftH = width * (0.46 + 0.44 * obs.dustLift + 0.22 * obs.bowReflect);
            float hEnv = (1.0 - smoothstep(0.015 * width, liftH, p.y)) * smoothstep(-0.01, 0.045, p.y);
            ringDensity = sprayEnv * hEnv * collarTex * (0.28 + 0.72 * patchMask) * (1.02 + 0.65 * lipTot + 0.45 * obs.bowReflect) * (1.0 - 0.35 * obs.shadow);
            vec2 axisXZ = radialXZ > 1e-4 ? (p.xz / radialXZ) : vec2(1.0, 0.0);
            ringNormal = safeNormalize(vec3(axisXZ.x * 0.84, 0.54, axisXZ.y * 0.84) + obs.bendCurl * 0.35, domeDir);
          } else if (onLand && p.y < width * (1.25 + 0.45 * obs.dustLift)) {
            float radialXZ = length(p.xz);
            // Warhead-specific Mach-stem dust skirt geometry
            bool wideDust = isThermobaric || isNuclear;
            bool tightDust = !wideDust && !isIncendiary; // HE, Cluster, FocusedJet, default
            float frontWidth = wideDust ? 0.44 : (tightDust ? 0.28 : 0.36);
            float wakeOffset = wideDust ? 0.92 : (tightDust ? 0.44 : 0.66);
            float wakeWidth  = wideDust ? 1.08 : (tightDust ? 0.54 : 0.80);
            float dustGain   = isThermobaric ? 3.90 : (isNuclear ? 3.65 : (isIncendiary ? 3.15 : (isCluster ? 3.05 : (isFocusedJet ? 2.55 : 2.85))));

            float frontQ = (radialXZ - perturbedFront) / (width * frontWidth);
            float wakeQ  = (radialXZ - (perturbedFront - width * wakeOffset)) / (width * wakeWidth);
            float dustBand = radialXZ < perturbedFront
              ? max(exp(-frontQ * frontQ * 1.45), exp(-wakeQ * wakeQ) * (wideDust ? 0.96 : 0.74))
              : exp(-frontQ * frontQ * 3.6);

            // Swirling billowing dust clumps advected slightly upward behind the Mach stem
            float swirlLag = (obs.dustLift * 0.35 + lipTot * 0.25);
            vec3 dustCoord = vec3(p.x * 2.15, p.y * 3.05 - uAge * 0.42 - swirlLag, p.z * 2.15) / max(width, 0.12) + variant.xyz * 4.0;
            float billowTex = fbm3Smooth(dustCoord, uNoiseTex);
            float dustClump = smoothstep(0.18, 0.78, billowTex);

            float baseLift = wideDust ? 1.24 : (tightDust ? 0.82 : 1.05);
            float liftH = width * (baseLift + 0.48 * obs.dustLift + 0.28 * obs.bowReflect);
            float heightEnv = (1.0 - smoothstep(0.18 * width, liftH, p.y)) * smoothstep(-0.02, 0.055, p.y);
            // Attenuate dust inside immediate leeward shadow; flare thickly over baffle wall/bunker lips
            float obsDustMod = (1.0 - 0.52 * obs.shadow) + 0.85 * obs.lip + 0.68 * obs.bowReflect + 0.42 * obs.healConverge;
            ringDensity = dustBand * heightEnv * dustClump * (0.44 + 0.56 * humidity) * obsDustMod * dustGain * (1.0 + terrainHug * 0.45);
            vec2 axisXZ = radialXZ > 1e-4 ? (p.xz / radialXZ) : vec2(1.0, 0.0);
            ringNormal = safeNormalize(vec3(axisXZ.x * 0.70, 0.71, axisXZ.y * 0.70) + obs.bendCurl * 0.40, domeDir);
          }

          float dens = max(domeDensity, ringDensity);
          if (dens > 0.001) {
            float optK = (onLand && ringDensity > domeDensity) ? 0.96 : (onWater && ringDensity > domeDensity ? 0.68 : 0.52);
            float alpha = (1.0 - exp(-dens * stepLen / width * optK)) * depthFade;
            if (alpha > 0.0005) {
              float ringWeight = ringDensity / (ringDensity + domeDensity + 1e-5);
              if (onLand) ringWeightMax = max(ringWeightMax, ringWeight);
              vec3 nrm = safeNormalize(mix(domeDir, ringNormal, ringWeight), domeDir);
              float sunLit = 0.30 + 0.70 * saturate(dot(nrm, lightDir) * 0.5 + 0.5);

              vec3 domeCol;
              vec3 ringCol;
              if (onLand) {
                // Zero blue maritime tint on Land: warm neutral ash dome + rich ochre/umber/ash dust wall
                vec3 ashShadow  = vec3(0.068, 0.060, 0.052);
                vec3 ashLit     = vec3(0.295, 0.270, 0.240);
                domeCol = mix(ashShadow, ashLit, sunLit);
                vec3 umberShadow = vec3(0.062, 0.044, 0.030);
                vec3 ochreLit    = vec3(0.415, 0.310, 0.208);
                vec3 ashMix      = vec3(0.245, 0.215, 0.185);
                float toneVar    = saturate(fbm2Smooth(p * 1.4 + variant.xyz * 2.0, uNoiseTex));
                ringCol = mix(umberShadow, mix(ochreLit, ashMix, toneVar * 0.45), sunLit);
                // Warm earthen bounce on sunlit dust apron underside
                float earthBounce = (1.0 - smoothstep(0.0, width * 0.65, p.y)) * (0.25 + 0.75 * sunLit);
                ringCol += vec3(0.075, 0.046, 0.025) * earthBounce;
                // Subtle warm firelight bounce onto low dust skirt for active incendiary/thermo/nuclear heat
                if ((isIncendiary || isThermobaric || isNuclear) && activeHeatInput > 0.05) {
                  float innerGlow = exp(-max(0.0, length(p.xz) - front * 0.25) / max(front * 0.75, 0.25));
                  ringCol += vec3(0.32, 0.11, 0.02) * activeHeatInput * innerGlow * (1.0 - smoothstep(0.0, width * 1.15, p.y)) * 0.45;
                }
              } else if (onWater) {
                vec3 mistShadow = vec3(0.042, 0.058, 0.080);
                vec3 mistLit    = vec3(0.195, 0.250, 0.315);
                domeCol = mix(mistShadow, mistLit, sunLit);
                vec3 sprayShadow = vec3(0.082, 0.108, 0.140);
                vec3 sprayLit    = vec3(0.460, 0.545, 0.635);
                ringCol = mix(sprayShadow, sprayLit, sunLit);
              } else {
                // High-altitude Air: crisp cool silver-white dew-point condensation strata
                vec3 airShadow = vec3(0.060, 0.068, 0.082);
                vec3 airLit    = vec3(0.360, 0.390, 0.435);
                domeCol = mix(airShadow, airLit, sunLit);
                ringCol = domeCol;
              }

              vec3 vaporCol = mix(domeCol, ringCol, ringWeight);
              hazeCol += trans * vaporCol * alpha;
              trans *= 1.0 - alpha;
            }
          }
        }
      }

      float rawHazeA = 1.0 - trans;
      float capLand = (isThermobaric || isNuclear) ? 0.72 : 0.62;
      float capA = onLand ? mix(0.22, capLand, ringWeightMax) : (onWater ? 0.30 : 0.24);
      float hazeLimit = rawHazeA > 0.001 ? inversesqrt(1.0 + (rawHazeA / capA) * (rawHazeA / capA)) : 0.0;
      float hazeFade = fade * (0.30 + 0.70 * exp(-uAge * (onLand ? 0.36 : 0.54)));
      haze = vec4(hazeCol, rawHazeA) * (hazeLimit * hazeFade);
    }
  }

  if (effRefract <= 0.001 && effHeat <= 0.002 && haze.a <= 0.001) discard;

  vec3 baseBg = texture(uSceneTex, uv).rgb;
  vec3 opticalBg = baseBg;

  // Apply convective heat shimmer FIRST (behind the supersonic shell) with foreground depth guard
  if (effHeat > 0.002 && dot(heatUvOffset, heatUvOffset) > 1e-10) {
    vec2 hUvG = clamp(uv + heatUvOffset, vec2(0.001), vec2(0.999));
    vec2 hUvR = clamp(uv + heatUvOffset * 1.12, vec2(0.001), vec2(0.999));
    vec2 hUvB = clamp(uv + heatUvOffset * 0.88, vec2(0.001), vec2(0.999));
    float hdG = texture(uDepthTex, hUvG).r;
    float hdR = texture(uDepthTex, hUvR).r;
    float hdB = texture(uDepthTex, hUvB).r;
    float hVisG = smoothstep(heatDepth - 0.0022, heatDepth + 0.0008, hdG);
    float hVisR = smoothstep(heatDepth - 0.0022, heatDepth + 0.0008, hdR);
    float hVisB = smoothstep(heatDepth - 0.0022, heatDepth + 0.0008, hdB);
    vec2 hSafeG = mix(uv, hUvG, hVisG);
    vec2 hSafeR = mix(hSafeG, hUvR, hVisR);
    vec2 hSafeB = mix(hSafeG, hUvB, hVisB);
    vec3 shimmered = vec3(
      texture(uSceneTex, hSafeR).r,
      texture(uSceneTex, hSafeG).g,
      texture(uSceneTex, hSafeB).b
    );
    opticalBg = mix(baseBg, shimmered, effHeat * hVisG);
  }

  // Apply Friedlander N-wave shock refraction + RGB Cauchy chromatic dispersion (R:+26%, G:0%, B:-26%)
  if (effRefract > 0.001 && dot(shockUvOffset, shockUvOffset) > 1e-12) {
    vec2 uvG = clamp(uv + shockUvOffset, vec2(0.001), vec2(0.999));
    vec2 uvR = clamp(uv + shockUvOffset * (1.0 + dispStrength), vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(uv + shockUvOffset * (1.0 - dispStrength), vec2(0.001), vec2(0.999));

    // Per-channel foreground occlusion guard so solid objects IN FRONT of the shock
    // never bleed or pick up dirty rainbow halos!
    float dG = texture(uDepthTex, uvG).r;
    float dR = texture(uDepthTex, uvR).r;
    float dB = texture(uDepthTex, uvB).r;
    float visG = smoothstep(waveDepth - 0.0020, waveDepth + 0.0007, dG);
    float visR = smoothstep(waveDepth - 0.0020, waveDepth + 0.0007, dR);
    float visB = smoothstep(waveDepth - 0.0020, waveDepth + 0.0007, dB);

    vec2 safeG = mix(uv, uvG, visG);
    vec2 safeR = mix(safeG, uvR, visR);
    vec2 safeB = mix(safeG, uvB, visB);

    vec3 refracted = vec3(
      texture(uSceneTex, safeR).r,
      texture(uSceneTex, safeG).g,
      texture(uSceneTex, safeB).b
    );

    // Multiplicative shadowgraph bright/dark crest edge + whisper-thin Schlieren rim sheen
    float shadowgraph = max(0.75, 1.0 + causticBias * visG);
    vec3 shockRgb = refracted * shadowgraph + schlierenSheen * visG;
    opticalBg = mix(opticalBg, shockRgb, effRefract * visG);
  }

  // Linear HDR composite (no double tonemap, no gamma encode)
  vec3 finalRgb = haze.rgb + opticalBg * (1.0 - haze.a);
  fragColor = vec4(finalRgb, 1.0);
}
`;

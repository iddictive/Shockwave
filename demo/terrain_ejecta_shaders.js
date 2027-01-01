// Feature-film proving-range land interaction shaders (WebGL2 / GLSL 300 es):
// - TERRAIN_PRO_VS / TERRAIN_PRO_FS:
//     16 persistent GPU craters with Voronoi basalt fractures, per-warhead molten slag
//     or vitrified trinitite floors, seamless polar ejecta rays, 2D obstacle blast-shadow
//     cones + wall-front rim bounce, slope-stratified basalt ridges, gravel access track
//     with tire ruts, expansion-jointed concrete pad with spall cracks & azimuth ticks,
//     and rain puddles with drop-impact ripples + GGX storm-sky / blast reflections.
// - EJECTA_CURTAIN_PRO_VS / EJECTA_CURTAIN_PRO_FS:
//     Gravity-bent parabolic ballistic arch vertex shader with exact world-space tangent
//     normals, seamless 360-degree cylindrical clod streaks, dusty base roll-off,
//     molten crater-throat bounce, and strict fade to 0 at uLifeFrac = 1.0.
// - DEBRIS_PRO_VS / DEBRIS_PRO_FS:
//     GPU-instanced tumbling angular clods/basalt/molten slag with hyper-velocity
//     trailing scale-stretch (t < 0.28s), 3D faceted micro-relief, selective-bloom HDR
//     incandescent fracture veins (aMeta.w > 0.35), and clean floor termination.
//
// Drop-in contract match for demo/shaders.js (TERRAIN_*, EJECTA_CURTAIN_*, DEBRIS_*).
// Optional extra uniforms on TERRAIN_PRO_FS: uObstacles[8] (vec4: x, y, z, radius),
// uObstacleCount (int). When unset (defaults to 0), obstacle shadowing is a zero-cost no-op.

const TERRAIN_STORM_SKY_GLSL = /* glsl */ `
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

float tSkyFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; ++i) {
    v += a * tSkyValueNoise(p);
    p = rot * p * 2.07 + vec2(13.1, 7.7);
    a *= 0.48;
  }
  return v;
}

// Mirrors evalStormSky in shaders.js so horizon fog & puddle Fresnel stay seamless.
vec3 evalStormSky(vec3 dir, float timeSec, vec3 sunDir, vec3 blastDir, vec3 blastColor, float blastIntensity) {
  vec3 d = normalize(dir);
  float h = clamp(d.y, 0.0, 1.0);

  vec3 horizonCol = vec3(0.068, 0.098, 0.138);
  vec3 midCol     = vec3(0.025, 0.039, 0.058);
  vec3 zenithCol  = vec3(0.010, 0.016, 0.026);
  vec3 baseSky = mix(horizonCol, midCol, smoothstep(0.0, 0.24, h));
  baseSky = mix(baseSky, zenithCol, smoothstep(0.18, 0.82, h));

  vec3 sDir = normalize(sunDir);
  float sunCos = max(dot(d, sDir), 0.0);
  float horizLen = length(d.xz);
  vec2 horizDir = horizLen > 1e-4 ? (d.xz / horizLen) : vec2(0.0);
  float azMask = smoothstep(0.02, 0.24, horizLen) * smoothstep(-0.06, 0.06, d.y);
  float breakAz = max(dot(horizDir, normalize(sDir.xz + vec2(1e-5))), 0.0) * azMask;
  vec3 breakGlow = vec3(0.19, 0.31, 0.48) * (pow(breakAz, 3.0) * exp(-h * 3.1) * 0.96 + pow(sunCos, 20.0) * 0.42 * smoothstep(-0.06, 0.08, d.y));
  baseSky += breakGlow;

  float proj = 1.0 / (max(h, 0.0) + 0.16);
  vec2 cloudUV = d.xz * proj * 0.72 + vec2(timeSec * 0.005, -timeSec * 0.003);
  float c1 = tSkyFbm(cloudUV);
  float c2 = tSkyFbm(cloudUV * 2.3 + vec2(4.2, -3.7) + vec2(timeSec * 0.008, 0.0));
  float c3 = tSkyFbm(cloudUV * 4.8 + vec2(-9.1, 2.4));
  float billow = c1 * 0.56 + c2 * 0.30 + c3 * 0.14;
  float density = smoothstep(0.20, 0.74, billow);

  float edgeLight = smoothstep(0.70, 0.22, c2) * (0.22 + 0.78 * pow(breakAz, 1.8));
  vec3 cloudDark = vec3(0.011, 0.016, 0.025);
  vec3 cloudMid  = vec3(0.036, 0.050, 0.068);
  vec3 cloudRim  = vec3(0.20, 0.29, 0.40);
  vec3 cloudCol = mix(cloudDark, cloudMid, smoothstep(0.18, 0.80, c1));
  cloudCol = mix(cloudCol, cloudRim, edgeLight * 0.68 * (1.0 - smoothstep(0.20, 0.78, h)));

  float cloudMask = density * smoothstep(0.0, 0.16, h) * 0.96;
  baseSky = mix(baseSky, cloudCol, cloudMask);

  if (blastIntensity > 0.001) {
    vec3 bDir = normalize(blastDir);
    float bCos = max(dot(d, bDir), 0.0);
    float bAz = max(dot(horizDir, normalize(bDir.xz + vec2(1e-5))), 0.0) * azMask;
    float tightHalo = pow(bCos, 12.0) * 0.85 + pow(bCos, 34.0) * 1.15;
    float lowScatter = exp(-h * 7.2) * pow(bAz, 16.0) * 0.28;
    float cloudBounce = mix(0.32, 1.25, density * smoothstep(0.0, 0.14, h));
    baseSky += blastColor * (tightHalo + lowScatter) * cloudBounce * blastIntensity * 0.18;
  }

  baseSky = mix(baseSky, vec3(0.014, 0.024, 0.038), smoothstep(0.0, -0.22, d.y));
  return baseSky;
}
`;

// ============================================================================
// Proving-Range Terrain (16 Persistent GPU Craters + Blast Shadow Streaks)
// ============================================================================
export const TERRAIN_PRO_VS = /* glsl */ `
precision highp float;
precision highp int;

uniform float uTime;
uniform vec4 uCraterPosRad[16];  // x, z, apparentRadius, depth
uniform vec4 uCraterShape[16];   // rimHeight, scorchRadius, excavation01, seed
uniform vec4 uCraterEmber[16];   // scorchStrength, emberHeat, warheadWireId, activeFlag
uniform int uCraterCount;

out vec3 vWorldPos;
out vec3 vNormal;
out float vScorch;
out float vRim;
out float vEmber;
out float vExposedBedrock;

void main() {
  vec4 baseWp = modelMatrix * vec4(position, 1.0);
  vec3 baseN = normalize(mat3(modelMatrix) * normal);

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

    // Azimuthal irregularity matching shockwave/land_interaction.hpp
    float asym = 1.0 + 0.09 * sin(theta * 3.0 + seed) + 0.06 * cos(theta * 5.0 - seed * 1.7);
    float rApp = max(apparentR * asym, 0.5);
    float q = dist / rApp;

    float localDy = 0.0;
    float dDyDr = 0.0;
    if (q < 1.0) {
      float bowl = 1.0 - q * q;
      float bowlShape = bowl * bowl;
      localDy -= depth * bowlShape * exc;
      dDyDr += (depth * 4.0 * q * bowl / rApp) * exc;
      bedrock = max(bedrock, smoothstep(1.02, 0.42, q) * exc);
    }

    float rimCenter = 1.12;
    float rimW = 0.34;
    float rq = (q - rimCenter) / rimW;
    float rimEnv = exp(-rq * rq);
    localDy += rimHeight * rimEnv * exc;
    dDyDr += rimHeight * rimEnv * (-2.0 * rq / (rimW * rApp)) * exc;

    dy += localDy;
    sx += dDyDr * nx;
    sz += dDyDr * nz;
    rimMask = max(rimMask, rimEnv * exc);

    float sq = dist / max(scorchRadius * (0.94 + 0.10 * asym), 0.5);
    float scorchFalloff = (1.0 - smoothstep(0.28, 1.0, sq)) * scorchStr * smoothstep(0.0, 0.35, exc);
    scorch = max(scorch, clamp(scorchFalloff, 0.0, 1.0));

    float eq = dist / max(rApp * 0.92, 0.5);
    float heatCore = exp(-eq * eq * 2.1) * emberHeat * smoothstep(0.0, 0.25, exc);
    ember = max(ember, clamp(heatCore, 0.0, 1.0));
  }

  // Smooth saturation above |dy| > 8m matching land_interaction.hpp
  float satDy = abs(dy) > 8.0 ? -14.5 * tanh(-dy / 14.5) : dy;
  float slopeScale = abs(dy) > 8.0 ? clamp(1.0 / pow(cosh(min(abs(dy) / 14.5, 4.0)), 2.0), 0.20, 1.0) : 1.0;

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
uniform vec4 uObstacles[8];      // optional: x, y, z, radius
uniform int uObstacleCount;      // optional: 0..8

${TERRAIN_STORM_SKY_GLSL}

float terrainRidged(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; ++i) {
    float n = 1.0 - abs(tSkyValueNoise(p) * 2.0 - 1.0);
    v += a * n * n;
    p = rot * p * 2.11 + vec2(7.3, -11.9);
    a *= 0.48;
  }
  return v;
}

// Fast 2D Voronoi returning vec3(edgeDist = F2 - F1, F1, cellId) for basalt/slag/spall fractures.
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

// Seamless 360-degree angular FBM ray pattern (zero atan seam at +/-PI).
float angularRayFbm(vec2 dirUnit, float qNorm, float seed) {
  vec2 p1 = dirUnit * 5.2 + vec2(seed * 1.37, -seed * 0.91) + dirUnit * (qNorm * 0.18);
  vec2 p2 = dirUnit * 12.6 + vec2(-seed * 2.13, seed * 1.71) - dirUnit * (qNorm * 0.24);
  float r1 = tSkyFbm(p1);
  float r2 = tSkyValueNoise(p2);
  return smoothstep(0.28, 0.86, r1 * 0.68 + r2 * 0.32);
}

// Fast 2D radial segment occlusion against uObstacles[8] (x, y, z, radius).
// Returns vec2(shadow01, wallBounce01):
//   shadow01: 1 inside leeward umbra/soot cone behind concrete bunker/walls/containers
//   wallBounce01: 1 right in front of the blast-facing wall face (reflected Mach flash)
vec2 evalObstacleOcclusion(vec2 srcXZ, vec2 fragXZ, float lengthScale) {
  if (uObstacleCount <= 0) return vec2(0.0);
  vec2 toFrag = fragXZ - srcXZ;
  float segLen = length(toFrag);
  if (segLen < 0.5) return vec2(0.0);
  vec2 rayDir = toFrag / segLen;

  float shadow = 0.0;
  float wallBounce = 0.0;

  for (int k = 0; k < 8; ++k) {
    if (k >= uObstacleCount) break;
    vec4 obs = uObstacles[k];
    float obsR = obs.w;
    if (obsR < 0.25) continue;

    vec2 toObs = obs.xz - srcXZ;
    float obsDist = length(toObs);
    if (obsDist < obsR * 1.08) continue; // source swallows obstacle

    // Leeward perspective blast-shadow cone (exact ray-circle distance perp < obsR)
    float proj = dot(toObs, rayDir);
    if (proj > 0.0 && segLen > proj - obsR * 0.25) {
      float perp = length(toObs - rayDir * proj);
      float behindDist = max(segLen - proj, 0.0);
      float penumbra = obsR * (0.14 + 0.16 * clamp(behindDist / max(obsDist, 4.0), 0.0, 2.2));
      float coneMask = 1.0 - smoothstep(max(obsR - penumbra * 0.42, 0.0), obsR + penumbra, perp);
      float startMask = smoothstep(proj - obsR * 0.22, proj + obsR * 0.52, segLen);
      float maxLen = obsR * lengthScale;
      float lenFade = 1.0 - smoothstep(maxLen * 0.52, maxLen, behindDist);
      shadow = max(shadow, coneMask * startMask * lenFade);
    }

    // Crisp wall-front reflected flash & compressed dust rim immediately facing the source
    vec2 fToObs = fragXZ - obs.xz;
    float fDist = length(fToObs);
    if (fDist < obsR * 2.8) {
      vec2 toSrc = -toObs / obsDist;
      float facing = dot(fToObs / max(fDist, 1e-4), toSrc);
      float offWall = fDist - obsR;
      if (offWall > -0.35 && facing > 0.05) {
        float band = exp(-pow(max(offWall, 0.0) / max(obsR * 0.42, 1.3), 2.0));
        float frontGate = smoothstep(-0.30, 0.45, offWall) * smoothstep(0.10, 0.72, facing);
        wallBounce = max(wallBounce, band * frontGate);
      }
    }
  }

  return vec2(clamp(shadow, 0.0, 1.0), clamp(wallBounce, 0.0, 1.0));
}

// Subtle rain-impact capillary meniscus ripple ring inside flat puddles.
float puddleRipple(vec2 xz, float timeSec) {
  vec2 cell = floor(xz / 1.45);
  vec2 local = xz - cell * 1.45;
  vec2 rnd = tHash22(cell + vec2(17.1, 43.7));
  vec2 center = (rnd * 0.44 + 0.28) * 1.45;
  float age = fract(timeSec * 1.15 + rnd.x * 1.7 + rnd.y * 0.9);
  float d = length(local - center);
  float q = d - (0.04 + 0.48 * age);
  float ring = exp(-q * q * 165.0) * sin(q * 62.0);
  float life = smoothstep(0.0, 0.09, age) * (1.0 - smoothstep(0.28, 1.0, age));
  return ring * life * (1.0 - smoothstep(0.46, 0.56, d));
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
  float fMid   = tSkyFbm(xz * 0.095 - vec2(8.2, 2.4));
  float fFine  = tSkyFbm(xz * 0.42 + vec2(1.9, 6.3));
  float fMicro = tSkyValueNoise(xz * 1.65 + vec2(-4.2, 7.8));
  float rGrain = terrainRidged(xz * 0.58 + vec2(fMid * 1.4));
  float detailFade = 1.0 - smoothstep(140.0, 620.0, dist);

  // Slope-stratified basalt cliff walls with horizontal beds & columnar Voronoi cracks
  float strataCoord = vWorldPos.y * 0.46 + fBroad * 1.75 + fMid * 0.55;
  float strataBand = 0.5 + 0.5 * sin(strataCoord * 6.283185 * 0.45);
  float strataStep = smoothstep(0.18, 0.84, strataBand);
  float verticalCrack = terrainRidged(vec2((xz.x + xz.y) * 0.14, vWorldPos.y * 0.22));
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

  float scrubPatch = smoothstep(0.45, 0.78, tSkyFbm(xz * 0.036 + vec2(-12.4, 9.1)))
                   * (1.0 - steepMask) * smoothstep(32.5, 58.0, rOrigin);
  vec3 flatCol = mix(loessCol, scrubCol, scrubPatch * 0.70);
  flatCol = mix(flatCol, gravelCol, smoothstep(0.48, 0.84, rGrain) * 0.46);
  flatCol *= mix(0.90, 1.08, (fMicro - 0.5) * detailFade + 0.5);

  vec3 basaltDark = vec3(0.038, 0.036, 0.042);
  vec3 basaltMid  = vec3(0.112, 0.104, 0.098);
  vec3 basaltDust = vec3(0.185, 0.148, 0.108);
  vec3 basaltCol  = mix(basaltDark, basaltMid, basaltMicro * 0.78 + fFine * 0.22);
  // Dust clings onto flatter basalt shelves; crevices stay deep obsidian-slate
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

    // Spalled concrete fractures appearing near blast scorch marks (domain-warped, never crisp tiles)
    if (vScorch > 0.03 && detailFade > 0.08) {
      vec2 spWarp = vec2(tSkyFbm(xz * 0.28 + vec2(3.1, -2.7)), tSkyFbm(xz * 0.28 + vec2(-5.4, 1.9))) - 0.5;
      vec3 spV = voronoiEdge(xz * 0.46 + spWarp * 0.95);
      float spPatch = smoothstep(0.28, 0.76, tSkyFbm(xz * 0.14 + vec2(-1.7, 4.2)));
      padSpall = (1.0 - smoothstep(0.012, 0.075, spV.x)) * smoothstep(0.05, 0.48, vScorch) * spPatch;
      concrete = mix(concrete, vec3(0.058, 0.052, 0.047), padSpall * 0.72);
      concrete *= mix(0.90, 1.05, spV.z * smoothstep(0.08, 0.60, vScorch));
    }

    // Break up straight expansion joints where blast scorch & pulverized ash sweep over the concrete pad
    float ashCover = smoothstep(0.05, 0.58, vScorch * (0.65 + 0.65 * fMid)) * (0.55 + 0.45 * fFine);
    padJoint *= (1.0 - ashCover * 0.78);
    float padDust = smoothstep(19.5, 32.8, rOrigin) * smoothstep(0.28, 0.78, fMid) + ashCover * 0.42;
    concrete = mix(concrete, mix(loessDry * 0.78, vec3(0.082, 0.072, 0.062), ashCover * 0.75), clamp(padDust * 0.62, 0.0, 0.78));
    albedo = mix(albedo, concrete, padMask * (1.0 - ashCover * 0.35));
    roughness = mix(roughness, mix(0.82, 0.95, max(padJoint, max(padSpall * 0.8, ashCover * 0.6))), padMask);
    extraBump -= (padJoint * 0.24 + padSpall * 0.38) * padMask;
  }

  // Gravel access track along -X toward (-68, -42) bunker (z + 0.62*x == 0) with tire ruts & berms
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

  // Azimuth compass ticks every 15 deg (major 45 deg ticks slightly longer) outside 32m & 95m rings
  float tickStep = 0.26179939; // 15 deg = PI / 12
  float tickMod = abs(mod(angOrigin + tickStep * 0.5, tickStep) - tickStep * 0.5);
  float tickArc = tickMod * max(rOrigin, 1.0);
  float majorStep = 0.78539816; // 45 deg
  float isMajor = 1.0 - smoothstep(0.01, 0.03, abs(mod(angOrigin + majorStep * 0.5, majorStep) - majorStep * 0.5));
  float tickLen32 = mix(1.3, 2.5, isMajor);
  float tickLen95 = mix(2.2, 4.2, isMajor);
  float tickR32 = step(32.15, rOrigin) * (1.0 - step(32.15 + tickLen32, rOrigin));
  float tickR95 = step(95.2, rOrigin) * (1.0 - step(95.2 + tickLen95, rOrigin));
  float tickLine = (1.0 - smoothstep(0.11, 0.26 + rFw * 0.3, tickArc)) * max(tickR32, tickR95);

  // Cardinal crosshairs (solid on concrete pad, dashed out to 150m)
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

  // Active blast & Mach-stem obstacle shadow rays + wall-front rim bounce
  vec2 blastOcc = vec2(0.0);
  if (uBlastIntensity > 0.001 && uObstacleCount > 0) {
    float airFade = mix(1.0, 0.22, smoothstep(32.0, 88.0, uBlastPos.y));
    blastOcc = evalObstacleOcclusion(uBlastPos.xz, xz, 18.0) * airFade;
  }

  vec2 machOcc = vec2(0.0);
  if (uMachOrigin.z > 0.001 && uObstacleCount > 0) {
    machOcc = evalObstacleOcclusion(uMachOrigin.xy, xz, 20.0);
  }

  // Locate newest active crater for long-lived soot/blast shadow streaks behind obstacles
  int newestIdx = -1;
  float bestExc = 2.0;
  float bestHeat = -1.0;
  for (int i = 0; i < 16; ++i) {
    if (i >= uCraterCount) break;
    if (uCraterEmber[i].w < 0.5 || uCraterPosRad[i].z <= 0.1) continue;
    float exc = clamp(uCraterShape[i].z, 0.0, 1.0);
    float heat = uCraterEmber[i].y;
    if (exc < 0.999) {
      if (exc < bestExc) {
        bestExc = exc;
        newestIdx = i;
      }
    } else if (bestExc > 1.5 && heat >= bestHeat) {
      bestHeat = heat;
      newestIdx = i;
    }
  }

  vec2 newestCraterOcc = vec2(0.0);
  float newestCraterScorchZone = 0.0;
  if (newestIdx >= 0 && uObstacleCount > 0) {
    vec2 ncPos = uCraterPosRad[newestIdx].xy;
    float ncScorchR = max(uCraterShape[newestIdx].y, uCraterPosRad[newestIdx].z * 2.2);
    float ncExc = clamp(uCraterShape[newestIdx].z, 0.0, 1.0);
    float ncDist = length(xz - ncPos);
    if (ncDist > uCraterPosRad[newestIdx].z * 0.65 && ncDist < ncScorchR * 1.95) {
      newestCraterOcc = evalObstacleOcclusion(ncPos, xz, 16.0);
      newestCraterScorchZone = (1.0 - smoothstep(ncScorchR * 0.45, ncScorchR * 1.95, ncDist))
                             * smoothstep(0.02, 0.35, ncExc);
    }
  }

  // High-resolution per-pixel crater excavation, polar ejecta rays, Voronoi slag/trinitite floor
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

    // Seamless angular FBM rays radiating stochastically outward across overturned lip
    float rayMask = angularRayFbm(dirUnit, q, seed);
    float streakMask = pow(rayMask, 1.35);

    // Obstacle shadow attenuates scorch on the shielded leeward side; wall front collects darker blast soot
    float localObsShadow = 0.0;
    float localObsFront = 0.0;
    if (uObstacleCount > 0 && d > rApp * 0.60) {
      vec2 occ = (i == newestIdx && newestCraterScorchZone > 0.001)
               ? newestCraterOcc
               : evalObstacleOcclusion(cPos, xz, 14.0);
      localObsShadow = occ.x;
      localObsFront = occ.y;
    }

    // Break up circular crater rings with noisy ash/rubble irregularity
    float qJagged = q + (fMid - 0.5) * 0.20 + (fFine - 0.5) * 0.09;

    float sq = d / max(scorchR * (0.82 + 0.34 * rayMask + (fMid - 0.5) * 0.24), 0.5);
    float localScorch = (1.0 - smoothstep(0.18, 1.0, sq)) * scorchStr * smoothstep(0.0, 0.35, exc);
    localScorch *= mix(1.0, 0.16, localObsShadow);
    localScorch = clamp(localScorch + localObsFront * 0.28 * (1.0 - smoothstep(0.45, 1.15, sq)) * exc, 0.0, 1.0);
    pxScorch = max(pxScorch, localScorch);

    float rimEnv = exp(-pow((qJagged - 1.14) / 0.36, 2.0)) * exc;
    pxRim = max(pxRim, rimEnv * (0.58 + 0.54 * rayMask) * mix(1.0, 0.42, localObsShadow));
    craterRay = max(craterRay, exp(-pow((qJagged - 1.66) / 0.74, 2.0)) * streakMask * exc * mix(1.0, 0.22, localObsShadow));

    // Gravelly clod stippling scattered around the overturned crater lip
    if (q > 0.82 && q < 1.98 && detailFade > 0.05) {
      vec3 clV = voronoiEdge(xz * 1.38 + vec2(seed * 2.1, -seed * 1.3) + vec2(fMid * 0.85, -fFine * 0.55));
      float clodDot = smoothstep(0.36, 0.08, clV.y) * smoothstep(0.28, 0.86, clV.z);
      rimClod = max(rimClod, clodDot * exp(-pow((qJagged - 1.24) / 0.44, 2.0)) * exc);
    }

    // Excavated crater interior: charred matte crust + domain-warped sparse central magma fissures
    if (q < 1.18) {
      float innerMask = smoothstep(1.10, 0.42, qJagged) * exc;
      pxBedrock = max(pxBedrock, innerMask);

      bool isJet = (wireId > 6.5 && wireId < 7.5);
      bool isInc = (wireId > 3.5 && wireId < 4.5);
      bool isNuke = (wireId > 99.5);

      // Subtle broken concentric shock-spall ripples (masked by noise so they never look stamped)
      float spallBreak = smoothstep(0.25, 0.78, fMid * 0.7 + fFine * 0.3);
      float spallWave = pow(0.5 + 0.5 * sin(qJagged * (isNuke ? 28.0 : 19.0) + fMid * 5.2 + seed), 5.0) * spallBreak;
      spallRing = max(spallRing, spallWave * smoothstep(0.20, 0.94, qJagged) * (1.0 - smoothstep(0.95, 1.12, qJagged)) * exc);

      // Strong 2-octave FBM domain warp (+/- 0.55..0.95) destroys polygonal tile regularity
      float vScale = isJet ? 0.78 : isInc ? 0.48 : isNuke ? 0.34 : 0.56;
      vec2 wBase = xz * vScale + vec2(seed * 1.7, -seed * 0.9);
      vec2 warp1 = vec2(
        tSkyFbm(wBase * 0.68 + vec2(2.3, -4.1)),
        tSkyFbm(wBase * 0.68 + vec2(-6.7, 3.5))
      ) - 0.5;
      vec2 warp2 = vec2(
        tSkyFbm(wBase * 1.90 + warp1 * 1.35 + vec2(9.1, -1.9)),
        tSkyFbm(wBase * 1.90 + warp1 * 1.35 + vec2(-3.4, 8.2))
      ) - 0.5;
      vec3 vf = voronoiEdge(wBase + warp1 * 1.50 + warp2 * 0.68);

      // Patchy crust mask: ~65-75% of the floor remains dark matte charred basalt/soil crust
      float patchNoise = tSkyFbm(xz * (isNuke ? 0.085 : 0.16) + vec2(seed * 4.3, -seed * 2.7)) * 0.70 + fMid * 0.30;
      float crustOpen = smoothstep(0.32, 0.78, patchNoise);
      float pinchBreak = smoothstep(0.24, 0.72, fFine * 0.62 + tSkyValueNoise(wBase * 2.6) * 0.38);

      float crackWidth = isInc ? 0.095 : isJet ? 0.088 : isNuke ? 0.052 : 0.064;
      float crackLine = (1.0 - smoothstep(0.008, crackWidth, vf.x)) * (0.45 + 0.55 * pinchBreak);
      craterFractureBump = max(craterFractureBump, (crackLine * (0.45 + 0.55 * crustOpen) + spallWave * 0.32) * innerMask);

      if (isNuke) {
        nukeGlassBlend = max(nukeGlassBlend, smoothstep(0.92, 0.18, qJagged) * exc);
      }

      if (emberHeat > 0.005) {
        float eq = d / max(rApp * (isInc ? 0.90 : isJet ? 0.72 : 0.76), 0.5);
        // Tight center-focused radial falloff so fissures glow only deep inside the crater pit
        float fallK = isInc ? 3.1 : isJet ? 5.2 : isNuke ? 4.8 : 5.4;
        float heatCore = exp(-eq * eq * fallK) * emberHeat * smoothstep(0.0, 0.22, exc);
        float centerGate = isJet ? smoothstep(0.46, 0.08, q) : smoothstep(0.76, 0.14, q);

        // Only open fissures in the patchy central pit glow; majority stays dark charred matte crust
        float sparseCracks = crackLine * crustOpen * (0.35 + 0.65 * (1.0 - vf.z)) * heatCore * centerGate;
        pxEmber = max(pxEmber, clamp(heatCore * crustOpen * centerGate, 0.0, 1.0));
        crackEmber = max(crackEmber, sparseCracks);

        if (isJet) {
          float throatGate = smoothstep(0.42, 0.05, q);
          jetPitBlend = max(jetPitBlend, throatGate * heatCore);
          poolEmber = max(poolEmber, throatGate * heatCore * (0.32 + 0.68 * sparseCracks));
        } else if (isInc) {
          float incPool = smoothstep(0.68, 0.12, q) * heatCore * crustOpen;
          incendiaryBlend = max(incendiaryBlend, incPool);
          poolEmber = max(poolEmber, incPool * (0.20 + 0.80 * crackLine));
        } else if (isNuke) {
          poolEmber = max(poolEmber, smoothstep(0.46, 0.08, q) * heatCore * crustOpen * 0.28);
        }
      }
    }
  }

  // Layer charred carbon soot -> leeward blast-shadow soot cone -> dusty overturned ejecta rays -> fractured bedrock
  vec3 charCol = vec3(0.013, 0.010, 0.008);
  albedo = mix(albedo, charCol, clamp(pxScorch * 0.90, 0.0, 0.94));
  roughness = mix(roughness, 0.96, pxScorch * 0.65);

  // Subtle cool dark blast-shadow cone behind bunker/containers (protected ground reads distinctly shadowed)
  float totalSootCone = max(newestCraterOcc.x * newestCraterScorchZone * 0.68, machOcc.x * uMachOrigin.z * 0.45);
  albedo = mix(albedo, vec3(0.022, 0.022, 0.024), clamp(totalSootCone, 0.0, 0.66));

  // Lighter pulverized ochre-buff ejecta rays & ash-dusted rim contrasting against dark charred crust
  vec3 ejectaBase = mix(vec3(0.16, 0.125, 0.092), vec3(0.28, 0.215, 0.148), fFine * 0.58 + rGrain * 0.42);
  vec3 ejectaRayCol = vec3(0.29, 0.225, 0.155);
  float rimMixAmt = clamp(pxRim * 0.66, 0.0, 0.76) * (1.0 - pxScorch * 0.42);
  albedo = mix(albedo, ejectaBase, rimMixAmt);
  albedo = mix(albedo, ejectaRayCol, clamp(craterRay * 0.44, 0.0, 0.52) * (1.0 - pxBedrock * 0.88));
  albedo = mix(albedo, vec3(0.082, 0.070, 0.058), rimClod * 0.68);

  // Dark matte charred basalt/soil crust plates inside excavated bowl
  vec3 shatteredBedrock = mix(vec3(0.015, 0.014, 0.016), vec3(0.048, 0.042, 0.038), rGrain * 0.62 + basaltMicro * 0.26 + fMid * 0.12);
  shatteredBedrock = mix(shatteredBedrock, vec3(0.008, 0.007, 0.009), craterFractureBump * 0.74);
  shatteredBedrock = mix(shatteredBedrock, vec3(0.085, 0.074, 0.064), spallRing * 0.38);
  albedo = mix(albedo, shatteredBedrock, pxBedrock * 0.96);
  roughness = mix(roughness, 0.92, pxBedrock * 0.72);

  // Nuclear vitrified trinitite obsidian-olive dark glass floor (low roughness glossy sheen!)
  if (nukeGlassBlend > 0.01) {
    vec3 trinitite = mix(vec3(0.018, 0.028, 0.022), vec3(0.048, 0.062, 0.044), rGrain * 0.65 + spallRing * 0.35);
    trinitite = mix(trinitite, vec3(0.009, 0.012, 0.010), craterFractureBump * 0.65);
    albedo = mix(albedo, trinitite, nukeGlassBlend * 0.88);
    roughness = mix(roughness, 0.18 + 0.12 * craterFractureBump, nukeGlassBlend * 0.90);
  }

  // Screen-space micro-normal bump from terrain grain, strata, joints, tire ruts & crater fractures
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

  // Rain darkening + puddles (low concrete slabs, tire ruts, loess hollows; evaporates on hot embers!)
  float wetness = clamp(uRainIntensity, 0.0, 1.0);
  float puddleMask = 0.0;
  if (wetness > 0.01) {
    float flatPuddle = smoothstep(0.945, 0.995, flatMask) * smoothstep(0.45, 0.75, fBroad * 0.55 + fMid * 0.45);
    float rutPuddle = rutMask * smoothstep(0.28, 0.62, fMid);
    float heatDry = 1.0 - smoothstep(0.06, 0.24, pxEmber);
    puddleMask = clamp(max(flatPuddle, rutPuddle * 0.92), 0.0, 1.0) * wetness * heatDry * (1.0 - pxBedrock * 0.35 + nukeGlassBlend * 0.35);
    albedo *= mix(1.0, 0.54, wetness * heatDry * (0.65 + 0.35 * puddleMask));
    roughness = mix(roughness, 0.26, wetness * heatDry * 0.74);
    roughness = mix(roughness, 0.06, puddleMask);

    vec3 puddleN = vec3(0.0, 1.0, 0.0);
    if (puddleMask > 0.08 && dist < 88.0) {
      float ripFade = (1.0 - smoothstep(32.0, 88.0, dist)) * wetness;
      float rEps = 0.018;
      float rC = puddleRipple(xz, uTime);
      float rX = (puddleRipple(xz + vec2(rEps, 0.0), uTime) - rC) / rEps;
      float rZ = (puddleRipple(xz + vec2(0.0, rEps), uTime) - rC) / rEps;
      puddleN = normalize(vec3(-rX * 0.045 * ripFade, 1.0, -rZ * 0.045 * ripFade));
    }
    n = normalize(mix(n, puddleN, puddleMask * 0.78));
  }

  // Ground Mach stem shock passage: shielded behind bunker/containers, boosted at front face!
  float machDustGlow = 0.0;
  if (uMachOrigin.z > 0.001 && uMachFront.x > 0.5 && uMachFront.y > 0.5) {
    float md = length(xz - uMachOrigin.xy);
    float mq = (md - uMachFront.x) / uMachFront.y;
    if (abs(mq) < 3.2) {
      float wall = exp(-mq * mq * 2.4);
      float wakeQ = (md - (uMachFront.x - uMachFront.y * 0.65)) / (uMachFront.y * 0.95);
      float wake = md < uMachFront.x ? exp(-wakeQ * wakeQ) : exp(-mq * mq * 4.0);
      float rawMach = clamp(max(wall * 0.95, wake * 0.80) * uMachOrigin.z, 0.0, 1.0);
      machDustGlow = rawMach * mix(1.0, 0.14, machOcc.x) + rawMach * machOcc.y * 0.48;
      albedo = mix(albedo, vec3(0.33, 0.255, 0.182), clamp(machDustGlow, 0.0, 1.0) * 0.34 * (1.0 - steepMask * 0.5));
    }
  }

  // Lighting: brooding North-Atlantic storm sky + sun break + GGX wet/glass spec + shadowed blast light
  vec3 sunL = normalize(uSunDir);
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));

  float nlSun = max(dot(n, sunL), 0.0);
  vec3 sunH = normalize(eye + sunL);
  float nv = max(dot(n, eye), 0.001);
  float sunSpec = terrainGGX(max(dot(n, sunH), 0.0), max(roughness, 0.06)) * terrainFresnel(max(dot(eye, sunH), 0.0), 0.035);

  float hemi = 0.42 + 0.58 * clamp(n.y, 0.0, 1.0);
  float cavityAO = clamp(1.0 - craterFractureBump * 0.45 - padJoint * 0.25 - cliffVorCrack * 0.38, 0.35, 1.0);
  vec3 ambientCol = mix(vec3(0.030, 0.026, 0.022), vec3(0.118, 0.152, 0.198), hemi) * cavityAO;
  vec3 sunLight = vec3(0.62, 0.72, 0.82) * nlSun;
  vec3 lit = albedo * (ambientCol + sunLight * 0.92)
           + vec3(0.55, 0.74, 0.96) * sunSpec * nlSun * (0.14 + 0.65 * wetness + 0.55 * nukeGlassBlend);

  // Storm sky Fresnel reflection on rain puddles and vitrified nuclear trinitite glass
  float reflStrength = max(0.15 * wetness + 0.72 * puddleMask, nukeGlassBlend * 0.58);
  if (reflStrength > 0.01) {
    vec3 reflDir = reflect(-eye, n);
    reflDir.y = max(reflDir.y, 0.015);
    vec3 skyRefl = evalStormSky(reflDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);
    float wetF = terrainFresnel(nv, mix(0.03, 0.05, nukeGlassBlend)) * reflStrength;
    lit += skyRefl * wetF * 0.58;
  }

  // Dynamic inverse-square blast fireball illumination with radial obstacle shadow cone & wall-front rim bounce
  if (uBlastIntensity > 0.001) {
    vec3 bCore = uBlastPos + vec3(0.0, max(10.0, uBlastRadius * 0.44), 0.0);
    vec3 toBlast = bCore - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    float bDist = sqrt(max(d2, 1.0));
    vec3 bL = toBlast / bDist;
    float rangeR = max(195.0, uBlastRadius * 5.2);
    float atten = 1.0 / (1.0 + d2 / (rangeR * rangeR * 0.18));
    float nlBlast = clamp(dot(n, bL) * 0.88 + 0.12, 0.0, 1.0);
    vec3 bH = normalize(eye + bL);
    float bSpec = terrainGGX(max(dot(n, bH), 0.0), max(roughness, 0.07)) * terrainFresnel(max(dot(eye, bH), 0.0), 0.04);
    float blastVis = mix(1.0, 0.08, blastOcc.x) + blastOcc.y * 0.72;
    vec3 blastContrib = (albedo * uBlastColor * nlBlast * 1.18
                       + uBlastColor * bSpec * nlBlast * (0.10 + 0.75 * wetness + 0.60 * nukeGlassBlend))
                      * atten * uBlastIntensity * 0.88 * blastVis;
    lit += blastContrib;
  }

  // Restrained central magma/ember fissures (majority of crater stays dark matte charred crust)
  if (crackEmber > 0.006 || poolEmber > 0.006) {
    float flicker = 0.88 + 0.12 * sin(uTime * 5.8 + xz.x * 0.85 - xz.y * 0.72)
                  * (0.78 + 0.22 * cos(uTime * 2.9 - xz.y * 0.4));

    // Standard HE/Cluster/Thermobaric: modest deep crimson -> warm amber strictly in central fissures
    vec3 stdEmber = mix(vec3(0.95, 0.11, 0.008), vec3(2.55, 0.78, 0.08), clamp(crackEmber * 1.55, 0.0, 1.0));
    vec3 stdRad = stdEmber * (crackEmber * 0.92 + pxEmber * crackEmber * 0.28);

    // Incendiary: patchy smoldering crimson-orange pockets between thick dark crust slabs
    vec3 incEmber = mix(vec3(1.15, 0.09, 0.006), vec3(2.95, 0.56, 0.032), clamp(crackEmber * 1.35 + poolEmber * 0.55, 0.0, 1.0));
    vec3 incRad = incEmber * (poolEmber * 0.34 + crackEmber * 0.86);

    // FocusedJet: hotter copper-amber-white strictly inside inner q < 0.42 throat
    vec3 jetEmber = mix(vec3(2.85, 0.72, 0.08), vec3(5.6, 2.95, 0.98), clamp(poolEmber * 1.25 + crackEmber * 0.75, 0.0, 1.0));
    vec3 jetRad = jetEmber * (poolEmber * 0.78 + crackEmber * 0.95);

    // Nuclear trinitite glass floor: subtle dying amber hairline cracks near center
    vec3 nukeEmber = mix(vec3(0.75, 0.14, 0.015), vec3(1.85, 0.52, 0.06), clamp(crackEmber * 1.4, 0.0, 1.0));
    vec3 nukeRad = nukeEmber * (poolEmber * 0.16 + crackEmber * 0.62);

    vec3 emberRad = stdRad;
    emberRad = mix(emberRad, incRad, clamp(incendiaryBlend * 1.15, 0.0, 1.0));
    emberRad = mix(emberRad, nukeRad, clamp(nukeGlassBlend * 0.85, 0.0, 1.0));
    emberRad = mix(emberRad, jetRad, clamp(jetPitBlend * 1.25, 0.0, 1.0));

    lit += emberRad * flicker;
  }

  // Dusty sheen brighten when Mach stem sweeps over unshielded dry ground
  lit += vec3(0.24, 0.19, 0.14) * clamp(machDustGlow, 0.0, 1.25) * (0.28 + 0.72 * nlSun) * (1.0 - wetness * 0.65);

  // Seamless horizon fog matching OCEAN_FS storm atmosphere
  float rainMix = clamp((uMarineAerosol - 30e-6) / 240e-6, 0.0, 1.0);
  float scaleH = mix(200.0, 420.0, rainMix);
  float marineCol = (scaleH * scaleH) / ((scaleH + max(uEye.y, 0.0)) * (scaleH + max(vWorldPos.y, 0.0)));
  float aerosolFactor = uMarineAerosol * mix(marineCol, 1.0, mix(0.40, 0.75, rainMix));
  float effFogDens = max(uFogDensity, aerosolFactor * 4.2 + 0.00042);
  float fogFactor = 1.0 - exp(-pow(dist * effFogDens, 1.24));
  vec3 horizonDir = normalize(vec3(-eye.x, 0.0, -eye.z));
  vec3 fogCol = evalStormSky(horizonDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);
  lit = mix(lit, fogCol, clamp(fogFactor, 0.0, 1.0));

  fragColor = vec4(lit, 1.0);
}
`;

// ============================================================================
// Ballistic Soil / Rock / Clod Ejecta Curtain (Gravity-Bent Parabolic Arch)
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

// Computes curved ballistic curtain point in local cylinder space (h in [0, 1]).
// Anchored strictly at h = 0 on the crater rim; flares outward and droops under gravity as uLifeFrac rises.
vec3 evalCurtainLocal(float h, float ang, vec2 dirXZ, float life, float seed) {
  float rLin = mix(0.72, 1.58, h);

  // Seamless integer-harmonic azimuthal wobble (zero vertical tear at u = 0 / 1)
  float wobEnv = smoothstep(0.0, 0.28, h);
  float wobR = (0.045 * sin(ang * 3.0 + seed * 1.7)
              + 0.032 * cos(ang * 5.0 - seed * 2.3)
              + 0.020 * sin(ang * 8.0 + seed * 3.9)) * wobEnv;
  float wobY = (0.038 * cos(ang * 4.0 - seed * 1.3)
              + 0.024 * sin(ang * 7.0 + seed * 2.9)) * wobEnv;

  // Parabolic outward ballistic flare + mid-arch bow
  float flareBow = sin(h * 3.14159265) * (0.08 + 0.16 * life);
  float lateSpread = pow(max(h, 0.0), 1.55) * (0.06 + 0.52 * life * life);
  float strScale = mix(0.92, 1.12, clamp((uStrength - 0.65) * 0.85, 0.0, 1.0));
  float rCurved = max(0.25, (rLin + flareBow + lateSpread) * strScale + wobR);

  // Gravity slump & rollover toward outer tips as the ejecta sheet falls back
  float slumpAmt = 0.12 + 0.56 * life * life;
  float yCurved = h * (1.0 + 0.28 * (1.0 - h)) - h * h * slumpAmt + wobY;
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

  // Exact world-space tangent cross product handles non-uniform scale(sheetRadius, sheetHeight, sheetRadius)
  const float dh = 0.02;
  const float da = 0.025;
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
  vec3 wTh = m3 * dPdh;
  vec3 wTa = m3 * dPda;
  vec3 wN = cross(wTh, wTa);
  float nLen = length(wN);
  // Orient fallback outward if degenerate near extreme tip rollover
  vNormal = nLen > 1e-5 ? (wN / nLen) : normalize(m3 * vec3(dirXZ.x, 0.25, dirXZ.y));

  vec4 wp = modelMatrix * vec4(localPos, 1.0);
  vUv = uv;
  vWorldPos = wp.xyz;
  vAngDir = dirXZ;
  vArchH = h;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const EJECTA_CURTAIN_PRO_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vWorldPos;
in vec3 vNormal;
in vec2 vAngDir;
in float vArchH;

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

void main() {
  float life = clamp(uLifeFrac, 0.0, 1.0);
  if (life >= 0.999) discard;

  float h = clamp(vArchH, 0.0, 1.0); // 0 = crater lip, 1 = ballistic tips
  vec2 cDir = normalize(vAngDir + vec2(1e-6, 0.0));
  float ang = atan(cDir.y, cDir.x);

  // Seamless integer-harmonic azimuthal plumes around full 360-degree curtain
  float fingerHarm = 0.50
    + 0.22 * sin(ang * 7.0 + uSeed * 2.1 + sin(ang * 3.0 - uSeed) * 1.4)
    + 0.16 * cos(ang * 13.0 - uSeed * 3.7 + h * 1.8)
    + 0.12 * sin(ang * 21.0 + uSeed * 5.3 - life * 2.6);

  // Seam-free cylindrical texture sampling stretched vertically along ballistic trajectories
  vec2 seedOff = vec2(uSeed * 0.17, -uSeed * 0.11);
  float nMacro = texture(uFoamTex, cDir * 0.95 + seedOff + vec2(0.0, -h * 0.85 + life * 0.55)).r;
  float nStreak = texture(uFoamTex, cDir * 2.35 - seedOff + vec2(h * 0.35, -h * 2.10 + life * 1.25 + uTime * 0.03)).r;
  float nFine = texture(uFoamTex, cDir * 4.85 + seedOff * 1.7 + vec2(-h * 0.28, -h * 3.85 + life * 1.85)).r;
  float nVert = texture(uFoamTex, vec2(cDir.x * 1.8 + cDir.y * 1.1, h * 3.2 - life * 1.65) + seedOff * 0.6).r;

  float clodTex = nMacro * 0.34 + nStreak * 0.32 + nFine * 0.18 + nVert * 0.16;

  // Ragged porous clod ribbons tapering smoothly to delicate ochre-ash mist tendrils at tips
  float fingerHeight = clamp(fingerHarm + (nMacro - 0.5) * 0.36 + (nStreak - 0.5) * 0.18, 0.18, 0.99);
  float tipMask = 1.0 - smoothstep(fingerHeight * 0.30, fingerHeight, h);
  // Dusty soft lower roll-off seats the curtain smoothly into the crater lip
  float baseMask = smoothstep(0.0, 0.095, h);
  float porosity = mix(0.16, 0.34, h);
  float clodMask = smoothstep(porosity, 0.72, clodTex + (1.0 - h) * 0.34);
  float wispTips = smoothstep(0.32, 0.82, nFine * 0.55 + nStreak * 0.45) * smoothstep(0.35, 0.85, h) * 0.48;
  float density = max(clodMask, wispTips * tipMask);

  // Strictly reaches alpha = 0 by uLifeFrac = 1.0
  float env = smoothstep(0.0, 0.06, life) * pow(max(1.0 - life, 0.0), 1.45);
  float alpha = clamp(baseMask * tipMask * density * env * min(uStrength, 1.6) * 0.94, 0.0, 0.92);
  if (alpha <= 0.004) discard;

  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 sunL = normalize(vec3(0.68, 0.42, -0.62));
  float sunWrap = 0.24 + 0.76 * clamp(dot(n, sunL) * 0.55 + 0.45, 0.0, 1.0);

  // Subtle backlit translucency through thin wispy ochre-ash mist tips
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float backLight = pow(clamp(dot(-viewDir, sunL), 0.0, 1.0), 3.0) * smoothstep(0.30, 0.92, h) * (1.0 - clodMask * 0.45);

  // Heavy dark wet basalt/soil clods near base tapering into sunlit ochre-ash mist tendrils
  vec3 rockDark = uDustColor * 0.16;
  vec3 midLoam  = uDustColor * 0.74;
  vec3 tipMist  = uDustColor * 1.32 + vec3(0.10, 0.08, 0.06);
  vec3 col = mix(rockDark, midLoam, smoothstep(0.05, 0.46, h * 0.65 + clodTex * 0.35));
  col = mix(col, tipMist, smoothstep(0.42, 0.95, h * 0.75 + nFine * 0.25));
  col *= sunWrap;
  col += tipMist * backLight * 0.42;

  // Blazing molten crater-throat bounce illuminating the base & interior underside when uHeat > 0.25
  if (uHeat > 0.25 && h < 0.48) {
    float innerBoost = gl_FrontFacing ? 0.78 : 1.45;
    float throat = pow(1.0 - smoothstep(0.0, 0.46, h), 1.65);
    float heatEnv = smoothstep(0.25, 0.95, uHeat) * (1.0 - smoothstep(0.18, 0.92, life));
    float gapGlow = 0.38 + 1.05 * (1.0 - clodTex);
    col += uEmberColor * throat * heatEnv * gapGlow * innerBoost * 3.1;
  } else if (uHeat > 0.005 && h < 0.36) {
    float throat = pow(1.0 - smoothstep(0.0, 0.35, h), 1.75);
    float heatEnv = uHeat * (1.0 - smoothstep(0.22, 0.92, life));
    col += uEmberColor * throat * heatEnv * (0.42 + 0.78 * (1.0 - clodTex)) * 1.8;
  }

  col += uBlastColor * (uBlastIntensity * 0.24 * (1.0 - h * 0.55));
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// GPU-Instanced Ballistic Rock / Clod / Molten Slag Debris Shards
// ============================================================================
export const DEBRIS_PRO_VS = /* glsl */ `
precision highp float;

in vec3 aOrigin;
in vec3 aVel;
in vec4 aMeta; // spawnDelaySec, lifetimeSec, scale, heat01
in vec4 aSpin; // axisX, axisY, axisZ, angSpeedRad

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
  float expDrag = exp(-drag * tPos);
  float travel = (1.0 - expDrag) / drag;
  // Continuous ballistic drop: gravity keeps pulling chunks cleanly downward even after drag slows aVel
  vec3 center = aOrigin + aVel * travel + vec3(0.0, -0.5 * grav * tPos * tPos, 0.0);

  float lifeLeft = max(life - t, 0.0);
  float birthFade = smoothstep(0.0, 0.035, t);
  float lifeFade = smoothstep(0.0, 0.18, lifeLeft / life);
  float groundFade = (uAirMode < 0.5)
    ? smoothstep(uFloorY - max(baseScale, 0.05), uFloorY + max(baseScale * 0.15, 0.01), center.y)
    : 1.0;
  float effScale = baseScale * birthFade * lifeFade * groundFade;

  bool dead = (t <= 0.0) || (t >= life) || (effScale <= 0.0005) || (uAirMode < 0.5 && center.y < uFloorY - baseScale);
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

  // Rodrigues tumbling rotation around aSpin.xyz by aSpin.w * t
  float axisLen = length(aSpin.xyz);
  vec3 k = axisLen > 1e-4 ? (aSpin.xyz / axisLen) : vec3(0.0, 1.0, 0.0);
  float ang = aSpin.w * t;
  float c = cos(ang);
  float s = sin(ang);

  vec3 pScaled = position * effScale;
  vec3 pRot = pScaled * c + cross(k, pScaled) * s + k * dot(k, pScaled) * (1.0 - c);
  vec3 nRot = normal * c + cross(k, normal) * s + k * dot(k, normal) * (1.0 - c);

  // Subtle dusty velocity-aligned trailing scale-stretch right after hyper-velocity launch (t < 0.28s)
  vec3 instVel = aVel * expDrag + vec3(0.0, -grav * tPos, 0.0);
  float spd = length(instVel);
  vec3 vDir = spd > 1e-4 ? (instVel / spd) : vec3(0.0, 1.0, 0.0);
  float launchWin = 1.0 - smoothstep(0.04, 0.28, t);
  float speedGate = smoothstep(18.0, 52.0, spd);
  float stretchAmt = launchWin * speedGate;

  float alongV = dot(pRot, vDir);
  float dNorm = alongV / max(effScale * 0.55, 1e-4);
  float tailFrac = smoothstep(0.18, -0.70, dNorm);
  float tailPull = tailFrac * stretchAmt * min(effScale * 2.4, 3.2);
  vec3 pStretched = pRot - vDir * tailPull;
  // Slight transverse pinch only along the trailing streak so shards keep solid mass
  vec3 perp = pStretched - vDir * dot(pStretched, vDir);
  pStretched -= perp * (tailFrac * stretchAmt * 0.24);

  vec3 nTmp = nRot - vDir * dot(nRot, vDir) * (tailFrac * stretchAmt * 0.52);
  float nTmpLen = length(nTmp);
  vec3 nStretched = nTmpLen > 1e-4 ? (nTmp / nTmpLen) : nRot;

  vec3 wp = center + pStretched;
  float rawHeat = clamp(aMeta.w, 0.0, 1.0);
  // Fast cooling so flying rocks quickly read as dense solid dark basalt/earth clods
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

  // Crisp procedural angular micro-facet perturbation from object-space grain derivatives
  vec3 dPx = dFdx(vWorldPos);
  vec3 dPy = dFdy(vWorldPos);
  vec3 tVec = cross(dPy, baseN);
  vec3 bVec = cross(baseN, dPx);
  float det = dot(dPx, tVec);
  float hFacet = floor(g1 * 3.0) * 0.25 + g2 * 0.55 + g3 * 0.20;
  vec3 microGrad = abs(det) > 1e-6 ? ((tVec * dFdx(hFacet) + bVec * dFdy(hFacet)) / det) : vec3(0.0);
  vec3 n = normalize(baseN - microGrad * 0.42);

  // Matte heavy basalt/soil clod variation with dusty ochre clinging to upward faces (90%+ solid natural rock)
  vec3 mineralCol = uBaseColor * mix(0.54, 1.38, grain);
  float dustTop = smoothstep(0.22, 0.88, n.y) * smoothstep(0.28, 0.78, g1);
  vec3 albedo = mix(mineralCol, uBaseColor * 1.52 + vec3(0.055, 0.044, 0.030), dustTop * 0.56);
  // Scorched matte charcoal crust on genuinely hot ejecta chunks
  if (vRawHeat > 0.42) {
    float moltenCrust = smoothstep(0.42, 0.78, vRawHeat);
    albedo = mix(albedo, vec3(0.045, 0.038, 0.034), moltenCrust * 0.65);
  }

  vec3 sunL = normalize(uSunDir);
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float nlSun = max(dot(n, sunL), 0.0);
  vec3 halfV = normalize(sunL + viewDir);
  float nh = max(dot(n, halfV), 0.0);
  // Sharp angular glint on fractured mineral facets
  float facetSpec = pow(nh, 18.0) * nlSun * smoothstep(0.45, 0.85, g2) * 0.20;

  vec3 skyBounce = vec3(0.145, 0.172, 0.210) * (0.48 + 0.52 * clamp(n.y, 0.0, 1.0));
  vec3 groundBounce = vec3(0.135, 0.104, 0.072) * (1.0 - clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 col = albedo * (skyBounce + groundBounce + vec3(0.76, 0.84, 0.92) * nlSun)
           + vec3(0.62, 0.76, 0.92) * facetSpec;

  // Dynamic blast point light illuminating flying ejecta clods
  if (uBlastIntensity > 0.001) {
    vec3 toBlast = uBlastPos - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    vec3 bL = toBlast / max(sqrt(d2), 1.0);
    float atten = 1.0 / (1.0 + d2 * 0.00018);
    col += albedo * uBlastColor * clamp(dot(n, bL) * 0.78 + 0.22, 0.0, 1.0) * atten * uBlastIntensity * 1.15;
  }

  // Subtle dusty motion-streak tail right after hyper-velocity launch (t < 0.28s)
  float tailMask = vTailFrac * vStretchAmt;
  if (tailMask > 0.02) {
    vec3 dustTrail = mix(uBaseColor * 1.12 + vec3(0.04, 0.032, 0.022), uEmberColor * 0.70, smoothstep(0.60, 0.95, vRawHeat) * smoothstep(0.48, 0.90, vHeat));
    col = mix(col, dustTrail, clamp(tailMask * 0.34, 0.0, 0.36));
  }

  // Tight narrow edge/fissure glints ONLY on genuinely molten chunks (vHeat > 0.48, modest HDR 1.3-2.2)
  if (vHeat > 0.48) {
    float heatFade = smoothstep(0.48, 0.92, vHeat);
    // Sparse broken hairline seam (~5-8% rock coverage instead of full-face foil web)
    float warpedG = dNoise3(pObj * 2.1 + vec3(g1 * 1.6, -g1 * 1.2, g1 * 0.9));
    float thinSeam = pow(smoothstep(0.84, 0.985, 1.0 - abs(warpedG * 2.0 - 1.0)), 2.2)
                   * smoothstep(0.54, 0.86, g1);
    float edgeGlint = pow(1.0 - max(dot(n, viewDir), 0.0), 4.0) * smoothstep(0.52, 0.88, g2) * 0.28;
    float glintMask = clamp(thinSeam * 1.15 + edgeGlint, 0.0, 1.0);
    float hdrGain = mix(1.30, 2.20, clamp(thinSeam * 1.25, 0.0, 1.0));
    col += uEmberColor * hdrGain * heatFade * glintMask;
  }

  fragColor = vec4(col, 1.0);
}
`;

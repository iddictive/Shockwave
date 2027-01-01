// WebGL2 / GLSL 300 es volumetric explosion, storm-cloud sky, Gerstner ocean,
// cliff surf, ship wake, and linear HDR bloom + ACES composite shaders.

export const FULLSCREEN_BLIT_VS = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Linear HDR copy pass (sceneRT -> hdrRT) without tonemapping so volumes blend in true HDR
export const HDR_COPY_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSceneTex;
void main() {
  fragColor = texture(uSceneTex, vUv);
}
`;

// Final pass: selective bright-core HDR bloom + single ACES Filmic + subtle vignette + sRGB
export const FULLSCREEN_BLIT_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSceneTex;
uniform vec2 uTexelSize;
uniform float uExposure;

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 bloomSample(vec2 uv) {
  vec3 c = texture(uSceneTex, uv).rgb;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // Only ultra-bright plasma cores & supersonic lances bloom (keeps smoke & spray crisp!)
  float mask = smoothstep(2.25, 5.20, lum);
  return min(c * mask, vec3(7.0));
}

void main() {
  vec3 base = texture(uSceneTex, vUv).rgb;

  // Multi-radius soft optical glare kernel
  vec2 t1 = uTexelSize * 3.5;
  vec2 t2 = uTexelSize * 9.0;
  vec2 t3 = uTexelSize * 19.0;
  vec3 b = vec3(0.0);
  b += bloomSample(vUv) * 0.18;
  b += (bloomSample(vUv + vec2(t1.x, 0.0)) + bloomSample(vUv - vec2(t1.x, 0.0))
      + bloomSample(vUv + vec2(0.0, t1.y)) + bloomSample(vUv - vec2(0.0, t1.y))) * 0.095;
  b += (bloomSample(vUv + vec2(t2.x, t2.y)) + bloomSample(vUv + vec2(-t2.x, t2.y))
      + bloomSample(vUv + vec2(t2.x, -t2.y)) + bloomSample(vUv + vec2(-t2.x, -t2.y))) * 0.065;
  b += (bloomSample(vUv + vec2(t3.x, 0.0)) + bloomSample(vUv - vec2(t3.x, 0.0))
      + bloomSample(vUv + vec2(0.0, t3.y)) + bloomSample(vUv - vec2(0.0, t3.y))) * 0.045;

  vec3 hdr = base + b * 0.28;
  vec3 mapped = acesFilm(hdr * uExposure);

  // Subtle cinematic edge vignette (keeps center crisp and frames horizon/explosions)
  vec2 q = vUv * 2.0 - 1.0;
  float vig = 1.0 - smoothstep(0.68, 1.48, dot(q, q)) * 0.22;
  mapped *= vig;

  // Single linear -> sRGB encode
  mapped = pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.2));
  fragColor = vec4(mapped, 1.0);
}
`;

// Shared procedural storm-cloud sky function (linear HDR radiance) used by Sky Dome and Ocean Fresnel Reflection
const STORM_SKY_GLSL = /* glsl */ `
float skyHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float skyValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = skyHash21(i);
  float b = skyHash21(i + vec2(1.0, 0.0));
  float c = skyHash21(i + vec2(0.0, 1.0));
  float d = skyHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float skyFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; ++i) {
    v += a * skyValueNoise(p);
    p = rot * p * 2.07 + vec2(13.1, 7.7);
    a *= 0.48;
  }
  return v;
}

vec3 evalStormSky(vec3 dir, float timeSec, vec3 sunDir, vec3 blastDir, vec3 blastColor, float blastIntensity) {
  vec3 d = normalize(dir);
  float h = clamp(d.y, 0.0, 1.0);

  // Brooding North Atlantic storm-slate palette: high contrast, crisp silver-blue break, dark zenith
  vec3 horizonCol = vec3(0.068, 0.098, 0.138);
  vec3 midCol     = vec3(0.025, 0.039, 0.058);
  vec3 zenithCol  = vec3(0.010, 0.016, 0.026);
  vec3 baseSky = mix(horizonCol, midCol, smoothstep(0.0, 0.24, h));
  baseSky = mix(baseSky, zenithCol, smoothstep(0.18, 0.82, h));

  // Crisp silver-blue storm break behind the clouds (pole-safe at zenith/nadir, zero cone singularity!)
  vec3 sDir = normalize(sunDir);
  float sunCos = max(dot(d, sDir), 0.0);
  float horizLen = length(d.xz);
  vec2 horizDir = horizLen > 1e-4 ? (d.xz / horizLen) : vec2(0.0);
  float azMask = smoothstep(0.02, 0.24, horizLen) * smoothstep(-0.06, 0.06, d.y);
  float breakAz = max(dot(horizDir, normalize(sDir.xz + vec2(1e-5))), 0.0) * azMask;
  vec3 breakGlow = vec3(0.19, 0.31, 0.48) * (pow(breakAz, 3.0) * exp(-h * 3.1) * 0.96 + pow(sunCos, 20.0) * 0.42 * smoothstep(-0.06, 0.08, d.y));
  baseSky += breakGlow;

  // Dramatic layered thundercloud deck with lit undersides
  float proj = 1.0 / (max(h, 0.0) + 0.16);
  vec2 cloudUV = d.xz * proj * 0.72 + vec2(timeSec * 0.005, -timeSec * 0.003);
  float c1 = skyFbm(cloudUV);
  float c2 = skyFbm(cloudUV * 2.3 + vec2(4.2, -3.7) + vec2(timeSec * 0.008, 0.0));
  float c3 = skyFbm(cloudUV * 4.8 + vec2(-9.1, 2.4));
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

  // Tight fiery blast bounce illuminating storm cloud undersides directly over detonation
  if (blastIntensity > 0.001) {
    vec3 bDir = normalize(blastDir);
    float bCos = max(dot(d, bDir), 0.0);
    float bAz = max(dot(horizDir, normalize(bDir.xz + vec2(1e-5))), 0.0) * azMask;
    float tightHalo = pow(bCos, 12.0) * 0.85 + pow(bCos, 34.0) * 1.15;
    float lowScatter = exp(-h * 7.2) * pow(bAz, 16.0) * 0.28;
    float cloudBounce = mix(0.32, 1.25, density * smoothstep(0.0, 0.14, h));
    baseSky += blastColor * (tightHalo + lowScatter) * cloudBounce * blastIntensity * 0.18;
  }

  // Smoothly darken lower hemisphere below horizon so looking down never exposes sky singularities
  baseSky = mix(baseSky, vec3(0.014, 0.024, 0.038), smoothstep(0.0, -0.22, d.y));
  return baseSky;
}
`;

export const SKY_VS = /* glsl */ `
out vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const SKY_FS = /* glsl */ `
precision highp float;
in vec3 vDir;
out vec4 fragColor;

uniform float uTime;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

${STORM_SKY_GLSL}

void main() {
  vec3 dir = normalize(vDir);
  vec3 blastDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));
  vec3 col = evalStormSky(dir, uTime, uSunDir, blastDir, uBlastColor, uBlastIntensity);
  fragColor = vec4(col, 1.0);
}
`;

// ============================================================================
// GLSL3 Gerstner Storm Ocean Shader
// ============================================================================
export const OCEAN_VS = /* glsl */ `
attribute float aFoam;
attribute float aWaveLoad;
attribute float aSteepness;

out vec3 vWorldPos;
out vec2 vWorldXZ;
out vec3 vNormal;
out float vFoam;
out float vWaveLoad;
out float vSteepness;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldXZ = wp.xz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vFoam = aFoam;
  vWaveLoad = aWaveLoad;
  vSteepness = aSteepness;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const OCEAN_FS = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec2 vWorldXZ;
in vec3 vNormal;
in float vFoam;
in float vWaveLoad;
in float vSteepness;

out vec4 fragColor;

uniform float uTime;
uniform vec3 uEye;
uniform vec3 uSunDir;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform float uBlastRadius;
uniform float uWindSpeed;
uniform sampler2D uFoamTex;
uniform float uFogDensity;
uniform float uRainIntensity;
uniform float uRainPhase;
uniform float uMarineAerosol;

${STORM_SKY_GLSL}

uint antiTilingHash(ivec2 cell, uint seed) {
  uint h = seed ^ (uint(cell.x) * 0x9e3779b9u) ^ (uint(cell.y) * 0x85ebca6bu);
  h ^= h >> 16u;
  h *= 0x7feb352du;
  h ^= h >> 15u;
  return h;
}

vec2 antiTilingLinear(uint h, vec2 value) {
  vec2 result = value;
  switch (h & 3u) {
    case 1u: result = vec2(-value.y, value.x); break;
    case 2u: result = -value; break;
    case 3u: result = vec2(value.y, -value.x); break;
    default: break;
  }
  if ((h & 4u) != 0u) result.x = -result.x;
  if ((h & 8u) != 0u) result.y = -result.y;
  return result;
}

vec2 antiTilingUV(vec2 uv, uint h) {
  return antiTilingLinear(h, uv) +
         vec2(float((h >> 8u) & 255u), float((h >> 16u) & 255u)) / 256.0;
}

vec4 antiTilingSampleTap(sampler2D tex, vec2 uv, vec2 origDdx, vec2 origDdy, uint h) {
  return textureGrad(tex, antiTilingUV(uv, h),
                     antiTilingLinear(h, origDdx),
                     antiTilingLinear(h, origDdy));
}

vec4 antiTilingSampleNatural(sampler2D tex, vec2 uv, uint seed) {
  vec2 origDdx = dFdx(uv);
  vec2 origDdy = dFdy(uv);
  vec2 centered = uv - 0.5;
  ivec2 cell = ivec2(floor(centered));
  vec2 weight = smoothstep(0.0, 1.0, fract(centered));
  vec4 lower = mix(
      antiTilingSampleTap(tex, uv, origDdx, origDdy, antiTilingHash(cell, seed)),
      antiTilingSampleTap(tex, uv, origDdx, origDdy, antiTilingHash(cell + ivec2(1, 0), seed)),
      weight.x);
  vec4 upper = mix(
      antiTilingSampleTap(tex, uv, origDdx, origDdy, antiTilingHash(cell + ivec2(0, 1), seed)),
      antiTilingSampleTap(tex, uv, origDdx, origDdy, antiTilingHash(cell + ivec2(1, 1), seed)),
      weight.x);
  return mix(lower, upper, weight.y);
}

vec2 seaNoiseHash22(ivec2 p) {
  uvec2 q = uvec2(p) * uvec2(1597334677u, 3812015801u);
  q = (q ^ q.yx) * uvec2(1597334677u, 3812015801u);
  q ^= q >> 15u;
  return vec2(q & 0x00ffffffu) * (1.0 / 16777216.0) * 2.0 - 1.0;
}

vec3 seaGradNoiseD(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  ivec2 ip = ivec2(i);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = seaNoiseHash22(ip);
  vec2 gb = seaNoiseHash22(ip + ivec2(1, 0));
  vec2 gc = seaNoiseHash22(ip + ivec2(0, 1));
  vec2 gd = seaNoiseHash22(ip + ivec2(1, 1));
  float va = dot(ga, f);
  float vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0));
  float vd = dot(gd, f - vec2(1.0, 1.0));
  float k0 = va;
  float k1 = vb - va;
  float k2 = vc - va;
  float k3 = va - vb - vc + vd;
  float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  vec2 grad = ga + (gb - ga) * u.x + (gc - ga) * u.y + (ga - gb - gc + gd) * (u.x * u.y)
            + du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val * 1.4, grad * 1.4);
}

vec3 evalOceanMicroNormal(vec2 worldXZ, vec3 macroN, float timeSec, float windFactor, float dist, out float crestChop, out float variance) {
  float fx = length(dFdx(worldXZ));
  float fz = length(dFdy(worldXZ));
  float aniso = sqrt(min(fx, fz) * clamp(max(fx, fz), min(fx, fz), min(fx, fz) * 4.5));

  float fBroad = 1.0 - smoothstep(14.0, 82.0, aniso);
  float fMid   = 1.0 - smoothstep(4.0, 26.0, aniso);
  float fFine  = 1.0 - smoothstep(1.1, 7.2, aniso);
  float windAmp = mix(0.85, 1.48, windFactor);

  mat2 r0 = mat2(0.86, -0.51, 0.51, 0.86);
  mat2 r1 = mat2(0.64, -0.77, 0.77, 0.64);
  mat2 r2 = mat2(0.29, -0.96, 0.96, 0.29);
  mat2 r3 = mat2(-0.56, -0.83, 0.83, -0.56);

  vec2 p0 = r0 * worldXZ;
  vec2 p1 = r1 * worldXZ;
  vec2 p2 = r2 * worldXZ;
  vec2 p3 = r3 * worldXZ;

  vec3 n0 = seaGradNoiseD(vec2(p0.x * 0.048 - timeSec * 0.36, p0.y * 0.030 + timeSec * 0.12));
  vec3 n1 = seaGradNoiseD(vec2(p1.x * 0.11 + timeSec * 0.48, p1.y * 0.075 - timeSec * 0.22) + vec2(17.3, -9.1));
  vec3 n2 = seaGradNoiseD(vec2(p2.x * 0.26 - timeSec * 0.72, p2.y * 0.18 + timeSec * 0.38) + vec2(-5.4, 21.7));
  vec3 n3 = seaGradNoiseD(vec2(p3.x * 0.62 - timeSec * 1.05, p3.y * 0.52 + timeSec * 0.58) + vec2(3.1, 14.8));
  vec3 n4 = seaGradNoiseD(vec2(p1.x * 1.38 + timeSec * 1.45, p1.y * 1.12 - timeSec * 0.78) + vec2(-11.7, 6.4));

  vec2 slope = vec2(0.0);
  slope += (transpose(r0) * n0.yz) * (0.118 * fBroad);
  slope += (transpose(r1) * n1.yz) * (0.124 * fBroad);
  slope += (transpose(r2) * n2.yz) * (0.105 * fMid);
  slope += (transpose(r3) * n3.yz) * (0.078 * fFine);
  slope += (transpose(r1) * n4.yz) * (0.048 * fFine);
  slope *= windAmp;

  float distFade = 1.0 - 0.48 * smoothstep(260.0, 1400.0, dist);
  slope *= distFade;

  crestChop = clamp((n0.x * 0.34 + n1.x * 0.38 + n2.x * 0.28) * 0.5 + 0.5, 0.0, 1.0);
  variance = (1.0 - fMid) * 0.50 + (1.0 - fFine) * 0.50;

  return normalize(vec3(macroN.x - slope.x, max(macroN.y, 0.30), macroN.z - slope.y));
}

// Port of Corsairs seaRainImpactSlope: expanding capillary meniscus ripples on the ocean surface.
vec2 seaRainImpactSlope(vec2 worldXZ, float phase, uint salt, float footprint) {
  const float spacing = 1.1;
  vec2 cell = floor(worldXZ / spacing);
  vec2 local = worldXZ - cell * spacing;
  uvec2 key = uvec2(ivec2(cell));
  uint h = key.x * 0x8da6b343u ^ key.y * 0xd8163841u ^ salt;
  h ^= h >> 16u; h *= 0x7feb352du; h ^= h >> 15u; h *= 0x846ca68bu; h ^= h >> 16u;
  vec2 center = (vec2(float(h & 65535u), float(h >> 16u)) / 65535.0 * 0.34 + 0.33) * spacing;
  float age = fract(phase + float((h >> 8u) & 65535u) / 65535.0);
  vec2 delta = local - center;
  float radius = length(delta);
  float q = radius - (0.026 + 0.275 * age);
  const float width = 0.036;
  const float k = 58.0;
  float w2 = width * width + 0.20 * footprint * footprint;
  float env = exp(-q * q / w2) * (width * inversesqrt(w2));
  float life = smoothstep(0.0, 0.11, age) * (1.0 - smoothstep(0.30, 1.0, age));
  float packet = k * cos(q * k) - 2.0 * q / w2 * sin(q * k);
  float edge = 1.0 - smoothstep(0.305, 0.35, radius);
  return (delta / max(radius, 0.001)) * (0.0022 * life * env * packet * edge);
}

float seaFresnel(float cosine) {
  float g = 1.0 - clamp(cosine, 0.0, 1.0);
  float g2 = g * g;
  return 0.02037 + 0.97963 * g2 * g2 * g;
}

float seaGGXDistribution(float nh, float rough) {
  float a = rough * rough;
  float a2 = a * a;
  float denom = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * denom * denom, 1e-5);
}

// Anti-tiled lacy Voronoi foam + wind streaks driven by both blast foam and Gerstner steepness
vec4 evalLacyFoam(vec2 worldXZ, vec3 macroN, float blastFoam, float gerstnerSteep, float windFactor, float dist, float timeSec) {
  // Primary cellular blast & breaking-crest foam
  float scale = mix(11.0, 15.5, smoothstep(80.0, 320.0, dist));
  vec2 windDir = normalize(vec2(0.86, 0.51));
  vec2 uv = worldXZ / scale + windDir * (timeSec * 0.028 * (0.6 + windFactor));

  vec2 bend = vec2(
    texture(uFoamTex, uv * 0.117 + vec2(0.371, 0.619)).r,
    texture(uFoamTex, uv * 0.193 + vec2(0.733, 0.127)).r
  ) - 0.5;
  uv += bend * 1.15;
  uv += vec2(sin(uv.y * 0.43 + sin(uv.x * 0.17)), sin(uv.x * 0.37 + sin(uv.y * 0.19))) * 0.72;

  vec4 pat = antiTilingSampleNatural(uFoamTex, uv, 0x5453554eu);
  float finePat = antiTilingSampleNatural(uFoamTex, uv * 2.35 + bend * 0.6, 0x4e55434cu).r;

  // Elongated wind-aligned foam streaks (Langmuir rows) stretching off breaking crests
  vec2 streakUV = vec2(dot(worldXZ, windDir) * 0.018 - timeSec * 0.022, dot(worldXZ, vec2(-windDir.y, windDir.x)) * 0.14);
  float streakNoise = seaGradNoiseD(streakUV * 3.8).x * 0.5 + 0.5;
  float streakMask = smoothstep(0.56, 0.88, streakNoise) * smoothstep(0.18, 0.72, gerstnerSteep + blastFoam * 0.8) * (1.0 - smoothstep(140.0, 520.0, dist));

  // Combine breaking surge wall foam + real Gerstner crest compression whitecaps
  float crestMask = smoothstep(0.28, 0.80, gerstnerSteep) * (0.48 + 0.52 * windFactor) * (1.0 - smoothstep(220.0, 820.0, dist));
  float combined = clamp(max(blastFoam * 1.18, max(crestMask * 0.82, streakMask * 0.44)), 0.0, 1.0);
  if (combined <= 0.01) return vec4(0.0);

  // Crisp lacy Voronoi bubble-web thresholding (NO flat pale solid grey blanket!)
  float lace = pat.r * 0.74 + finePat * 0.42;
  float feather = max(0.06, fwidth(lace) * 1.15);
  float threshold = mix(0.76, 0.26, combined);
  float webCov = smoothstep(threshold, threshold + feather + 0.10, lace);
  float denseCrest = smoothstep(0.54, 0.96, blastFoam) * smoothstep(0.22, 0.68, pat.r) * 0.62;
  float alpha = clamp(max(webCov * (0.36 + 0.54 * combined), denseCrest), 0.0, 0.90);

  float illum = 0.66 + 0.34 * clamp(macroN.y, 0.0, 1.0);
  return vec4(vec3(illum), alpha);
}

void main() {
  vec3 toEye = uEye - vWorldPos;
  float dist = length(toEye);
  vec3 eye = toEye / max(dist, 1e-4);
  vec3 macroN = normalize(vNormal);
  float windFactor = clamp(uWindSpeed / 20.0, 0.0, 1.2);

  float crestChop;
  float roughVar;
  vec3 n = evalOceanMicroNormal(vWorldXZ, macroN, uTime, windFactor, dist, crestChop, roughVar);

  // Subtle rain-impact capillary meniscus rings across nearby storm sea
  float rainReturn = 0.0;
  if (uRainIntensity > 0.01 && dist < 130.0) {
    float fp = max(length(dFdx(vWorldXZ)), length(dFdy(vWorldXZ)));
    float rStrength = clamp(uRainIntensity, 0.0, 1.0) * (1.0 - smoothstep(0.08, 0.28, fp)) * (1.0 - smoothstep(42.0, 130.0, dist));
    if (rStrength > 0.002) {
      vec2 rs = seaRainImpactSlope(vWorldXZ, uRainPhase, 0x5241494eu, fp);
      vec2 rot = vec2(0.8 * vWorldXZ.x - 0.6 * vWorldXZ.y, 0.6 * vWorldXZ.x + 0.8 * vWorldXZ.y);
      vec2 rs2 = seaRainImpactSlope(rot, uRainPhase + 0.37, 0x44524f50u, fp);
      rs += vec2(0.8 * rs2.x + 0.6 * rs2.y, -0.6 * rs2.x + 0.8 * rs2.y);
      rs = clamp(rs, vec2(-0.18), vec2(0.18)) * rStrength;
      n = normalize(vec3(n.x - rs.x, n.y, n.z - rs.y));
      rainReturn = 0.08 * clamp(dot(rs, rs) * 95.0, 0.0, 1.0);
    }
  }

  // Deep brooding storm ocean palette + translucent teal-emerald subsurface crest scatter
  float hNorm = clamp((vWorldPos.y + 4.5) / 15.0, 0.0, 1.0);
  float steep = clamp(vSteepness + vWaveLoad * 0.85, 0.0, 1.2);
  vec3 deepTrough = vec3(0.003, 0.014, 0.032);
  vec3 midBody    = vec3(0.008, 0.034, 0.064);
  vec3 crestTeal  = vec3(0.015, 0.105, 0.132);
  vec3 waterBody = mix(deepTrough, midBody, smoothstep(0.14, 0.78, hNorm * 0.58 + crestChop * 0.42));

  // Subsurface backlit glow through thin steep storm & blast wave crests
  vec3 sunL = normalize(uSunDir);
  float backSun = pow(clamp(dot(eye, -sunL + n * 0.6), 0.0, 1.0), 3.0);
  float sss = clamp(steep * 0.62 + vWaveLoad * 0.65, 0.0, 1.0) * (0.28 + 0.72 * backSun + 0.35 * smoothstep(0.55, 0.98, hNorm));
  waterBody = mix(waterBody, crestTeal, sss * 0.68);

  // Physically grounded Schlick Fresnel sky reflection (exact matching storm sky)
  float fresnel = clamp(seaFresnel(max(dot(n, eye), 0.0)) * 0.82, 0.03, 0.68);
  vec3 reflDir = reflect(-eye, n);
  reflDir.y = max(reflDir.y, 0.012);
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));
  vec3 skyRefl = evalStormSky(reflDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);

  // Cool silver-blue sun-break glint across steep Gerstner facets
  vec3 sunH = normalize(eye + sunL);
  float sunSpec = seaGGXDistribution(max(dot(n, sunH), 0.0), mix(0.12, 0.28, roughVar));
  vec3 sunGlint = vec3(0.62, 0.84, 1.05) * sunSpec * max(dot(n, sunL), 0.0) * 0.075;

  // Dynamic blast reflection + subsurface crest scatter tinted by actual detonation color
  vec3 blastRefl = vec3(0.0);
  vec3 blastDiffuse = vec3(0.0);
  if (uBlastIntensity > 0.001) {
    vec3 bCore = uBlastPos + vec3(0.0, max(12.0, uBlastRadius * 0.50), 0.0);
    vec3 toBlast = bCore - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    float bDist = sqrt(max(d2, 1.0));
    vec3 bL = toBlast / bDist;

    vec3 bH = normalize(eye + bL);
    float rough = clamp(0.14 + 0.14 * roughVar + 0.08 * windFactor, 0.12, 0.44);
    float ggx = seaGGXDistribution(max(dot(n, bH), 0.0), rough);
    float bF = seaFresnel(max(dot(eye, bH), 0.0));
    float rangeR = max(210.0, uBlastRadius * 5.6);
    float atten = 1.0 / (1.0 + d2 / (rangeR * rangeR * 0.25));
    float broadAtten = 1.0 / (1.0 + bDist / (rangeR * 0.72));

    vec3 bCap = uBlastPos + vec3(0.0, max(32.0, uBlastRadius * 1.15), 0.0);
    vec3 toCap = bCap - vWorldPos;
    float capDist = length(toCap);
    vec3 capL = toCap / max(capDist, 1.0);
    vec3 capH = normalize(eye + capL);
    float capGgx = seaGGXDistribution(max(dot(n, capH), 0.0), clamp(rough + 0.16, 0.24, 0.54));

    float nlBlast = clamp(dot(n, bL) * 0.78 + 0.22, 0.0, 1.0);
    float nlCap = clamp(dot(n, capL) * 0.78 + 0.22, 0.0, 1.0);

    vec3 fireCore = uBlastColor * 1.55 + vec3(0.28, 0.20, 0.08) * max(0.0, uBlastColor.r - uBlastColor.b);
    blastRefl = (fireCore * ggx * (0.36 + 2.5 * bF) * nlBlast * atten
              +  uBlastColor * capGgx * (0.24 + 1.45 * fresnel) * nlCap * broadAtten * 0.55)
              * uBlastIntensity * 0.88;

    float faceBlast = max(dot(n, bL), 0.0);
    blastDiffuse = uBlastColor * (faceBlast * 0.28 + 0.04) * broadAtten * uBlastIntensity * 0.52;
  }

  vec3 color = waterBody * (1.0 - fresnel * 0.56) + skyRefl * fresnel + sunGlint + blastRefl + blastDiffuse * 0.26;

  // Lacy anti-tiled Voronoi foam from BOTH blast surge wall AND real Gerstner crest steepness
  float combinedBlastFoam = max(vFoam, smoothstep(0.14, 0.62, vWaveLoad) * 0.90);
  vec4 foam = evalLacyFoam(vWorldXZ, macroN, combinedBlastFoam, clamp(vSteepness + crestChop * 0.32, 0.0, 1.0), windFactor, dist, uTime);
  if (foam.a > 0.002) {
    vec3 foamBase = mix(vec3(0.36, 0.48, 0.58), vec3(0.88, 0.94, 1.00), clamp(macroN.y * 0.75 + 0.25 * foam.r, 0.0, 1.0));
    vec3 foamTint = foamBase + blastDiffuse * 0.58;
    color = mix(color, foamTint, foam.a);
  }

  // Seamless height-aware atmospheric marine aerosol horizon fog (coupled to Corsairs WeatherEngine)
  float rainMix = clamp((uMarineAerosol - 30e-6) / 240e-6, 0.0, 1.0);
  float scaleH = mix(200.0, 420.0, rainMix);
  float marineCol = (scaleH * scaleH) / ((scaleH + max(uEye.y, 0.0)) * (scaleH + max(vWorldPos.y, 0.0)));
  float aerosolFactor = uMarineAerosol * mix(marineCol, 1.0, mix(0.40, 0.75, rainMix));
  float effFogDens = max(uFogDensity, aerosolFactor * 4.2 + 0.00042);
  float fogFactor = 1.0 - exp(-pow(dist * effFogDens, 1.24));
  vec3 horizonDir = normalize(vec3(-eye.x, 0.0, -eye.z));
  vec3 fogCol = evalStormSky(horizonDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);
  color = mix(color, vec3(0.55, 0.65, 0.76), rainReturn);
  color = mix(color, fogCol, clamp(fogFactor, 0.0, 1.0));

  fragColor = vec4(color, 1.0);
}
`;

// ============================================================================
// Animated Coastal Breaking Whitewater Surf Ring (wraps volcanic basalt sea stacks)
// ============================================================================
export const CLIFF_SURF_VS = /* glsl */ `
out vec2 vUv;
out vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const CLIFF_SURF_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
in vec3 vWorldPos;
out vec4 fragColor;

uniform float uTime;
uniform sampler2D uFoamTex;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform vec3 uBlastPos;

void main() {
  // vUv.y: 0 = touching wet rock base, 1 = fading into storm sea
  float radial = vUv.y;
  float edgeIn = smoothstep(0.0, 0.14, radial);
  float edgeOut = 1.0 - smoothstep(0.28, 1.0, radial);

  // Pulsing surf wave surge rolling inward/outward against the rock face
  float pulse = 0.5 + 0.5 * sin(radial * 16.0 - uTime * 2.4 + vUv.x * 18.85);
  float surgeBand = smoothstep(0.18, 0.85, pulse) * (1.0 - radial * 0.55);

  vec2 fuv1 = vWorldPos.xz * 0.085 + vec2(uTime * 0.03, -uTime * 0.02);
  vec2 fuv2 = vWorldPos.xz * 0.19 - vec2(uTime * 0.02, uTime * 0.04);
  float n1 = texture(uFoamTex, fuv1).r;
  float n2 = texture(uFoamTex, fuv2).r;
  float lace = smoothstep(0.22, 0.76, n1 * 0.65 + n2 * 0.55 + surgeBand * 0.32);

  float alpha = clamp(edgeIn * edgeOut * (0.35 + 0.65 * surgeBand) * lace * 0.92, 0.0, 0.88);
  if (alpha <= 0.01) discard;

  float bDist = length(uBlastPos - vWorldPos);
  float bAtten = 1.0 / (1.0 + bDist * bDist * 0.00008);
  vec3 col = vec3(0.76, 0.85, 0.94) + uBlastColor * uBlastIntensity * bAtten * 0.22;
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Dynamic Destroyer Waterline Foam Collar & Bow Wave Wake
// ============================================================================
export const SHIP_WAKE_VS = /* glsl */ `
out vec2 vUv;
out vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const SHIP_WAKE_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
in vec3 vWorldPos;
out vec4 fragColor;

uniform float uTime;
uniform sampler2D uFoamTex;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform vec3 uBlastPos;

void main() {
  float radial = vUv.y; // 0 = hull waterline, 1 = outer wake edge
  float inner = smoothstep(0.0, 0.12, radial);
  float outer = 1.0 - smoothstep(0.22, 1.0, radial);
  float bowBoost = 0.72 + 0.48 * smoothstep(0.55, 1.0, cos(vUv.x * 6.28318));

  vec2 uv1 = vWorldPos.xz * 0.16 + vec2(0.0, -uTime * 0.22);
  vec2 uv2 = vWorldPos.xz * 0.31 + vec2(uTime * 0.06, -uTime * 0.14);
  float lace = smoothstep(0.20, 0.74, texture(uFoamTex, uv1).r * 0.65 + texture(uFoamTex, uv2).r * 0.55);

  float alpha = clamp(inner * outer * bowBoost * lace * 0.92, 0.0, 0.88);
  if (alpha <= 0.01) discard;

  float bDist = length(uBlastPos - vWorldPos);
  float bAtten = 1.0 / (1.0 + bDist * bDist * 0.00008);
  vec3 col = vec3(0.80, 0.89, 0.98) + uBlastColor * uBlastIntensity * bAtten * 0.26;
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Volumetric Raymarched Explosions (True Premultiplied Linear HDR Output!)
// ============================================================================
export const VOLUME_PROXY_VS = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMMON_GLSL = /* glsl */ `
#define saturate(x) clamp(x, 0.0, 1.0)

float ignNoise(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
}

float hashJitter(vec2 pixel) {
  return ignNoise(pixel);
}

vec2 intersectBox(vec3 origin, vec3 rayDir, vec3 lo, vec3 hi, float maxDist) {
  vec3 safeRay = mix(rayDir, vec3(1e-6), lessThan(abs(rayDir), vec3(1e-6)));
  vec3 inv = 1.0 / safeRay;
  vec3 a = (lo - origin) * inv;
  vec3 b = (hi - origin) * inv;
  vec3 tmin = min(a, b);
  vec3 tmax = max(a, b);
  float n = max(0.0, max(tmin.x, max(tmin.y, tmin.z)));
  float f = min(maxDist, min(tmax.x, min(tmax.y, tmax.z)));
  return vec2(n, f);
}

// Smooth periodic 4-channel 3D texture (wraps every 1.0 unit):
// R = smooth periodic value noise, G = cauliflower inverted-Worley billow, B = fine curl detail, A = Worley ridges
float billowFbm3(vec3 p, sampler3D noiseTex) {
  // Proper world-unit UV frequencies so crisp cauliflower knuckles fill every cloud!
  vec4 s0 = texture(noiseTex, p * 0.38);
  vec4 s1 = texture(noiseTex, p * 0.82 + vec3(0.37, 0.19, 0.53));
  vec4 s2 = texture(noiseTex, p * 1.75 + vec3(0.11, 0.71, 0.29));
  return s0.g * 0.52 + s1.g * 0.30 + s2.b * 0.18;
}

vec3 curlWarp3(vec3 p, sampler3D noiseTex, float amt) {
  vec3 a = texture(noiseTex, p * 0.32 + vec3(0.13, 0.41, 0.27)).rgb - 0.5;
  vec3 b = texture(noiseTex, p * 0.72 + a * 0.28 + vec3(0.61, 0.17, 0.83)).rgb - 0.5;
  return p + (a * 0.65 + b * 0.35) * amt;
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

// Physically inspired blackbody ramp: dark soot crimson -> molten amber -> blazing white-gold HDR
vec3 blackbodyRamp(float temp) {
  float t = clamp(temp, 0.0, 2.2);
  vec3 darkCrimson = vec3(1.15, 0.055, 0.004);
  vec3 fieryOrange = vec3(3.45, 0.68, 0.024);
  vec3 moltenAmber = vec3(4.95, 1.95, 0.24);
  vec3 whiteGold   = vec3(7.20, 5.15, 2.65);

  vec3 col = mix(darkCrimson, fieryOrange, smoothstep(0.08, 0.46, t));
  col = mix(col, moltenAmber, smoothstep(0.42, 0.92, t));
  col = mix(col, whiteGold, smoothstep(0.88, 1.65, t));
  return col;
}

vec3 unprojectWorld(vec2 uv, float depthVal, mat4 invVP) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 wp = invVP * ndc;
  return wp.xyz / max(abs(wp.w), 1e-6) * sign(wp.w);
}

void buildRayAndStop(
  vec2 fragXY, vec2 viewport, vec3 eye, mat4 invVP, sampler2D depthTex,
  out vec3 ray, out float stopDist, out vec2 uv
) {
  uv = fragXY / viewport;
  float sceneD = texture(depthTex, uv).r;
  vec3 farPt = unprojectWorld(uv, 1.0, invVP);
  ray = normalize(farPt - eye);
  if (sceneD < 0.99999) {
    vec3 hitPt = unprojectWorld(uv, sceneD, invVP);
    stopDist = max(0.0, dot(hitPt - eye, ray));
  } else {
    stopDist = 1.0e7;
  }
}
`;

// ============================================================================
// NUCLEAR_VOLUME_FS: White-gold incandescent plasma core inside crisp dark carbon
// cauliflower mushroom cloud + razor-thin Wilson shock condensation rim
// ============================================================================
export const NUCLEAR_VOLUME_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

out vec4 fragColor;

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
uniform float uSurface;   // 0=Sea, 1=Land, 2=Air
uniform float uShowShock; // 1.0 or 0.0
uniform float uExposure;

${COMMON_GLSL}

float softUnion(float a, float b, float k) {
  float h = saturate(0.5 + 0.5 * (b - a) / k);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// Returns vec2(density, thermalTemp) where thermalTemp drives stark blackbody-to-soot contrast
// Continuous power-law buoyant thermal climb, atmospheric anvil broadening, storm-wind shear,
// and natural mid-to-late maritime stem pinch-off & turbulent bottom-up breakup.
vec2 nuclearField(vec3 q, float age, vec4 variant, float surface) {
  vec3 contactPt = q;
  float safeAge = max(age, 0.001);

  float growth = 1.0 - exp(-safeAge * (1.35 + variant.y * 0.30));
  float height = 0.24 + (1.06 + variant.z * 0.14) * pow(safeAge, 0.72);
  float spread = 0.20 + growth * (0.94 + variant.w * 0.14) + 0.19 * pow(safeAge, 0.86);

  vec2 windDir = normalize(vec2(0.86, 0.51));
  vec2 windShear = windDir * (0.042 * max(q.y, 0.0) * pow(safeAge, 0.92));
  vec3 qs = vec3(q.x - windShear.x, q.y, q.z - windShear.y);
  qs.xz *= vec2(0.94 + variant.x * 0.14, 1.06 - variant.x * 0.14);

  float radial = length(qs.xz);
  float capY = qs.y - height;
  float rollRadius = spread * 0.66;
  vec2 roll = vec2(radial - rollRadius, capY);

  // Toroidal buoyant vortex curl coordinates
  float capMask = smoothstep(-0.14, 0.36, capY + spread * 0.34);
  float rollWeight = capMask * exp(-dot(roll, roll) / max(spread * spread * 0.30, 0.07));
  float riseDrift = height * 0.46 + safeAge * 0.28;
  vec3 flow = vec3(qs.x, qs.y - riseDrift, qs.z);
  float turn = safeAge * 0.46 + 0.36 * (1.0 - exp(-safeAge * 0.90));
  vec2 rolled = vec2(cos(turn) * roll.x - sin(turn) * roll.y, sin(turn) * roll.x + cos(turn) * roll.y);
  vec2 safeXZ = radial > 1e-4 ? (qs.xz / radial) : vec2(1.0, 0.0);
  flow.y += rollWeight * (rolled.y - roll.y) * 0.34;
  flow.xz += safeXZ * (rollWeight * ((rolled.x - roll.x) * 0.34 - growth * 0.20));

  // Domain-warped 3-octave cauliflower FBM curl turbulence (crisp knuckles, zero blurry blobs!)
  vec3 identity = (variant.xyz - 0.5) * 4.5;
  vec3 warped = curlWarp3(flow * 1.12 + identity, uNoiseTex, 0.36 + 0.14 * growth);
  float billow = billowFbm3(warped * 1.14, uNoiseTex);
  float ridge  = texture(uNoiseTex, warped * 0.72 + vec3(0.0, -safeAge * 0.12, 0.0)).a;
  float churn  = (billow - 0.46) * 0.56 + (ridge - 0.48) * 0.22;

  // Angular asymmetric lobes around mushroom rim
  vec2 axis = qs.xz / max(radial, 0.001);
  vec2 axis2 = vec2(axis.x * axis.x - axis.y * axis.y, 2.0 * axis.x * axis.y);
  vec2 axis3 = vec2(axis.x * (axis2.x - 2.0 * axis.y * axis.y), axis.y * (2.0 * axis2.x + axis.x * axis.x));
  float lobes = dot(axis2, vec2(variant.x - 0.5, variant.y - 0.5) * 0.18)
              + dot(axis3, vec2(variant.z - 0.5, variant.w - 0.5) * 0.14);

  // Full towering convective anvil cap + lush rolling vortex torus skirt
  float anvilFlat = 1.0 - 0.18 * smoothstep(2.4, 6.2, safeAge);
  float torusR = (0.11 + growth * 0.34 + 0.035 * pow(safeAge, 0.75)) * (1.0 + lobes);
  float vortexTorus = length(vec2(radial - rollRadius, capY + 0.06 * growth)) - torusR;
  float crownH = (0.18 + growth * 0.56 + 0.045 * pow(safeAge, 0.70)) * anvilFlat;
  float head = (length(vec3(qs.x / spread, capY / crownH, qs.z / spread)) - 1.0 - lobes * 0.22) * spread;
  float airCloud = softUnion(head, vortexTorus, 0.24);
  float ball = length(qs - vec3(0.0, 0.38 * growth, 0.0)) - (0.13 + growth * 0.84);
  float cloud = mix(ball, airCloud, smoothstep(0.32, 1.45, safeAge));

  float stemMask = 0.0;
  float skirtMask = 0.0;
  float stemErode = 1.0;
  float wilsonMask = 0.0;
  if (surface < 1.5) {
    bool water = surface < 0.5;
    float together = smoothstep(0.10, 1.05, safeAge);
    float crownY = mix(0.28 + 0.16 * growth, height, together);
    float pinch = smoothstep(1.85, 5.40, safeAge);
    float wakeBottom = mix(-0.02, max(0.08, height * 0.36), pinch);
    float wakeT = saturate((qs.y - wakeBottom) / max(crownY - wakeBottom, 0.14));
    float baseFlare = (1.0 - smoothstep(0.0, water ? 0.30 : 0.36, max(qs.y, 0.0))) * (water ? 0.26 : 0.38) * growth * (1.0 - pinch * (water ? 0.85 : 0.62));
    float stemProfile = mix(1.0 - 0.14 * sin(wakeT * 3.14159), 0.38 + 0.62 * pow(wakeT, 0.85), pinch);
    float stemR = (0.14 + 0.08 * wakeT) * stemProfile * (0.72 + 0.32 * growth) + baseFlare;
    vec2 sway = vec2(sin(qs.y * 2.6 - safeAge * 0.45 + variant.y * 6.28), cos(qs.y * 3.2 - safeAge * 0.36 + variant.z * 6.28)) * (0.045 + 0.04 * pinch);
    float stem = max(length(qs.xz - sway) - stemR, max(wakeBottom - qs.y, qs.y - crownY));
    cloud = mix(ball, softUnion(airCloud, stem, 0.18), smoothstep(0.14, 0.85, safeAge));

    float lowerStemBand = smoothstep(wakeBottom - 0.10, wakeBottom + 0.15, qs.y) * (1.0 - smoothstep(crownY - 0.55, crownY - 0.10, qs.y));
    stemErode = 1.0 - pinch * lowerStemBand * (1.0 - smoothstep(0.0, 0.65, wakeT)) * (water ? 0.48 + 0.52 * (1.0 - billow) : 0.30 + 0.40 * (1.0 - billow));

    // Sea: compact whitewater-mist collar. Land: wide, tall continental base-surge dust skirt.
    float surgeSpread = water
      ? (0.28 + growth * 0.60 + 0.16 * pow(safeAge, 0.82))
      : (0.36 + growth * 0.90 + 0.30 * pow(safeAge, 0.84));
    float surgeH = water
      ? (0.14 + 0.055 * growth) * (1.0 - 0.45 * smoothstep(2.4, 6.2, safeAge))
      : (0.24 + 0.125 * growth) * (1.0 - 0.28 * smoothstep(3.4, 7.6, safeAge));
    float surgeFade = water
      ? (1.0 - smoothstep(2.8, 6.8, safeAge))
      : (1.0 - smoothstep(4.2, 8.8, safeAge));
    float surgeCenterY = water ? 0.04 : 0.095;
    float surgeDist = length(vec2((radial - surgeSpread * 0.52) / max(surgeSpread * (water ? 0.46 : 0.52), 0.1), (qs.y - surgeCenterY) / max(surgeH, 0.04))) - 1.0;
    float surgeLobe = water ? churn * 0.52 : churn * 0.64;
    skirtMask = (1.0 - smoothstep(-0.22, 0.24, surgeDist + surgeLobe)) * smoothstep(0.06, 0.48, safeAge) * smoothstep(-0.02, 0.05, contactPt.y) * surgeFade;
    if (!water) {
      // Secondary rolling outer dust apron outrunning the main surge torus
      float apronDist = length(vec2((radial - surgeSpread * 0.86) / max(surgeSpread * 0.34, 0.1), (qs.y - 0.05) / max(surgeH * 0.62, 0.04))) - 1.0;
      float apronMask = (1.0 - smoothstep(-0.18, 0.26, apronDist + churn * 0.58)) * smoothstep(0.18, 0.72, safeAge) * smoothstep(-0.02, 0.04, contactPt.y) * surgeFade;
      skirtMask = max(skirtMask, apronMask * 0.92);
    }
    stemMask = smoothstep(wakeBottom + 0.04, wakeBottom + 0.42, qs.y) * (1.0 - smoothstep(height - 0.18, height + 0.18, qs.y));

    // Subtle high-altitude Wilson moisture condensation cap hovering just above the anvil dome on land
    if (!water) {
      float wY = capY - (crownH * 0.94 + 0.08);
      float wR = radial / max(spread * 0.96, 0.16);
      float wBand = exp(-pow(wY / 0.085, 2.0)) * (1.0 - smoothstep(0.68, 1.08, wR));
      wilsonMask = wBand * smoothstep(0.45, 1.35, safeAge) * (1.0 - smoothstep(3.8, 7.6, safeAge)) * smoothstep(0.24, 0.70, billow);
    }
  }

  float disperse = 1.0 - smoothstep(6.2, 9.6, safeAge);
  float sdf = cloud - churn * (0.34 + 0.16 * growth) + (1.0 - disperse) * 0.28;
  float edgeWidth = mix(0.092, 0.148, saturate(safeAge * 0.14));
  float density = 1.0 - smoothstep(-edgeWidth, edgeWidth * 1.15, sdf);
  density *= smoothstep(0.18, 0.66, billow + 0.10) * 2.15 * clamp(stemErode, 0.0, 1.0);
  float skirtGain = (surface > 0.5 && surface < 1.5) ? 1.85 : 1.0;
  density = max(density, skirtMask * skirtGain * (0.48 + 0.58 * billow) * smoothstep(0.24, 0.68, billow) * disperse);
  density = max(density, wilsonMask * 0.72 * disperse);

  float collarBand1 = 0.0;
  float collarBand2 = 0.0;
  if (surface < 1.5) {
    float collarFade = 1.0 - smoothstep(2.6, 5.8, safeAge);
    collarBand1 = exp(-pow((qs.y - (height * 0.36 + 0.14)) / 0.17, 2.0)) * smoothstep(0.12, 0.36, radial) * (1.0 - smoothstep(0.34, 0.74, radial));
    collarBand2 = exp(-pow((qs.y - (height * 0.64 + 0.08)) / 0.22, 2.0)) * smoothstep(0.12, 0.40, radial) * (1.0 - smoothstep(0.38, 0.80, radial));
    float collarWisp = max(collarBand1, collarBand2 * 0.85) * smoothstep(0.26, 0.74, billow) * smoothstep(0.4, 1.3, safeAge) * collarFade;
    density = max(density, collarWisp * 1.45 * disperse);
    density *= smoothstep(-0.03, 0.04, contactPt.y + (billow - 0.5) * 0.05);
  }
  density *= smoothstep(0.0, 0.04, safeAge) * disperse;

  float depthInside = clamp(-sdf * 3.6, 0.0, 1.0);
  float innerCrevice = smoothstep(0.50, 0.16, billow);
  float outerRimCool = smoothstep(0.44, 0.96, radial / max(spread, 0.12)) * (1.0 - smoothstep(0.0, 0.25, -capY));
  float stemCoolBands = 1.0 - 0.72 * clamp(collarBand1 * 1.25 + collarBand2 * 1.15, 0.0, 1.0);
  float capCore = exp(-pow(length(vec2(radial / max(spread * 0.62, 0.12), (capY + 0.04) / max(0.30 + growth * 0.20, 0.1))), 2.0));
  float underBell = smoothstep(-0.28, 0.16, -capY) * (1.0 - smoothstep(0.02, spread * 0.78, radial));
  float throatCore = exp(-pow(radial / max(0.14 + growth * 0.08, 0.06), 2.0)) * stemMask * stemCoolBands * (0.45 + 0.55 * innerCrevice) * clamp(stemErode, 0.0, 1.0);
  float earlyFlash = exp(-safeAge * 1.35) * depthInside;

  float heatGeom = max(max(capCore * 1.22, underBell * 1.18), max(throatCore * 0.92, earlyFlash * 1.55));
  float notSkirt = surface < 1.5 ? (1.0 - smoothstep(0.34, 0.04, qs.y) * smoothstep(0.22, 0.48, radial)) : 1.0;
  float notWilson = 1.0 - clamp(wilsonMask * 1.8, 0.0, 1.0);
  float fireMask = heatGeom * notSkirt * notWilson * (1.0 - outerRimCool * 0.85) * (0.14 + 1.08 * innerCrevice + 0.36 * depthInside);
  float temp = fireMask * (2.55 * exp(-safeAge * 0.30) + 0.45 * exp(-safeAge * 0.10));
  return vec2(density, temp);
}

float nuclearCoarseDist(vec3 p, float safeAge, float dynGrowth, float dynHeight, float dynSpread, vec2 windDir, float surface) {
  vec2 windShear = windDir * (0.042 * max(p.y, 0.0) * pow(safeAge, 0.92));
  vec2 qxz = p.xz - windShear;
  float r = length(qxz);
  float capR = dynSpread * 1.18 + 0.56;
  float capH = (0.28 + dynGrowth * 0.66 + 0.06 * pow(safeAge, 0.70)) + 0.52;
  float dCap = (length(vec2(r / capR, (p.y - dynHeight) / capH)) - 1.0) * min(capR, capH);
  float dBall = length(vec3(qxz.x, p.y - 0.38 * dynGrowth, qxz.y)) - (0.65 + dynGrowth * 0.96);
  float d = min(dCap, dBall);
  if (surface < 1.5) {
    bool land = surface > 0.5;
    float dStem = max(r - (0.86 + dynGrowth * 0.32), max(-0.08 - p.y, p.y - (dynHeight + 0.45)));
    float surgeR = land
      ? (1.05 + dynGrowth * 1.38 + 0.36 * pow(safeAge, 0.84))
      : (0.78 + dynGrowth * 0.75 + 0.18 * pow(safeAge, 0.82));
    float surgeMaxY = land ? 0.88 : 0.52;
    float dSkirt = max(r - surgeR, max(-0.08 - p.y, p.y - surgeMaxY));
    d = min(d, min(dStem, dSkirt));
  }
  return d;
}

void main() {
  vec3 ray;
  float stopWorld;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  vec3 origin = (uEye - uCenter) / radius;
  float stopNorm = stopWorld / radius;
  // Full-range [0.0..1.0] spatially stable IGN ray-start dithering (eliminates wood-grain step-banding!)
  float jitter = ignNoise(gl_FragCoord.xy);

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);

  float safeAge = max(uAge, 0.001);
  float dynGrowth = 1.0 - exp(-safeAge * 1.50);
  float dynHeight = 0.24 + 1.20 * pow(safeAge, 0.72);
  float dynSpread = 0.20 + dynGrowth * 1.08 + 0.19 * pow(safeAge, 0.86);
  vec2 windDir = normalize(vec2(0.86, 0.51));
  bool isLand = (uSurface > 0.5 && uSurface < 1.5);
  bool isAir = (uSurface > 1.5);
  float minY = isAir ? -1.65 : -0.06;
  float maxY = min(6.40, dynHeight + dynSpread * 0.90 + 0.72);
  vec2 maxWind = windDir * (0.042 * maxY * pow(safeAge, 0.92));
  float padR = isLand
    ? min(4.35, max(dynSpread * 1.24 + 0.72, 1.05 + dynGrowth * 1.38 + 0.38 * pow(safeAge, 0.84)))
    : min(3.45, dynSpread * 1.22 + 0.68);
  vec3 boxLo = vec3(min(0.0, maxWind.x) - padR, minY, min(0.0, maxWind.y) - padR);
  vec3 boxHi = vec3(max(0.0, maxWind.x) + padR, maxY, max(0.0, maxWind.y) + padR);

  vec2 span = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
  float trans = 1.0;
  vec3 col = vec3(0.0);

  if (span.y > span.x && uAge < 9.6) {
    vec3 sunDir = normalize(vec3(0.68, 0.42, -0.62));
    float coreH = 0.24 + 1.13 * pow(safeAge, 0.72) * 0.86;
    vec2 windDriftCore = windDir * (0.042 * coreH * pow(safeAge, 0.92));
    vec3 coreCenter = vec3(windDriftCore.x, coreH, windDriftCore.y);

    const float FINE_STEP = 0.032;
    float dist = span.x + jitter * FINE_STEP;
    bool inFine = false;

    for (int i = 0; i < 112; ++i) {
      if (dist >= span.y || trans < 0.015) break;
      vec3 p = origin + ray * dist;

      float coarseD = nuclearCoarseDist(p, safeAge, dynGrowth, dynHeight, dynSpread, windDir, uSurface);
      if (coarseD > 0.06) {
        inFine = false;
        dist += max(0.085, coarseD * 0.76);
        continue;
      }
      if (!inFine) {
        inFine = true;
        dist = max(span.x + jitter * FINE_STEP, dist - 0.045 + jitter * FINE_STEP);
        p = origin + ray * dist;
      }

      float stepLen = min(FINE_STEP, span.y - dist);
      vec2 field = nuclearField(p, uAge, variant, uSurface);
      if (field.x < 0.004) {
        dist += FINE_STEP;
        continue;
      }

      float depthFade = smoothstep(0.0, max(stepLen * 2.2, 0.05), stopNorm - dist);
      float opacity = (1.0 - exp(-field.x * stepLen * 3.85)) * depthFade;
      if (opacity < 0.001) {
        dist += FINE_STEP;
        continue;
      }

      // Smooth 2-tap multi-scale directional occlusion + Beer-Powder multiple scattering
      float dSun1 = nuclearField(p + sunDir * 0.07, uAge, variant, uSurface).x;
      float dSun2 = nuclearField(p + sunDir * 0.24, uAge, variant, uSurface).x;
      float dSunAcc = dSun1 * 0.58 + dSun2 * 0.42;
      float beer = exp(-dSunAcc * 2.55);
      float powder = 1.0 - exp(-max(field.x, dSun1) * 2.2);
      float sunScatter = mix(beer, beer * (0.45 + 1.05 * powder), 0.58);
      float sunVis = clamp(sunScatter, 0.0, 1.0);

      vec3 toCore = normalize(coreCenter - p + vec3(1e-4));
      float dCore = nuclearField(p + toCore * 0.13, uAge, variant, uSurface).x;
      float coreBounce = exp(-dCore * 2.4) * exp(-length(p - coreCenter) * 1.80) * exp(-uAge * 0.25);

      // Surface-specific pyrocumulus soot & base-surge material palette (mirrors land_interaction.hpp)
      float lightW = clamp(sunVis * 0.88 + 0.12 * saturate((p.y + (isAir ? 1.0 : 0.0)) * 0.36) * powder, 0.0, 1.0);
      vec3 sootCol;
      vec3 internalFireLight;

      if (isAir) {
        // High-altitude airburst: clean stemless cool-charcoal -> silver-white anvil cap
        vec3 airShadow = vec3(0.020, 0.022, 0.028);
        vec3 airLit    = vec3(0.36, 0.37, 0.40);
        float topSheen = smoothstep(0.6, 2.2, p.y);
        airLit = mix(airLit, vec3(0.43, 0.44, 0.47), topSheen * 0.45);
        sootCol = mix(airShadow, airLit, lightW);
        internalFireLight = vec3(2.85, 0.62, 0.048) * coreBounce * (0.45 + 0.55 * (1.0 - saturate(p.y * 0.34)));
      } else if (isLand) {
        // Continental ground detonation: thick ochre-umber base-surge dust skirt,
        // warm brown-charcoal lower stem -> ash-grey/slate anvil cap + subtle Wilson cap.
        float dustBand = 1.0 - smoothstep(0.08, 0.62, p.y);
        float radialXZ = length(p.xz);
        float isDustSkirt = dustBand * smoothstep(0.18, 0.58, radialXZ);
        float stemDust = 1.0 - smoothstep(0.25, 1.85, p.y);
        float topCrown = smoothstep(dynHeight + 0.10, dynHeight + 0.68, p.y);
        float wilsonTint = smoothstep(dynHeight + 0.38, dynHeight + 0.72, p.y) * (1.0 - smoothstep(dynSpread * 0.55, dynSpread * 1.05, radialXZ));

        vec3 baseShadow = mix(vec3(0.015, 0.015, 0.018), vec3(0.018, 0.014, 0.010), stemDust);
        vec3 baseLit    = mix(vec3(0.22, 0.21, 0.215), vec3(0.26, 0.21, 0.16), stemDust);
        vec3 dustShadow = vec3(0.042, 0.032, 0.022);
        vec3 dustLit    = vec3(0.36, 0.27, 0.19);
        vec3 sootShadow = mix(baseShadow, dustShadow, isDustSkirt);
        vec3 sootLit    = mix(baseLit, dustLit, isDustSkirt);
        sootLit = mix(sootLit, vec3(0.34, 0.34, 0.35), wilsonTint * 0.68);
        sootLit = mix(sootLit, vec3(0.27, 0.255, 0.24), topCrown * (1.0 - wilsonTint) * 0.45);
        sootCol = mix(sootShadow, sootLit, lightW);

        // Warm earthen bounce underneath cloud base & sunlit dust apron
        float earthBounce = (1.0 - smoothstep(0.0, 1.45, p.y)) * (0.28 + 0.72 * sunVis);
        sootCol += vec3(0.11, 0.070, 0.038) * earthBounce * (0.35 + 0.65 * stemDust);
        internalFireLight = vec3(2.85, 0.52, 0.026) * coreBounce * (1.0 - isDustSkirt * 0.86) * (0.45 + 0.55 * (1.0 - saturate(p.y * 0.34)));
      } else {
        // Sea detonation: crisp maritime slate anvil + whitewater-mist skirt
        float isMist = (1.0 - smoothstep(0.05, 0.22, p.y)) * smoothstep(0.26, 0.56, length(p.xz));
        float topCrown = smoothstep(1.4, 2.75, p.y);
        vec3 sootShadow = mix(vec3(0.009, 0.011, 0.015), vec3(0.11, 0.15, 0.20), isMist);
        vec3 sootLit    = mix(vec3(0.135, 0.145, 0.168), vec3(0.42, 0.49, 0.58), isMist);
        sootLit = mix(sootLit, vec3(0.225, 0.235, 0.258), topCrown * 0.55);
        sootCol = mix(sootShadow, sootLit, lightW);
        internalFireLight = vec3(2.65, 0.44, 0.022) * coreBounce * (1.0 - isMist * 0.92) * (0.42 + 0.58 * (1.0 - saturate(p.y * 0.36)));
      }

      // Direct blackbody emission inside core, crevices, underside bell & throat
      vec3 emission = vec3(0.0);
      if (field.y > 0.14) {
        emission = blackbodyRamp(field.y) * smoothstep(0.14, 1.05, field.y) * 1.04;
      }

      vec3 sampleRad = sootCol + internalFireLight + emission;
      col += trans * opacity * sampleRad;
      trans *= 1.0 - opacity;
      dist += FINE_STEP;
    }
  }

  // Output TRUE premultiplied linear HDR (zero double tonemapping, zero alpha-division washout!)
  float finalAlpha = clamp(1.0 - trans, 0.0, 1.0);
  if (finalAlpha <= 0.001) discard;
  fragColor = vec4(col, finalAlpha);
}
`;

// ============================================================================
// SHOCKWAVE_OPTICS_FS: Real optical screen-space refraction displacement,
// per-channel RGB chromatic dispersion, and patchy horizontal Prandtl-Glauert
// dew-point condensation strata (ported from Corsairs phonkPressureField +
// phonkPressureComposite — ZERO self-illuminated milky soap bubble!).
// ============================================================================
export const SHOCKWAVE_OPTICS_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

out vec4 fragColor;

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

${COMMON_GLSL}

vec2 intersectSphereShell(vec3 origin, vec3 ray, float r) {
  float b = dot(origin, ray);
  float c = dot(origin, origin) - r * r;
  float disc = b * b - c;
  if (disc <= 0.0) return vec2(1.0, -1.0);
  float root = sqrt(disc);
  return vec2(-b - root, -b + root);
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
  float front = uPressureFront / radius;
  float width = max(uBandWidth, 0.045);
  bool isSurface = uSurface < 1.5;
  bool onWater = uSurface < 0.5;
  bool onLand = (uSurface > 0.5 && uSurface < 1.5);

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);
  float jitter = (ignNoise(gl_FragCoord.xy) - 0.5) * 0.25 + 0.5;
  vec3 lightDir = normalize(uSunDir);

  float pressureDisperse = 1.0 - smoothstep(uPressureLife * 0.28, uPressureLife * 0.96, uAge);
  float fade = smoothstep(0.0, 0.09, uAge) * pressureDisperse * pressureDisperse;
  if (fade <= 0.001) discard;

  // --------------------------------------------------------------------------
  // 1) Continuous analytical spherical-shell optical refraction (Abel profile)
  //    Single organic supersonic density lens — ZERO double glass-pipe edges,
  //    ZERO raymarch stair-stepping, ZERO inner-wall cutoff!
  // --------------------------------------------------------------------------
  float bDot = dot(origin, ray);
  float tClosest = max(0.0, -bDot);
  vec3 pClosest = origin + ray * tClosest;
  float rMin = length(pClosest);
  float outerOptR = front + width * 1.45;

  float effRefract = 0.0;
  vec2 uvOffset = vec2(0.0);
  float waveDepth = 1.0;
  float causticBias = 0.0;

  if (uRefractWeight > 0.001 && rMin < outerOptR && front > 0.04) {
    // Exact analytical front-hemisphere shock surface point (smooth across grazing limb!)
    float insideSq = max(0.0, front * front - rMin * rMin);
    float tFront = max(0.0, -bDot - sqrt(insideSq));
    if (tFront < stopNorm) {
      vec3 pSurf = origin + ray * tFront;
      float surfLen = length(pSurf);
      vec3 domeDir = surfLen > 1e-4 ? pSurf / surfLen : vec3(0.0, 1.0, 0.0);

      // Smooth organic micro-ripple across the supersonic pressure front
      float turbCoarse = fbm2Smooth(domeDir * (3.8 + variant.w * 2.0) + variant.xyz * 4.2, uNoiseTex);
      float turbFine   = fbm2Smooth(domeDir * 9.5 - variant.xyz * 2.8 + vec3(0.0, uAge * 0.22, 0.0), uNoiseTex);
      float microWarp  = (turbCoarse - 0.5) * 0.14 + (turbFine - 0.5) * 0.05;
      float rPerturbed = max(0.05, front + width * microWarp);

      // Normalized impact parameter u = rMin / rPerturbed (0=center, 1=limb, >1=outside)
      float uParam = rMin / rPerturbed;
      float relSigma = clamp(width / max(rPerturbed, 0.12), 0.055, 0.28);

      // Smooth single-peaked shock compression profile: crisp rise at leading edge,
      // smooth physical decay inward — ZERO hard inner ring step!
      float profile = 0.0;
      if (uParam >= 1.0) {
        float qOut = (uParam - 1.0) / (relSigma * 0.36);
        profile = exp(-qOut * qOut);
      } else {
        float dIn = (1.0 - uParam) / (relSigma * 0.85);
        float rimPeak = exp(-dIn * dIn * 1.15);
        // Gentle rarefaction tail smoothly decaying toward blast interior (zero inner jump!)
        float rareTail = 0.24 * exp(-dIn * 0.42) * smoothstep(0.05, 0.45, uParam);
        profile = max(rimPeak, rareTail);
      }

      // Smooth surface/waterline clipping & depth fade so rim melts cleanly into sea
      float yMask = isSurface ? smoothstep(-0.08, 0.22, pSurf.y / max(width, 0.04)) : 1.0;
      float depthClear = smoothstep(0.0, max(width * 0.35, 0.04), stopNorm - tFront);
      // Center-symmetry damping (head-on rays bend 0; grazing rays bend strongly)
      float limbFactor = smoothstep(0.08, 0.72, uParam);
      float organicMod = 0.78 + 0.42 * turbCoarse + 0.18 * (turbFine - 0.5);

      effRefract = clamp(profile * yMask * depthClear * limbFactor * organicMod * smoothstep(0.0, 0.08, uAge) * uRefractWeight, 0.0, 1.0);

      if (effRefract > 0.001) {
        vec3 worldPos = uEye + ray * (tFront * radius);
        vec4 clipCenter = uVP * vec4(worldPos, 1.0);
        // Subtle normal perturbation so ocean waves/horizon warp organically, never rigidly
        vec3 bendDir = normalize(domeDir + vec3(turbCoarse - 0.5, (turbFine - 0.5) * 0.6, turbFine - 0.5) * 0.14);
        float dispWorld = width * radius * 2.45;
        vec4 clipDisp = uVP * vec4(worldPos + bendDir * dispWorld, 1.0);

        if (clipCenter.w > 1e-4 && clipDisp.w > 1e-4) {
          vec2 ndcC = clipCenter.xy / clipCenter.w;
          vec2 ndcD = clipDisp.xy / clipDisp.w;
          uvOffset = (ndcD - ndcC) * 0.5 * effRefract;
          // Physical atmospheric shock deflection (~12-16 px peak at 1280px, smoothly tapered)
          float maxOff = 0.0125;
          float offLen = length(uvOffset);
          if (offLen > maxOff) {
            uvOffset *= maxOff / offLen;
          }
          waveDepth = clipCenter.z / clipCenter.w * 0.5 + 0.5;
          // Subtle physical shadowgraph light convergence right along the compression crest
          float crestPeak = exp(-pow((uParam - 0.98) / (relSigma * 0.35), 2.0));
          causticBias = (crestPeak * 0.09 - (1.0 - crestPeak) * 0.035) * effRefract;
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2) Patchy horizontal Prandtl-Glauert dew-point condensation strata
  //    (Corsairs phonkPressureField: translucent maritime vapor ONLY in the
  //    low-pressure trough behind the front — ZERO self-illuminated glow!)
  // --------------------------------------------------------------------------
  float outerR = front + width * (onLand ? 0.85 : 0.65);
  float innerR = max(0.0, front - width * (onLand ? 1.85 : 1.25));
  vec2 outerHit = intersectSphereShell(origin, ray, outerR);

  vec4 haze = vec4(0.0);
  if (outerHit.y > outerHit.x) {
    float t0 = max(0.0, outerHit.x);
    float t1 = min(stopNorm, outerHit.y);
    if (isSurface) {
      float floorY = -0.08 * width;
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
      const int SHELL_STEPS = 10;

      for (int seg = 0; seg < 2; ++seg) {
        if (seg >= segCount) break;
        float segLen = segEnd[seg] - segStart[seg];
        if (segLen <= 1e-4) continue;
        float stepLen = segLen / float(SHELL_STEPS);

        for (int i = 0; i < SHELL_STEPS; ++i) {
          float d = segStart[seg] + (float(i) + jitter) * stepLen;
          vec3 p = origin + ray * d;
          if (isSurface && p.y < -0.06 * width) continue;

          vec3 domeVec = vec3(p.x, isSurface ? max(0.0, p.y) : p.y, p.z);
          float domeDist = length(domeVec);
          vec3 domeDir = domeDist > 1e-4 ? domeVec / domeDist : vec3(0.0, 1.0, 0.0);

          float humidity = fbm2Smooth(domeDir * (3.6 + variant.w * 2.4) + variant.xyz * 4.2, uNoiseTex);
          float microWarp = (humidity - 0.5) * 0.06;
          float perturbedFront = max(0.02 * width, front + width * microWarp);
          float rDome = (domeDist - perturbedFront) / width;
          float domeMask = isSurface ? smoothstep(-0.01, 0.22, p.y / width) : 1.0;

          float absCos = abs(dot(domeDir, ray));
          float fresnel = pow(1.0 - absCos, 2.4);
          float depthFade = smoothstep(0.0, max(stepLen * 1.5, 0.04), stopNorm - d);

          // Patchy horizontal Prandtl-Glauert dew-point strata strictly in the low-pressure trough (rDome < 0)
          float wakeBand = smoothstep(-1.12, -0.20, rDome) * (1.0 - smoothstep(-0.08, 0.10, rDome));
          float strataCoord = (p.y / max(front, 0.25)) * (9.0 + variant.x * 4.5) + variant.y * 6.0 - uAge * 0.16 + 3.4 * (humidity - 0.5);
          float altBands = pow(0.5 + 0.5 * sin(strataCoord), 1.85);
          vec3 flow = vec3(p.x * 1.15, p.y * 5.2, p.z * 1.15) / max(width * 2.2, 0.2) + variant.xyz * 3.5;
          float silky = fbm2Smooth(flow, uNoiseTex);
          float patchMask = smoothstep(0.42, 0.80, mix(humidity, silky, 0.54));
          // Keep dew-point strata patchy across flanks rather than painting a uniform cap on the crown
          float zenithRelief = 1.0 - 0.58 * pow(clamp(domeDir.y, 0.0, 1.0), 2.2);
          float vaporVeil = wakeBand * altBands * patchMask * zenithRelief * (0.18 + 0.82 * fresnel) * 0.68;
          float domeDensity = vaporVeil * domeMask * (onWater ? 0.85 : onLand ? 0.62 : 1.0);

          // Surface Mach-stem ring: cool whitewater mist on Sea, thick rolling ochre-ash dust curtain on Land, none in Air.
          float ringDensity = 0.0;
          vec3 ringNormal = domeDir;
          if (onWater && p.y < width * 0.55) {
            float radialXZ = length(p.xz);
            float collarBand = exp(-pow((radialXZ - perturbedFront) / (width * 0.36), 2.0));
            float collarTex = smoothstep(0.28, 0.78, fbm2Smooth(vec3(p.x * 2.8, p.y * 4.6, p.z * 2.8) / max(width, 0.1) + variant.xyz * 4.0, uNoiseTex));
            ringDensity = collarBand * (1.0 - smoothstep(0.01, 0.44 * width, p.y)) * smoothstep(-0.008, 0.045, p.y) * collarTex * (0.25 + 0.75 * patchMask) * 0.92;
            vec2 axisXZ = p.xz / max(radialXZ, 0.001);
            ringNormal = normalize(vec3(axisXZ.x * 0.85, 0.52, axisXZ.y * 0.85));
          } else if (onLand && p.y < width * 1.15) {
            float radialXZ = length(p.xz);
            // Steep front dust wall + wide trailing rolling dust wake behind the shock
            float frontQ = (radialXZ - perturbedFront) / (width * 0.38);
            float wakeQ = (radialXZ - (perturbedFront - width * 0.72)) / (width * 0.88);
            float dustBand = radialXZ < perturbedFront
              ? max(exp(-frontQ * frontQ * 1.4), exp(-wakeQ * wakeQ) * 0.88)
              : exp(-frontQ * frontQ * 3.4);
            float billowTex = fbm3Smooth(vec3(p.x * 2.2, p.y * 3.1 - uAge * 0.35, p.z * 2.2) / max(width, 0.12) + variant.xyz * 4.0, uNoiseTex);
            float dustClump = smoothstep(0.20, 0.76, billowTex);
            float heightEnv = (1.0 - smoothstep(0.18 * width, 1.05 * width, p.y)) * smoothstep(-0.015, 0.05, p.y);
            ringDensity = dustBand * heightEnv * dustClump * (0.45 + 0.55 * humidity) * 3.10;
            vec2 axisXZ = p.xz / max(radialXZ, 0.001);
            ringNormal = normalize(vec3(axisXZ.x * 0.72, 0.69, axisXZ.y * 0.72));
          }

          float dens = max(domeDensity, ringDensity);
          if (dens > 0.001) {
            float optK = (onLand && ringDensity > domeDensity) ? 0.92 : 0.52;
            float alpha = (1.0 - exp(-dens * stepLen / width * optK)) * depthFade;
            if (alpha > 0.0005) {
              float ringWeight = ringDensity / (ringDensity + domeDensity + 1e-5);
              if (onLand) ringWeightMax = max(ringWeightMax, ringWeight);
              vec3 nrm = normalize(mix(domeDir, ringNormal, ringWeight));
              float sunLit = 0.35 + 0.65 * saturate(dot(nrm, lightDir) * 0.5 + 0.5);
              // Cool maritime vapor dome vs warm ochre-ash earthen dust Mach-stem ring (zero cyan tint on land dust!)
              vec3 mistShadow = vec3(0.042, 0.058, 0.080);
              vec3 mistLit    = vec3(0.185, 0.240, 0.305);
              vec3 domeCol    = mix(mistShadow, mistLit, sunLit);
              vec3 dustShadow = vec3(0.068, 0.050, 0.036);
              vec3 dustLit    = vec3(0.38, 0.29, 0.20);
              vec3 ringCol    = onLand ? mix(dustShadow, dustLit, sunLit) : domeCol;
              vec3 vaporCol   = mix(domeCol, ringCol, ringWeight);
              hazeCol += trans * vaporCol * alpha;
              trans *= 1.0 - alpha;
            }
          }
        }
      }

      float rawHazeA = 1.0 - trans;
      float capA = onLand ? mix(0.24, 0.62, ringWeightMax) : 0.24;
      float hazeLimit = rawHazeA > 0.001 ? inversesqrt(1.0 + (rawHazeA / capA) * (rawHazeA / capA)) : 0.0;
      float hazeFade = fade * (0.30 + 0.70 * exp(-uAge * (onLand ? 0.38 : 0.55)));
      haze = vec4(hazeCol, rawHazeA) * (hazeLimit * hazeFade);
    }
  }

  if (effRefract <= 0.001 && haze.a <= 0.001) discard;

  vec3 baseBg = texture(uSceneTex, uv).rgb;
  vec3 opticalBg = baseBg;

  if (effRefract > 0.001 && length(uvOffset) > 1e-5) {
    // Per-channel RGB chromatic dispersion along displaced pressure-front vector (R:+22%, G:0%, B:-22%)
    vec2 uvG = clamp(uv + uvOffset, vec2(0.001), vec2(0.999));
    vec2 uvR = clamp(uv + uvOffset * 1.22, vec2(0.001), vec2(0.999));
    vec2 uvB = clamp(uv + uvOffset * 0.78, vec2(0.001), vec2(0.999));

    // Smooth foreground occlusion guard so solid objects IN FRONT of the shockwave never bleed or slice
    float dG = texture(uDepthTex, uvG).r;
    float dR = texture(uDepthTex, uvR).r;
    float dB = texture(uDepthTex, uvB).r;
    float visG = smoothstep(waveDepth - 0.0022, waveDepth + 0.0008, dG);
    float visR = smoothstep(waveDepth - 0.0022, waveDepth + 0.0008, dR);
    float visB = smoothstep(waveDepth - 0.0022, waveDepth + 0.0008, dB);

    vec2 safeG = mix(uv, uvG, visG);
    vec2 safeR = mix(safeG, uvR, visR);
    vec2 safeB = mix(safeG, uvB, visB);

    vec3 refracted = vec3(
      texture(uSceneTex, safeR).r,
      texture(uSceneTex, safeG).g,
      texture(uSceneTex, safeB).b
    );
    float shadowgraph = 1.0 + causticBias * visG;
    opticalBg = mix(baseBg, refracted * shadowgraph, effRefract * visG);
  }

  vec3 finalRgb = haze.rgb + opticalBg * (1.0 - haze.a);
  fragColor = vec4(finalRgb, 1.0);
}
`;

// ============================================================================
// IMPACT_VOLUME_FS: Thermobaric (dark soot shell + molten fuel-air core),
// HE/Cluster/Incendiary (cauliflower carbon + blackbody), and FocusedJet
// (razor-bright cyan-white supersonic plasma lance + violent white water spray plume!)
// ============================================================================
export const IMPACT_VOLUME_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

out vec4 fragColor;

uniform mat4 uInvVP;
uniform vec3 uEye;
uniform vec2 uViewport;
uniform sampler2D uDepthTex;
uniform sampler3D uNoiseTex;

uniform vec3 uCenter;
uniform float uRadius;
uniform float uAge;
uniform float uSeed;
uniform float uLife;
uniform float uWarhead;   // 1=HE, 2=Cluster, 4=Incendiary, 6=Thermo, 7=FocusedJet
uniform float uSurface;   // 0=Sea, 1=Land, 2=Air
uniform vec3 uIncoming;   // normalized incoming vector
uniform float uShowShock;
uniform float uExposure;

${COMMON_GLSL}

void basisFromAxis(vec3 axis, out vec3 b1, out vec3 b2) {
  vec3 refVec = abs(axis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  b1 = normalize(cross(axis, refVec));
  b2 = cross(axis, b1);
}

// Crisp thin atmospheric condensation shell (NOT a giant milky sphere)
vec4 singleSphericalShock(vec3 origin, vec3 ray, float stopNorm, float age, float renderR, bool thermo, bool water, bool air, float seed) {
  float maxAge = thermo ? 0.65 : 0.44;
  if (age >= maxAge || uShowShock < 0.5) return vec4(0.0);
  float speed = thermo ? 2.75 : 2.15;
  float front = 0.28 + age * speed;
  float thick = (thermo ? 0.14 : 0.10) + 0.08 * front;
  float rOut = front + thick * 0.55;
  float rIn = max(0.01, front - thick * 0.55);

  float b = dot(origin, ray);
  float cOut = dot(origin, origin) - rOut * rOut;
  float discOut = b * b - cOut;
  if (discOut <= 0.0) return vec4(0.0);
  float sqOut = sqrt(discOut);
  float t0 = max(0.0, -b - sqOut), t1 = min(stopNorm, -b + sqOut);
  if (!air && abs(ray.y) > 1e-6) {
    float tGround = (0.0 - origin.y) / ray.y;
    if (ray.y > 0.0) t0 = max(t0, tGround);
    else t1 = min(t1, tGround);
  }
  if (t1 <= t0) return vec4(0.0);

  float shellPath = t1 - t0;
  float cIn = dot(origin, origin) - rIn * rIn;
  float discIn = b * b - cIn;
  if (discIn > 0.0) {
    float sqIn = sqrt(discIn);
    float i0 = max(t0, -b - sqIn), i1 = min(t1, -b + sqIn);
    if (i1 > i0) shellPath -= (i1 - i0);
  }
  vec3 hitDir = normalize(origin + ray * t0 + vec3(1e-5));
  float fresnel = pow(1.0 - abs(dot(hitDir, ray)), 3.2);
  float turb = fbm3Smooth(hitDir * 4.8 + vec3(age * 1.1, seed * 0.13, -age * 0.7), uNoiseTex);
  float wisps = smoothstep(0.28, 0.78, turb);
  float optical = (1.0 - exp(-shellPath / max(thick, 0.03) * 0.65)) * (0.25 + 0.85 * wisps) * fresnel;
  float env = smoothstep(0.005, 0.04, age) * pow(1.0 - smoothstep(0.10, maxAge, age), 1.35);
  float alpha = (thermo ? 0.36 : 0.24) * optical * env;
  if (alpha <= 0.002) return vec4(0.0);
  vec3 col = water ? vec3(0.76, 0.86, 0.96) : vec3(0.86, 0.80, 0.72);
  return vec4(col * alpha, saturate(alpha));
}

// ============================================================================
// FocusedJet: razor-bright CYAN-WHITE supersonic plasma lance + Mach diamonds
// + violent billowing white water spray plume + dark cavitation impact rim!
// ============================================================================
vec4 evalCumulativeJet(vec3 origin, vec3 ray, float stopNorm, float age, float life, bool water, bool air, float jitter) {
  vec3 inc = normalize(uIncoming);
  vec3 b1, b2;
  basisFromAxis(inc, b1, b2);
  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 uAxis = b1 * ca + b2 * sa;
  vec3 vAxis = b2 * ca - b1 * sa;

  float jetLife = 1.0 - smoothstep(0.28, 0.95, age);
  float jetPunch = smoothstep(0.002, 0.045, age);
  float flash = 1.0 - smoothstep(0.005, 0.20, age);
  float plumeLife = smoothstep(0.015, 0.14, age) * (1.0 - smoothstep(1.8, 5.2, age));

  float trans = 1.0;
  vec3 light = vec3(0.0);

  vec2 jSpan = intersectBox(origin, ray, vec3(-2.6, air ? -2.2 : -0.18, -2.6), vec3(2.6, 2.8, 2.6), stopNorm);
  if (jSpan.y > jSpan.x) {
    const int STEPS = 44;
    float stepLen = (jSpan.y - jSpan.x) / float(STEPS);
    vec3 sunDir = normalize(vec3(0.68, 0.42, -0.62));

    for (int i = 0; i < STEPS; ++i) {
      if (trans < 0.015) break;
      float t = jSpan.x + (float(i) + jitter) * stepLen;
      vec3 p = origin + ray * t;
      float depthFade = smoothstep(0.0, max(stepLen * 1.4, 0.04), stopNorm - t);

      // 1) Razor-bright supersonic plasma lance along incoming trajectory + punch-through below waterline
      float s = dot(p, inc); // s < 0 is skyward incoming lance; s > 0 is forward punch into impact crater
      float px = dot(p, uAxis);
      float py = dot(p, vAxis);
      float rPerp = length(vec2(px, py));

      float sampleDens = 0.0;
      vec3 sampleRad = vec3(0.0);

      if (jetLife > 0.002 && s > -2.55 && s < 1.35) {
        // Bold, unmistakable razor-bright incoming supersonic plasma lance slicing from sky into the sea!
        float backLen = mix(1.5, 2.50, jetPunch);
        float fwdLen = mix(0.25, 1.15, jetPunch);
        float sNorm = s < 0.0 ? (-s / backLen) : (s / fwdLen);
        float axialMask = 1.0 - smoothstep(0.72, 1.02, sNorm);

        float lanceR = mix(0.135, 0.042, smoothstep(0.0, 0.95, sNorm)) * (0.72 + 0.28 * jetLife);
        float machWave = 0.45 + 0.55 * pow(max(0.0, cos(s * 20.0 - age * 52.0)), 2.5);
        float streak = fbm2Smooth(vec3(px * 8.0, py * 8.0, s * 4.5 - age * 22.0), uNoiseTex);

        float radQ = rPerp / max(lanceR * (0.85 + 0.30 * streak), 0.012);
        float coreLance = exp(-radQ * radQ * 5.2) * axialMask * jetLife;
        float ionizedSheath = exp(-radQ * radQ * 1.15) * axialMask * jetLife * (0.50 + 0.55 * streak);

        // Tight blinding cyan-white breach point plasma flash
        float breachDist = length(vec3(px, py, s * 0.72));
        float breachFlash = exp(-breachDist * breachDist * 22.0) * (flash * 1.2 + jetLife * 0.95);

        // Vivid electric cyan-white HDR plasma (ZERO flat white blob!)
        vec3 coreCol   = vec3(2.8, 7.6, 13.5);
        vec3 sheathCol = vec3(0.14, 1.85, 6.80);
        vec3 flashCol  = vec3(2.8, 6.2, 10.0);

        float emitD = coreLance * 6.5 + ionizedSheath * 2.4 + breachFlash * 3.1;
        sampleRad += (coreCol * coreLance * (4.5 + 3.8 * machWave)
                   +  sheathCol * ionizedSheath * 1.9
                   +  flashCol * breachFlash * 1.95);
        sampleDens += emitD;
      }

      // 2) Surface-differentiated impact plume:
      //    Sea = feathery whitewater spray crown with cyan glow
      //    Land = violent dark basalt/ochre dirt crater cone + molten amber-copper slag breach glow
      //    Air = clean stemless flak-smoke pinch around s ~ 0 (zero ground crown)
      if (water && plumeLife > 0.002 && p.y > -0.02 && p.y < 1.65) {
        float xzR = length(p.xz);
        float hFrac = clamp(p.y / (0.62 + 0.85 * smoothstep(0.02, 0.45, age)), 0.0, 1.35);
        float coneRadius = 0.14 + 0.24 * hFrac + 0.12 * smoothstep(0.05, 0.6, age);
        float shellThick = 0.08 + 0.10 * hFrac;
        float crownDist = abs(xzR - coneRadius) / shellThick;
        float vMask = smoothstep(0.0, 0.07, p.y) * (1.0 - smoothstep(0.58, 1.20, hFrac));

        vec3 wPos = curlWarp3(p * 1.85 - vec3(0.0, age * 1.8, 0.0), uNoiseTex, 0.36);
        float sprayNoise = billowFbm3(wPos * 1.6, uNoiseTex);
        // Carve gaps & vertical splash fingers so spray never looks like a solid paper lampshade
        float ang = atan(p.z, p.x);
        float fingers = 0.55 + 0.45 * sin(ang * 7.0 + sprayNoise * 3.2) * cos(ang * 5.0 - age * 2.0);
        float sprayEdge = exp(-crownDist * crownDist * 2.6) * vMask * smoothstep(0.28, 0.78, fingers);
        float sprayDens = sprayEdge * smoothstep(0.36, 0.78, sprayNoise) * plumeLife * 2.05;

        if (sprayDens > 0.004) {
          float sunLit = 0.30 + 0.70 * saturate(dot(normalize(p + vec3(0.0, 0.25, 0.0)), sunDir) * 0.5 + 0.5);
          float plasmaGlow = exp(-length(p) * 2.4) * jetLife;
          // Keep water spray luminance <= 0.95 so only the cyan-white lance blooms!
          vec3 sprayCol = mix(vec3(0.24, 0.34, 0.44), vec3(0.76, 0.85, 0.94), sunLit * 0.78 + 0.18 * hFrac)
                        + vec3(0.18, 0.95, 2.25) * plasmaGlow * 0.65;
          sampleRad += sprayCol * sprayDens;
          sampleDens += sprayDens;
        }
      } else if (!water && !air && plumeLife > 0.002 && p.y > -0.02 && p.y < 1.85) {
        float xzR = length(p.xz);
        float hFrac = clamp(p.y / (0.72 + 0.95 * smoothstep(0.02, 0.50, age)), 0.0, 1.35);
        float coneRadius = 0.12 + 0.29 * hFrac + 0.15 * smoothstep(0.04, 0.65, age);
        float shellThick = 0.10 + 0.13 * hFrac;
        float crownDist = abs(xzR - coneRadius) / shellThick;
        float vMask = smoothstep(0.0, 0.05, p.y) * (1.0 - smoothstep(0.54, 1.18, hFrac));

        vec3 dPos = curlWarp3(p * 1.95 - vec3(0.0, age * 1.4, 0.0), uNoiseTex, 0.42);
        float dirtNoise = billowFbm3(dPos * 1.55, uNoiseTex);
        float ang = atan(p.z, p.x);
        float clods = 0.52 + 0.48 * sin(ang * 9.0 + dirtNoise * 4.1) * cos(ang * 6.0 - age * 1.8);
        float coneEdge = exp(-crownDist * crownDist * 2.2) * vMask * smoothstep(0.20, 0.76, clods);
        // Ground-hugging ochre dust apron around the bedrock crater rim
        float apronR = (0.34 + 0.58 * smoothstep(0.04, 0.85, age));
        float apron = exp(-pow((xzR - apronR * 0.72) / max(apronR * 0.55, 0.12), 2.0)) * (1.0 - smoothstep(0.02, 0.34, p.y)) * smoothstep(-0.01, 0.04, p.y);
        float dirtDens = (coneEdge * smoothstep(0.24, 0.74, dirtNoise) * 3.10 + apron * smoothstep(0.26, 0.76, dirtNoise) * 1.95) * plumeLife;

        // Blistering molten amber-copper slag/spall breach glow at the crater throat
        float throatDist = length(vec3(p.xz * 1.35, max(0.0, p.y) * 1.95));
        float spallHeat = exp(-throatDist * throatDist * 7.5) * (0.35 + 0.65 * (1.0 - smoothstep(0.15, 1.35, age))) * (0.55 + 0.45 * (1.0 - dirtNoise));

        if (dirtDens > 0.004 || spallHeat > 0.02) {
          float sunLit = 0.25 + 0.75 * saturate(dot(normalize(p + vec3(0.0, 0.25, 0.0)), sunDir) * 0.5 + 0.5);
          // Dark basalt/ochre rock-dust column (land_interaction.hpp FocusedJet × Land)
          vec3 basaltCol = mix(vec3(0.018, 0.015, 0.012), vec3(0.27, 0.22, 0.175), sunLit);
          vec3 dustCol   = mix(vec3(0.036, 0.028, 0.020), vec3(0.35, 0.28, 0.20), sunLit);
          vec3 rockCol   = mix(basaltCol, dustCol, saturate(apron * 1.4 + hFrac * 0.35));
          // Copper-amber molten slag throat lighting + direct incandescent core
          vec3 slagGlow  = vec3(5.8, 1.65, 0.18) * spallHeat * 1.35 + vec3(8.2, 3.2, 0.48) * pow(spallHeat, 2.2) * 1.15;
          float dEff = dirtDens + spallHeat * 1.35;
          sampleRad += rockCol * dirtDens + slagGlow * max(dirtDens * 0.55, spallHeat * 1.15);
          sampleDens += dEff;
        }
      } else if (air && plumeLife > 0.002) {
        float pinchDist = length(vec3(px * 1.4, py * 1.4, s * 1.1));
        float pNoise = billowFbm3(curlWarp3(p * 2.1, uNoiseTex, 0.32) * 1.5, uNoiseTex);
        float pinchSmoke = exp(-pinchDist * pinchDist * 2.8) * smoothstep(0.28, 0.78, pNoise) * plumeLife * 1.45;
        if (pinchSmoke > 0.004) {
          float sunLit = 0.35 + 0.65 * saturate(dot(normalize(p + vec3(0.0, 0.2, 0.0)), sunDir) * 0.5 + 0.5);
          float ionGlow = exp(-pinchDist * 3.0) * jetLife;
          vec3 airSmoke = mix(vec3(0.018, 0.022, 0.030), vec3(0.32, 0.36, 0.42), sunLit)
                        + vec3(0.35, 0.62, 0.88) * ionGlow * 0.90;
          sampleRad += airSmoke * pinchSmoke;
          sampleDens += pinchSmoke;
        }
      }

      if (sampleDens > 0.002) {
        float alpha = (1.0 - exp(-sampleDens * stepLen * 2.85)) * depthFade;
        light += trans * alpha * (sampleRad / max(sampleDens, 1e-4));
        trans *= 1.0 - alpha;
      }
    }
  }

  float finalA = clamp(1.0 - trans, 0.0, 1.0);
  return vec4(light, finalA);
}

void main() {
  vec3 ray;
  float stopWorld;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  vec3 origin = (uEye - uCenter) / radius;
  float stopNorm = stopWorld / radius;
  float jitter = hashJitter(gl_FragCoord.xy);
  bool water = uSurface < 0.5;
  bool air = uSurface > 1.5;

  if (uWarhead > 6.5) {
    vec4 jc = evalCumulativeJet(origin, ray, stopNorm, uAge, uLife, water, air, jitter);
    if (jc.a <= 0.001) discard;
    fragColor = jc;
    return;
  }

  bool isCluster = uWarhead > 1.5 && uWarhead < 2.5;
  bool isIncendiary = uWarhead > 3.5 && uWarhead < 4.5;
  bool isThermo = uWarhead > 5.5 && uWarhead < 6.5;
  bool land = !water && !air;

  float flameEnd = isIncendiary ? 2.85 : isThermo ? 2.35 : isCluster ? 0.78 : 1.15;
  float smokeFadeStart = isIncendiary ? 7.2 : isThermo ? 6.4 : isCluster ? 2.8 : 4.6;
  float smokeEnd = isIncendiary ? 15.8 : isThermo ? 13.4 : isCluster ? 8.1 : 11.4;

  float burnIn = smoothstep(0.005, 0.05, uAge);
  float burnOut = 1.0 - smoothstep(flameEnd * 0.42, flameEnd, uAge);
  float lightLife = burnIn * burnOut;
  float outerFade = 1.0 - smoothstep(uLife * 0.46, uLife * 0.96, uAge);
  float ashFade = 1.0 - smoothstep(smokeFadeStart, smokeEnd, uAge);
  float ashIn = smoothstep(0.05, 0.24, uAge);
  float ashLife = ashIn * pow(saturate(ashFade * outerFade), 1.55);
  float pulse = 1.0 - smoothstep(0.010, isThermo ? 0.18 : 0.12, uAge);

  float open = smoothstep(0.012, isIncendiary ? 0.95 : isThermo ? 0.85 : isCluster ? 0.40 : 0.52, uAge);
  float lift = smoothstep(0.06, smokeEnd * 0.72, uAge);
  float spread = smoothstep(0.06, smokeEnd * 0.65, uAge);

  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 axis = vec3(ca, 0.0, sa);
  vec3 side = vec3(-sa, 0.0, ca);
  vec3 noiseOff = vec3(fract(uSeed * 0.137), fract(uSeed * 0.293), fract(uSeed * 0.541)) * 7.0;

  // Per-surface bounding box (wider on Land for the rolling base-surge dust apron)
  float baseXZ = (isThermo ? 1.85 : isIncendiary ? 1.45 : isCluster ? 1.30 : 1.25) * (0.48 + 0.62 * spread);
  float boxXZ = land ? baseXZ * (isThermo ? 1.34 : isIncendiary ? 1.16 : 1.26) : baseXZ;
  float boxMinY = air ? -boxXZ : -0.02;
  float boxTop = air ? boxXZ : (isThermo ? 2.75 : isIncendiary ? 2.25 : 2.10) * (0.48 + 0.72 * lift);

  vec2 span = intersectBox(origin, ray, vec3(-boxXZ, boxMinY, -boxXZ), vec3(boxXZ, boxTop, boxXZ), stopNorm);
  float trans = 1.0;
  vec3 result = vec3(0.0);

  if (span.y > span.x) {
    const int STEPS = 44;
    float stepLen = (span.y - span.x) / float(STEPS);
    vec3 sunDir = normalize(vec3(0.68, 0.42, -0.62));

    // Per-surface palettes mirroring shockwave/land_interaction.hpp
    vec3 palShadow, palLit, palDust, palBounce;
    if (air) {
      palShadow = isIncendiary ? vec3(0.012, 0.011, 0.012) : isThermo ? vec3(0.014, 0.015, 0.019) : isCluster ? vec3(0.018, 0.020, 0.024) : vec3(0.015, 0.017, 0.021);
      palLit    = isIncendiary ? vec3(0.14, 0.13, 0.13)    : isThermo ? vec3(0.24, 0.25, 0.28)    : isCluster ? vec3(0.30, 0.31, 0.34)    : vec3(0.28, 0.29, 0.33);
      palDust   = isIncendiary ? vec3(0.18, 0.16, 0.15)    : isThermo ? vec3(0.26, 0.28, 0.32)    : isCluster ? vec3(0.28, 0.30, 0.34)    : vec3(0.26, 0.28, 0.32);
      palBounce = isIncendiary ? vec3(3.8, 0.46, 0.022)    : vec3(3.4, 0.56, 0.028);
    } else if (land) {
      palShadow = isIncendiary ? vec3(0.011, 0.009, 0.008) : isThermo ? vec3(0.016, 0.012, 0.009) : isCluster ? vec3(0.019, 0.015, 0.011) : vec3(0.020, 0.015, 0.011);
      palLit    = isIncendiary ? vec3(0.115, 0.095, 0.078) : isThermo ? vec3(0.22, 0.17, 0.125)   : isCluster ? vec3(0.29, 0.23, 0.17)    : vec3(0.28, 0.22, 0.165);
      palDust   = isIncendiary ? vec3(0.24, 0.18, 0.13)    : isThermo ? vec3(0.34, 0.26, 0.18)    : isCluster ? vec3(0.39, 0.31, 0.22)    : vec3(0.38, 0.29, 0.20);
      palBounce = isIncendiary ? vec3(4.2, 0.44, 0.018)    : isThermo ? vec3(3.8, 0.72, 0.032)    : vec3(3.3, 0.58, 0.026);
    } else {
      palShadow = isIncendiary ? vec3(0.008, 0.009, 0.012) : isThermo ? vec3(0.008, 0.010, 0.014) : isCluster ? vec3(0.009, 0.011, 0.015) : vec3(0.008, 0.010, 0.013);
      palLit    = isIncendiary ? vec3(0.075, 0.078, 0.088) : isThermo ? vec3(0.10, 0.11, 0.13)    : isCluster ? vec3(0.12, 0.14, 0.17)    : vec3(0.10, 0.115, 0.135);
      palDust   = isIncendiary ? vec3(0.26, 0.32, 0.38)    : isThermo ? vec3(0.40, 0.48, 0.56)    : isCluster ? vec3(0.42, 0.50, 0.58)    : vec3(0.38, 0.46, 0.54);
      palBounce = isIncendiary ? vec3(3.6, 0.44, 0.020)    : vec3(3.4, 0.56, 0.025);
    }

    // Rolling dense soot ring + rising cauliflower fireball center
    float coreY = air ? 0.0 : (isThermo ? 0.28 + 0.78 * lift : 0.20 + 0.68 * lift);
    vec3 coreCenter = vec3(0.0, coreY, 0.0);
    float blobR = (isThermo ? 0.52 : isIncendiary ? 0.38 : 0.34) * (0.72 + 0.78 * open);
    float ringR = (isThermo ? 0.68 : 0.46) * (0.65 + 0.85 * spread);
    float skirtR = (isThermo ? 0.96 : isIncendiary ? 0.64 : isCluster ? 0.72 : 0.80) * (0.48 + 1.05 * spread);
    float skirtH = (isThermo ? 0.34 : isIncendiary ? 0.20 : 0.28) * (0.65 + 0.55 * lift);

    for (int i = 0; i < STEPS; ++i) {
      if (trans < 0.02) break;
      float t = span.x + (float(i) + jitter) * stepLen;
      vec3 p = origin + ray * t;
      float depthFade = smoothstep(0.0, max(stepLen * 1.4, 0.05), stopNorm - t);

      vec3 world = vec3(dot(p, axis), p.y, dot(p, side));
      vec3 warped = curlWarp3(world * 1.25 - vec3(0.0, uAge * 0.28, 0.0) + noiseOff, uNoiseTex, 0.36 + 0.14 * open);
      float billow = billowFbm3(warped * 1.28, uNoiseTex);
      float ridge = texture(uNoiseTex, warped * 0.75).a;
      float turb = (billow - 0.46) * 0.56 + (ridge - 0.48) * 0.24;

      float dBall = length(p - coreCenter) - blobR;
      float xzR = length(p.xz);
      float dRing = length(vec2(xzR - ringR, p.y - (air ? 0.0 : 0.14 + 0.16 * lift))) - (isThermo ? 0.28 : 0.19) * (0.7 + 0.55 * spread);
      float sdf = air
        ? (dBall - turb * 0.56)
        : (min(dBall, dRing + (isThermo ? -0.04 : 0.10)) - turb * 0.54);

      // Ground-hugging base-surge skirt (prominent billowing dust on Land, crisp steam collar on Sea, none in Air)
      float dSkirt = 10.0;
      float skirtMask = 0.0;
      if (land) {
        dSkirt = length(vec2((xzR - skirtR * 0.62) / max(skirtR * 0.58, 0.12), (p.y - skirtH * 0.36) / max(skirtH, 0.08))) - 1.0;
        skirtMask = (1.0 - smoothstep(-0.20, 0.26, dSkirt + turb * 0.65)) * smoothstep(-0.02, 0.05, p.y) * (1.0 - smoothstep(skirtH * 0.78, skirtH * 1.45, p.y));
        sdf = min(sdf, dSkirt * max(skirtH, 0.18) - turb * 0.28);
      } else if (water) {
        float wSkirtR = ringR * 1.15;
        float wSkirtH = isThermo ? 0.16 : 0.12;
        dSkirt = length(vec2((xzR - wSkirtR * 0.68) / max(wSkirtR * 0.46, 0.12), (p.y - 0.04) / wSkirtH)) - 1.0;
        skirtMask = (1.0 - smoothstep(-0.16, 0.22, dSkirt + turb * 0.52)) * smoothstep(-0.02, 0.04, p.y) * (1.0 - smoothstep(0.08, 0.24, p.y));
      }

      float groundClip = air ? 1.0 : smoothstep(-0.02, 0.06, p.y + (billow - 0.5) * 0.05);
      float edgeW = mix(0.022, 0.058, saturate(uAge * 0.22));
      float shape = (1.0 - smoothstep(-edgeW, edgeW * 1.15, sdf)) * groundClip;
      float baseDens = shape * smoothstep(0.24, 0.70, billow + 0.08) * (isThermo ? 5.2 : isIncendiary ? 4.8 : 4.2);
      float skirtGain = land ? (isThermo ? 3.8 : isIncendiary ? 2.6 : 3.2) : 1.55;
      float dens = max(baseDens, skirtMask * smoothstep(0.24, 0.74, billow) * skirtGain * groundClip);
      dens *= max(ashLife, lightLife * 0.90);
      if (dens < 0.004) continue;

      // Directional self-shadowing across dark billowing carbon/soil folds
      vec3 sunSample = world + sunDir * 0.14;
      float sunB = billowFbm3(curlWarp3(sunSample * 1.25 - vec3(0.0, uAge * 0.28, 0.0) + noiseOff, uNoiseTex, 0.32) * 1.28, uNoiseTex);
      float sunVis = clamp(0.14 + 0.86 * (1.0 - sunB * 0.94), 0.08, 1.0);

      // Stark blackbody-to-soot contrast: dark soot/earth shell torn open by incandescent fireball crevices
      float depthInside = clamp(-sdf * 3.0, 0.0, 1.0);
      float crevice = smoothstep(0.56, 0.22, billow);
      float distFromCore = length(p - coreCenter) / max(blobR * 1.08, 0.12);
      float coreHeat = exp(-distFromCore * distFromCore * 1.55);

      float sootTemp = max(coreHeat * (0.28 + 1.45 * crevice + 0.55 * depthInside), pulse * exp(-distFromCore * 2.8) * 2.1);
      float ringSootBias = air ? 0.0 : smoothstep(0.32, 0.82, xzR / max(ringR, 0.1)) * (1.0 - smoothstep(0.04, 0.56, p.y));
      float dustSuppress = land ? clamp(skirtMask * 0.88, 0.0, 0.88) : 0.0;
      sootTemp *= lightLife * (isThermo ? 2.40 : isIncendiary ? 2.05 : 1.90) * (1.0 - 0.58 * ringSootBias) * (1.0 - dustSuppress);

      float dustMix = air ? 0.0 : clamp(skirtMask * (land ? 1.15 : 0.92), 0.0, 1.0);
      vec3 sootLitEff = mix(palLit, palDust, dustMix);
      vec3 sootShadowEff = mix(palShadow, palDust * (land ? 0.16 : 0.24), dustMix);
      vec3 colSoot = mix(sootShadowEff, sootLitEff, sunVis);
      if (land) {
        // Warm earthen ground-bounce glow along bottom of soil column & dust skirt
        float underSoil = (1.0 - smoothstep(0.0, 0.65, p.y)) * sunVis;
        colSoot += vec3(0.09, 0.055, 0.028) * underSoil * (0.4 + 0.6 * dustMix);
      } else if (air) {
        // Subtle cool storm-sky rim illumination on midair flak smoke
        colSoot += vec3(0.032, 0.042, 0.058) * smoothstep(0.15, 0.95, sunVis);
      }

      // Fiery internal molten bounce illuminating crevices inside the dark rolling soot shell
      vec3 innerBounce = palBounce * coreHeat * crevice * lightLife * (isThermo ? 1.85 : isIncendiary ? 1.55 : 1.15) * (1.0 - dustSuppress * 0.78);
      vec3 emission = sootTemp > 0.12 ? blackbodyRamp(sootTemp) * smoothstep(0.12, 0.96, sootTemp) * 1.24 : vec3(0.0);

      vec3 sampleRad = colSoot + innerBounce + emission;
      float alpha = (1.0 - exp(-dens * stepLen)) * depthFade;
      result += trans * alpha * sampleRad;
      trans *= 1.0 - alpha;
    }
  }

  vec4 body = vec4(result, clamp(1.0 - trans, 0.0, 1.0));
  if (body.a <= 0.001) discard;
  fragColor = body;
}
`;

// ============================================================================
// 8-Lane Coprime Storm Rain Streak Field (GLSL 300 es port of rain_field.hpp)
// ============================================================================
export const RAIN_FIELD_VS = /* glsl */ `
precision highp float;
precision highp int;

out vec4 vTint;
out vec2 vUv;

uniform vec4 uLaneShift[8];
uniform vec4 uLaneVel[8];
uniform vec3 uEye;
uniform vec2 uViewport;
uniform mat4 uViewMat;
uniform mat4 uProjMat;
uniform float uDropCount;
uniform float uRainAlpha;
uniform vec3 uSkyTint;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

uint rainMix(uint x) {
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  return x ^ (x >> 16u);
}

float rainUnit(uint n) {
  return float(n >> 8u) * (1.0 / 16777216.0);
}

void main() {
  uint n = uint(gl_InstanceID);
  uint lane = n & 7u;
  vec4 lShift = uLaneShift[lane];
  vec4 lVel = uLaneVel[lane];

  uint key = rainMix(n * 747796405u + 2891336453u);
  vec3 seed = vec3(rainUnit(key), rainUnit(rainMix(key + 1u)), rainUnit(rainMix(key + 2u)));
  float size = rainUnit(rainMix(key + 3u));

  vec3 unit = fract(seed + lShift.xyz) - 0.5;
  vec3 head = unit * vec3(lShift.w, lVel.w, lShift.w);

  float edge = 1.0 - smoothstep(0.36, 0.49, max(max(abs(unit.x), abs(unit.z)), abs(unit.y)));
  float dist = length(head);
  float admission = uRainAlpha * edge * smoothstep(1.2, 4.5, dist) * clamp(uDropCount - float(n), 0.0, 1.0);

  if (admission <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vTint = vec4(0.0);
    vUv = vec2(0.0);
    return;
  }

  vec3 absHead = uEye + head;
  if (absHead.y < -0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vTint = vec4(0.0);
    vUv = vec2(0.0);
    return;
  }

  // Organic wind-gust sheet modulation breaks up uniform screen density.
  float gust = 0.68 + 0.44 * sin(absHead.x * 0.052 + absHead.z * 0.039 + lShift.x * 6.283185)
                          * cos(absHead.z * 0.041 - absHead.x * 0.027 + lShift.z * 6.283185);
  admission *= clamp(gust, 0.35, 1.15);

  float flutter = seed.z - 0.5;
  float exposure = mix(0.011, 0.026, size * size);
  vec3 vel = lVel.xyz;
  vel.y *= 0.90 + 0.20 * seed.x;
  vel.xz += vec2(flutter, seed.y - 0.5) * 1.8;

  vec3 eyeHead = (uViewMat * vec4(head, 0.0)).xyz;
  vec3 eyeTail = eyeHead - (uViewMat * vec4(vel, 0.0)).xyz * exposure;
  vec4 h = uProjMat * vec4(eyeHead, 1.0);
  vec4 t = uProjMat * vec4(eyeTail, 1.0);
  if (min(h.w, t.w) < 0.25) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vTint = vec4(0.0);
    vUv = vec2(0.0);
    return;
  }

  vec2 vp = max(uViewport, vec2(1.0));
  vec2 seg = (h.xy / h.w - t.xy / t.w) * vp * 0.5;
  float segPx = length(seg);
  vec2 axis = segPx > 0.001 ? seg / segPx : vec2(0.0, 1.0);
  vec2 side = vec2(-axis.y, axis.x);

  float opticalRadius = mix(0.004, 0.011, size);
  float footprint = opticalRadius * abs(uProjMat[1][1]) * vp.y * 0.5 / h.w;
  float blur = 1.0 - smoothstep(2.0, 7.5, dist);
  float width = clamp(footprint + 0.45, 0.65, 1.48) + blur * 0.75;

  // Quad vertex coords: position.x in [-1,1], position.y in [-1,1]
  vec2 q = position.xy;
  float atHead = q.y * 0.5 + 0.5;
  gl_Position = mix(t, h, atHead);
  gl_Position.xy += (side * (q.x * width) + axis * (q.y * 0.45)) * (2.0 / vp) * gl_Position.w;

  // Blast light dynamically illuminates nearby falling rain streaks!
  vec3 toBlast = uBlastPos + vec3(0.0, 24.0, 0.0) - absHead;
  float bDist2 = dot(toBlast, toBlast);
  float bAtten = 1.0 / (1.0 + bDist2 * 0.00008);
  vec3 light = uSkyTint * mix(0.58, 0.96, size) + uBlastColor * (uBlastIntensity * bAtten * 0.68);

  float alpha = admission * exp(-0.0095 * dist) * mix(0.22, 0.48, size) * (1.0 - 0.58 * blur);
  vTint = vec4(min(light, vec3(2.2)), clamp(alpha, 0.0, 0.72));
  vUv = vec2(q.x, atHead);
}
`;

export const RAIN_FIELD_FS = /* glsl */ `
precision highp float;
in vec4 vTint;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float across = clamp(1.0 - vUv.x * vUv.x, 0.0, 1.0);
  float tail = smoothstep(0.0, 0.72, vUv.y);
  float cap = 1.0 - smoothstep(0.76, 1.0, vUv.y);
  float a = vTint.a * across * across * (0.08 + 0.92 * tail) * cap;
  if (a <= 0.002) discard;
  fragColor = vec4(vTint.rgb, a);
}
`;

// ============================================================================
// Kelvin V-Wake & Churning Stern Propeller Wash Shader
// ============================================================================
export const KELVIN_WAKE_VS = /* glsl */ `
out vec2 vUv;
out vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const KELVIN_WAKE_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
in vec3 vWorldPos;
out vec4 fragColor;

uniform float uTime;
uniform sampler2D uFoamTex;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform vec3 uBlastPos;

void main() {
  // vUv.y: 0 = stern transom, 1 = far wake tail; vUv.x: 0..1 across V fan
  float t = vUv.y;
  float u = vUv.x * 2.0 - 1.0; // -1..+1 across fan
  float absU = abs(u);

  // Outer crisp Kelvin divergent wave arms (~19.47 deg spread baked into mesh geometry)
  float armBand = exp(-pow((absU - 0.78) / 0.14, 2.0));
  float cusp = 0.65 + 0.35 * sin(t * 28.0 - uTime * 5.2 + absU * 6.0);
  float centerTrail = exp(-pow(absU / (0.28 + t * 0.12), 2.0)) * (1.0 - smoothstep(0.15, 0.92, t)) * 0.78;
  float fadeLen = smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.35, 1.0, t));

  vec2 fuv1 = vWorldPos.xz * 0.14 + vec2(0.0, -uTime * 0.24);
  vec2 fuv2 = vWorldPos.xz * 0.29 + vec2(uTime * 0.05, -uTime * 0.18);
  float pat = texture(uFoamTex, fuv1).r * 0.62 + texture(uFoamTex, fuv2).r * 0.52;
  float lacy = smoothstep(0.22, 0.76, pat);

  float raw = max(armBand * cusp * 0.92, centerTrail) * fadeLen * lacy;
  float alpha = clamp(raw * 0.86, 0.0, 0.82);
  if (alpha <= 0.01) discard;

  float bDist = length(uBlastPos - vWorldPos);
  float bAtten = 1.0 / (1.0 + bDist * bDist * 0.00008);
  vec3 col = mix(vec3(0.56, 0.68, 0.78), vec3(0.86, 0.93, 1.00), lacy) + uBlastColor * uBlastIntensity * bAtten * 0.22;
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Dynamic Water-Entry Splash Crown Shader (aerated feathered fingers)
// ============================================================================
export const SPLASH_CROWN_VS = /* glsl */ `
out vec2 vUv;
out vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const SPLASH_CROWN_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
in vec3 vWorldPos;
out vec4 fragColor;

uniform float uTime;
uniform float uLifeFrac;
uniform float uStrength;
uniform sampler2D uFoamTex;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

void main() {
  float ang = vUv.x * 6.283185;
  float h = vUv.y; // 0 = sea surface base, 1 = flying crown tips

  float fingers = 0.52 + 0.48 * sin(ang * 9.0 + sin(ang * 4.0) * 1.6) * cos(ang * 5.0 - uLifeFrac * 2.2);
  float tipMask = 1.0 - smoothstep(0.32 + 0.44 * fingers, 0.98, h);
  float baseMask = smoothstep(0.0, 0.14, h);
  float env = smoothstep(0.0, 0.08, uLifeFrac) * pow(1.0 - clamp(uLifeFrac, 0.0, 1.0), 1.35);

  vec2 uv1 = vec2(vUv.x * 5.0, h * 1.8 - uLifeFrac * 0.9);
  vec2 uv2 = vec2(vUv.x * 11.0 + 0.37, h * 3.2 - uLifeFrac * 1.4);
  float pat = texture(uFoamTex, uv1).r * 0.62 + texture(uFoamTex, uv2).r * 0.52;
  float spray = smoothstep(0.24, 0.78, pat + (1.0 - h) * 0.28);

  float alpha = clamp(baseMask * tipMask * spray * env * min(uStrength, 1.4) * 0.86, 0.0, 0.88);
  if (alpha <= 0.01) discard;

  vec3 col = mix(vec3(0.46, 0.58, 0.68), vec3(0.88, 0.94, 1.00), clamp(h * 0.55 + pat * 0.45, 0.0, 1.0));
  col += uBlastColor * (uBlastIntensity * 0.20 * (1.0 - h * 0.5));
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Proving-Range Volcanic-Basalt & Arid-Loess Terrain (16 Persistent GPU Craters)
// ============================================================================
export const TERRAIN_VS = /* glsl */ `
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

export const TERRAIN_FS = /* glsl */ `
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

${STORM_SKY_GLSL}

float terrainRidged(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; ++i) {
    float n = 1.0 - abs(skyValueNoise(p) * 2.0 - 1.0);
    v += a * n * n;
    p = rot * p * 2.11 + vec2(7.3, -11.9);
    a *= 0.48;
  }
  return v;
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
  vec3 macroN = normalize(vNormal);
  float flatMask = clamp(macroN.y, 0.0, 1.0);
  float steepMask = smoothstep(0.90, 0.56, flatMask);

  // Multi-octave procedural soil, gravel, and fractured volcanic-basalt strata
  float fBroad = skyFbm(xz * 0.022 + vec2(3.7, -5.1));
  float fMid   = skyFbm(xz * 0.095 - vec2(8.2, 2.4));
  float fFine  = skyFbm(xz * 0.42 + vec2(1.9, 6.3));
  float rGrain = terrainRidged(xz * 0.58 + vec2(fMid * 1.4));
  float detailFade = 1.0 - smoothstep(140.0, 620.0, dist);

  // Pseudo-triplanar rock strata sampling on steep basalt ridges
  float strataCoord = vWorldPos.y * 0.44 + fBroad * 1.65 + fMid * 0.55;
  float strataBand = 0.5 + 0.5 * sin(strataCoord * 6.283185 * 0.45);
  float verticalCrack = terrainRidged(vec2((xz.x + xz.z) * 0.14, vWorldPos.y * 0.22));
  float basaltMicro = mix(strataBand, verticalCrack, 0.52);

  // Base terrain albedo: arid ochre loess + damp heather scrub/gravel vs fractured dark volcanic basalt
  vec3 loessCol  = mix(vec3(0.185, 0.142, 0.098), vec3(0.285, 0.222, 0.152), fBroad * 0.65 + fMid * 0.35);
  vec3 scrubCol  = vec3(0.088, 0.094, 0.068);
  vec3 gravelCol = mix(vec3(0.128, 0.114, 0.096), vec3(0.205, 0.180, 0.148), fFine);
  float scrubPatch = smoothstep(0.46, 0.78, skyFbm(xz * 0.036 + vec2(-12.4, 9.1))) * (1.0 - steepMask) * smoothstep(32.0, 56.0, rOrigin);
  vec3 flatCol = mix(loessCol, scrubCol, scrubPatch * 0.68);
  flatCol = mix(flatCol, gravelCol, smoothstep(0.50, 0.85, rGrain) * 0.42);

  vec3 basaltDark = vec3(0.044, 0.042, 0.046);
  vec3 basaltMid  = vec3(0.105, 0.098, 0.094);
  vec3 basaltCol  = mix(basaltDark, basaltMid, basaltMicro * 0.78 + fFine * 0.22);

  vec3 albedo = mix(flatCol, basaltCol, steepMask);
  float roughness = mix(0.90, 0.78, steepMask);

  // Subtle concrete proving-range circular pad (r <= 32m) with weathered expansion joints
  float padMask = 1.0 - smoothstep(31.2, 33.4, rOrigin);
  if (padMask > 0.001) {
    vec2 slabUV = xz / 6.0;
    vec2 slabGrid = abs(fract(slabUV - 0.5) - 0.5) / max(fwidth(slabUV) * 1.15, vec2(0.015));
    float joint = 1.0 - clamp(min(slabGrid.x, slabGrid.y), 0.0, 1.0);
    float slabVar = skyHash21(floor(slabUV)) * 0.045 - 0.022;
    vec3 concrete = vec3(0.185, 0.180, 0.172) + vec3(slabVar) + (fFine - 0.5) * 0.036;
    concrete = mix(concrete, vec3(0.068, 0.064, 0.060), joint * 0.72);
    // Faint dust wind-drift creeping onto pad edges
    float padDust = smoothstep(22.0, 32.5, rOrigin) * smoothstep(0.35, 0.82, fMid);
    concrete = mix(concrete, loessCol * 0.92, padDust * 0.55);
    albedo = mix(albedo, concrete, padMask);
    roughness = mix(roughness, mix(0.84, 0.94, joint), padMask);
  }

  // Gravel access track along -X toward (-68, -42) bunker (z + 0.62*x == 0)
  if (xz.x < -11.0 && xz.x > -152.0) {
    float roadDist = abs(xz.y + 0.62 * xz.x);
    float endFade = smoothstep(-152.0, -138.0, xz.x) * (1.0 - smoothstep(-18.0, -11.5, xz.x));
    float roadMask = (1.0 - smoothstep(3.6, 7.2, roadDist)) * endFade * (1.0 - padMask * 0.85);
    if (roadMask > 0.001) {
      float rut = exp(-pow((roadDist - 1.35) / 0.52, 2.0));
      vec3 roadCol = mix(vec3(0.145, 0.128, 0.110), vec3(0.102, 0.090, 0.078), rut * 0.65);
      roadCol += (fFine - 0.5) * 0.032;
      albedo = mix(albedo, roadCol, roadMask * 0.85);
      roughness = mix(roughness, 0.92, roadMask * 0.8);
    }
  }

  // Subtle weathered proving-range scale markings: rings at 32m, 55m, 95m, 150m + crosshairs
  float wear = smoothstep(0.18, 0.72, fMid * 0.6 + fFine * 0.4);
  float ring32  = exp(-pow((rOrigin - 32.0) / 0.34, 2.0));
  float ring55  = exp(-pow((rOrigin - 55.0) / 0.42, 2.0));
  float ring95  = exp(-pow((rOrigin - 95.0) / 0.58, 2.0));
  float ring150 = exp(-pow((rOrigin - 150.0) / 0.78, 2.0));
  float ringMask = clamp(ring32 * 0.95 + ring55 * 0.82 + ring95 * 0.72 + ring150 * 0.65, 0.0, 1.0);

  // Cardinal range crosshairs (dashed gently beyond pad)
  float axisDist = min(abs(xz.x), abs(xz.y));
  float axisLine = (1.0 - smoothstep(0.12, 0.32, axisDist)) * smoothstep(3.5, 6.0, rOrigin) * (1.0 - smoothstep(148.0, 154.0, rOrigin));
  float dash = rOrigin < 32.0 ? 1.0 : smoothstep(0.32, 0.48, fract(rOrigin * 0.12));
  float markAlpha = max(ringMask * (0.38 + 0.42 * wear), axisLine * dash * 0.46) * (1.0 - steepMask * 0.85);
  vec3 paintAmber = vec3(0.42, 0.30, 0.14);
  vec3 paintSlate = vec3(0.30, 0.29, 0.27);
  vec3 markCol = mix(paintSlate, paintAmber, clamp(ring32 + ring95 + axisLine * 0.4, 0.0, 1.0));
  albedo = mix(albedo, markCol, markAlpha * 0.68 * (1.0 - smoothstep(0.25, 0.82, vScorch)));

  // High-resolution per-pixel crater excavation, ejecta rays, scorch & molten fissure embers
  float pxScorch = vScorch;
  float pxRim = vRim;
  float pxBedrock = vExposedBedrock;
  float pxEmber = vEmber;
  float jetPitBlend = 0.0;
  float crackEmber = 0.0;
  float craterRay = 0.0;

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
    float maxR = max(scorchR * 1.15, apparentR * 2.2);
    float d2 = dx * dx + dz * dz;
    if (d2 >= maxR * maxR) continue;

    float d = sqrt(d2);
    float ang = d > 1e-4 ? atan(dz, dx) : 0.0;
    float asym = 1.0 + 0.09 * sin(ang * 3.0 + seed) + 0.06 * cos(ang * 5.0 - seed * 1.7);
    float rApp = max(apparentR * asym, 0.5);
    float q = d / rApp;

    // Ragged radial ejecta & scorch rays breaking up smooth circular rings
    float rayPat = 0.5 + 0.5 * sin(ang * 13.0 + seed * 3.1 + fMid * 4.2) * cos(ang * 7.0 - seed * 1.9 + fFine * 2.4);
    float rayMask = smoothstep(0.32, 0.90, rayPat);

    float sq = d / max(scorchR * (0.90 + 0.22 * rayMask), 0.5);
    float localScorch = (1.0 - smoothstep(0.24, 1.0, sq)) * scorchStr * smoothstep(0.0, 0.35, exc);
    pxScorch = max(pxScorch, clamp(localScorch, 0.0, 1.0));

    float rimEnv = exp(-pow((q - 1.12) / 0.34, 2.0)) * exc;
    pxRim = max(pxRim, rimEnv * (0.72 + 0.45 * rayMask));
    craterRay = max(craterRay, exp(-pow((q - 1.55) / 0.65, 2.0)) * rayMask * exc);

    if (q < 1.05) {
      pxBedrock = max(pxBedrock, smoothstep(1.04, 0.42, q) * exc);
    }

    if (emberHeat > 0.005 && q < 1.15) {
      float eq = d / max(rApp * 0.92, 0.5);
      float heatCore = exp(-eq * eq * 2.1) * emberHeat * smoothstep(0.0, 0.25, exc);
      pxEmber = max(pxEmber, clamp(heatCore, 0.0, 1.0));
      // Incandescent molten fissure cracks deep in crater bowl
      float fissures = terrainRidged(xz * 0.95 + vec2(seed * 1.7, -seed * 0.9));
      float hotCracks = smoothstep(0.56, 0.94, fissures) * heatCore;
      crackEmber = max(crackEmber, hotCracks);
      if (wireId > 6.5 && wireId < 7.5) {
        jetPitBlend = max(jetPitBlend, smoothstep(0.65, 0.05, eq) * heatCore);
      }
    }
  }

  // Apply charred carbon scorch, then break up rim with dusty overturned ejecta soil & dark shattered bedrock
  vec3 charCol = vec3(0.014, 0.011, 0.009);
  albedo = mix(albedo, charCol, clamp(pxScorch * 0.90, 0.0, 0.94));
  roughness = mix(roughness, 0.96, pxScorch * 0.65);

  vec3 ejectaCol = mix(vec3(0.20, 0.155, 0.112), vec3(0.29, 0.225, 0.155), fFine * 0.6 + rGrain * 0.4);
  albedo = mix(albedo, ejectaCol, clamp(pxRim * 0.68 + craterRay * 0.34, 0.0, 0.80) * (1.0 - pxScorch * 0.42));

  vec3 shatteredBedrock = mix(vec3(0.026, 0.024, 0.026), vec3(0.068, 0.062, 0.058), rGrain * 0.7 + basaltMicro * 0.3);
  albedo = mix(albedo, shatteredBedrock, pxBedrock * 0.92);
  roughness = mix(roughness, 0.82, pxBedrock * 0.6);

  // Subtle finite-difference micro-normal bump from surface grain & rock strata
  float bumpScale = mix(0.14, 0.32, steepMask + pxBedrock * 0.5) * detailFade;
  float hMicro = fFine * 0.52 + rGrain * 0.48 + basaltMicro * steepMask * 0.35;
  vec3 dPx = dFdx(vWorldPos);
  vec3 dPy = dFdy(vWorldPos);
  float dhx = dFdx(hMicro);
  float dhy = dFdy(hMicro);
  vec3 tVec = cross(dPy, macroN);
  vec3 bVec = cross(macroN, dPx);
  float det = dot(dPx, tVec);
  vec3 microGrad = abs(det) > 1e-6 ? ((tVec * dhx + bVec * dhy) / det) : vec3(0.0);
  vec3 n = normalize(macroN - microGrad * bumpScale);

  // Rain darkening + wet specular puddles on flat concrete/loess
  float wetness = clamp(uRainIntensity, 0.0, 1.0);
  float puddleMask = 0.0;
  if (wetness > 0.01) {
    float flatPuddle = smoothstep(0.95, 0.995, flatMask) * smoothstep(0.46, 0.76, fBroad * 0.55 + fMid * 0.45);
    puddleMask = flatPuddle * wetness * (1.0 - pxBedrock * 0.4);
    albedo *= mix(1.0, 0.56, wetness * (0.65 + 0.35 * puddleMask));
    roughness = mix(roughness, 0.28, wetness * 0.72);
    roughness = mix(roughness, 0.07, puddleMask);
    n = normalize(mix(n, vec3(0.0, 1.0, 0.0), puddleMask * 0.72));
  }

  // Ground Mach stem shock passage: subtle dusty brighten & grazing shear glint
  float machDustGlow = 0.0;
  if (uMachOrigin.z > 0.001 && uMachFront.x > 0.5 && uMachFront.y > 0.5) {
    float md = length(xz - uMachOrigin.xy);
    float mq = (md - uMachFront.x) / uMachFront.y;
    if (abs(mq) < 3.2) {
      float wall = exp(-mq * mq * 2.4);
      float wakeQ = (md - (uMachFront.x - uMachFront.y * 0.65)) / (uMachFront.y * 0.95);
      float wake = md < uMachFront.x ? exp(-wakeQ * wakeQ) : exp(-mq * mq * 4.0);
      machDustGlow = clamp(max(wall * 0.95, wake * 0.80) * uMachOrigin.z, 0.0, 1.0);
      albedo = mix(albedo, vec3(0.32, 0.245, 0.175), machDustGlow * 0.32 * (1.0 - steepMask * 0.5));
    }
  }

  // Lighting: brooding North-Atlantic storm skylight + sun break + GGX wet spec + dynamic blast light
  vec3 sunL = normalize(uSunDir);
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));

  float nlSun = max(dot(n, sunL), 0.0);
  vec3 sunH = normalize(eye + sunL);
  float nv = max(dot(n, eye), 0.001);
  float sunSpec = terrainGGX(max(dot(n, sunH), 0.0), max(roughness, 0.06)) * terrainFresnel(max(dot(eye, sunH), 0.0), 0.035);

  float hemi = 0.42 + 0.58 * clamp(n.y, 0.0, 1.0);
  vec3 ambientCol = mix(vec3(0.032, 0.028, 0.024), vec3(0.115, 0.148, 0.195), hemi);
  vec3 sunLight = vec3(0.62, 0.72, 0.82) * nlSun;
  vec3 lit = albedo * (ambientCol + sunLight * 0.92) + vec3(0.55, 0.74, 0.96) * sunSpec * nlSun * (0.14 + 0.65 * wetness);

  // Subtle wet sky Fresnel reflection on puddles during storm rain
  if (wetness > 0.01) {
    vec3 reflDir = reflect(-eye, n);
    reflDir.y = max(reflDir.y, 0.015);
    vec3 skyRefl = evalStormSky(reflDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);
    float wetF = terrainFresnel(nv, 0.03) * (0.15 * wetness + 0.70 * puddleMask);
    lit += skyRefl * wetF * 0.55;
  }

  // Dynamic inverse-square blast fireball illumination on surrounding terrain & craters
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
    lit += (albedo * uBlastColor * nlBlast * 1.15 + uBlastColor * bSpec * nlBlast * (0.10 + 0.72 * wetness)) * atten * uBlastIntensity * 0.85;
  }

  // Incandescent cooling embers & molten rock cracks deep in the crater floor
  if (pxEmber > 0.004) {
    float flicker = 0.88 + 0.12 * sin(uTime * 6.5 + xz.x * 0.9 - xz.y * 0.7);
    vec3 warmCore = mix(vec3(1.85, 0.24, 0.015), vec3(5.6, 1.85, 0.20), clamp(crackEmber * 1.35 + pxEmber * 0.35, 0.0, 1.0));
    vec3 jetTint  = mix(vec3(4.8, 1.45, 0.16), vec3(2.2, 5.4, 7.8), clamp(jetPitBlend * 1.4, 0.0, 1.0));
    vec3 emberCol = mix(warmCore, jetTint, jetPitBlend * 0.72);
    float emberPow = pxEmber * 0.36 + crackEmber * 1.55;
    lit += emberCol * emberPow * flicker;
  }

  // Subtle dusty sheen brighten when Mach stem sweeps over dry ground
  lit += vec3(0.24, 0.19, 0.14) * machDustGlow * (0.28 + 0.72 * nlSun) * (1.0 - wetness * 0.65);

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
// Ballistic Soil / Rock / Clod Ejecta Curtain (Double-Sided Transparent Cone)
// ============================================================================
export const EJECTA_CURTAIN_VS = /* glsl */ `
precision highp float;

out vec2 vUv;
out vec3 vWorldPos;
out vec3 vNormal;

void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const EJECTA_CURTAIN_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vWorldPos;
in vec3 vNormal;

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

  float h = clamp(vUv.y, 0.0, 1.0); // 0 = crater lip, 1 = ballistic tips
  float ang = vUv.x * 6.2831853;

  // Seamless azimuthal tall ragged dirt/gravel fingers around full 360° cone
  float fingerHarm = 0.50
    + 0.24 * sin(ang * 7.0 + uSeed * 2.1 + sin(ang * 3.0 - uSeed) * 1.4)
    + 0.16 * cos(ang * 13.0 - uSeed * 3.7 + h * 1.6)
    + 0.10 * sin(ang * 19.0 + uSeed * 5.3 - life * 2.2);

  // Seam-free cellular noise sampling using cylindrical sin/cos coords + integer wrap
  vec2 ringUV = vec2(cos(ang) * 0.85 + uSeed * 0.17, sin(ang) * 0.85 - uSeed * 0.11);
  float n1 = texture(uFoamTex, ringUV * 1.4 + vec2(0.0, -h * 1.15 + life * 0.72)).r;
  float n2 = texture(uFoamTex, vec2(vUv.x * 6.0 + uSeed * 0.23, h * 2.4 - life * 1.15 + uTime * 0.04)).r;
  float n3 = texture(uFoamTex, vec2(vUv.x * 12.0 - uSeed * 0.41, h * 4.2 - life * 1.65)).r;
  float clodTex = n1 * 0.44 + n2 * 0.36 + n3 * 0.20;

  // Porous torn dirt curtain fading softly to wispy dust tips
  float fingerHeight = clamp(fingerHarm + (n1 - 0.5) * 0.34, 0.18, 0.98);
  float tipMask = 1.0 - smoothstep(fingerHeight * 0.34, fingerHeight, h);
  float baseMask = smoothstep(0.0, 0.085, h);
  float density = smoothstep(0.20, 0.74, clodTex + (1.0 - h) * 0.30);

  // Strictly reaches alpha = 0 by uLifeFrac = 1.0
  float env = smoothstep(0.0, 0.065, life) * pow(max(1.0 - life, 0.0), 1.35);
  float alpha = clamp(baseMask * tipMask * density * env * min(uStrength, 1.6) * 0.92, 0.0, 0.90);
  if (alpha <= 0.004) discard;

  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 sunL = normalize(vec3(0.68, 0.42, -0.62));
  float sunWrap = 0.28 + 0.72 * clamp(dot(n, sunL) * 0.55 + 0.45, 0.0, 1.0);

  // Dark heavy basalt clods near base rising into lighter dusty ochre plumes at tips
  vec3 rockDark = uDustColor * 0.22;
  vec3 dustBright = uDustColor * 1.18;
  vec3 col = mix(rockDark, dustBright, clamp(h * 0.62 + clodTex * 0.42, 0.0, 1.0)) * sunWrap;

  // Warm incandescent crater-throat bounce near base (uv.y < 0.35) when uHeat > 0
  if (uHeat > 0.001 && h < 0.40) {
    float throat = pow(1.0 - smoothstep(0.0, 0.38, h), 1.65);
    float heatEnv = uHeat * (1.0 - smoothstep(0.22, 0.92, life));
    col += uEmberColor * throat * heatEnv * (0.45 + 0.85 * (1.0 - clodTex)) * 2.4;
  }

  col += uBlastColor * (uBlastIntensity * 0.24 * (1.0 - h * 0.55));
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// GPU-Instanced Ballistic Rock / Clod / Molten Slag Debris Shards
// ============================================================================
export const DEBRIS_VS = /* glsl */ `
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
out float vSeed;

void main() {
  float t = uAge - aMeta.x;
  float life = max(aMeta.y, 0.001);
  float baseScale = aMeta.z;

  float tPos = max(t, 0.0);
  float drag = max(uDrag, 0.001);
  float travel = (1.0 - exp(-drag * tPos)) / drag;
  vec3 center = aOrigin + aVel * travel + vec3(0.0, -0.5 * uGravity * tPos * tPos, 0.0);

  bool dead = (t <= 0.0) || (t >= life) || (uAirMode < 0.5 && center.y < uFloorY - baseScale);
  if (dead) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vWorldPos = vec3(0.0);
    vNormal = vec3(0.0, 1.0, 0.0);
    vLocalPos = vec3(0.0);
    vHeat = 0.0;
    vSeed = 0.0;
    return;
  }

  float endFade = 1.0 - smoothstep(life * 0.78, life, t);
  float effScale = baseScale * endFade;

  // Rodrigues rotation around aSpin.xyz by aSpin.w * t
  float axisLen = length(aSpin.xyz);
  vec3 k = axisLen > 1e-4 ? (aSpin.xyz / axisLen) : vec3(0.0, 1.0, 0.0);
  float ang = aSpin.w * t;
  float c = cos(ang);
  float s = sin(ang);

  vec3 pScaled = position * effScale;
  vec3 pRot = pScaled * c + cross(k, pScaled) * s + k * dot(k, pScaled) * (1.0 - c);
  vec3 nRot = normal * c + cross(k, normal) * s + k * dot(k, normal) * (1.0 - c);

  vec3 wp = center + pRot;
  vWorldPos = wp;
  vNormal = normalize(nRot);
  vLocalPos = position;
  vHeat = clamp(aMeta.w, 0.0, 1.0) * exp(-t * 1.4);
  vSeed = fract(sin(dot(aOrigin.xz + aSpin.xy, vec2(12.9898, 78.233))) * 43758.5453);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const DEBRIS_FS = /* glsl */ `
precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vLocalPos;
in float vHeat;
in float vSeed;

out vec4 fragColor;

uniform vec3 uSunDir;
uniform vec3 uBaseColor;
uniform vec3 uEmberColor;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;

float debrisHash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

float debrisNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = debrisHash31(i);
  float n100 = debrisHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = debrisHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = debrisHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = debrisHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = debrisHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = debrisHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = debrisHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 pObj = vLocalPos * 4.2 + vec3(vSeed * 13.7, -vSeed * 7.3, vSeed * 5.1);
  float grain = debrisNoise3(pObj) * 0.65 + debrisNoise3(pObj * 2.3 + vec3(3.1)) * 0.35;

  // Matte dark basalt/loess shard color variation (never flat uniform plastic!)
  vec3 albedo = uBaseColor * mix(0.45, 1.32, grain);

  vec3 sunL = normalize(uSunDir);
  float nlSun = max(dot(n, sunL), 0.0);
  vec3 skyBounce = vec3(0.068, 0.088, 0.118) * (0.45 + 0.55 * clamp(n.y, 0.0, 1.0));
  vec3 groundBounce = vec3(0.055, 0.042, 0.028) * (1.0 - clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 col = albedo * (skyBounce + groundBounce + vec3(0.58, 0.68, 0.78) * nlSun);

  // Dynamic blast point light on flying ejecta
  if (uBlastIntensity > 0.001) {
    vec3 toBlast = uBlastPos - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    vec3 bL = toBlast / max(sqrt(d2), 1.0);
    float atten = 1.0 / (1.0 + d2 * 0.00018);
    col += albedo * uBlastColor * clamp(dot(n, bL) * 0.78 + 0.22, 0.0, 1.0) * atten * uBlastIntensity * 1.15;
  }

  // Hot incandescent cooling cracks & edges (HDR > 1.5 so selective bloom catches molten slag/sparks only!)
  if (vHeat > 0.015) {
    float crack = 1.0 - abs(grain * 2.0 - 1.0);
    float hotMask = smoothstep(0.46, 0.92, crack);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float rim = 1.0 - max(dot(n, viewDir), 0.0);
    float glow = vHeat * (0.42 + 1.45 * hotMask + 0.35 * rim);
    col += uEmberColor * glow * 4.2;
  }

  fragColor = vec4(col, 1.0);
}
`;

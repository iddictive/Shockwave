// WebGL2 / GLSL 300 es volumetric explosion, storm-cloud sky & Corsairs ocean shaders
// Adapted directly from Corsairs & Shockwave Metal shaders:
// - phonk_ordnance_shaders.hpp (jittered raymarching + soft depthFade)
// - cluster_impact_render.hpp (forward cumulative tandem shaped-charge jet)
// - sea_shaders.hpp + anti_tiling_msl.hpp (antiTilingSampleNatural, seaTsunamiFoam, seaNuclearFoam, Fresnel + GGX blast reflection)

export const FULLSCREEN_BLIT_VS = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const FULLSCREEN_BLIT_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSceneTex;
uniform float uExposure;

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec4 c = texture(uSceneTex, vUv);
  vec3 mapped = acesFilm(c.rgb * uExposure);
  mapped = pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.2));
  fragColor = vec4(mapped, 1.0);
}
`;

// Shared procedural storm-cloud sky function (linear HDR radiance) used by BOTH Sky Dome and Ocean Fresnel Reflection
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

// Evaluates linear HDR storm sky radiance matching Corsairs real-blast/scene.png
vec3 evalStormSky(vec3 dir, float timeSec, vec3 sunDir, vec3 blastDir, vec3 blastColor, float blastIntensity) {
  vec3 d = normalize(dir);
  float h = clamp(d.y, 0.0, 1.0);

  // Moody dark storm-slate palette matching Corsairs real-blast/scene.png (cool right side vs blazing left!)
  vec3 horizonCol = vec3(0.056, 0.084, 0.120);
  vec3 midCol     = vec3(0.026, 0.038, 0.054);
  vec3 zenithCol  = vec3(0.012, 0.018, 0.028);
  vec3 baseSky = mix(horizonCol, midCol, smoothstep(0.0, 0.26, h));
  baseSky = mix(baseSky, zenithCol, smoothstep(0.20, 0.85, h));

  // Silver-blue storm break behind the clouds (center-right horizon like real-blast/scene.png)
  vec3 sDir = normalize(sunDir);
  float sunCos = max(dot(d, sDir), 0.0);
  float breakAz = max(dot(normalize(vec2(d.x, d.z) + vec2(1e-5)), normalize(vec2(sDir.x, sDir.z) + vec2(1e-5))), 0.0);
  vec3 breakGlow = vec3(0.16, 0.27, 0.42) * (pow(breakAz, 3.2) * exp(-h * 3.4) * 0.92 + pow(sunCos, 18.0) * 0.35);
  baseSky += breakGlow;

  // Dramatic dark thundercloud deck (smoothly fades to horizon mist so zero seam line!)
  float proj = 1.0 / (max(h, 0.0) + 0.18);
  vec2 cloudUV = d.xz * proj * 0.72 + vec2(timeSec * 0.006, -timeSec * 0.004);
  float c1 = skyFbm(cloudUV);
  float c2 = skyFbm(cloudUV * 2.2 + vec2(4.2, -3.7) + vec2(timeSec * 0.009, 0.0));
  float c3 = skyFbm(cloudUV * 4.4 + vec2(-9.1, 2.4));
  float billow = c1 * 0.58 + c2 * 0.30 + c3 * 0.12;
  float density = smoothstep(0.22, 0.74, billow);

  float edgeLight = smoothstep(0.68, 0.24, c2) * (0.24 + 0.76 * pow(breakAz, 2.0));
  vec3 cloudDark = vec3(0.014, 0.020, 0.028);
  vec3 cloudMid  = vec3(0.036, 0.049, 0.062);
  vec3 cloudRim  = vec3(0.16, 0.23, 0.32);
  vec3 cloudCol = mix(cloudDark, cloudMid, smoothstep(0.18, 0.80, c1));
  cloudCol = mix(cloudCol, cloudRim, edgeLight * 0.65 * (1.0 - smoothstep(0.22, 0.76, h)));

  float cloudMask = density * smoothstep(0.0, 0.18, h) * 0.95;
  baseSky = mix(baseSky, cloudCol, cloudMask);

  // Tight fiery blast scatter on the storm clouds directly behind the detonation (keeps far sky cool slate!)
  if (blastIntensity > 0.001) {
    vec3 bDir = normalize(blastDir);
    float bCos = max(dot(d, bDir), 0.0);
    float bAz = max(dot(normalize(vec2(d.x, d.z) + vec2(1e-5)), normalize(vec2(bDir.x, bDir.z) + vec2(1e-5))), 0.0);
    float tightHalo = pow(bCos, 10.0) * 0.90 + pow(bCos, 28.0) * 1.10;
    float lowScatter = exp(-h * 6.5) * pow(bAz, 14.0) * 0.35;
    float cloudBounce = mix(0.45, 1.15, density * smoothstep(0.0, 0.16, h));
    baseSky += blastColor * (tightHalo + lowScatter) * cloudBounce * blastIntensity * 0.20;
  }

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
// GLSL3 Corsairs Ocean Shader (antiTilingSampleNatural + seaTsunamiFoam + seaNuclearFoam + Fresnel + Blazing Blast Reflection)
// ============================================================================
export const OCEAN_VS = /* glsl */ `
attribute float aFoam;
attribute float aWaveLoad;

out vec3 vWorldPos;
out vec2 vWorldXZ;
out vec3 vNormal;
out float vFoam;
out float vWaveLoad;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldXZ = wp.xz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vFoam = aFoam;
  vWaveLoad = aWaveLoad;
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

${STORM_SKY_GLSL}

// ----------------------------------------------------------------------------
// 1:1 GLSL3 port of Corsairs anti_tiling_msl.hpp
// ----------------------------------------------------------------------------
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

// ----------------------------------------------------------------------------
// C2 quintic gradient noise returning (value, d/dx, d/dz) — mirrors seaGradNoiseD
// ----------------------------------------------------------------------------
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

// Multi-octave storm swell + wind-aligned capillary ripple slopes (zero stripes, zero flat triangles!)
vec3 evalOceanMicroNormal(vec2 worldXZ, vec3 macroN, float timeSec, float windFactor, float dist, out float crestChop, out float variance) {
  float fx = length(dFdx(worldXZ));
  float fz = length(dFdy(worldXZ));
  float aniso = sqrt(min(fx, fz) * clamp(max(fx, fz), min(fx, fz), min(fx, fz) * 4.5));

  float fBroad = 1.0 - smoothstep(16.0, 75.0, aniso);
  float fMid   = 1.0 - smoothstep(5.0, 26.0, aniso);
  float fFine  = 1.0 - smoothstep(1.4, 7.0, aniso);

  float windAmp = mix(0.75, 1.35, windFactor);

  // Four non-parallel rotated octaves break up any horizontal striping completely
  mat2 r0 = mat2(0.927, -0.375, 0.375, 0.927);
  mat2 r1 = mat2(0.707, -0.707, 0.707, 0.707);
  mat2 r2 = mat2(0.358, -0.934, 0.934, 0.358);
  mat2 r3 = mat2(-0.545, -0.839, 0.839, -0.545);

  vec2 p0 = r0 * worldXZ;
  vec2 p1 = r1 * worldXZ;
  vec2 p2 = r2 * worldXZ;
  vec2 p3 = r3 * worldXZ;

  vec3 n0 = seaGradNoiseD(vec2(p0.x * 0.042 - timeSec * 0.28, p0.y * 0.026 + timeSec * 0.09));
  vec3 n1 = seaGradNoiseD(vec2(p1.x * 0.096 + timeSec * 0.38, p1.y * 0.068 - timeSec * 0.17) + vec2(17.3, -9.1));
  vec3 n2 = seaGradNoiseD(vec2(p2.x * 0.22 - timeSec * 0.56, p2.y * 0.16 + timeSec * 0.31) + vec2(-5.4, 21.7));
  vec3 n3 = seaGradNoiseD(vec2(p3.x * 0.52 - timeSec * 0.88, p3.y * 0.44 + timeSec * 0.49) + vec2(3.1, 14.8));
  vec3 n4 = seaGradNoiseD(vec2(p1.x * 1.15 + timeSec * 1.20, p1.y * 0.98 - timeSec * 0.65) + vec2(-11.7, 6.4));

  vec2 slope = vec2(0.0);
  slope += (transpose(r0) * n0.yz) * (0.088 * fBroad);
  slope += (transpose(r1) * n1.yz) * (0.092 * fBroad);
  slope += (transpose(r2) * n2.yz) * (0.082 * fMid);
  slope += (transpose(r3) * n3.yz) * (0.060 * fFine);
  slope += (transpose(r1) * n4.yz) * (0.038 * fFine);
  slope *= windAmp;

  float distFade = 1.0 - 0.52 * smoothstep(240.0, 1300.0, dist);
  slope *= distFade;

  crestChop = clamp((n0.x * 0.34 + n1.x * 0.38 + n2.x * 0.28) * 0.5 + 0.5, 0.0, 1.0);
  variance = (1.0 - fMid) * 0.52 + (1.0 - fFine) * 0.48;

  return normalize(vec3(macroN.x - slope.x, max(macroN.y, 0.38), macroN.z - slope.y));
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

// ----------------------------------------------------------------------------
// 1:1 GLSL3 ports of Corsairs seaTsunamiFoam + seaNuclearFoam + seaCombinedFoam
// ----------------------------------------------------------------------------
vec4 seaTsunamiFoam(vec2 worldXZ, vec3 macroN, float foamMask, float severity, float timeSec) {
  float foamScale = 14.5;
  vec2 uv = worldXZ / foamScale + vec2(0.021, -0.013) * timeSec * 1.4;
  // Bend coordinates continuously with authored foam image to break regular contrast lattice
  vec2 domain = vec2(
      texture(uFoamTex, uv * 0.117 + vec2(0.371, 0.619)).r,
      texture(uFoamTex, uv * 0.193 + vec2(0.733, 0.127)).r
  ) - 0.5;
  uv += domain * 1.15;
  uv += vec2(sin(uv.y * 0.43 + sin(uv.x * 0.17)), sin(uv.x * 0.37 + sin(uv.y * 0.19))) * 0.8;
  vec4 pattern = antiTilingSampleNatural(uFoamTex, uv, 0x5453554eu);
  // Crisp Voronoi bubble-web threshold so lacy bright foam stands out over dark storm water
  float density = min(clamp(foamMask, 0.0, 1.0) * mix(0.78, 1.0, clamp(severity, 0.0, 1.0)), 0.94);
  float feather = max(0.08, fwidth(pattern.r) * 1.25);
  float coverage = smoothstep(0.92 - density * 0.72, 0.92 - density * 0.72 + feather, pattern.r);
  float illum = 0.76 + 0.24 * clamp(macroN.y, 0.0, 1.0);
  return vec4(vec3(illum), coverage);
}

vec4 seaNuclearFoam(vec4 base, vec2 worldXZ, vec3 macroN, float nuclearMask) {
  if (nuclearMask <= 0.002) return base;
  vec2 uv = worldXZ / 28.0;
  vec2 bend = vec2(
      texture(uFoamTex, uv * 0.13 + vec2(0.31, 0.67)).r,
      texture(uFoamTex, uv * 0.19 + vec2(0.73, 0.21)).r
  ) - 0.5;
  float pattern = antiTilingSampleNatural(uFoamTex, uv + bend, 0x4e55434cu).r;
  float coverage = clamp(nuclearMask, 0.0, 1.0) * 0.88 * smoothstep(0.28, 0.74, pattern);
  if (coverage <= 0.001) return base;
  float illum = 0.76 + 0.24 * clamp(macroN.y, 0.0, 1.0);
  float alpha = base.a + coverage;
  vec3 rgb = (base.rgb * base.a + vec3(illum) * coverage) / max(alpha, 1e-6);
  return vec4(rgb, min(alpha, 1.0));
}

// Breaking storm-swell lacy whitecaps across the open ocean (matches real-blast/scene.png foreground!)
vec4 seaStormWhitecaps(vec2 worldXZ, float crestChop, float dist, float windFactor, float timeSec) {
  float chopGate = smoothstep(mix(0.56, 0.44, windFactor), mix(0.84, 0.72, windFactor), crestChop);
  float distFade = 1.0 - smoothstep(180.0, 720.0, dist);
  float amount = chopGate * distFade * mix(0.32, 0.76, windFactor);
  if (amount <= 0.004) return vec4(0.0);

  vec2 uv = worldXZ / 17.0 + vec2(timeSec * 0.012, -timeSec * 0.008);
  uv += 0.42 * sin(uv.yx * 0.43);
  vec4 pat = antiTilingSampleNatural(uFoamTex, uv, 0x464f414du);
  // Crisp Voronoi bubble-web lacing matching seafoam-55.png & foreground of real-blast/scene.png
  float lace = smoothstep(0.36, 0.74, pat.r);
  float alpha = amount * lace;
  return vec4(vec3(mix(0.68, 1.0, lace)), clamp(alpha, 0.0, 0.82));
}

void main() {
  vec3 toEye = uEye - vWorldPos;
  float dist = length(toEye);
  vec3 eye = toEye / max(dist, 1e-4);
  vec3 macroN = normalize(vNormal);
  float windFactor = clamp(uWindSpeed / 24.0, 0.0, 1.0);

  float crestChop;
  float roughVar;
  vec3 n = evalOceanMicroNormal(vWorldXZ, macroN, uTime, windFactor, dist, crestChop, roughVar);

  // Rich deep stormy slate-blue ocean body color (matches Corsairs real-blast/scene.png!)
  float hNorm = clamp((vWorldPos.y + 4.0) / 14.0, 0.0, 1.0);
  float waveGlow = clamp(vWaveLoad, 0.0, 1.0);
  vec3 deepTrough = vec3(0.004, 0.015, 0.032);
  vec3 midBody    = vec3(0.009, 0.032, 0.058);
  vec3 ridgeTint  = vec3(0.016, 0.072, 0.098);
  vec3 waterBody = mix(deepTrough, midBody, smoothstep(0.18, 0.78, hNorm * 0.62 + crestChop * 0.38));
  waterBody = mix(waterBody, ridgeTint, waveGlow * 0.58 + smoothstep(0.68, 0.98, hNorm) * 0.28);

  // Physically grounded Schlick Fresnel sky reflection (evaluating the EXACT same storm sky!)
  float fresnel = clamp(seaFresnel(max(dot(n, eye), 0.0)) * 0.76, 0.03, 0.64);
  vec3 reflDir = reflect(-eye, n);
  reflDir.y = max(reflDir.y, 0.012);
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));
  vec3 skyRefl = evalStormSky(reflDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);

  // Crisp cool silver-blue sun-break glint across wave facets
  vec3 sunL = normalize(uSunDir);
  vec3 sunH = normalize(eye + sunL);
  float sunSpec = seaGGXDistribution(max(dot(n, sunH), 0.0), mix(0.14, 0.28, roughVar));
  vec3 sunGlint = vec3(0.55, 0.78, 0.98) * sunSpec * max(dot(n, sunL), 0.0) * 0.055;

  // Dynamic blast reflection tinted by actual blast color (molten gold-orange for nuke/thermo, cyan-white for focused jet!)
  vec3 blastRefl = vec3(0.0);
  vec3 blastDiffuse = vec3(0.0);
  if (uBlastIntensity > 0.001) {
    vec3 bCore = uBlastPos + vec3(0.0, max(12.0, uBlastRadius * 0.52), 0.0);
    vec3 toBlast = bCore - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    float bDist = sqrt(max(d2, 1.0));
    vec3 bL = toBlast / bDist;

    vec3 bH = normalize(eye + bL);
    float rough = clamp(0.16 + 0.14 * roughVar + 0.07 * windFactor, 0.14, 0.44);
    float ggx = seaGGXDistribution(max(dot(n, bH), 0.0), rough);
    float bF = seaFresnel(max(dot(eye, bH), 0.0));
    float rangeR = max(210.0, uBlastRadius * 5.4);
    float atten = 1.0 / (1.0 + d2 / (rangeR * rangeR * 0.25));
    float broadAtten = 1.0 / (1.0 + bDist / (rangeR * 0.75));

    vec3 bCap = uBlastPos + vec3(0.0, max(32.0, uBlastRadius * 1.15), 0.0);
    vec3 toCap = bCap - vWorldPos;
    float capDist = length(toCap);
    vec3 capL = toCap / max(capDist, 1.0);
    vec3 capH = normalize(eye + capL);
    float capGgx = seaGGXDistribution(max(dot(n, capH), 0.0), clamp(rough + 0.15, 0.25, 0.54));

    float nlBlast = clamp(dot(n, bL) * 0.78 + 0.22, 0.0, 1.0);
    float nlCap = clamp(dot(n, capL) * 0.78 + 0.22, 0.0, 1.0);

    vec3 fireGold = uBlastColor;
    vec3 fireCore = uBlastColor * 1.45 + vec3(0.22, 0.16, 0.08) * (uBlastColor.r - uBlastColor.b + 0.5);
    blastRefl = (fireCore * ggx * (0.34 + 2.3 * bF) * nlBlast * atten
              +  fireGold * capGgx * (0.24 + 1.5 * fresnel) * nlCap * broadAtten * 0.58)
              * uBlastIntensity * 0.85;

    float faceBlast = max(dot(n, bL), 0.0);
    blastDiffuse = fireGold * (faceBlast * 0.22 + 0.04) * broadAtten * uBlastIntensity * 0.45;
  }

  vec3 color = waterBody * (1.0 - fresnel * 0.58) + skyRefl * fresnel + sunGlint + blastRefl + blastDiffuse * 0.28;

  // 1:1 Corsairs anti-tiled domain-warped lacy foam (foreground whitecaps + blast ring/crater foam!)
  float combinedFoamMask = max(vFoam, smoothstep(0.08, 0.56, vWaveLoad) * 0.94);
  vec4 stormFoam = seaStormWhitecaps(vWorldXZ, crestChop, dist, windFactor, uTime);
  vec4 waveFoam = vec4(0.0);
  if (combinedFoamMask > 0.008) {
    vec4 tsunami = seaTsunamiFoam(vWorldXZ, macroN, combinedFoamMask, clamp(combinedFoamMask * 1.35, 0.0, 1.0), uTime);
    waveFoam = seaNuclearFoam(tsunami, vWorldXZ, macroN, combinedFoamMask);
  }
  float foamAlpha = clamp(stormFoam.a + waveFoam.a * (1.0 - stormFoam.a * 0.35), 0.0, 0.96);
  if (foamAlpha > 0.002) {
    // Crisp aerated sea-foam white/silver lit by storm sky + warm blast reflection!
    vec3 foamBase = mix(vec3(0.42, 0.54, 0.64), vec3(0.84, 0.91, 0.98), clamp(macroN.y, 0.0, 1.0));
    vec3 foamTint = foamBase + blastDiffuse * 0.62;
    color = mix(color, foamTint, foamAlpha);
  }

  // Seamless atmospheric storm horizon fog matching SKY_FS exact horizon (y = 0.0 -> zero seam line!)
  float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 1.35));
  vec3 horizonDir = normalize(vec3(-eye.x, 0.0, -eye.z));
  vec3 fogCol = evalStormSky(horizonDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);
  color = mix(color, fogCol, clamp(fogFactor, 0.0, 1.0));

  fragColor = vec4(color, 1.0);
}
`;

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

// Mirrors jitter added in phonk_ordnance_shaders.hpp
float hashJitter(vec2 pixel) {
  return fract(sin(dot(pixel, vec2(12.9898, 78.233))) * 43758.5453);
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

vec3 toneCompress(vec3 c, float knee, float shoulder) {
  float peak = max(c.r, max(c.g, c.b));
  if (peak <= knee) return c;
  float excess = peak - knee;
  float mapped = knee + excess / (1.0 + excess / shoulder);
  return c * (mapped / max(peak, 1e-5));
}

float noise3d(vec3 p, sampler3D noiseTex) {
  vec3 cell = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return texture(noiseTex, (cell + f + 0.5) * (1.0 / 64.0)).r;
}

float fbm2(vec3 p, sampler3D noiseTex) {
  return noise3d(p, noiseTex) * 0.65 + noise3d(p * 2.13 + vec3(11.3, 5.7, 17.9), noiseTex) * 0.35;
}

float fbm3(vec3 p, sampler3D noiseTex) {
  return noise3d(p, noiseTex) * 0.54
       + noise3d(p * 2.17 + vec3(11.3, 5.7, 17.9), noiseTex) * 0.30
       + noise3d(p * 4.41 + vec3(3.1, 14.2, 7.6), noiseTex) * 0.16;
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

vec3 acesOut(vec3 x, float exposure) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  vec3 ex = max(x * exposure, vec3(0.0));
  vec3 m = clamp((ex * (a * ex + b)) / (ex * (c * ex + d) + e), 0.0, 1.0);
  return pow(m, vec3(1.0 / 2.2));
}
`;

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

float contactVeil(vec3 p, float age, float growth, float surface) {
  if (surface > 1.5) return 0.0;
  bool water = surface < 0.5;
  float localY = p.y;
  float spread = water ? 0.24 + 0.30 * growth : 0.18 + 0.22 * growth;
  float horiz = 1.0 - smoothstep(0.16 * spread, spread, length(p.xz));
  float vert = smoothstep(-0.04, 0.06, localY) * (1.0 - smoothstep(0.09, water ? 0.36 : 0.26, localY));
  return horiz * vert * (1.0 - smoothstep(0.85, 3.8, age));
}

// Mirrors phonkNuclearField in phonk_ordnance_shaders.hpp
vec2 nuclearField(vec3 q, float age, vec4 variant, float surface) {
  vec3 contactPt = q;
  q.xz *= vec2(0.92 + variant.x * 0.18, 1.08 - variant.x * 0.18);
  q.xz -= vec2(variant.y - 0.5, variant.z - 0.5) * min(age, 6.0) * 0.035;

  float growth = 1.0 - exp(-age * (1.7 + variant.y * 0.45));
  float rise = 2.05 * (1.0 - exp(-age * (0.44 + variant.z * 0.09)));
  float height = 0.20 + rise;
  float spread = 0.09 + growth * (1.02 + variant.w * 0.12);
  float radial = length(q.xz);
  float capY = q.y - height;
  float rollRadius = spread * 0.70;
  vec2 roll = vec2(radial - rollRadius, capY);

  float capMask = smoothstep(-0.05, 0.30, capY + spread * 0.30);
  float rollWeight = capMask * exp(-dot(roll, roll) / max(spread * spread * 0.24, 0.06));
  float riseDrift = height * 0.46 + age * (0.12 + variant.w * 0.04);
  vec3 flow = vec3(q.x, q.y - riseDrift, q.z);
  float turn = min(age * 0.34, 0.72);
  vec2 rolled = vec2(cos(turn) * roll.x - sin(turn) * roll.y, sin(turn) * roll.x + cos(turn) * roll.y);
  vec2 safeXZ = radial > 1e-4 ? (q.xz / radial) : vec2(1.0, 0.0);
  flow.y += rollWeight * (rolled.y - roll.y) * 0.20;
  flow.xz += safeXZ * (rollWeight * ((rolled.x - roll.x) * 0.20 - growth * 0.14));

  vec3 identity = (variant.xyz - 0.5) * 31.0;
  float coarse = texture(uNoiseTex, (flow * 5.0 + vec3(8.0, 0.0, 3.0) + identity) / 64.0).r;
  float medium = texture(uNoiseTex, (flow * 11.2 + vec3(1.0, 7.0, 11.0) + identity) / 64.0).r;
  float fine = texture(uNoiseTex, (flow * 25.5 + vec3(13.0, 2.0, 5.0) + identity) / 64.0).r;
  float churn = (coarse - 0.5) * 0.44 + (medium - 0.5) * 0.34 + (fine - 0.5) * 0.22;

  vec2 axis = q.xz / max(radial, 0.001);
  vec2 axis2 = vec2(axis.x * axis.x - axis.y * axis.y, 2.0 * axis.x * axis.y);
  vec2 axis4 = vec2(axis2.x * axis2.x - axis2.y * axis2.y, 2.0 * axis2.x * axis2.y);
  vec2 axis7 = vec2(axis4.x * axis2.x - axis4.y * axis2.y, axis4.x * axis2.y + axis4.y * axis2.x);
  float lobes = dot(axis7, vec2(variant.y - 0.5, variant.z - 0.5) * 0.24) + dot(axis2, vec2(variant.x - 0.5, variant.y - 0.5) * 0.18);

  float torusRadius = (0.07 + growth * 0.34) * (1.0 + lobes);
  float vortexTorus = length(vec2(radial - rollRadius, capY + 0.06 * growth)) - torusRadius;
  float head = (length(vec3(q.x / spread, capY / (0.12 + growth * (0.37 + variant.z * 0.12)), q.z / spread)) - 1.0 - lobes * 0.4 * growth) * spread;
  float airCloud = softUnion(head, vortexTorus, 0.16);
  float ball = length(q - vec3(0.0, 0.34 * growth, 0.0)) - (0.06 + growth * 0.94);
  float cloud = mix(ball, airCloud, smoothstep(0.45, 1.9, age));

  if (surface < 1.5) {
    bool water = surface < 0.5;
    float together = smoothstep(0.10, 1.15, age);
    float pinchFade = 1.0 - smoothstep(4.6, 8.8, age);
    float crownY = mix(0.24 + 0.16 * growth, height, together);
    float wakeBottom = mix(-0.02, max(0.04, crownY * 0.24), smoothstep(4.8, 8.7, age));
    float wakeT = saturate((q.y - wakeBottom) / max(crownY - wakeBottom, 0.12));
    float skirtFlare = (1.0 - smoothstep(0.0, water ? 0.32 : 0.24, q.y - wakeBottom)) * (water ? 0.14 : 0.10);
    float wakeR = (0.19 + 0.05 * pinchFade) + skirtFlare + 0.08 * growth * wakeT;
    vec2 wakeAxis = vec2(sin(q.y * 3.2 - age * 0.27 + variant.y * 6.28), cos(q.y * 4.1 - age * 0.21 + variant.z * 6.28)) * 0.05 * growth;
    float wake = max(length(q.xz - wakeAxis) - wakeR, max(wakeBottom - q.y, q.y - crownY));
    float rising = softUnion(airCloud, wake, 0.24);
    cloud = mix(ball, rising, smoothstep(0.15, 0.95, age));
  }

  float disperse = 1.0 - smoothstep(4.8, 8.95, age);
  float billow = coarse * 0.20 + medium * 0.42 + fine * 0.38;
  float edgeSoft = mix(0.085, 0.20, saturate(age * 0.20));
  float density = 1.0 - smoothstep(-edgeSoft, 0.08, cloud + churn * 1.45 + (1.0 - disperse) * 0.30);
  density *= smoothstep(mix(0.24, 0.44, 1.0 - disperse), 0.78, billow) * 1.40 + 0.04 * disperse;

  if (surface < 1.5) {
    density *= smoothstep(-0.045, 0.065, contactPt.y + (coarse - 0.5) * 0.07);
    density = max(density, 0.55 * contactVeil(contactPt, age, growth, surface));
  }
  density *= smoothstep(0.0, 0.06, age) * disperse * disperse;

  float core = 1.0 - smoothstep(-0.46, 0.06, cloud + churn * 0.55);
  float underBell = smoothstep(-0.22, 0.14, -capY) * (1.0 - smoothstep(0.08, spread * 0.90, radial));
  float throat = smoothstep(0.20, 0.75, q.y) * (1.0 - smoothstep(0.85, 1.45, q.y)) * (1.0 - smoothstep(0.12, 0.38, radial));
  float coreTherm = max(core, max(underBell * 0.94, throat * 0.78) * smoothstep(0.18, 1.1, age));
  float heat = 3.4 * exp(-age * (0.42 + variant.w * 0.07)) * coreTherm * (0.48 + 0.52 * smoothstep(0.24, 0.76, billow));
  if (surface < 1.5) {
    float ember = smoothstep(0.24, 0.72, billow);
    float warmBase = 1.0 - smoothstep(0.32, 1.35, q.y);
    heat *= 0.52 + 0.40 * ember + 0.24 * warmBase * (1.0 - smoothstep(0.18, 1.15, age));
  }
  return vec2(density, heat);
}

// Single coherent atmospheric Wilson shock dome (crisper Fresnel rim, clearer center so blazing fire reads!)
vec4 evaluateSinglePressureDome(vec3 origin, vec3 ray, float stopNorm, float front, float width, float age, vec4 variant, float surface, float jitter) {
  bool isSurface = surface < 1.5;
  float outerR = front + width * 0.65;
  float innerR = max(0.0, front - width * 1.15);

  float b = dot(origin, ray);
  float cOut = dot(origin, origin) - outerR * outerR;
  float discOut = b * b - cOut;
  if (discOut <= 0.0) return vec4(0.0);
  float sqOut = sqrt(discOut);
  float t0 = max(0.0, -b - sqOut);
  float t1 = min(stopNorm, -b + sqOut);
  if (isSurface && abs(ray.y) > 1e-6) {
    float tFloor = (-0.015 - origin.y) / ray.y;
    if (ray.y > 0.0) t0 = max(t0, tFloor);
    else t1 = min(t1, tFloor);
  }
  if (t1 <= t0) return vec4(0.0);

  float segStart[2];
  float segEnd[2];
  int segCount = 1;
  segStart[0] = t0;
  segEnd[0] = t1;
  if (innerR > 0.02) {
    float cIn = dot(origin, origin) - innerR * innerR;
    float discIn = b * b - cIn;
    if (discIn > 0.0) {
      float sqIn = sqrt(discIn);
      float i0 = max(t0, -b - sqIn);
      float i1 = min(t1, -b + sqIn);
      if (i1 > i0) {
        segStart[0] = t0;
        segEnd[0] = i0;
        segStart[1] = i1;
        segEnd[1] = t1;
        segCount = 2;
      }
    }
  }

  float trans = 1.0;
  vec3 col = vec3(0.0);
  vec3 lightDir = normalize(vec3(0.68, 0.52, -0.52));
  const int STEPS_PER_SEG = 6;

  for (int seg = 0; seg < 2; ++seg) {
    if (seg >= segCount) break;
    float segLen = segEnd[seg] - segStart[seg];
    if (segLen <= 1e-4) continue;
    float stepLen = segLen / float(STEPS_PER_SEG);
    for (int i = 0; i < STEPS_PER_SEG; ++i) {
      float d = segStart[seg] + (float(i) + jitter) * stepLen;
      vec3 p = origin + ray * d;
      if (isSurface && p.y < 0.0) continue;

      vec3 domeVec = vec3(p.x, isSurface ? max(0.0, p.y) : p.y, p.z);
      float dist = length(domeVec);
      vec3 dir = dist > 1e-4 ? domeVec / dist : vec3(0.0, 1.0, 0.0);

      float microWarp = (noise3d(dir * 7.5 + variant.xyz * 11.0, uNoiseTex) - 0.5) * 0.045;
      float rShell = (dist - (front + microWarp * width)) / width;

      // Stronger Fresnel edge gate so the glowing golden blast shines crystal-clear inside the dome
      float absCos = abs(dot(dir, ray));
      float fresnel = pow(1.0 - absCos, 2.85);
      float leadRim = exp(-pow(rShell * 4.2, 2.0)) * (0.06 + 0.94 * fresnel);

      float wakeBand = smoothstep(-1.05, -0.22, rShell) * (1.0 - smoothstep(-0.08, 0.14, rShell));
      float strataCoord = (p.y / max(front, 0.25)) * 7.5 + variant.y * 6.0 - age * 0.12;
      float altBands = 0.55 + 0.45 * sin(strataCoord);
      float silkyNoise = fbm2(vec3(p.x * 1.15, p.y * 4.4, p.z * 1.15) / max(width * 2.5, 0.2) + variant.xyz * 7.0, uNoiseTex);
      float vaporVeil = wakeBand * altBands * smoothstep(0.28, 0.74, silkyNoise) * (0.06 + 0.94 * fresnel) * 0.46;

      float domeMask = isSurface ? smoothstep(-0.005, 0.18, p.y / max(width, 0.01)) : 1.0;

      // Low Mach-stem spray collar skimming ocean wave crest
      float collar = 0.0;
      if (isSurface && p.y < width * 0.52) {
        float xzR = length(p.xz);
        float collarBand = exp(-pow((xzR - front) / (width * 0.34), 2.0));
        float collarTex = smoothstep(0.24, 0.76, fbm2(vec3(p.x * 3.2, p.y * 5.0, p.z * 3.2) / max(width, 0.1), uNoiseTex));
        collar = collarBand * (1.0 - smoothstep(0.01, 0.42 * width, p.y)) * smoothstep(-0.005, 0.04, p.y) * collarTex * 0.56;
      }

      float dens = max(max(leadRim * 0.90, vaporVeil) * domeMask, collar);
      if (dens > 0.002) {
        float depthFade = smoothstep(0.0, max(stepLen * 1.6, 0.05), stopNorm - d);
        float alpha = (1.0 - exp(-dens * stepLen / max(width, 0.02) * 0.36)) * depthFade;
        float sunLit = 0.48 + 0.52 * saturate(dot(dir, lightDir) * 0.5 + 0.5);
        float fireWarm = exp(-dist * 0.55) * max(0.0, 1.0 - age * 0.38);
        vec3 shockCol = mix(vec3(0.76, 0.85, 0.95), vec3(1.18, 0.76, 0.34), saturate(fireWarm * 0.72));
        col += trans * shockCol * sunLit * alpha;
        trans *= 1.0 - alpha;
      }
    }
  }
  float a = clamp(1.0 - trans, 0.0, 0.22);
  return vec4(col, a);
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

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);

  vec4 pressureCol = vec4(0.0);
  if (uShowShock > 0.5 && uAge < 3.4) {
    float pFade = smoothstep(0.0, 0.10, uAge) * (1.0 - smoothstep(0.95, 3.4, uAge));
    float widthNorm = (4.8 + min(uAge, 4.0) * 1.55) / radius;
    float frontNorm = uPressureFront / radius;
    pressureCol = evaluateSinglePressureDome(origin, ray, stopNorm, frontNorm, max(widthNorm, 0.062), uAge, variant, uSurface, jitter);
    pressureCol *= pFade * pFade;
  }

  float minY = uSurface > 1.5 ? -1.4 : -0.10;
  vec2 span = intersectBox(origin, ray, vec3(-1.75, minY, -1.75), vec3(1.75, 3.25, 1.75), stopNorm);
  float trans = 1.0;
  vec3 col = vec3(0.0);

  if (span.y > span.x && uAge < 9.0) {
    const int STEPS = 44;
    float stepLen = (span.y - span.x) / float(STEPS);
    float water = uSurface < 0.5 ? 1.0 : 0.0;
    vec3 sunDir = normalize(vec3(0.68, 0.52, -0.52));

    // Jittered raymarch + soft depthFade ported from phonk_ordnance_shaders.hpp
    for (int i = 0; i < STEPS; ++i) {
      if (trans < 0.015) break;
      float dist = span.x + (float(i) + jitter) * stepLen;
      vec3 p = origin + ray * dist;
      vec2 field = nuclearField(p, uAge, variant, uSurface);
      float depthFade = smoothstep(0.0, max(stepLen * 1.6, 0.07), stopNorm - dist);
      float opacity = (1.0 - exp(-field.x * stepLen * 2.55)) * depthFade;
      if (opacity > 0.0005) {
        float fire = smoothstep(0.16, 1.05, field.y);
        float hotCore = smoothstep(1.25, 2.50, field.y);
        float rimLit = saturate(0.12 + 0.88 * saturate(dot(normalize(p + vec3(1e-4)), sunDir) * 0.5 + 0.5) * saturate(p.y * 0.48));

        // Deep dramatic storm charcoal soot folds framing blazing molten orange-gold fire
        vec3 basePal = mix(vec3(0.24, 0.21, 0.19), mix(vec3(0.38, 0.44, 0.50), vec3(0.22, 0.26, 0.32), smoothstep(0.42, 1.45, p.y) * 0.52), water);
        vec3 shadowCol = mix(vec3(0.018, 0.016, 0.018), vec3(0.018, 0.024, 0.036), water);
        vec3 soot = mix(shadowCol, basePal, rimLit);

        // Rich molten ember red -> saturated golden orange -> white-gold core (zero chalky pastel!)
        vec3 emberRed = vec3(1.85, 0.14, 0.005);
        vec3 moltenGold = vec3(3.25, 0.72, 0.025);
        vec3 whiteGold = vec3(4.50, 2.25, 0.38);
        vec3 emission = mix(emberRed, moltenGold, fire);
        emission = mix(emission, whiteGold, hotCore * 0.58);

        float heatPow = pow(min(field.y, 2.2), 1.85);
        col += trans * opacity * (soot + emission * heatPow * 0.72);
        trans *= 1.0 - opacity;
      }
    }
  }

  // Tight golden glow right around fireball core (keeps storm sky dark & dramatic!)
  if (uAge < 4.5) {
    float glowLife = smoothstep(0.0, 0.14, uAge) * (1.0 - smoothstep(1.2, 4.5, uAge));
    float bDot = dot(origin, ray);
    vec3 closest = origin - ray * bDot;
    float rClose = length(closest - vec3(0.0, 0.48, 0.0));
    if (bDot < 0.0) {
      float halo = exp(-rClose * rClose * 3.0) * 0.18 * glowLife;
      col += trans * vec3(2.2, 0.65, 0.04) * halo;
    }
  }

  vec3 finalRgb = col + pressureCol.rgb * trans;
  float finalAlpha = clamp(1.0 - trans * (1.0 - pressureCol.a), 0.0, 1.0);
  if (finalAlpha <= 0.001) discard;
  fragColor = vec4(acesOut(finalRgb / max(finalAlpha, 1e-4), uExposure) * finalAlpha, finalAlpha);
}
`;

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

vec4 singleSphericalShock(vec3 origin, vec3 ray, float stopNorm, float age, float renderR, bool thermo, bool water, bool air, float seed) {
  float maxAge = thermo ? 0.58 : 0.42;
  if (age >= maxAge || uShowShock < 0.5) return vec4(0.0);
  float speed = thermo ? 2.85 : 2.15;
  float front = 0.22 + age * speed;
  float thick = (thermo ? 0.17 : 0.11) + 0.11 * front;
  float rOut = front + thick * 0.72;
  float rIn = max(0.01, front - thick * 0.65);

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
  vec3 seedOff = vec3(fract(seed * 0.173), fract(seed * 0.317), fract(seed * 0.619)) * 19.0;
  float turb = fbm3(hitDir * 4.4 + seedOff + vec3(age * 1.1, -age * 0.6, age * 0.8), uNoiseTex);
  float wisps = smoothstep(0.32, 0.78, turb);
  float midR = length(origin + ray * (0.5 * (t0 + t1)));
  float radAtten = 1.0 - smoothstep(0.45, 1.0, abs(midR - front) / max(thick * 0.68, 0.04));
  float graze = 0.22 + 0.78 * pow(1.0 - abs(dot(hitDir, ray)), 1.05);
  float optical = (1.0 - exp(-shellPath / max(thick, 0.04) * 0.74)) * (0.28 + 0.92 * wisps) * (0.45 + 0.55 * radAtten) * graze;
  float env = smoothstep(0.006, 0.045, age) * pow(1.0 - smoothstep(0.08, maxAge, age), 1.4);
  float yieldBoost = clamp((renderR - 6.0) / 34.0, 0.35, 1.0);
  float alpha = (thermo ? 0.38 : 0.26) * optical * env * yieldBoost;
  if (alpha <= 0.001) return vec4(0.0);
  vec3 col = water ? vec3(0.84, 0.91, 0.96) : vec3(0.90, 0.85, 0.79);
  return vec4(col * alpha, saturate(alpha));
}

// 1:1 port of updated tandem shaped-charge cumulative jet from Corsairs cluster_impact_render.hpp
vec4 evalCumulativeJet(vec3 origin, vec3 ray, float stopNorm, float age, float life, bool water, bool air, float jitter) {
  vec3 inc = normalize(uIncoming);
  vec3 b1, b2;
  basisFromAxis(inc, b1, b2);
  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 uAxis = b1 * ca + b2 * sa;
  vec3 vAxis = b2 * ca - b1 * sa;

  float jetScale = 1.0;
  float jetLife = 1.0 - smoothstep(0.24, 0.72, age);
  float jetPunch = smoothstep(0.004, 0.036, age);
  float flash = 1.0 - smoothstep(0.008, 0.12, age);
  float spallLife = smoothstep(0.008, 0.045, age) * (1.0 - smoothstep(0.22, 0.54, age));
  float ashLife = smoothstep(0.055, 0.25, age) * pow(saturate(1.0 - smoothstep(3.0, max(life, 4.0), age)), 1.65);

  vec4 jetCol = vec4(0.0);
  if (jetLife > 0.002 || flash > 0.002) {
    vec2 jSpan = intersectBox(origin, ray, vec3(-2.15), vec3(2.15), stopNorm);
    if (jSpan.y > jSpan.x) {
      const int STEPS = 36;
      float stepLen = (jSpan.y - jSpan.x) / float(STEPS);
      float trans = 1.0;
      vec3 light = vec3(0.0);
      for (int i = 0; i < STEPS; ++i) {
        if (trans < 0.02) break;
        float t = jSpan.x + (float(i) + jitter) * stepLen;
        vec3 p = origin + ray * t;
        float s = dot(p, inc) / jetScale;
        if (s < -0.42 || s > 1.92) continue;

        float px = dot(p, uAxis) / jetScale;
        float py = dot(p, vAxis) / jetScale;
        float rPerp = length(vec2(px, py));

        // Shaped-charge cumulative jet punches sharply FORWARD (+s along incomingAxis);
        // keep backward blowback (-s) strictly to a tight entry breach collar.
        float outReach = mix(0.08, 0.28, jetPunch) * (1.0 - 0.35 * smoothstep(0.20, 0.55, age));
        float inReach = mix(0.42, 1.85, jetPunch) * (1.0 - 0.28 * smoothstep(0.25, 0.62, age));
        float sNorm = s < 0.0 ? (-s / max(outReach, 0.05)) : (s / max(inReach, 0.1));
        float axialMask = 1.0 - smoothstep(0.68, 1.04, sNorm);
        float dirWeight = s < 0.0 ? 0.55 : 1.0;

        float pinch = mix(0.072, 0.014, smoothstep(0.0, 0.95, sNorm)) * (0.45 + 0.55 * jetLife);
        float flowCoord = s * 5.2 - age * 30.0;
        float streak = fbm2(vec3(px * 15.0, py * 15.0, flowCoord), uNoiseTex);
        float machDiamonds = 0.60 + 0.40 * cos(s * 26.0 - age * 52.0);

        float radial = rPerp / max(pinch * (0.85 + 0.35 * streak), 0.005);
        float coreLance = exp(-radial * radial * 5.5) * axialMask * jetLife * dirWeight;
        float outerSheath = exp(-radial * radial * 1.65) * axialMask * jetLife * (0.55 + 0.55 * streak) * dirWeight;

        float spall = 0.0;
        if (spallLife > 0.002 && s < 0.06 && s > -0.36) {
          float backDist = max(0.0, -s + 0.03);
          float coneR = 0.055 + backDist * 0.90;
          float coneThickness = 0.070 + backDist * 0.22;
          float radialSpall = abs(rPerp - coneR * 0.62) / coneThickness;
          float spallNoise = fbm2(vec3(px * 9.0, py * 9.0, s * 8.0 + age * 14.0), uNoiseTex);
          float spallShape = exp(-radialSpall * radialSpall * 2.2) *
                             smoothstep(-0.36, -0.10, s) * (1.0 - smoothstep(0.01, 0.06, s));
          spall = spallShape * smoothstep(0.38, 0.78, spallNoise) * spallLife * 0.92;
        }

        float focal = 0.0;
        if (flash > 0.002) {
          vec3 fp = vec3(px, py, (s + 0.03) * 0.72) / 0.115;
          focal = (1.0 - smoothstep(0.10, 1.0, dot(fp, fp))) * flash * 2.1;
        }

        float emit = coreLance * (4.4 + 2.2 * machDiamonds) + outerSheath * 2.15 + spall * 1.45 + focal * 2.2;
        if (emit <= 0.002) continue;

        vec3 rad = vec3(1.8, 4.2, 7.2) * (coreLance * (4.4 + 2.2 * machDiamonds) + focal * 2.2)
                 + vec3(4.8, 1.45, 0.10) * (outerSheath * 2.15)
                 + vec3(3.6, 0.85, 0.06) * (spall * 1.45);
        float dens = (coreLance * 2.8 + outerSheath * 1.85 + spall * 1.35 + focal * 1.8);
        float depthFade = smoothstep(0.0, max(stepLen * 1.6, 0.06), stopNorm - t);
        float alpha = (1.0 - exp(-dens * stepLen * 3.6)) * depthFade;
        light += trans * alpha * (rad / max(dens, 1e-3));
        trans *= 1.0 - alpha;
      }
      jetCol = vec4(toneCompress(light, 0.95, 0.58), 1.0 - trans);
    }
  }

  vec4 smokeCol = vec4(0.0);
  if (ashLife > 0.002) {
    float lift = smoothstep(0.12, 2.8, age);
    float expand = smoothstep(0.08, 2.2, age);
    vec3 ventDir = normalize(-inc * 0.72 + vec3(0.0, 0.68, 0.0));
    vec3 loB = vec3(-1.8, air ? -1.8 : -0.05, -1.8);
    vec3 hiB = vec3(1.8, 2.35, 1.8);
    vec2 sSpan = intersectBox(origin, ray, loB, hiB, stopNorm);
    if (sSpan.y > sSpan.x) {
      const int STEPS = 20;
      float sStep = (sSpan.y - sSpan.x) / float(STEPS);
      vec3 sky = water ? vec3(0.45, 0.52, 0.58) : vec3(0.42, 0.39, 0.35);
      vec3 dark = vec3(0.045, 0.048, 0.054);
      vec3 lightDir = normalize(vec3(0.68, 0.52, -0.52));
      float trans = 1.0;
      vec3 res = vec3(0.0);
      for (int i = 0; i < STEPS; ++i) {
        if (trans < 0.03) break;
        float t = sSpan.x + (float(i) + jitter) * sStep;
        vec3 p = origin + ray * t;
        vec3 ashCenter = ventDir * (0.28 + 0.72 * lift) + vec3(0.0, 0.38 * lift, 0.0);
        vec3 q = (p - ashCenter) / vec3(0.32 + 0.24 * expand, 0.35 + 0.28 * expand, 0.32 + 0.24 * expand);
        float nVal = fbm2(p * 4.8 - ventDir * age * 1.4, uNoiseTex);
        float shape = 1.0 - smoothstep(0.35, 1.05, dot(q, q) + (nVal - 0.5) * 1.35);
        float soot = shape * ashLife;
        if (soot > 0.002) {
          float depthFade = smoothstep(0.0, max(sStep * 1.6, 0.06), stopNorm - t);
          float phase = saturate(dot(q, lightDir) * 0.85 + 0.42);
          vec3 tone = mix(dark, sky, smoothstep(0.05, 0.90, phase));
          float alpha = (1.0 - exp(-soot * 2.45 * sStep)) * depthFade;
          res += trans * alpha * tone;
          trans *= 1.0 - alpha;
        }
      }
      smokeCol = vec4(res, 1.0 - trans);
    }
  }
  return jetCol + smokeCol * (1.0 - jetCol.a);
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
    fragColor = vec4(acesOut(jc.rgb / max(jc.a, 1e-4), uExposure) * jc.a, jc.a);
    return;
  }

  bool isCluster = uWarhead > 1.5 && uWarhead < 2.5;
  bool isIncendiary = uWarhead > 3.5 && uWarhead < 4.5;
  bool isThermo = uWarhead > 5.5 && uWarhead < 6.5;

  float flameEnd = isIncendiary ? 2.55 : isThermo ? 1.85 : isCluster ? 0.68 : 1.05;
  float smokeFadeStart = isIncendiary ? 7.2 : isThermo ? 5.8 : isCluster ? 2.8 : 4.6;
  float smokeEnd = isIncendiary ? 15.8 : isThermo ? 13.4 : isCluster ? 8.1 : 11.4;

  float burnIn = smoothstep(0.008, 0.06, uAge);
  float burnOut = 1.0 - smoothstep(flameEnd * 0.38, flameEnd, uAge);
  float lightLife = burnIn * burnOut;
  float outerFade = 1.0 - smoothstep(uLife * 0.42, uLife * 0.96, uAge);
  float ashFade = 1.0 - smoothstep(smokeFadeStart, smokeEnd, uAge);
  float ashIn = smoothstep(0.07, 0.30, uAge);
  float ashLife = ashIn * pow(saturate(ashFade * outerFade), 1.65);
  float pulse = 1.0 - smoothstep(0.010, isThermo ? 0.16 : 0.10, uAge);

  float open = smoothstep(0.014, isIncendiary ? 0.95 : isThermo ? 0.85 : isCluster ? 0.40 : 0.52, uAge);
  float lift = smoothstep(0.08, smokeEnd * 0.88, uAge);
  float spread = smoothstep(0.08, smokeEnd * 0.78, uAge);

  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 axis = vec3(ca, 0.0, sa);
  vec3 side = vec3(-sa, 0.0, ca);
  vec3 noiseOff = vec3(fract(uSeed * 0.137), fract(uSeed * 0.293), fract(uSeed * 0.541)) * 17.3;

  float boxXZ = (isThermo ? 1.65 : isIncendiary ? 1.35 : 1.15) * (0.45 + 0.65 * spread);
  float boxMinY = air ? -boxXZ : 0.005;
  float boxTop = air ? boxXZ : (isThermo ? 2.85 : isIncendiary ? 2.25 : 2.10) * (0.45 + 0.75 * lift);

  vec4 shock = singleSphericalShock(origin, ray, stopNorm, uAge, radius, isThermo, water, air, uSeed);

  vec2 span = intersectBox(origin, ray, vec3(-boxXZ, boxMinY, -boxXZ), vec3(boxXZ, boxTop, boxXZ), stopNorm);
  float trans = 1.0;
  vec3 result = vec3(0.0);

  if (span.y > span.x) {
    const int STEPS = 42;
    float stepLen = (span.y - span.x) / float(STEPS);
    vec3 sky = isIncendiary ? vec3(0.32, 0.29, 0.27) : (water ? vec3(0.54, 0.60, 0.66) : vec3(0.52, 0.48, 0.43));
    vec3 dark = isIncendiary ? vec3(0.018, 0.016, 0.018) : (water ? vec3(0.032, 0.040, 0.052) : vec3(0.038, 0.034, 0.030));
    vec3 lightDir = normalize(vec3(0.68, 0.52, -0.52));

    vec3 fireOffsets[4];
    float sF = 0.85 + 0.60 * open;
    float capRise = isThermo ? smoothstep(0.12, 1.35, uAge) * 0.62 : 0.22 * open;
    fireOffsets[0] = vec3(0.0, air ? 0.0 : 0.18 + capRise, 0.0);
    fireOffsets[1] = axis * (0.14 + 0.24 * open) + vec3(0.0, air ? 0.06 : 0.14 + capRise * 0.7, 0.0);
    fireOffsets[2] = -axis * (0.12 + 0.24 * open) + side * 0.12 + vec3(0.0, air ? -0.05 : 0.14 + capRise * 0.8, 0.0);
    fireOffsets[3] = side * (-0.12 - 0.18 * open) + vec3(0.0, air ? 0.08 : 0.12 + capRise * 0.6, 0.0);

    vec3 ashOffsets[4];
    float colH = (air ? 0.35 : 0.24 + (isThermo ? 1.50 : 1.05) * lift);
    ashOffsets[0] = vec3(0.0, colH, 0.0) + axis * (0.14 * lift);
    ashOffsets[1] = axis * (0.16 + 0.22 * spread) + vec3(0.0, colH * 0.82, 0.0);
    ashOffsets[2] = -axis * (0.14 + 0.20 * spread) + side * 0.14 + vec3(0.0, colH * 0.66, 0.0);
    ashOffsets[3] = vec3(0.0, air ? 0.0 : 0.14 + colH * 0.36, 0.0);

    for (int i = 0; i < STEPS; ++i) {
      if (trans < 0.03) break;
      float t = span.x + (float(i) + jitter) * stepLen;
      vec3 p = origin + ray * t;
      float depthFade = smoothstep(0.0, max(stepLen * 1.6, 0.07), stopNorm - t);

      vec3 world = vec3(dot(p, axis), p.y, dot(p, side));
      vec3 sampleCoord = world * vec3(5.6, 4.8, 5.6) - vec3(0.025, 0.32, 0.02) * uAge + noiseOff;
      float fbm = fbm3(sampleCoord, uNoiseTex);
      float rough = fbm - 0.50;

      float density = 0.0, flame = 0.0;
      vec3 flameTone = vec3(0.0), ashTone = vec3(0.0);

      if (lightLife > 0.002) {
        vec3 invF = 1.0 / (vec3(isThermo ? 0.34 : 0.26, isThermo ? 0.32 : 0.28, isThermo ? 0.34 : 0.26) * sF);
        float heatD = 8.0;
        for (int j = 0; j < 4; ++j) {
          vec3 q = (p - fireOffsets[j]) * invF;
          heatD = min(heatD, dot(q, q));
        }
        if (heatD < 1.35) {
          float twist = fbm2(world * 9.5 + vec3(0.0, -uAge * 10.2, 17.0) + noiseOff, uNoiseTex);
          float edge = heatD + rough * 1.65 + (1.0 - twist) * 0.44;
          float contour = 1.0 - smoothstep(0.24, 0.82, edge);
          float energy = contour * (0.38 + 0.92 * smoothstep(0.22, 0.82, twist));
          float taper = air ? 1.0 : smoothstep(0.014, 0.095, p.y);
          float cooling = smoothstep(0.14, 0.86, uAge / max(flameEnd, 0.1));
          flame = energy * lightLife * taper * (isThermo ? 1.40 : 1.18) * (1.0 - 0.55 * cooling);
          float warmth = smoothstep(0.24, 0.88, energy * lightLife + rough * 0.45);
          flameTone = mix(vec3(1.15, 0.055, 0.003), vec3(2.65, 0.36, 0.015), warmth);
          flameTone = mix(flameTone, vec3(3.95, 1.45, 0.12), smoothstep(0.76, 0.98, energy) * (1.0 - 0.68 * cooling));
        }
      }

      if (ashLife > 0.001) {
        vec3 invA = 1.0 / vec3(0.28 + 0.26 * spread, 0.32 + 0.18 * spread, 0.28 + 0.26 * spread);
        float total = 0.0, lit = 0.0;
        for (int j = 0; j < 4; ++j) {
          vec3 q = (p - ashOffsets[j]) * invA;
          float edge = dot(q, q) + rough * 1.52;
          float shell = 1.0 - smoothstep(0.22, 0.92, edge);
          total += shell;
          lit += shell * saturate(dot(q, lightDir) * 0.85 + 0.34 + rough * 0.62);
        }
        float shape = (1.0 - exp(-total * 1.55)) * smoothstep(0.20, 0.74, fbm);
        float sootScale = isIncendiary ? 4.4 : isThermo ? 4.2 : isCluster ? 2.8 : 3.8;
        float soot = shape * ashLife * (air ? 1.0 : smoothstep(0.016, 0.10, p.y)) * sootScale;
        float relief = smoothstep(0.08, 0.88, lit / max(total, 0.001));
        ashTone = mix(dark * 0.72, sky * 0.64, relief);
        ashTone += vec3(1.45, 0.34, 0.03) * (isIncendiary ? 0.62 : 0.42) * lightLife * (1.0 - smoothstep(0.06, 0.72, p.y));
        density += soot;
        ashTone *= soot;
      }

      float init = 0.0;
      if (pulse > 0.002) {
        vec3 o = (p - vec3(0.0, air ? 0.0 : 0.14, 0.0)) * (isThermo ? vec3(3.2) : vec3(4.6));
        init = (1.0 - smoothstep(0.12, 1.0, dot(o, o))) * pulse;
      }
      float ext = density + flame * 2.55 + init * 6.4;
      if (ext <= 0.001) continue;
      vec3 radiance = ashTone + flameTone * flame * 2.35 + vec3(2.05, 1.45, 0.85) * init * 6.2;
      float alpha = (1.0 - exp(-ext * stepLen)) * depthFade;
      result += trans * alpha * radiance / ext;
      trans *= 1.0 - alpha;
    }
  }

  vec4 body = vec4(toneCompress(result, 0.92, 0.48), 1.0 - trans);
  vec4 combined = shock + body * (1.0 - shock.a);
  if (combined.a <= 0.001) discard;
  fragColor = vec4(acesOut(combined.rgb / max(combined.a, 1e-4), uExposure) * combined.a, combined.a);
}
`;

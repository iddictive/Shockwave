// WebGL2 / GLSL 300 es shared atmosphere, storm-cloud sky, 3D OBB blast shadow/diffraction helpers,
// Pass 3c depth-softened foreground storm rain, coastal surf/wake, and HDR copy/blit shaders.
// Dead legacy volume/terrain/shockwave shaders (~1,600 lines) removed; dedicated Pro/GPU modules own them.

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

// Volume fullscreen proxy vertex shader (shared by plume & shockwave shaders)
export const VOLUME_PROXY_VS = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Fallback AgX-inspired blit shader (primary post-processing lives in demo/vfx_post.js)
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
  float mask = smoothstep(2.0, 4.8, lum);
  return min(c * mask, vec3(8.0));
}

void main() {
  vec3 base = texture(uSceneTex, vUv).rgb;
  vec2 t1 = uTexelSize * 3.5;
  vec2 t2 = uTexelSize * 9.0;
  vec3 b = bloomSample(vUv) * 0.24;
  b += (bloomSample(vUv + vec2(t1.x, 0.0)) + bloomSample(vUv - vec2(t1.x, 0.0))
      + bloomSample(vUv + vec2(0.0, t1.y)) + bloomSample(vUv - vec2(0.0, t1.y))) * 0.11;
  b += (bloomSample(vUv + vec2(t2.x, t2.y)) + bloomSample(vUv + vec2(-t2.x, t2.y))
      + bloomSample(vUv + vec2(t2.x, -t2.y)) + bloomSample(vUv + vec2(-t2.x, -t2.y))) * 0.08;

  vec3 mapped = acesFilm((base + b * 0.26) * uExposure);
  vec2 q = vUv * 2.0 - 1.0;
  float vig = 1.0 - smoothstep(0.68, 1.48, dot(q, q)) * 0.20;
  mapped = pow(max(mapped * vig, vec3(0.0)), vec3(1.0 / 2.2));
  fragColor = vec4(mapped, 1.0);
}
`;

// ============================================================================
// Shared Weather-Coupled North-Atlantic Storm Sky GLSL (used by SKY_FS, OCEAN_GPU_FS, BASALT_CLIFF_FS)
// Single wind SSOT: clouds advect strictly along windXZ (WeatherEngine.windXZ()).
// ============================================================================
export const STORM_SKY_GLSL = /* glsl */ `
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

vec3 evalStormSkyWeather(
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
  float blastIntensity
) {
  vec3 d = normalize(dir);
  float h = clamp(d.y, 0.0, 1.0);
  float storm = clamp(stormFactor, 0.0, 1.0);
  float cover = clamp(cloudCover, 0.15, 1.0);

  // Weather-calibrated North Atlantic brooding sky gradient
  vec3 horizonCol = mix(skyHorizon, skyHorizon * vec3(0.56, 0.60, 0.66), storm * 0.78);
  vec3 zenithCol  = mix(skyZenith,  skyZenith  * vec3(0.42, 0.48, 0.56), storm * 0.82);
  vec3 midCol     = mix(horizonCol, zenithCol, 0.58);
  vec3 baseSky = mix(horizonCol, midCol, smoothstep(0.0, 0.24, h));
  baseSky = mix(baseSky, zenithCol, smoothstep(0.18, 0.82, h));

  // Silver-blue storm break behind cloud deck (pole-safe at zenith/nadir, dimmed in Storm)
  vec3 sDir = normalize(sunDir);
  float sunCos = max(dot(d, sDir), 0.0);
  float horizLen = length(d.xz);
  vec2 horizDir = horizLen > 1e-4 ? (d.xz / horizLen) : vec2(0.0);
  float azMask = smoothstep(0.02, 0.24, horizLen) * smoothstep(-0.06, 0.06, d.y);
  float breakAz = max(dot(horizDir, normalize(sDir.xz + vec2(1e-5))), 0.0) * azMask;
  float breakVis = mix(1.0, 0.26, storm);
  vec3 breakTint = mix(vec3(0.19, 0.31, 0.48), sunColor * 0.34, 0.45);
  vec3 breakGlow = breakTint * (
    pow(max(breakAz, 0.0), 3.0) * exp(-h * 3.1) * 0.94 +
    pow(max(sunCos, 0.0), 20.0) * 0.42 * smoothstep(-0.06, 0.08, d.y)
  ) * breakVis;
  baseSky += breakGlow;

  // Layered thundercloud deck advecting strictly along WeatherEngine.windXZ()
  float proj = 1.0 / (max(h, 0.0) + 0.16);
  vec2 windDrift = windXZ * (timeSec * 0.00058);
  vec2 cloudUV = d.xz * proj * 0.72 - windDrift;
  float c1 = skyFbm(cloudUV);
  float c2 = skyFbm(cloudUV * 2.3 + vec2(4.2, -3.7) - windDrift * 1.45);
  float c3 = skyFbm(cloudUV * 4.8 + vec2(-9.1, 2.4));
  float billow = c1 * 0.56 + c2 * 0.30 + c3 * 0.14;

  // Cloud cover threshold shifts smoothly from Clear (0.45) -> Squall (0.72) -> Storm (0.94)
  float covLow = mix(0.42, 0.10, cover);
  float covHigh = mix(0.84, 0.58, cover);
  float density = smoothstep(covLow, covHigh, billow);

  float edgeLight = smoothstep(0.70, 0.22, c2) * (0.20 + 0.80 * pow(max(breakAz, 0.0), 1.8)) * breakVis;
  vec3 cloudDark = mix(vec3(0.011, 0.016, 0.025), vec3(0.005, 0.008, 0.014), storm);
  vec3 cloudMid  = mix(vec3(0.038, 0.052, 0.072), vec3(0.016, 0.024, 0.034), storm);
  vec3 cloudRim  = mix(vec3(0.21, 0.30, 0.42), vec3(0.08, 0.11, 0.15), storm);
  vec3 cloudCol = mix(cloudDark, cloudMid, smoothstep(0.18, 0.80, c1));
  cloudCol = mix(cloudCol, cloudRim, edgeLight * 0.68 * (1.0 - smoothstep(0.20, 0.78, h)));

  // Subtle seeded distant sheet-lightning flicker deep inside upper storm thunderheads
  if (lightningFlash > 0.001) {
    float sheetCell = smoothstep(0.46, 0.84, c1 * 0.7 + c3 * 0.3);
    float sheetAz = pow(max(dot(horizDir, normalize(vec2(-0.72, -0.69))), 0.0), 4.0) * azMask;
    float sheetBand = smoothstep(0.05, 0.28, h) * (1.0 - smoothstep(0.42, 0.82, h));
    cloudCol += vec3(0.42, 0.58, 0.88) * sheetCell * (0.25 + 0.75 * sheetAz) * sheetBand * lightningFlash * 0.95;
  }

  float cloudMask = density * smoothstep(0.0, 0.15, h) * mix(0.84, 0.98, cover);
  baseSky = mix(baseSky, cloudCol, cloudMask);

  // Fiery blast bounce illuminating storm cloud undersides directly over detonation
  if (blastIntensity > 0.001) {
    vec3 bDir = normalize(blastDir);
    float bCos = max(dot(d, bDir), 0.0);
    float bAz = max(dot(horizDir, normalize(bDir.xz + vec2(1e-5))), 0.0) * azMask;
    float tightHalo = pow(max(bCos, 0.0), 12.0) * 0.85 + pow(max(bCos, 0.0), 34.0) * 1.15;
    float lowScatter = exp(-h * 7.2) * pow(max(bAz, 0.0), 16.0) * 0.28;
    float cloudBounce = mix(0.32, 1.35, density * smoothstep(0.0, 0.14, h));
    baseSky += blastColor * (tightHalo + lowScatter) * cloudBounce * blastIntensity * 0.22;
  }

  // Smooth lower hemisphere seamlessly matches storm horizon so high-altitude downward views have 0 seam
  vec3 lowerCol = mix(horizonCol, vec3(0.010, 0.018, 0.030), smoothstep(0.0, -0.20, d.y));
  baseSky = mix(baseSky, lowerCol, smoothstep(0.02, -0.06, d.y));
  return baseSky;
}

// Backward-compatible 6-arg convenience wrapper
vec3 evalStormSky(vec3 dir, float timeSec, vec3 sunDir, vec3 blastDir, vec3 blastColor, float blastIntensity) {
  return evalStormSkyWeather(
    dir,
    timeSec,
    sunDir,
    vec3(0.86, 0.93, 1.0),
    vec3(0.068, 0.098, 0.138),
    vec3(0.010, 0.016, 0.026),
    0.55,
    0.0,
    vec2(6.17, 10.30),
    0.0,
    blastDir,
    blastColor,
    blastIntensity
  );
}
`;

// ============================================================================
// Shared 3D OBB Ray-Slab Blast Shadow & Sea Wave Diffraction GLSL Helper
// Matches MASTER-ABSOLUTE-SPEC.md §3.1 & §3.2 verbatim (uObsCenterYaw[8], uObsHalfExt[8], uObsCount)
// ============================================================================
export const OBB_DIFFRACTION_GLSL = /* glsl */ `
// Evaluates soft geometric blast-light occlusion (0 = lit, 1 = deep radial shadow behind OBB)
float evalObbBlastShadow(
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

    // Transform segment blastPos -> pWorld into OBB local space
    vec3 dp = pWorld - cPos;
    vec3 pL = vec3(dp.x * cs - dp.z * sn, dp.y, dp.x * sn + dp.z * cs);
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

    // Occluded when obstacle lies strictly between blast origin and query surface point
    if (tEnter < tExit && tExit > 0.002 && tEnter > 0.002 && tEnter < 0.996) {
      float tMid = clamp(0.5 * (tEnter + tExit), 0.0, 1.0);
      vec3 mid = oL + d * tMid;
      vec3 clearance = h - abs(mid);
      float minClear = min(clearance.x, min(clearance.y, clearance.z));
      // Soft penumbra scales with fireball radius and distance beyond obstacle
      float segLen = length(d);
      float behindFrac = clamp(1.0 - tExit, 0.0, 1.0);
      float penumbra = max(0.75, fireRadius * (0.12 + 0.34 * behindFrac));
      float localSh = smoothstep(-0.35, penumbra, minClear);
      // Avoid hard shadow artifact right on windward grazing pixels
      float distFromEntry = (1.0 - tExit) * segLen;
      localSh *= smoothstep(0.0, 1.2, distFromEntry);
      shadow = max(shadow, localSh);
      if (shadow >= 0.98) break;
    }
  }
  return clamp(shadow, 0.0, 0.96);
}
`;

// ============================================================================
// Weather-Coupled Storm Sky Dome Shaders
// ============================================================================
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

${STORM_SKY_GLSL}

void main() {
  vec3 dir = normalize(vDir);
  vec3 blastDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));
  vec3 sunCol = length(uSunColor) > 0.001 ? uSunColor : vec3(0.86, 0.93, 1.0);
  vec3 horCol = length(uSkyHorizon) > 0.001 ? uSkyHorizon : vec3(0.068, 0.098, 0.138);
  vec3 zenCol = length(uSkyZenith) > 0.001 ? uSkyZenith : vec3(0.010, 0.016, 0.026);
  float cov = uCloudCover > 0.001 ? uCloudCover : 0.55;
  vec2 wXZ = length(uWindXZ) > 0.001 ? uWindXZ : vec2(6.17, 10.30);

  vec3 col = evalStormSkyWeather(
    dir,
    uTime,
    uSunDir,
    sunCol,
    horCol,
    zenCol,
    cov,
    uStormFactor,
    wXZ,
    uLightningFlash,
    blastDir,
    uBlastColor,
    uBlastIntensity
  );
  fragColor = vec4(col, 1.0);
}
`;

// ============================================================================
// Backward-Compatible Ocean Shaders (primary 100% GPU Polar Ocean lives in demo/ocean_gpu.js)
// Updated with unified uWindDir & seamless circular horizon fog!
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
uniform vec2 uWindXZ;
uniform sampler2D uFoamTex;
uniform float uFogDensity;
uniform float uRainIntensity;
uniform float uRainPhase;
uniform float uMarineAerosol;

${STORM_SKY_GLSL}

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

void main() {
  vec3 toEye = uEye - vWorldPos;
  float dist = length(toEye);
  vec3 eye = toEye / max(dist, 1e-4);
  vec3 macroN = normalize(vNormal);
  float windFactor = clamp(uWindSpeed / 20.0, 0.0, 1.2);
  vec2 windDir = length(uWindXZ) > 1e-3 ? normalize(uWindXZ) : normalize(vec2(0.5141, 0.8577));

  vec3 n0 = seaGradNoiseD(vWorldXZ * 0.08 - windDir * uTime * 0.35);
  vec3 n1 = seaGradNoiseD(vWorldXZ * 0.24 + vec2(-windDir.y, windDir.x) * uTime * 0.45);
  vec2 slope = (n0.yz * 0.14 + n1.yz * 0.09) * mix(0.85, 1.4, windFactor) * (1.0 - 0.5 * smoothstep(260.0, 1400.0, dist));
  vec3 n = normalize(vec3(macroN.x - slope.x, max(macroN.y, 0.30), macroN.z - slope.y));

  vec3 waterBody = mix(vec3(0.003, 0.014, 0.032), vec3(0.010, 0.042, 0.072), clamp((vWorldPos.y + 4.5) / 14.0, 0.0, 1.0));
  float fresnel = clamp(seaFresnel(max(dot(n, eye), 0.0)) * 0.82, 0.03, 0.68);
  vec3 reflDir = reflect(-eye, n);
  reflDir.y = max(reflDir.y, 0.012);
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));
  vec3 skyRefl = evalStormSky(reflDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);

  vec3 sunL = normalize(uSunDir);
  vec3 sunH = normalize(eye + sunL);
  vec3 sunGlint = vec3(0.62, 0.84, 1.05) * seaGGXDistribution(max(dot(n, sunH), 0.0), 0.18) * max(dot(n, sunL), 0.0) * 0.075;
  vec3 color = waterBody * (1.0 - fresnel * 0.56) + skyRefl * fresnel + sunGlint;

  float foamAmt = clamp(max(vFoam, smoothstep(0.18, 0.70, vWaveLoad) * 0.85), 0.0, 0.90);
  if (foamAmt > 0.01) {
    float fTex = texture(uFoamTex, vWorldXZ * 0.075 + windDir * (uTime * 0.03)).r;
    float a = smoothstep(mix(0.76, 0.24, foamAmt), 0.86, fTex) * foamAmt;
    color = mix(color, vec3(0.78, 0.86, 0.94), a);
  }

  float fogFactor = 1.0 - exp(-pow(max(dist * max(uFogDensity, 0.0005), 0.0), 1.22));
  vec3 horizonDir = normalize(vec3(-eye.x, 0.0, -eye.z));
  vec3 fogCol = evalStormSky(horizonDir, uTime, uSunDir, blastSkyDir, uBlastColor, uBlastIntensity);
  color = mix(color, fogCol, clamp(fogFactor, 0.0, 1.0));
  fragColor = vec4(color, 1.0);
}
`;

// ============================================================================
// Coastal Surf Ring Fallback Shaders (GPU wave-conformed surf lives in demo/sea_environment.js)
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
  float radial = vUv.y;
  float edgeIn = smoothstep(0.0, 0.14, radial);
  float edgeOut = 1.0 - smoothstep(0.28, 1.0, radial);
  float pulse = 0.5 + 0.5 * sin(radial * 16.0 - uTime * 2.4 + vUv.x * 18.85);
  float surgeBand = smoothstep(0.18, 0.85, pulse) * (1.0 - radial * 0.55);

  vec2 fuv1 = vWorldPos.xz * 0.085 + vec2(uTime * 0.03, -uTime * 0.02);
  vec2 fuv2 = vWorldPos.xz * 0.19 - vec2(uTime * 0.02, uTime * 0.04);
  float n1 = texture(uFoamTex, fuv1).r;
  float n2 = texture(uFoamTex, fuv2).r;
  float lace = smoothstep(0.22, 0.76, n1 * 0.65 + n2 * 0.55 + surgeBand * 0.32);

  float alpha = clamp(edgeIn * edgeOut * (0.35 + 0.65 * surgeBand) * lace * 0.92, 0.0, 0.88);
  if (alpha <= 0.0001) discard;

  float bDist = length(uBlastPos - vWorldPos);
  float bAtten = 1.0 / (1.0 + bDist * bDist * 0.00008);
  vec3 col = vec3(0.76, 0.85, 0.94) + uBlastColor * uBlastIntensity * bAtten * 0.22;
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Destroyer Waterline Collar Fallback Shader (replaced by conformal hull SDF in ocean_gpu.js)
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
  float radial = vUv.y;
  float inner = smoothstep(0.0, 0.12, radial);
  float outer = 1.0 - smoothstep(0.22, 1.0, radial);
  float bowBoost = 0.72 + 0.48 * smoothstep(0.55, 1.0, cos(vUv.x * 6.28318));

  vec2 uv1 = vWorldPos.xz * 0.16 + vec2(0.0, -uTime * 0.22);
  vec2 uv2 = vWorldPos.xz * 0.31 + vec2(uTime * 0.06, -uTime * 0.14);
  float lace = smoothstep(0.20, 0.74, texture(uFoamTex, uv1).r * 0.65 + texture(uFoamTex, uv2).r * 0.55);

  float alpha = clamp(inner * outer * bowBoost * lace * 0.92, 0.0, 0.88);
  if (alpha <= 0.0001) discard;

  float bDist = length(uBlastPos - vWorldPos);
  float bAtten = 1.0 / (1.0 + bDist * bDist * 0.00008);
  vec3 col = vec3(0.80, 0.89, 0.98) + uBlastColor * uBlastIntensity * bAtten * 0.26;
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Pass 3c Foreground 8-Lane Coprime Storm Rain Streaks (soft depth-tested vs sceneRT.depthTexture!)
// Aligned strictly with WeatherEngine.windXZ() via uLaneVel; visible IN FRONT of blast dust/smoke!
// ============================================================================
export const RAIN_FIELD_VS = /* glsl */ `
precision highp float;
precision highp int;

out vec4 vTint;
out vec2 vUv;
out float vLinearZ;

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
uniform float uLightningFlash;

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
  float admission = uRainAlpha * edge * smoothstep(1.1, 4.0, dist) * clamp(uDropCount - float(n), 0.0, 1.0);

  if (admission <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vTint = vec4(0.0);
    vUv = vec2(0.0);
    vLinearZ = 1e6;
    return;
  }

  vec3 absHead = uEye + head;
  if (absHead.y < -0.5) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vTint = vec4(0.0);
    vUv = vec2(0.0);
    vLinearZ = 1e6;
    return;
  }

  // Organic wind-gust rain curtains driven by lane shift
  float gust = 0.70 + 0.42 * sin(absHead.x * 0.052 + absHead.z * 0.039 + lShift.x * 6.283185)
                          * cos(absHead.z * 0.041 - absHead.x * 0.027 + lShift.z * 6.283185);
  admission *= clamp(gust, 0.38, 1.18);

  float flutter = seed.z - 0.5;
  float exposure = mix(0.015, 0.034, size * size);
  vec3 vel = lVel.xyz;
  vel.y *= 0.90 + 0.20 * seed.x;
  vel.xz += vec2(flutter, seed.y - 0.5) * 1.4;

  vec3 eyeHead = (uViewMat * vec4(head, 0.0)).xyz;
  vec3 eyeTail = eyeHead - (uViewMat * vec4(vel, 0.0)).xyz * exposure;
  vec4 h = uProjMat * vec4(eyeHead, 1.0);
  vec4 t = uProjMat * vec4(eyeTail, 1.0);
  if (min(h.w, t.w) < 0.25) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    vTint = vec4(0.0);
    vUv = vec2(0.0);
    vLinearZ = 1e6;
    return;
  }

  vec2 vp = max(uViewport, vec2(1.0));
  vec2 seg = (h.xy / h.w - t.xy / t.w) * vp * 0.5;
  float segPx = length(seg);
  vec2 axis = segPx > 0.001 ? seg / segPx : vec2(0.0, 1.0);
  vec2 side = vec2(-axis.y, axis.x);

  float opticalRadius = mix(0.0055, 0.0135, size);
  float footprint = opticalRadius * abs(uProjMat[1][1]) * vp.y * 0.5 / h.w;
  float blur = 1.0 - smoothstep(1.8, 7.0, dist);
  float width = clamp(footprint + 0.58, 0.80, 1.82) + blur * 0.72;

  vec2 q = position.xy;
  float atHead = q.y * 0.5 + 0.5;
  gl_Position = mix(t, h, atHead);
  gl_Position.xy += (side * (q.x * width) + axis * (q.y * 0.50)) * (2.0 / vp) * gl_Position.w;

  // Dynamic storm skylight + blast flash + distant sheet-lightning illumination on rain streaks
  vec3 toBlast = uBlastPos + vec3(0.0, 26.0, 0.0) - absHead;
  float bDist2 = dot(toBlast, toBlast);
  float bAtten = 1.0 / (1.0 + bDist2 * 0.000075);
  vec3 light = uSkyTint * mix(0.72, 1.18, size)
             + vec3(0.55, 0.72, 0.98) * (uLightningFlash * 0.55)
             + uBlastColor * (uBlastIntensity * bAtten * 0.85);

  // Calibrated Pass 3c visibility: crisp alpha 0.34..0.68 in Storm
  float alpha = admission * exp(-0.0078 * dist) * mix(0.34, 0.68, size) * (1.0 - 0.45 * blur);
  vTint = vec4(min(light, vec3(2.8)), clamp(alpha, 0.0, 0.78));
  vUv = vec2(q.x, atHead);
  vLinearZ = mix(-eyeTail.z, -eyeHead.z, atHead);
}
`;

export const RAIN_FIELD_FS = /* glsl */ `
precision highp float;
in vec4 vTint;
in vec2 vUv;
in float vLinearZ;
out vec4 fragColor;

uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uCamNear;
uniform float uCamFar;
uniform float uUseSceneDepth;

void main() {
  float across = clamp(1.0 - vUv.x * vUv.x, 0.0, 1.0);
  float tail = smoothstep(0.0, 0.68, vUv.y);
  float cap = 1.0 - smoothstep(0.76, 1.0, vUv.y);
  float a = vTint.a * across * across * (0.12 + 0.88 * tail) * cap;

  // Soft depth termination against full-res sceneRT depth in Pass 3c (rain falls cleanly in front of dust/smoke
  // while occluding naturally behind foreground ships, cliffs, bunker walls, and terrain ridges!)
  if (uUseSceneDepth > 0.5) {
    vec2 sUv = gl_FragCoord.xy / max(uViewport, vec2(1.0));
    float rawD = texture(uSceneDepthTex, sUv).r;
    if (rawD < 0.99999) {
      float zNear = max(uCamNear, 0.1);
      float zFar = max(uCamFar, zNear + 1.0);
      float sceneLinZ = (zNear * zFar) / max(zFar - rawD * (zFar - zNear), 1e-4);
      a *= smoothstep(-0.45, 1.35, sceneLinZ - vLinearZ);
    }
  }

  if (a <= 0.0001) discard;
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
  float t = vUv.y;
  float u = vUv.x * 2.0 - 1.0;
  float absU = abs(u);

  float dArm = (absU - 0.78) / 0.14;
  float armBand = exp(-dArm * dArm);
  float cusp = 0.65 + 0.35 * sin(t * 28.0 - uTime * 5.2 + absU * 6.0);
  float centerTrail = exp(-pow(absU / (0.28 + t * 0.12), 2.0)) * (1.0 - smoothstep(0.15, 0.92, t)) * 0.78;
  float fadeLen = smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.35, 1.0, t));

  vec2 fuv1 = vWorldPos.xz * 0.14 + vec2(0.0, -uTime * 0.24);
  vec2 fuv2 = vWorldPos.xz * 0.29 + vec2(uTime * 0.05, -uTime * 0.18);
  float pat = texture(uFoamTex, fuv1).r * 0.62 + texture(uFoamTex, fuv2).r * 0.52;
  float lacy = smoothstep(0.22, 0.76, pat);

  float raw = max(armBand * cusp * 0.92, centerTrail) * fadeLen * lacy;
  float alpha = clamp(raw * 0.86, 0.0, 0.82);
  if (alpha <= 0.0001) discard;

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
  float h = vUv.y;

  float fingers = 0.52 + 0.48 * sin(ang * 9.0 + sin(ang * 4.0) * 1.6) * cos(ang * 5.0 - uLifeFrac * 2.2);
  float tipMask = 1.0 - smoothstep(0.32 + 0.44 * fingers, 0.98, h);
  float baseMask = smoothstep(0.0, 0.14, h);
  float env = smoothstep(0.0, 0.08, uLifeFrac) * pow(max(1.0 - clamp(uLifeFrac, 0.0, 1.0), 0.0), 1.35);

  vec2 uv1 = vec2(vUv.x * 5.0, h * 1.8 - uLifeFrac * 0.9);
  vec2 uv2 = vec2(vUv.x * 11.0 + 0.37, h * 3.2 - uLifeFrac * 1.4);
  float pat = texture(uFoamTex, uv1).r * 0.62 + texture(uFoamTex, uv2).r * 0.52;
  float spray = smoothstep(0.24, 0.78, pat + (1.0 - h) * 0.28);

  float alpha = clamp(baseMask * tipMask * spray * env * min(uStrength, 1.4) * 0.86, 0.0, 0.88);
  if (alpha <= 0.0001) discard;

  vec3 col = mix(vec3(0.46, 0.58, 0.68), vec3(0.88, 0.94, 1.00), clamp(h * 0.55 + pat * 0.45, 0.0, 1.0));
  col += uBlastColor * (uBlastIntensity * 0.20 * (1.0 - h * 0.5));
  fragColor = vec4(col, alpha);
}
`;

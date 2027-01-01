// WebGL2 / GLSL 300 es next-gen volumetric plume & fluid dynamics shaders:
// 1. NUCLEAR_VOLUME_PRO_FS:
//    - Real height-dependent atmospheric wind advection & shear from uWindXZ (1/uRadius scaled)
//    - Dynamic wind-shifted AABB + crater-aware lower bound (-max(0.28, uCraterDepth/radius + 0.14))
//    - Progressive late-stage turbulent filament erosion (tattered wind-drifting wisps > 5.2s)
//    - Full Sea vs Land vs Air optical differentiation + 2-tap Beer-Powder multiple scattering
// 2. IMPACT_VOLUME_PRO_FS:
//    - True buoyant 5-lobe toroidal vortex plumes (continuous pow(age, 0.74) climb, pow(age, 0.62)
//      entrainment broadening, semi-Lagrangian vortex ring curl, height-sheared uWindXZ advection)
//    - Midair detonation morphs into a rising, rolling, wind-sheared toroidal flak-smoke vortex
//    - Single-pass unified volumetric Cluster salvo (primary + uSubBlasts[0..uSubCount-1]) with
//      exact cross-plume depth sorting, coarse bounding skip, and cross-plume Beer-Powder shadows
//    - Physically correct FORWARD FocusedJet (+s = forward supersonic plasma/copper lance with
//      Mach diamonds; -s = short tight entry breach collar) + tall unclipped rising breach plume
//
// Paired with VOLUME_PROXY_VS (no varyings; Three.js prepends `#version 300 es` for THREE.GLSL3).
// Premultiplied linear HDR output with zero tonemapping or gamma encoding.

const PLUME_COMMON_GLSL = /* glsl */ `
#define saturate(x) clamp(x, 0.0, 1.0)

float sq(float x) {
  return x * x;
}

float ignNoise(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
}

vec3 safeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  if (lenSq < 1e-10) return fallback;
  return v * inversesqrt(lenSq);
}

void basisFromAxis(vec3 axis, out vec3 b1, out vec3 b2) {
  vec3 refVec = abs(axis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  b1 = safeNormalize(cross(axis, refVec), vec3(1.0, 0.0, 0.0));
  b2 = cross(axis, b1);
}

float softUnion(float a, float b, float k) {
  float invK = 1.0 / max(k, 1e-4);
  float h = saturate(0.5 + 0.5 * (b - a) * invK);
  return mix(b, a, h) - k * h * (1.0 - h);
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

vec2 intersectSphere(vec3 origin, vec3 rayDir, vec3 center, float radius, float tMin, float tMax) {
  if (tMax <= tMin) return vec2(1.0, -1.0);
  vec3 oc = origin - center;
  float b = dot(oc, rayDir);
  float c = dot(oc, oc) - radius * radius;
  float disc = b * b - c;
  if (disc <= 0.0) return vec2(1.0, -1.0);
  float root = sqrt(disc);
  float t0 = max(tMin, -b - root);
  float t1 = min(tMax, -b + root);
  return t1 > t0 ? vec2(t0, t1) : vec2(1.0, -1.0);
}

vec2 intersectAxisCyl(vec3 origin, vec3 ray, vec3 axis, float cylR, float tMin, float tMax) {
  if (tMax <= tMin) return vec2(1.0, -1.0);
  vec3 oP = origin - axis * dot(origin, axis);
  vec3 dP = ray - axis * dot(ray, axis);
  float a = dot(dP, dP);
  float b = dot(oP, dP);
  float c = dot(oP, oP) - cylR * cylR;
  if (a <= 1e-8) return c <= 0.0 ? vec2(tMin, tMax) : vec2(1.0, -1.0);
  float disc = b * b - a * c;
  if (disc <= 0.0) return vec2(1.0, -1.0);
  float root = sqrt(disc);
  float t0 = max(tMin, (-b - root) / a);
  float t1 = min(tMax, (-b + root) / a);
  return t1 > t0 ? vec2(t0, t1) : vec2(1.0, -1.0);
}

// Periodic 4-channel 64^3 3D volume texture:
// R = smooth periodic value noise, G = inverted-Worley cauliflower billow,
// B = high-freq periodic curl/tear detail, A = Worley edge ridges
float billowFbm3(vec3 p, sampler3D noiseTex) {
  vec4 s0 = texture(noiseTex, p * 0.38);
  vec4 s1 = texture(noiseTex, p * 0.82 + vec3(0.37, 0.19, 0.53));
  vec4 s2 = texture(noiseTex, p * 1.75 + vec3(0.11, 0.71, 0.29));
  return s0.g * 0.52 + s1.g * 0.30 + s2.b * 0.18;
}

float billowFbm2Fast(vec3 p, sampler3D noiseTex) {
  vec4 s0 = texture(noiseTex, p * 0.38);
  vec4 s1 = texture(noiseTex, p * 0.86 + vec3(0.37, 0.19, 0.53));
  return s0.g * 0.64 + s1.g * 0.36;
}

vec3 curlWarp3(vec3 p, sampler3D noiseTex, float amt) {
  vec3 a = texture(noiseTex, p * 0.32 + vec3(0.13, 0.41, 0.27)).rgb - 0.5;
  vec3 b = texture(noiseTex, p * 0.72 + a * 0.28 + vec3(0.61, 0.17, 0.83)).rgb - 0.5;
  return p + (a * 0.65 + b * 0.35) * amt;
}

vec3 curlWarpFast(vec3 p, sampler3D noiseTex, float amt) {
  vec3 a = texture(noiseTex, p * 0.34 + vec3(0.13, 0.41, 0.27)).rgb - 0.5;
  return p + a * amt;
}

float fbm2Smooth(vec3 p, sampler3D noiseTex) {
  float a = texture(noiseTex, p * 0.38).r;
  float b = texture(noiseTex, p * 0.88 + vec3(0.31, 0.67, 0.19)).r;
  return a * 0.65 + b * 0.35;
}

// Physically inspired blackbody ramp: dark soot crimson -> fiery orange -> molten amber -> blazing white-gold HDR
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
  float signW = wp.w >= 0.0 ? 1.0 : -1.0;
  return wp.xyz / (max(abs(wp.w), 1e-6) * signW);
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
`;

// ============================================================================
// NUCLEAR_VOLUME_PRO_FS
// ============================================================================
export const NUCLEAR_VOLUME_PRO_FS = /* glsl */ `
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
uniform float uSurface;     // 0=Sea, 1=Land, 2=Air
uniform float uShowShock;   // 1.0 or 0.0
uniform float uExposure;
uniform vec2 uWindXZ;       // Wind velocity (m/s)
uniform float uCraterDepth; // Crater excavation depth (m >= 0)

${PLUME_COMMON_GLSL}

// Height-dependent atmospheric boundary-layer wind advection & shear.
// Monotonic in y so AABB min/max bounds are strictly exact.
vec2 nuclearWindOffset(float y, float safeAge, vec2 windNorm, bool isAir) {
  float hEff = isAir ? max(y + 1.2, 0.0) : max(y, 0.0);
  float shelter = isAir ? 1.0 : smoothstep(-0.18, 0.14, y);
  float shear = isAir
    ? (0.34 + 0.42 * pow(max(hEff + 0.08, 1e-4), 0.65))
    : ((0.12 + 0.56 * pow(max(hEff + 0.03, 1e-4), 0.74)) * shelter);
  return windNorm * (0.24 * pow(max(safeAge, 1e-4), 1.08) * shear);
}

// Returns vec2(density, thermalTemp) with real wind advection, toroidal vortex roll,
// crater-coupled stem throat, base-surge dust/mist skirt, Wilson cap, and late turbulent breakup.
vec2 nuclearField(
  vec3 q, float age, vec4 variant, float surface, vec2 windNorm, float craterNorm
) {
  vec3 contactPt = q;
  float safeAge = max(age, 0.001);
  bool isAir = surface > 1.5;
  bool isWater = surface < 0.5;
  bool isLand = !isAir && !isWater;

  float growth = 1.0 - exp(-safeAge * (1.35 + variant.y * 0.30));
  float height = 0.24 + (1.06 + variant.z * 0.14) * pow(safeAge, 0.72);
  float spread = 0.20 + growth * (0.94 + variant.w * 0.14) + 0.19 * pow(safeAge, 0.86);

  // Real height-dependent downwind advection & shear from uWindXZ
  vec2 windShift = nuclearWindOffset(q.y, safeAge, windNorm, isAir);
  vec3 qs = vec3(q.x - windShift.x, q.y, q.z - windShift.y);
  qs.xz *= vec2(0.94 + variant.x * 0.14, 1.06 - variant.x * 0.14);

  float radial = length(qs.xz);
  float capY = qs.y - height;
  float rollRadius = spread * 0.66;
  vec2 roll = vec2(radial - rollRadius, capY);

  // Semi-Lagrangian toroidal buoyant vortex curl coordinates
  float capMask = smoothstep(-0.16, 0.36, capY + spread * 0.36);
  float rollWeight = capMask * exp(-dot(roll, roll) / max(spread * spread * 0.32, 0.07));
  float riseDrift = height * 0.46 + safeAge * 0.28;
  vec3 flow = vec3(qs.x - windNorm.x * safeAge * 0.06, qs.y - riseDrift, qs.z - windNorm.y * safeAge * 0.06);
  float turn = safeAge * 0.48 + 0.38 * (1.0 - exp(-safeAge * 0.90));
  float cT = cos(turn), sT = sin(turn);
  vec2 rolled = vec2(cT * roll.x - sT * roll.y, sT * roll.x + cT * roll.y);
  vec2 safeXZ = radial > 1e-4 ? (qs.xz / radial) : vec2(1.0, 0.0);
  flow.y += rollWeight * (rolled.y - roll.y) * 0.36;
  flow.xz += safeXZ * (rollWeight * ((rolled.x - roll.x) * 0.36 - growth * 0.20));

  // Domain-warped 3-octave cauliflower FBM curl turbulence + fine filament tears
  vec3 identity = (variant.xyz - 0.5) * 4.5;
  vec3 warped = curlWarp3(flow * 1.12 + identity, uNoiseTex, 0.36 + 0.15 * growth);
  float billow = billowFbm3(warped * 1.14, uNoiseTex);
  vec4 detailTap = texture(uNoiseTex, warped * 0.78 + vec3(-windNorm.x * safeAge * 0.08, -safeAge * 0.13, -windNorm.y * safeAge * 0.08));
  float ridge = detailTap.a;
  float fineTear = detailTap.b;
  float churn = (billow - 0.46) * 0.56 + (ridge - 0.48) * 0.22;

  // Angular asymmetric lobes around mushroom rim
  vec2 axis = qs.xz / max(radial, 0.001);
  vec2 axis2 = vec2(axis.x * axis.x - axis.y * axis.y, 2.0 * axis.x * axis.y);
  vec2 axis3 = vec2(axis.x * (axis2.x - 2.0 * axis.y * axis.y), axis.y * (2.0 * axis2.x + axis.x * axis.x));
  float lobes = dot(axis2, vec2(variant.x - 0.5, variant.y - 0.5) * 0.19)
              + dot(axis3, vec2(variant.z - 0.5, variant.w - 0.5) * 0.15);

  // Towering convective anvil cap + rolling vortex torus skirt
  float anvilFlat = 1.0 - 0.20 * smoothstep(2.4, 6.2, safeAge);
  float torusR = (0.11 + growth * 0.35 + 0.036 * pow(safeAge, 0.75)) * (1.0 + lobes);
  float vortexTorus = length(vec2(radial - rollRadius, capY + 0.06 * growth)) - torusR;
  float crownH = (0.18 + growth * 0.56 + 0.045 * pow(safeAge, 0.70)) * anvilFlat;
  float head = (length(vec3(qs.x / max(spread, 0.05), capY / max(crownH, 0.05), qs.z / max(spread, 0.05))) - 1.0 - lobes * 0.22) * spread;
  float airCloud = softUnion(head, vortexTorus, 0.24);

  // Initial buoyant fireball smoothly rolling into the toroidal anvil cap
  float ballCenterY = isAir ? (0.18 * growth) : (0.38 * growth);
  float ball = length(qs - vec3(0.0, ballCenterY, 0.0)) - (0.13 + growth * 0.84);
  float cloud = mix(ball, airCloud, smoothstep(0.30, 1.40, safeAge));

  float stemMask = 0.0;
  float skirtMask = 0.0;
  float stemErode = 1.0;
  float wilsonMask = 0.0;
  float collarBand1 = 0.0;
  float collarBand2 = 0.0;

  // Crater-aware local terrain floor (prevents flat y=0 slicing over deep excavated craters)
  float craterBowl = isLand ? craterNorm * (1.0 - smoothstep(0.14, 0.68, radial)) : 0.0;
  float localFloorY = isAir ? -10.0 : (-craterBowl - (isLand ? 0.08 : 0.05));

  if (!isAir) {
    float together = smoothstep(0.10, 1.05, safeAge);
    float crownY = mix(0.28 + 0.16 * growth, height, together);
    float pinch = smoothstep(1.85, 5.40, safeAge);
    float throatFloor = isLand ? -max(0.24, craterNorm + 0.10) : -0.06;
    float wakeBottom = mix(throatFloor, max(0.06, height * 0.34), pinch);
    float wakeT = saturate((qs.y - wakeBottom) / max(crownY - wakeBottom, 0.14));

    float baseFlare = (1.0 - smoothstep(0.0, isWater ? 0.30 : 0.38, max(qs.y, 0.0)))
                    * (isWater ? 0.26 : 0.40) * growth * (1.0 - pinch * (isWater ? 0.85 : 0.58));
    float stemProfile = mix(1.0 - 0.14 * sin(wakeT * 3.14159), 0.36 + 0.64 * pow(max(wakeT, 1e-4), 0.85), pinch);
    float stemR = (0.14 + 0.085 * wakeT) * stemProfile * (0.72 + 0.32 * growth) + baseFlare;
    vec2 sway = vec2(
      sin(qs.y * 2.6 - safeAge * 0.45 + variant.y * 6.28318),
      cos(qs.y * 3.2 - safeAge * 0.36 + variant.z * 6.28318)
    ) * (0.042 + 0.042 * pinch) * smoothstep(throatFloor, throatFloor + 0.35, qs.y);
    float stem = max(length(qs.xz - sway) - stemR, max(wakeBottom - qs.y, qs.y - crownY));
    cloud = mix(ball, softUnion(airCloud, stem, 0.18), smoothstep(0.14, 0.85, safeAge));

    float lowerStemBand = smoothstep(wakeBottom - 0.10, wakeBottom + 0.16, qs.y)
                        * (1.0 - smoothstep(crownY - 0.55, crownY - 0.10, qs.y));
    stemErode = 1.0 - pinch * lowerStemBand * (1.0 - smoothstep(0.0, 0.65, wakeT))
              * (isWater ? (0.48 + 0.52 * (1.0 - billow)) : (0.30 + 0.40 * (1.0 - billow)));

    // Sea: compact whitewater-mist skirt. Land: heavy sculptural ochre/basalt base surge + dust apron.
    float surgeSpread = isWater
      ? (0.28 + growth * 0.62 + 0.16 * pow(safeAge, 0.82))
      : (0.38 + growth * 0.94 + 0.32 * pow(safeAge, 0.84));
    float surgeH = isWater
      ? (0.14 + 0.055 * growth) * (1.0 - 0.45 * smoothstep(2.4, 6.2, safeAge))
      : (0.24 + 0.130 * growth) * (1.0 - 0.28 * smoothstep(3.4, 7.8, safeAge));
    float surgeFade = isWater
      ? (1.0 - smoothstep(2.8, 7.0, safeAge))
      : (1.0 - smoothstep(4.2, 9.0, safeAge));
    float surgeCenterY = isWater ? 0.04 : (0.095 - craterBowl * 0.45);
    float floorMask = smoothstep(localFloorY - 0.04, localFloorY + 0.06, contactPt.y);

    float surgeDist = length(vec2(
      (radial - surgeSpread * 0.52) / max(surgeSpread * (isWater ? 0.46 : 0.52), 0.10),
      (qs.y - surgeCenterY) / max(surgeH, 0.04)
    )) - 1.0;
    float surgeLobe = isWater ? churn * 0.52 : churn * 0.64;
    skirtMask = (1.0 - smoothstep(-0.22, 0.24, surgeDist + surgeLobe))
              * smoothstep(0.06, 0.48, safeAge) * floorMask * surgeFade;

    if (isLand) {
      float apronDist = length(vec2(
        (radial - surgeSpread * 0.88) / max(surgeSpread * 0.36, 0.10),
        (qs.y - 0.05) / max(surgeH * 0.64, 0.04)
      )) - 1.0;
      float apronMask = (1.0 - smoothstep(-0.18, 0.26, apronDist + churn * 0.58))
                      * smoothstep(0.18, 0.72, safeAge) * floorMask * surgeFade;
      skirtMask = max(skirtMask, apronMask * 0.92);
    }

    stemMask = smoothstep(wakeBottom + 0.04, wakeBottom + 0.42, qs.y)
             * (1.0 - smoothstep(height - 0.18, height + 0.18, qs.y));

    // Subtle high-altitude Wilson moisture condensation cap hovering just above the anvil dome on Land
    if (isLand) {
      float wY = capY - (crownH * 0.94 + 0.08);
      float wR = radial / max(spread * 0.96, 0.16);
      float wBand = exp(-sq(wY / 0.085)) * (1.0 - smoothstep(0.68, 1.08, wR));
      wilsonMask = wBand * smoothstep(0.45, 1.35, safeAge)
                 * (1.0 - smoothstep(3.8, 7.8, safeAge)) * smoothstep(0.24, 0.70, billow);
    }

    // Condensation skirt collars around mid-stem
    float collarFade = 1.0 - smoothstep(2.6, 5.8, safeAge);
    collarBand1 = exp(-sq((qs.y - (height * 0.36 + 0.14)) / 0.17))
                * smoothstep(0.12, 0.36, radial) * (1.0 - smoothstep(0.34, 0.74, radial));
    collarBand2 = exp(-sq((qs.y - (height * 0.64 + 0.08)) / 0.22))
                * smoothstep(0.12, 0.40, radial) * (1.0 - smoothstep(0.38, 0.80, radial));
    collarBand1 *= collarFade;
    collarBand2 *= collarFade;
  }

  // Late-stage progressive turbulent filament erosion (uAge > 5.2s):
  // Raises noise threshold so thin edges dissolve first and the anvil tears into drifting wisps!
  float breakup = smoothstep(5.0, 9.5, safeAge);
  float disperse = 1.0 - smoothstep(6.4, 9.8, safeAge);
  float wispField = billow * 0.64 + ridge * 0.20 + fineTear * 0.16;
  float erodeLo = mix(0.18, 0.56, breakup);
  float erodeHi = mix(0.66, 0.88, breakup);
  float filamentMask = smoothstep(erodeLo, erodeHi, wispField + (1.0 - breakup) * 0.09);

  float sdf = cloud - churn * (0.34 + 0.16 * growth) + breakup * 0.34;
  float edgeWidth = mix(0.088, 0.165, saturate(safeAge * 0.13));
  float density = (1.0 - smoothstep(-edgeWidth, edgeWidth * 1.15, sdf))
                * filamentMask * 2.18 * clamp(stemErode, 0.0, 1.0);

  if (!isAir) {
    float skirtGain = isLand ? 1.88 : 1.05;
    float skirtErode = smoothstep(mix(0.24, 0.56, breakup), mix(0.68, 0.88, breakup), wispField);
    density = max(density, skirtMask * skirtGain * (0.48 + 0.58 * billow) * skirtErode);
    density = max(density, wilsonMask * 0.72 * (1.0 - breakup * 0.65));

    float collarWisp = max(collarBand1, collarBand2 * 0.85)
                     * smoothstep(0.26, 0.74, billow) * smoothstep(0.4, 1.3, safeAge);
    density = max(density, collarWisp * 1.45 * (1.0 - breakup * 0.8));

    float groundClip = smoothstep(localFloorY - 0.04, localFloorY + 0.06, contactPt.y + (billow - 0.5) * 0.05);
    density *= groundClip;
  }

  density *= smoothstep(0.0, 0.04, safeAge) * (0.28 + 0.72 * disperse) * (1.0 - smoothstep(9.1, 9.8, safeAge));

  // Stark incandescent thermal core inside dark turbulent carbon folds
  float depthInside = clamp(-sdf * 3.6, 0.0, 1.0);
  float innerCrevice = 1.0 - smoothstep(0.16, 0.50, billow);
  float outerRimCool = smoothstep(0.44, 0.96, radial / max(spread, 0.12)) * (1.0 - smoothstep(0.0, 0.25, -capY));
  float stemCoolBands = 1.0 - 0.72 * clamp(collarBand1 * 1.25 + collarBand2 * 1.15, 0.0, 1.0);
  float capCore = exp(-dot(
    vec2(radial / max(spread * 0.62, 0.12), (capY + 0.04) / max(0.30 + growth * 0.20, 0.10)),
    vec2(radial / max(spread * 0.62, 0.12), (capY + 0.04) / max(0.30 + growth * 0.20, 0.10))
  ));
  float underBell = smoothstep(-0.28, 0.16, -capY) * (1.0 - smoothstep(0.02, max(0.05, spread * 0.78), radial));
  float throatCore = exp(-sq(radial / max(0.14 + growth * 0.08, 0.06))) * stemMask * stemCoolBands
                   * (0.45 + 0.55 * innerCrevice) * clamp(stemErode, 0.0, 1.0);
  float earlyFlash = exp(-safeAge * 1.35) * depthInside;

  float heatGeom = max(max(capCore * 1.22, underBell * 1.18), max(throatCore * 0.94, earlyFlash * 1.55));
  float notSkirt = isAir ? 1.0 : (1.0 - (1.0 - smoothstep(0.04, 0.34, qs.y)) * smoothstep(0.22, 0.48, radial));
  float notWilson = 1.0 - clamp(wilsonMask * 1.8, 0.0, 1.0);
  float fireMask = heatGeom * notSkirt * notWilson * (1.0 - outerRimCool * 0.85)
                 * (0.14 + 1.08 * innerCrevice + 0.36 * depthInside);
  float temp = fireMask * (2.55 * exp(-safeAge * 0.30) + 0.45 * exp(-safeAge * 0.10)) * (1.0 - breakup * 0.85);
  return vec2(density, temp);
}

float nuclearCoarseDist(
  vec3 p, float safeAge, float dynGrowth, float dynHeight, float dynSpread,
  vec2 windNorm, float surface, float craterNorm
) {
  bool isAir = surface > 1.5;
  bool isLand = surface > 0.5 && surface < 1.5;
  vec2 windShift = nuclearWindOffset(p.y, safeAge, windNorm, isAir);
  vec2 qxz = p.xz - windShift;
  float r = length(qxz);

  float capR = dynSpread * 1.24 + 0.62;
  float capH = (0.30 + dynGrowth * 0.68 + 0.06 * pow(safeAge, 0.70)) + 0.58;
  float dCap = (length(vec2(r / capR, (p.y - dynHeight) / capH)) - 1.0) * min(capR, capH);
  float ballY = isAir ? (0.18 * dynGrowth) : (0.38 * dynGrowth);
  float dBall = length(vec3(qxz.x, p.y - ballY, qxz.y)) - (0.68 + dynGrowth * 0.98);
  float d = min(dCap, dBall);

  if (!isAir) {
    float floorY = isLand ? -max(0.30, craterNorm + 0.14) : -0.10;
    float dStem = max(r - (0.90 + dynGrowth * 0.34), max(floorY - p.y, p.y - (dynHeight + 0.55)));
    float surgeR = isLand
      ? (1.15 + dynGrowth * 1.48 + 0.44 * pow(safeAge, 0.84))
      : (0.84 + dynGrowth * 0.82 + 0.22 * pow(safeAge, 0.82));
    float surgeMaxY = isLand ? 0.95 : 0.56;
    float dSkirt = max(r - surgeR, max(floorY - p.y, p.y - surgeMaxY));
    d = min(d, min(dStem, dSkirt));
  }
  return d;
}

void main() {
  if (uAge <= 0.0005 || uAge >= 9.8) discard;

  vec3 ray;
  float stopWorld;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  vec3 origin = (uEye - uCenter) / radius;
  float stopNorm = stopWorld / radius;
  float jitter = ignNoise(gl_FragCoord.xy);

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);

  float safeAge = max(uAge, 0.001);
  float dynGrowth = 1.0 - exp(-safeAge * 1.50);
  float dynHeight = 0.24 + 1.24 * pow(safeAge, 0.72);
  float dynSpread = 0.20 + dynGrowth * 1.12 + 0.20 * pow(safeAge, 0.86);

  bool isLand = (uSurface > 0.5 && uSurface < 1.5);
  bool isAir = (uSurface > 1.5);
  float craterNorm = isLand ? max(0.0, uCraterDepth) / radius : 0.0;

  // Normalized atmospheric wind velocity (softly capped only for extreme slider combinations)
  vec2 rawWind = uWindXZ / radius;
  float wMag = length(rawWind);
  vec2 windNorm = wMag > 1.35 ? rawWind * (1.35 / wMag) : rawWind;

  // Generous dynamic wind-shifted AABB — ZERO box-face clipping and ZERO crater slicing!
  float minY = isAir ? -(1.85 + 0.35 * dynGrowth) : (isLand ? -max(0.28, craterNorm + 0.14) : -0.12);
  float crownHMax = 0.22 + dynGrowth * 0.62 + 0.06 * pow(safeAge, 0.70);
  float maxY = max(dynHeight + crownHMax + 0.55, dynHeight + dynSpread * 0.92) + 0.82;

  vec2 wAtLo = nuclearWindOffset(minY, safeAge, windNorm, isAir);
  vec2 wAtHi = nuclearWindOffset(maxY, safeAge, windNorm, isAir);
  vec2 windMin = min(vec2(0.0), min(wAtLo, wAtHi));
  vec2 windMax = max(vec2(0.0), max(wAtLo, wAtHi));

  float surgePad = isLand
    ? (1.18 + dynGrowth * 1.52 + 0.46 * pow(safeAge, 0.84))
    : (0.88 + dynGrowth * 0.86 + 0.24 * pow(safeAge, 0.82));
  float padR = max(dynSpread * 1.36 + 0.82, surgePad + 0.58);
  vec3 boxLo = vec3(windMin.x - padR, minY, windMin.y - padR);
  vec3 boxHi = vec3(windMax.x + padR, maxY, windMax.y + padR);

  vec2 span = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
  float trans = 1.0;
  vec3 col = vec3(0.0);

  if (span.y > span.x && uAge < 9.8) {
    vec3 sunDir = normalize(vec3(0.68, 0.38, -0.62));
    float coreH = 0.24 + 1.13 * pow(safeAge, 0.72) * 0.86;
    vec2 windDriftCore = nuclearWindOffset(coreH, safeAge, windNorm, isAir);
    vec3 coreCenter = vec3(windDriftCore.x, coreH, windDriftCore.y);

    float fineStep = clamp((span.y - span.x) / 160.0, 0.020, 0.038);
    float dist = span.x + jitter * fineStep;
    bool inFine = false;

    for (int i = 0; i < 192; ++i) {
      if (dist >= span.y || trans < 0.015) break;
      vec3 p = origin + ray * dist;

      float coarseD = nuclearCoarseDist(p, safeAge, dynGrowth, dynHeight, dynSpread, windNorm, uSurface, craterNorm);
      if (coarseD > 0.08) {
        inFine = false;
        dist += max(0.068, coarseD * 0.72);
        continue;
      }
      if (!inFine) {
        inFine = true;
        dist = max(span.x + jitter * fineStep, dist - 0.068 + jitter * fineStep);
        p = origin + ray * dist;
      }

      float stepLen = min(fineStep, span.y - dist);
      vec2 field = nuclearField(p, uAge, variant, uSurface, windNorm, craterNorm);
      if (field.x < 0.004) {
        dist += fineStep;
        continue;
      }

      float depthFade = smoothstep(0.0, max(stepLen * 1.8, 0.032), stopNorm - dist);
      float opacity = (1.0 - exp(-field.x * stepLen * 3.85)) * depthFade;
      if (opacity < 0.001) {
        dist += fineStep;
        continue;
      }

      // 2-tap multi-scale directional occlusion + Beer-Powder multiple scattering
      float dSun1 = nuclearField(p + sunDir * 0.075, uAge, variant, uSurface, windNorm, craterNorm).x;
      float dSun2 = nuclearField(p + sunDir * 0.25, uAge, variant, uSurface, windNorm, craterNorm).x;
      float dSunAcc = dSun1 * 0.58 + dSun2 * 0.42;
      float beer = exp(-dSunAcc * 2.55);
      float powder = 1.0 - exp(-max(field.x, dSun1) * 2.2);
      float sunScatter = mix(beer, beer * (0.45 + 1.05 * powder), 0.58);
      float sunVis = clamp(sunScatter, 0.0, 1.0);

      vec3 toCore = safeNormalize(coreCenter - p, vec3(0.0, 1.0, 0.0));
      float dCore = nuclearField(p + toCore * 0.13, uAge, variant, uSurface, windNorm, craterNorm).x;
      float coreBounce = exp(-dCore * 2.4) * exp(-length(p - coreCenter) * 1.75) * exp(-uAge * 0.25);

      float lightW = clamp(sunVis * 0.88 + 0.12 * saturate((p.y + (isAir ? 1.0 : 0.0)) * 0.36) * powder, 0.0, 1.0);
      vec2 windAtP = nuclearWindOffset(p.y, safeAge, windNorm, isAir);
      float radialXZ = length(p.xz - windAtP);
      vec3 sootCol;
      vec3 internalFireLight;

      if (isAir) {
        // High-altitude airburst: clean stemless cool-charcoal -> silver-white toroidal anvil cap
        vec3 airShadow = vec3(0.020, 0.022, 0.028);
        vec3 airLit    = vec3(0.36, 0.37, 0.40);
        float topSheen = smoothstep(0.6, 2.4, p.y);
        airLit = mix(airLit, vec3(0.44, 0.45, 0.48), topSheen * 0.48);
        sootCol = mix(airShadow, airLit, lightW);
        internalFireLight = vec3(2.85, 0.62, 0.048) * coreBounce * (0.45 + 0.55 * (1.0 - saturate(p.y * 0.34)));
      } else if (isLand) {
        // Continental ground detonation: heavy ochre/basalt base surge, dusty brown-charcoal lower stem
        // transitioning smoothly to cooler ash anvil + subtle Wilson cap
        float dustBand = 1.0 - smoothstep(0.08, 0.64, p.y);
        float isDustSkirt = dustBand * smoothstep(0.18, 0.58, radialXZ);
        float stemDust = 1.0 - smoothstep(0.25, 1.85, p.y);
        float topCrown = smoothstep(dynHeight + 0.10, dynHeight + 0.68, p.y);
        float wilsonTint = smoothstep(dynHeight + 0.38, dynHeight + 0.72, p.y)
                         * (1.0 - smoothstep(dynSpread * 0.55, dynSpread * 1.05, radialXZ));

        vec3 baseShadow = mix(vec3(0.015, 0.015, 0.018), vec3(0.018, 0.014, 0.010), stemDust);
        vec3 baseLit    = mix(vec3(0.22, 0.21, 0.215), vec3(0.26, 0.21, 0.16), stemDust);
        vec3 dustShadow = vec3(0.042, 0.032, 0.022);
        vec3 dustLit    = vec3(0.36, 0.27, 0.19);
        vec3 sootShadow = mix(baseShadow, dustShadow, isDustSkirt);
        vec3 sootLit    = mix(baseLit, dustLit, isDustSkirt);
        sootLit = mix(sootLit, vec3(0.34, 0.34, 0.36), wilsonTint * 0.68);
        sootLit = mix(sootLit, vec3(0.27, 0.255, 0.24), topCrown * (1.0 - wilsonTint) * 0.45);
        sootCol = mix(sootShadow, sootLit, lightW);

        float earthBounce = (1.0 - smoothstep(0.0, 1.45, max(p.y, 0.0))) * (0.28 + 0.72 * sunVis);
        sootCol += vec3(0.11, 0.070, 0.038) * earthBounce * (0.35 + 0.65 * stemDust);
        internalFireLight = vec3(2.85, 0.52, 0.026) * coreBounce
                          * (1.0 - isDustSkirt * 0.86) * (0.45 + 0.55 * (1.0 - saturate(p.y * 0.34)));
      } else {
        // Sea detonation: crisp maritime slate anvil + cool whitewater-mist skirt
        float isMist = (1.0 - smoothstep(0.05, 0.24, p.y)) * smoothstep(0.24, 0.56, radialXZ);
        float topCrown = smoothstep(1.4, 2.75, p.y);
        vec3 sootShadow = mix(vec3(0.009, 0.011, 0.015), vec3(0.11, 0.15, 0.20), isMist);
        vec3 sootLit    = mix(vec3(0.135, 0.145, 0.168), vec3(0.42, 0.49, 0.58), isMist);
        sootLit = mix(sootLit, vec3(0.225, 0.235, 0.258), topCrown * 0.55);
        sootCol = mix(sootShadow, sootLit, lightW);
        internalFireLight = vec3(2.65, 0.44, 0.022) * coreBounce
                          * (1.0 - isMist * 0.92) * (0.42 + 0.58 * (1.0 - saturate(p.y * 0.36)));
      }

      vec3 emission = vec3(0.0);
      if (field.y > 0.14) {
        emission = blackbodyRamp(field.y) * smoothstep(0.14, 1.05, field.y) * 1.04;
      }

      vec3 sampleRad = sootCol + internalFireLight + emission;
      col += trans * opacity * sampleRad;
      trans *= 1.0 - opacity;
      dist += fineStep;
    }
  }

  float finalAlpha = clamp(1.0 - trans, 0.0, 1.0);
  if (finalAlpha <= 0.001) discard;
  fragColor = vec4(col, finalAlpha);
}
`;

// ============================================================================
// IMPACT_VOLUME_PRO_FS
// ============================================================================
export const IMPACT_VOLUME_PRO_FS = /* glsl */ `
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
uniform float uWarhead;     // 1=HE, 2=Cluster, 4=Incendiary, 6=Thermobaric, 7=FocusedJet
uniform float uSurface;     // 0=Sea, 1=Land, 2=Air
uniform vec3 uIncoming;     // Normalized incoming trajectory (pointing INTO target!)
uniform float uShowShock;
uniform float uExposure;
uniform vec2 uWindXZ;       // Wind velocity (m/s)
uniform float uCraterDepth; // Crater depth (m >= 0)
uniform vec4 uSubBlasts[8]; // (dx, dy, dz, delaySec) world meters relative to uCenter
uniform int uSubCount;      // 0 normally, 1..8 for Cluster salvo

${PLUME_COMMON_GLSL}

struct PlumeParams {
  vec3 origin;
  float age;
  float scale;
  float seed;
  float open;
  float height;
  float spread;
  float lightLife;
  float ashLife;
  float breakup;
  float pulse;
  vec3 boundCenter;
  float boundR;
};

// Real height-dependent downwind drift & shear driven by uWindXZ / radius
vec2 impactWindOffset(float y, float safeAge, vec2 wVel, bool air) {
  float hFactor = air
    ? (0.55 + 0.45 * max(0.0, y + 0.8))
    : ((0.35 + 0.65 * max(0.0, y)) * smoothstep(-0.22, 0.08, y));
  return wVel * (0.14 * pow(max(safeAge, 1e-4), 1.05) * hFactor);
}

PlumeParams buildPlumeParams(
  vec3 localOrigin, float rawAge, float scale, float seed, float life,
  bool isCluster, bool isInc, bool isThermo, bool land, bool water, bool air,
  vec2 wVel, float craterNorm
) {
  PlumeParams pr;
  pr.origin = localOrigin;
  pr.age = max(rawAge, 0.001);
  pr.scale = max(scale, 0.25);
  pr.seed = seed;

  float a = pr.age;
  float flameEnd = isInc ? 2.85 : isThermo ? 2.35 : isCluster ? 0.78 : 1.15;
  float smokeFadeStart = isInc ? 7.2 : isThermo ? 5.8 : isCluster ? 2.8 : 4.6;
  float smokeEnd = isInc ? 15.8 : isThermo ? 13.4 : isCluster ? 8.1 : 11.4;
  float safeLife = life > 0.1 ? life : smokeEnd;
  float effEnd = min(smokeEnd, max(safeLife * 0.98, smokeFadeStart + 1.5));

  float burnIn = smoothstep(0.005, 0.05, a);
  float burnOut = 1.0 - smoothstep(flameEnd * 0.42, flameEnd, a);
  pr.lightLife = burnIn * burnOut;

  float outerFade = 1.0 - smoothstep(safeLife * 0.50, safeLife * 0.98, a);
  float ashFade = 1.0 - smoothstep(smokeFadeStart, effEnd, a);
  float ashIn = smoothstep(0.04, 0.22, a);
  pr.ashLife = ashIn * pow(max(saturate(ashFade * outerFade), 1e-5), 1.30);
  pr.breakup = smoothstep(smokeFadeStart * 0.65, effEnd, a);
  pr.pulse = 1.0 - smoothstep(0.010, isThermo ? 0.18 : 0.12, a);

  // Continuous buoyant thermal climb + entrainment broadening (NEVER freezes at t=0.52s!)
  pr.open = 1.0 - exp(-a * (isThermo ? 2.4 : isInc ? 2.1 : isCluster ? 4.2 : 3.2));
  float climbRate = isThermo ? 0.52 : isInc ? 0.42 : isCluster ? 0.36 : 0.46;
  float baseH = air ? 0.0 : (isThermo ? 0.22 : isInc ? 0.16 : 0.18);
  pr.height = (baseH + climbRate * pow(a, 0.74)) * pr.scale;

  float initR = isThermo ? 0.34 : isInc ? 0.24 : isCluster ? 0.22 : 0.25;
  float spreadRate = isThermo ? 0.30 : isInc ? 0.22 : isCluster ? 0.20 : 0.24;
  pr.spread = (initR + pr.open * (isThermo ? 0.32 : 0.20) + spreadRate * pow(a, 0.62)) * pr.scale;

  // Conservative bounding sphere enclosing crown, vortex lobes, stem, wind shear, and outer ground apron
  float skirtR = air ? 0.0 : (pr.spread * (land ? (isThermo ? 1.56 : isInc ? 1.12 : 1.38) : 1.24) + 0.22 * pow(a, 0.72) * pr.scale);
  float topY = pr.height + pr.spread * 1.22 + 0.48 * pr.scale;
  float botY = air
    ? (pr.height - pr.spread * 1.48 - 0.42 * pr.scale)
    : -max(0.32, craterNorm + 0.16);
  float midY = 0.5 * (topY + botY);
  vec2 wTop = impactWindOffset(topY, a, wVel, air);
  vec2 wBot = impactWindOffset(botY, a, wVel, air);
  vec2 wMid = 0.5 * (wTop + wBot);
  float windSpan = 0.5 * length(wTop - wBot);
  float horizR = max(pr.spread * 1.48 + 0.52 * pr.scale, skirtR * 1.46 + 0.42 * pr.scale) + windSpan;
  float halfH = 0.5 * (topY - botY);

  pr.boundCenter = localOrigin + vec3(wMid.x, midY, wMid.y);
  pr.boundR = length(vec2(horizR, halfH)) + 0.28;
  return pr;
}

// Evaluates buoyant 5-lobe toroidal vortex plume at world-normalized point p.
// Returns vec4(density, thermalTemp, dustMix, coreBounceFactor)
vec4 evalImpactPlumeField(
  vec3 pWorld, PlumeParams pr,
  bool isCluster, bool isInc, bool isThermo, bool land, bool water, bool air,
  vec2 wVel, float craterNorm
) {
  vec3 p = pWorld - pr.origin;
  float invS = 1.0 / pr.scale;
  float a = pr.age;

  // Height-dependent downwind advection & shear
  vec2 windShift = impactWindOffset(p.y, a, wVel, air);
  vec3 q = vec3(p.x - windShift.x, p.y, p.z - windShift.y);

  // Per-blast orientation & noise identity
  float ang = pr.seed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 qRot = vec3(q.x * ca + q.z * sa, q.y, -q.x * sa + q.z * ca);
  vec3 noiseOff = vec3(fract(pr.seed * 0.137), fract(pr.seed * 0.293), fract(pr.seed * 0.541)) * 7.0;

  float radial = length(qRot.xz);
  float capY = qRot.y - pr.height;
  float rollR = pr.spread * 0.56;

  // Semi-Lagrangian toroidal vortex ring curl: rises inside hot core, curls out at crown, rolls down flanks
  vec2 rollVec = vec2(radial - rollR, capY);
  float rollInfluence = exp(-dot(rollVec, rollVec) / max(pr.spread * pr.spread * 0.38, 0.05));
  float rollAngle = a * (isThermo ? 0.62 : 0.54) + 0.45 * pr.open;
  float cR = cos(rollAngle), sR = sin(rollAngle);
  vec2 rolled = vec2(cR * rollVec.x - sR * rollVec.y, sR * rollVec.x + cR * rollVec.y);
  vec2 radDir = radial > 1e-4 ? (qRot.xz / radial) : vec2(1.0, 0.0);

  vec2 wRot = vec2(wVel.x * ca + wVel.y * sa, -wVel.x * sa + wVel.y * ca);
  vec3 flow = vec3(
    qRot.x - wRot.x * a * 0.04,
    qRot.y - (pr.height * 0.56 + a * 0.24 * pr.scale),
    qRot.z - wRot.y * a * 0.04
  );
  flow.y += rollInfluence * (rolled.y - rollVec.y) * 0.42;
  flow.xz += radDir * (rollInfluence * ((rolled.x - rollVec.x) * 0.42 - pr.open * 0.14 * pr.scale));

  // Domain-warped 3-octave cauliflower billow turbulence + fine breakup filaments
  vec3 warped = curlWarp3(flow * (1.28 * invS) + noiseOff, uNoiseTex, 0.36 + 0.16 * pr.open);
  float billow = billowFbm3(warped * 1.24, uNoiseTex);
  vec4 detailTap = texture(uNoiseTex, warped * 0.84 + vec3(0.0, -a * 0.14, 0.0));
  float ridge = detailTap.a;
  float fineCurl = detailTap.b;
  float turb = (billow - 0.46) * 0.56 + (ridge - 0.48) * 0.24;

  // Azimuthal lobe asymmetry (2nd & 3rd harmonics break any circular/spherical uniformity)
  vec2 ax = qRot.xz / max(radial, 0.001);
  vec2 ax2 = vec2(ax.x * ax.x - ax.y * ax.y, 2.0 * ax.x * ax.y);
  vec2 ax3 = vec2(ax.x * (ax2.x - 2.0 * ax.y * ax.y), ax.y * (2.0 * ax2.x + ax.x * ax.x));
  float h1 = fract(pr.seed * 0.713) - 0.5;
  float h2 = fract(pr.seed * 0.389) - 0.5;
  float azimLobe = (ax2.x * h1 + ax2.y * h2) * 0.22 + (ax3.x * h2 - ax3.y * h1) * 0.16;

  // 5-lobe buoyant structure: crown dome + vortex torus + 3 staggered asymmetric knuckle lobes
  float crownR = pr.spread * 0.66;
  vec3 c0 = vec3(h1 * 0.18 * pr.spread, pr.height + 0.10 * pr.spread, h2 * 0.18 * pr.spread);
  float dCrown = (length((qRot - c0) * vec3(1.0, 1.16, 1.0)) - crownR);

  float torusR = pr.spread * (0.28 + 0.08 * azimLobe) * (0.80 + 0.30 * pr.open);
  float dTorus = length(vec2(radial - rollR, capY + 0.05 * pr.spread)) - torusR;

  vec3 l1 = vec3(0.42 * pr.spread, pr.height - 0.10 * pr.spread, 0.14 * pr.spread);
  vec3 l2 = vec3(-0.28 * pr.spread, pr.height + 0.15 * pr.spread, 0.36 * pr.spread);
  vec3 l3 = vec3(-0.16 * pr.spread, pr.height - 0.06 * pr.spread, -0.40 * pr.spread);
  float dL1 = length(qRot - l1) - pr.spread * 0.44;
  float dL2 = length(qRot - l2) - pr.spread * 0.48;
  float dL3 = length(qRot - l3) - pr.spread * 0.42;

  float dKnuckles = min(dL1, min(dL2, dL3));
  float dVortexPlume = softUnion(softUnion(dCrown, dTorus, 0.20 * pr.scale), dKnuckles, 0.18 * pr.scale);

  // Midair: asymmetric early detonation morphs rapidly into rising toroidal vortex ring + wispy wake tail
  float sdf = dVortexPlume;
  float skirtMask = 0.0;
  float stemErode = 1.0;
  float craterBowl = land ? craterNorm * (1.0 - smoothstep(0.14, 0.65, radial)) : 0.0;
  float localFloorY = air ? -100.0 : (-craterBowl - (land ? 0.08 : 0.06));

  if (air) {
    float morph = smoothstep(0.16, 0.85, a);
    float dEarly = min(length(qRot - vec3(0.0, pr.height * 0.5, 0.0)) - pr.spread * (0.78 + 0.14 * azimLobe), dKnuckles);
    // Wispy trailing thermal wake beneath the rising midair vortex ring
    float tailBot = pr.height - pr.spread * 1.15;
    float tailT = saturate((qRot.y - tailBot) / max(pr.height - tailBot, 0.12));
    float tailR = pr.spread * (0.14 + 0.32 * tailT) * (1.0 - 0.55 * pr.breakup);
    vec2 tailSway = vec2(sin(qRot.y * 3.1 + pr.seed), cos(qRot.y * 2.7 - pr.seed)) * (0.08 * pr.spread);
    float dTail = max(length(qRot.xz - tailSway) - tailR, max(tailBot - qRot.y, qRot.y - pr.height));
    float airBody = softUnion(dVortexPlume, dTail, 0.18 * pr.scale);
    sdf = mix(dEarly, airBody, morph);
    float tailRegion = 1.0 - smoothstep(pr.height - pr.spread * 0.35, pr.height, qRot.y);
    stemErode = 1.0 - tailRegion * (0.35 + 0.45 * pr.breakup) * (1.0 - billow);
  } else {
    // Surface detonation: rising swaying stem anchored inside crater throat + rolling base-surge collar
    float pinch = smoothstep(1.8, isInc ? 10.5 : isThermo ? 9.0 : isCluster ? 5.2 : 7.2, a);
    float stemBot = mix(localFloorY - 0.04, max(0.04, pr.height * 0.28), pinch);
    float stemT = saturate((qRot.y - stemBot) / max(pr.height - stemBot, 0.12));
    float baseFlare = (1.0 - smoothstep(0.0, 0.36 * pr.scale, max(qRot.y, 0.0)))
                    * (land ? 0.34 : 0.22) * pr.scale * pr.open * (1.0 - 0.65 * pinch);
    float stemR = pr.spread * (0.28 + 0.18 * stemT) * mix(1.0, 0.45 + 0.55 * stemT, pinch) + baseFlare;
    vec2 sway = vec2(
      sin(qRot.y * 2.8 - a * 0.55 + pr.seed),
      cos(qRot.y * 3.4 - a * 0.45 + pr.seed * 1.3)
    ) * (0.055 * pr.scale) * smoothstep(stemBot, stemBot + 0.30, qRot.y);
    float dStem = max(length(qRot.xz - sway) - stemR, max(stemBot - qRot.y, qRot.y - pr.height));
    sdf = softUnion(dVortexPlume, dStem, 0.22 * pr.scale);

    float lowerBand = (1.0 - smoothstep(pr.height * 0.22, pr.height * 0.72, qRot.y));
    stemErode = 1.0 - pinch * lowerBand * (water ? 0.55 : 0.36) * (1.0 - billow);

    float floorMask = smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);
    if (land) {
      float skirtR = pr.spread * (isThermo ? 1.52 : isInc ? 1.06 : isCluster ? 1.24 : 1.34)
                   + 0.22 * pow(a, 0.72) * pr.scale;
      float skirtH = (isThermo ? 0.38 : isInc ? 0.24 : 0.30) * pr.scale * (0.68 + 0.48 * pr.open)
                   * (1.0 - 0.32 * pr.breakup);
      float skirtCenterY = skirtH * 0.36 - craterBowl * 0.45;
      float dSkirt = length(vec2(
        (radial - skirtR * 0.62) / max(skirtR * 0.54, 0.10),
        (qRot.y - skirtCenterY) / max(skirtH, 0.06)
      )) - 1.0;
      skirtMask = (1.0 - smoothstep(-0.22, 0.26, dSkirt + turb * 0.64))
                * floorMask * (1.0 - smoothstep(skirtH * 0.85, skirtH * 1.55, qRot.y));
      // Secondary outer dust apron rolling along the ground
      float apronD = length(vec2(
        (radial - skirtR * 0.84) / max(skirtR * 0.32, 0.10),
        (qRot.y - 0.05 * pr.scale) / max(skirtH * 0.58, 0.05)
      )) - 1.0;
      float apronM = (1.0 - smoothstep(-0.18, 0.26, apronD + turb * 0.58))
                   * smoothstep(0.14, 0.62, a) * floorMask * (1.0 - smoothstep(skirtH * 0.60, skirtH * 1.25, qRot.y));
      skirtMask = max(skirtMask, apronM * 0.88);
    } else if (water) {
      float wSkirtR = pr.spread * 1.18 + 0.16 * pow(a, 0.70) * pr.scale;
      float wSkirtH = (isThermo ? 0.20 : 0.14) * pr.scale * (0.75 + 0.35 * pr.open);
      float dSkirt = length(vec2(
        (radial - wSkirtR * 0.66) / max(wSkirtR * 0.46, 0.10),
        (qRot.y - 0.04 * pr.scale) / max(wSkirtH, 0.05)
      )) - 1.0;
      skirtMask = (1.0 - smoothstep(-0.18, 0.24, dSkirt + turb * 0.52))
                * floorMask * (1.0 - smoothstep(wSkirtH * 0.8, wSkirtH * 1.55, qRot.y));
    }
  }

  // Progressive turbulent breakup erosion: thin outer tendrils dissolve first, dense knots shred & drift!
  float wispField = billow * 0.66 + ridge * 0.20 + fineCurl * 0.14;
  float erodeLo = mix(0.20, 0.62, pr.breakup);
  float erodeHi = mix(0.68, 0.90, pr.breakup);
  float erodeMask = smoothstep(erodeLo, erodeHi, wispField + (1.0 - pr.breakup) * 0.08);

  float sdfWarped = sdf - turb * (0.42 + 0.16 * pr.open) * pr.scale + pr.breakup * 0.26 * pr.spread;
  // Nyquist-safe SDF transition width (>= 1.6x raymarch fineStep) — eliminates slice banding!
  float edgeW = max(mix(0.078, 0.155, saturate(a * 0.16)) * pr.scale, 0.072 * pr.scale);
  float groundClip = air ? 1.0 : smoothstep(localFloorY - 0.05, localFloorY + 0.07, p.y + (billow - 0.5) * 0.05);
  float shape = (1.0 - smoothstep(-edgeW, edgeW * 1.25, sdfWarped)) * groundClip;

  float baseGain = isThermo ? 4.8 : isInc ? 4.5 : isCluster ? 3.9 : 4.2;
  float baseDens = shape * erodeMask * baseGain * clamp(stemErode, 0.0, 1.0);

  float skirtGain = land ? (isThermo ? 3.6 : isInc ? 2.5 : 3.1) : 1.65;
  float skirtErode = smoothstep(mix(0.22, 0.60, pr.breakup), mix(0.72, 0.92, pr.breakup), wispField);
  float dens = max(baseDens, skirtMask * skirtErode * skirtGain * groundClip);
  dens *= max(pr.ashLife * (0.32 + 0.68 * (1.0 - pr.breakup)), pr.lightLife * 0.94);

  if (dens < 0.002) return vec4(0.0);

  // Stark blackbody-to-soot core contrast inside turbulent crevices
  float depthInside = clamp(-sdfWarped / max(pr.spread * 0.45, 0.08), 0.0, 1.0);
  float crevice = 1.0 - smoothstep(0.20, 0.56, billow);
  vec3 coreC = vec3(0.0, pr.height, 0.0);
  float distFromCore = length(qRot - coreC) / max(pr.spread * 0.92, 0.12);
  float coreHeat = exp(-sq(distFromCore) * 1.48);

  float sootTemp = max(
    coreHeat * (0.28 + 1.48 * crevice + 0.55 * depthInside),
    pr.pulse * exp(-distFromCore * 2.6) * 2.15
  );
  float ringSootBias = air ? 0.0 : smoothstep(0.36, 0.88, radial / max(pr.spread, 0.12)) * (1.0 - smoothstep(0.06, pr.height * 0.72 + 0.12, qRot.y));
  float dustSuppress = land ? clamp(skirtMask * 0.88, 0.0, 0.88) : 0.0;
  sootTemp *= pr.lightLife * (isThermo ? 2.40 : isInc ? 2.08 : 1.92) * (1.0 - 0.55 * ringSootBias) * (1.0 - dustSuppress);

  float dustMix = air ? 0.0 : clamp(skirtMask * (land ? 1.15 : 0.92), 0.0, 1.0);
  float coreBounce = coreHeat * crevice * pr.lightLife * (1.0 - dustSuppress * 0.78);
  return vec4(dens, sootTemp, dustMix, coreBounce);
}

// Fast density-only tap for 2-tap Beer-Powder sun occlusion (including cross-plume Cluster shadowing!)
float evalImpactPlumeDensityFast(
  vec3 pWorld, PlumeParams pr,
  bool isCluster, bool isInc, bool isThermo, bool land, bool water, bool air,
  vec2 wVel, float craterNorm
) {
  vec3 p = pWorld - pr.origin;
  float invS = 1.0 / pr.scale;
  float a = pr.age;

  vec2 windShift = impactWindOffset(p.y, a, wVel, air);
  vec3 q = vec3(p.x - windShift.x, p.y, p.z - windShift.y);
  float ang = pr.seed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 qRot = vec3(q.x * ca + q.z * sa, q.y, -q.x * sa + q.z * ca);
  vec3 noiseOff = vec3(fract(pr.seed * 0.137), fract(pr.seed * 0.293), fract(pr.seed * 0.541)) * 7.0;

  float radial = length(qRot.xz);
  float capY = qRot.y - pr.height;
  float rollR = pr.spread * 0.56;

  vec3 flow = vec3(qRot.x, qRot.y - (pr.height * 0.56 + a * 0.24 * pr.scale), qRot.z);
  vec3 warped = curlWarpFast(flow * (1.28 * invS) + noiseOff, uNoiseTex, 0.34);
  float billow = billowFbm2Fast(warped * 1.24, uNoiseTex);
  float turb = (billow - 0.46) * 0.56;

  float dCrown = length((qRot - vec3(0.0, pr.height + 0.08 * pr.spread, 0.0)) * vec3(1.0, 1.14, 1.0)) - pr.spread * 0.68;
  float dTorus = length(vec2(radial - rollR, capY + 0.05 * pr.spread)) - pr.spread * 0.30;
  float sdf = min(dCrown, dTorus);

  float craterBowl = land ? craterNorm * (1.0 - smoothstep(0.14, 0.65, radial)) : 0.0;
  float localFloorY = air ? -100.0 : (-craterBowl - (land ? 0.08 : 0.06));
  float skirtMask = 0.0;

  if (!air) {
    float stemR = pr.spread * 0.36;
    float dStem = max(radial - stemR, max(localFloorY - qRot.y, qRot.y - pr.height));
    sdf = min(sdf, dStem);
    if (land) {
      float skirtR = pr.spread * (isThermo ? 1.52 : 1.32) + 0.22 * pow(a, 0.72) * pr.scale;
      float skirtH = (isThermo ? 0.38 : 0.30) * pr.scale;
      float dSk = length(vec2((radial - skirtR * 0.62) / max(skirtR * 0.56, 0.10), (qRot.y - skirtH * 0.36) / max(skirtH, 0.06))) - 1.0;
      skirtMask = (1.0 - smoothstep(-0.22, 0.26, dSk + turb * 0.60)) * smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);
    }
  }

  float erodeLo = mix(0.20, 0.62, pr.breakup);
  float erodeHi = mix(0.68, 0.90, pr.breakup);
  float erodeMask = smoothstep(erodeLo, erodeHi, billow + (1.0 - pr.breakup) * 0.08);
  float sdfWarped = sdf - turb * 0.48 * pr.scale + pr.breakup * 0.26 * pr.spread;
  float edgeW = mix(0.04, 0.11, saturate(a * 0.14)) * pr.scale;
  float groundClip = air ? 1.0 : smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);
  float shape = (1.0 - smoothstep(-edgeW, edgeW * 1.2, sdfWarped)) * groundClip;
  float dens = max(shape * erodeMask * 3.8, skirtMask * erodeMask * 2.4 * groundClip);
  return dens * max(pr.ashLife * (0.32 + 0.68 * (1.0 - pr.breakup)), pr.lightLife * 0.94);
}

// ============================================================================
// FocusedJet (uWarhead == 7):
// PHYSICALLY CORRECT FORWARD supersonic plasma/copper lance (+s along uIncoming)
// with fast forward Mach shock diamonds + short tight entry breach collar (-s)
// + tall unclipped rising wind-drifting breach plume (Land/Sea) or buoyant
// wind-sheared toroidal flak-smoke ring (Midair)!
// ============================================================================
vec4 evalFocusedJetPro(
  vec3 origin, vec3 ray, float stopNorm, float age, float life,
  bool water, bool land, bool air, float jitter, vec2 wVel, float craterNorm
) {
  vec3 inc = safeNormalize(uIncoming, vec3(0.50, -0.76, 0.41));
  vec3 b1, b2;
  basisFromAxis(inc, b1, b2);
  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 uAxis = b1 * ca + b2 * sa;
  vec3 vAxis = b2 * ca - b1 * sa;

  float safeAge = max(age, 0.001);
  float jetLife = 1.0 - smoothstep(0.26, 0.92, safeAge);
  float jetPunch = smoothstep(0.002, 0.042, safeAge);
  float flash = 1.0 - smoothstep(0.005, 0.22, safeAge);
  float spallLife = smoothstep(0.008, 0.046, safeAge) * (1.0 - smoothstep(0.22, 0.56, safeAge));

  float safeLife = life > 0.1 ? life : 8.6;
  float smokeEnd = min(8.6, max(safeLife * 0.96, 5.2));
  float plumeLife = smoothstep(0.015, 0.12, safeAge) * (1.0 - smoothstep(2.8, smokeEnd, safeAge));
  float plumeBreakup = smoothstep(2.4, smokeEnd, safeAge);
  float coneLife = smoothstep(0.015, 0.10, safeAge) * (1.0 - smoothstep(1.2, 2.8, safeAge));

  // FORWARD penetration length (+sFromNose) vs tiny rear warhead casing collar (-sFromNose).
  // In Midair the jet launches forward from p = 0 along +inc.
  // On Land/Sea the shaped-charge detonates at standoff (-inc * standoff) so the ENTIRE supersonic
  // Mach lance stabs FORWARD downward into the impact point p = 0 above the terrain depth buffer!
  float standoff = air ? 0.0 : 1.55;
  float fwdLen = mix(0.38, air ? 2.38 : (standoff + 0.36), jetPunch) * (1.0 - 0.16 * smoothstep(0.35, 0.92, safeAge));
  float backLen = mix(0.08, 0.20, jetPunch) * (1.0 - 0.35 * smoothstep(0.20, 0.72, safeAge));

  // Tall rising buoyant breach smoke plume (continuous climb, never flat-clipped!)
  vec3 ventDir = safeNormalize(-inc * 0.24 + vec3(0.0, 0.97, 0.0), vec3(0.0, 1.0, 0.0));
  float plumeTop = air
    ? (0.14 + 0.36 * pow(safeAge, 0.70))
    : (0.76 + 0.88 * pow(safeAge, 0.74));
  float plumeSpread = air
    ? (0.24 + 0.38 * pow(safeAge, 0.62))
    : (0.26 + 0.34 * pow(safeAge, 0.62));

  // Dynamic AABB enclosing warhead standoff nose + forward lance + FULL rising wind-drifted plume
  vec3 pNose = -inc * standoff;
  vec3 pFwd = pNose + inc * (fwdLen + 0.30);
  vec3 pBack = pNose - inc * (backLen + 0.30);
  vec3 boxLo = min(vec3(0.0), min(pFwd, pBack)) - vec3(0.65);
  vec3 boxHi = max(vec3(0.0), max(pFwd, pBack)) + vec3(0.65);

  if (air) {
    float ringTop = plumeTop + plumeSpread * 1.45 + 0.65;
    float ringBot = plumeTop - plumeSpread * 1.45 - 0.65;
    vec2 wLo = impactWindOffset(ringBot, safeAge, wVel, true);
    vec2 wHi = impactWindOffset(ringTop, safeAge, wVel, true);
    vec2 wMin = min(vec2(0.0), min(wLo, wHi));
    vec2 wMax = max(vec2(0.0), max(wLo, wHi));
    float pad = plumeSpread * 1.65 + 0.75;
    boxLo = min(boxLo, vec3(wMin.x - pad, ringBot, wMin.y - pad));
    boxHi = max(boxHi, vec3(wMax.x + pad, ringTop, wMax.y + pad));
  } else {
    float topY = max(3.6, plumeTop + max(0.85, plumeSpread * 0.98 + 0.48));
    float botY = land ? -max(0.42, craterNorm + 0.22) : -0.25;
    vec2 wTop = impactWindOffset(topY, safeAge, wVel, false);
    vec2 wBot = impactWindOffset(botY, safeAge, wVel, false);
    vec2 ventTopXZ = ventDir.xz * min(plumeTop * 0.55, 1.4);
    vec2 xzMin = min(vec2(0.0), min(min(wTop, wBot), ventTopXZ + wTop));
    vec2 xzMax = max(vec2(0.0), max(max(wTop, wBot), ventTopXZ + wTop));
    float padXZ = max(plumeSpread * 1.75 + 0.95, 1.95);
    boxLo = min(boxLo, vec3(xzMin.x - padXZ, botY, xzMin.y - padXZ));
    boxHi = max(boxHi, vec3(xzMax.x + padXZ, topY, xzMax.y + padXZ));
  }

  vec2 jSpan = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
  if (jSpan.y <= jSpan.x) return vec4(0.0);

  // Cylinder-aware refinement so razor-thin supersonic lance is ALWAYS ultra-crisp inside tall plume box!
  bool lanceActive = (jetLife > 0.002 || flash > 0.002 || spallLife > 0.002);
  vec2 lanceSpan = lanceActive
    ? intersectAxisCyl(origin, ray, inc, spallLife > 0.002 ? 0.52 : 0.34, jSpan.x, jSpan.y)
    : vec2(1.0, -1.0);
  bool hitsLance = lanceSpan.y > lanceSpan.x;

  float outerStep = clamp((jSpan.y - jSpan.x) / 76.0, 0.028, 0.054);
  float lanceStep = hitsLance ? max(0.012, (lanceSpan.y - lanceSpan.x) / 20.0) : 1e6;
  vec3 sunDir = normalize(vec3(0.68, 0.38, -0.62));
  vec3 noiseOff = vec3(fract(uSeed * 0.173), fract(uSeed * 0.419), fract(uSeed * 0.683)) * 6.0;

  float trans = 1.0;
  vec3 light = vec3(0.0);
  float tCursor = jSpan.x + jitter * min(outerStep, lanceStep);

  for (int i = 0; i < 96; ++i) {
    if (tCursor >= jSpan.y || trans < 0.015) break;
    float stepL = outerStep;
    if (hitsLance) {
      if (tCursor < lanceSpan.x && tCursor + stepL > lanceSpan.x) {
        stepL = max(lanceSpan.x - tCursor, 1e-4);
      } else if (tCursor >= lanceSpan.x && tCursor < lanceSpan.y) {
        stepL = min(stepL, lanceStep);
      }
    }
    float segLen = min(stepL, jSpan.y - tCursor);
    if (segLen <= 1e-5) break;
    float t = tCursor + segLen * 0.5;
    tCursor += segLen;

    vec3 p = origin + ray * t;
    float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.025), stopNorm - t);

    // Coordinates along incoming trajectory:
    // s = 0 is the ground/sea impact point (or midair detonation point).
    // sFromNose = s + standoff: 0 at warhead standoff nose, positive FORWARD along +inc!
    float s = dot(p, inc);
    float sFromNose = s + standoff;
    float px = dot(p, uAxis);
    float py = dot(p, vAxis);
    float rPerp = length(vec2(px, py));

    float sampleDens = 0.0;
    vec3 sampleRad = vec3(0.0);

    // 1) Blinding FORWARD supersonic plasma/copper lance (+sFromNose) + impact breach flash at s ~ 0
    if (lanceActive && sFromNose > -(backLen + 0.12) && sFromNose < (fwdLen + 0.16) && rPerp < 0.60) {
      float sNorm = sFromNose < 0.0 ? (-sFromNose / max(backLen, 0.06)) : (sFromNose / max(fwdLen, 0.12));
      float axialMask = 1.0 - smoothstep(0.72, 1.03, sNorm);
      float dirWeight = sFromNose < 0.0 ? 0.38 : 1.0;

      // Shaped-charge liner narrows smoothly from nose to supersonic tip (or flares slightly on impact)
      float lanceR = mix(0.095, 0.032, smoothstep(0.0, 0.96, sNorm)) * (0.64 + 0.36 * jetLife);
      float mc = max(0.0, cos(sFromNose * 24.0 - safeAge * 58.0));
      float machWave = 0.42 + 0.58 * mc * mc * sqrt(mc);
      float streak = fbm2Smooth(vec3(px * 10.0, py * 10.0, sFromNose * 5.0 - safeAge * 28.0), uNoiseTex);

      float radQ = rPerp / max(lanceR * (0.85 + 0.30 * streak), 0.008);
      float coreLance = exp(-radQ * radQ * 5.4) * axialMask * jetLife * dirWeight;
      float sheath = exp(-radQ * radQ * 1.35) * axialMask * jetLife * (0.52 + 0.54 * streak) * dirWeight;

      // Tight impact spall crown right at target impact s ~ 0 (strictly local around breach mouth)
      float spall = 0.0;
      if (!air && spallLife > 0.002 && s < 0.06 && s > -0.44) {
        float backD = max(0.0, -s + 0.03);
        float cR = 0.08 + backD * 0.96;
        float cW = 0.075 + backD * 0.24;
        float spQ = abs(rPerp - cR * 0.65) / cW;
        float spN = fbm2Smooth(vec3(px * 8.5, py * 8.5, s * 7.5 + safeAge * 14.0), uNoiseTex);
        spall = exp(-spQ * spQ * 2.4) * smoothstep(-0.44, -0.10, s) * (1.0 - smoothstep(0.01, 0.06, s))
              * smoothstep(0.26, 0.74, spN) * spallLife * 1.65;
      }

      // Tight razor-sharp impact focal breach flash at target (s ~ 0) + compact warhead ignition flash
      float breachDist = length(vec3(px, py, (s - 0.02) * 0.85));
      float breachFlash = exp(-breachDist * breachDist * (air ? 56.0 : 38.0)) * (flash * (air ? 0.72 : 1.05) + jetLife * (air ? 0.36 : 0.62));
      float noseDist = length(vec3(px, py, sFromNose * 1.15));
      float noseFlash = air ? 0.0 : (exp(-noseDist * noseDist * 52.0) * flash * 0.45);

      vec3 coreCol   = vec3(2.8, 7.4, 13.2);
      vec3 sheathCol = land
        ? mix(vec3(0.24, 1.90, 6.60), vec3(4.30, 1.75, 0.28), smoothstep(0.18, 0.84, sNorm))
        : vec3(0.16, 1.90, 6.90);
      vec3 flashCol  = vec3(2.6, 5.8, 9.6);
      vec3 spallCol  = land ? vec3(4.6, 1.65, 0.22) : water ? vec3(1.8, 2.3, 2.8) : vec3(3.4, 1.25, 0.20);

      float emitD = coreLance * 6.0 + sheath * 2.1 + (breachFlash + noseFlash) * 2.2 + spall * 1.8;
      sampleRad += coreCol * coreLance * (4.2 + 3.6 * machWave)
                 + sheathCol * sheath * 1.95
                 + flashCol * (breachFlash + noseFlash) * 1.35
                 + spallCol * spall * 2.2;
      sampleDens += emitD;
    }

    // 2) Surface-differentiated breach plume + tall rising wind-drifting dark smoke / flak ring
    if (plumeLife > 0.002) {
      vec2 windP = impactWindOffset(p.y, safeAge, wVel, air);
      vec3 qp = vec3(p.x - windP.x, p.y, p.z - windP.y);
      float xzR = length(qp.xz);

      if (air) {
        // Midair: expanding buoyant toroidal flak-smoke ring at s ~ 0 that climbs & drifts downwind
        float ringY = plumeTop;
        float ringR = plumeSpread * 0.68;
        vec2 rVec = vec2(xzR - ringR, qp.y - ringY);
        float rollAng = safeAge * 0.65;
        float cR = cos(rollAng), sR = sin(rollAng);
        vec2 rolled = vec2(cR * rVec.x - sR * rVec.y, sR * rVec.x + cR * rVec.y);
        vec2 rDir = xzR > 1e-4 ? (qp.xz / xzR) : vec2(1.0, 0.0);
        vec3 fPos = vec3(qp.x, qp.y - ringY * 0.55 - safeAge * 0.22, qp.z);
        float rWeight = exp(-dot(rVec, rVec) / max(plumeSpread * plumeSpread * 0.45, 0.06));
        fPos.y += rWeight * (rolled.y - rVec.y) * 0.36;
        fPos.xz += rDir * (rWeight * (rolled.x - rVec.x) * 0.36);

        vec3 wPos = curlWarp3(fPos * 1.65 + noiseOff, uNoiseTex, 0.34);
        float pBillow = billowFbm3(wPos * 1.35, uNoiseTex);
        float dRing = length(rVec) - plumeSpread * 0.42;
        float dCore = length(qp - vec3(0.0, ringY, 0.0)) - plumeSpread * 0.54 * (1.0 - 0.55 * smoothstep(0.3, 1.8, safeAge));
        float dAir = softUnion(dRing, dCore, 0.16) - (pBillow - 0.46) * 0.36 + plumeBreakup * 0.22;

        float erodeLo = mix(0.20, 0.60, plumeBreakup);
        float erodeHi = mix(0.68, 0.90, plumeBreakup);
        float aDens = (1.0 - smoothstep(-0.09, 0.14, dAir)) * smoothstep(erodeLo, erodeHi, pBillow) * plumeLife * 3.05;

        if (aDens > 0.004) {
          float sunB = billowFbm2Fast(curlWarpFast((fPos + sunDir * 0.16) * 1.65 + noiseOff, uNoiseTex, 0.28) * 1.35, uNoiseTex);
          float beer = exp(-sunB * 2.05);
          float powder = 1.0 - exp(-aDens * 1.6);
          float sunVis = clamp(mix(beer, beer * (0.45 + 1.05 * powder), 0.55), 0.08, 1.0);
          float ionGlow = exp(-length(p) * 2.4) * jetLife;
          vec3 airCol = mix(vec3(0.015, 0.018, 0.024), vec3(0.28, 0.31, 0.36), sunVis)
                      + vec3(0.26, 0.72, 1.25) * ionGlow * 1.05;
          sampleRad += airCol * aDens;
          sampleDens += aDens;
        }
      } else {
        // Land & Sea: crater-safe floor (never cuts at y=0!)
        float craterBowl = land ? craterNorm * (1.0 - smoothstep(0.14, 0.68, xzR)) : 0.0;
        float localFloorY = -craterBowl - (land ? 0.08 : 0.05);
        float floorMask = smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);

        // A) Early explosive breach spray/rock-dust cone around crater mouth
        if (coneLife > 0.002 && p.y > localFloorY - 0.04 && p.y < 2.25) {
          float hMax = (water ? 0.68 : 0.78) + (water ? 0.92 : 1.05) * smoothstep(0.02, 0.52, safeAge);
          float hFrac = clamp((p.y + craterBowl * 0.5) / max(hMax, 0.15), 0.0, 1.35);
          float coneR = (water ? 0.14 : 0.12) + (water ? 0.25 : 0.30) * hFrac + 0.14 * smoothstep(0.04, 0.65, safeAge);
          float shellW = (water ? 0.08 : 0.10) + (water ? 0.11 : 0.14) * hFrac;
          float cDist = abs(xzR - coneR) / shellW;
          float vMask = floorMask * (1.0 - smoothstep(0.56, 1.22, hFrac));

          vec3 cPos = curlWarp3(qp * 1.85 - vec3(0.0, safeAge * (water ? 1.8 : 1.45), 0.0) + noiseOff, uNoiseTex, 0.38);
          float cNoise = billowFbm3(cPos * 1.55, uNoiseTex);
          float phi = atan(qp.z, qp.x);
          float fingers = water
            ? (0.55 + 0.45 * sin(phi * 7.0 + cNoise * 3.2) * cos(phi * 5.0 - safeAge * 2.0))
            : (0.52 + 0.48 * sin(phi * 9.0 + cNoise * 4.0) * cos(phi * 6.0 - safeAge * 1.8));
          float coneEdge = exp(-cDist * cDist * (water ? 2.5 : 2.1)) * vMask * smoothstep(0.22, 0.78, fingers);

          if (water) {
            float sprayD = coneEdge * smoothstep(0.32, 0.76, cNoise) * coneLife * 2.25;
            if (sprayD > 0.004) {
              float sunLit = 0.28 + 0.72 * saturate(dot(safeNormalize(qp + vec3(0.0, 0.25, 0.0), vec3(0.0, 1.0, 0.0)), sunDir) * 0.5 + 0.5);
              float plasmaGlow = exp(-length(p) * 2.2) * jetLife;
              // Keep whitewater spray luminance <= 0.95 so only the cyan-white lance blooms!
              vec3 sprayCol = mix(vec3(0.24, 0.34, 0.44), vec3(0.76, 0.85, 0.94), sunLit * 0.78 + 0.18 * hFrac)
                            + vec3(0.18, 0.95, 2.25) * plasmaGlow * 0.65;
              sampleRad += sprayCol * sprayD;
              sampleDens += sprayD;
            }
          } else {
            float apronR = 0.36 + 0.66 * smoothstep(0.04, 0.92, safeAge);
            float apron = exp(-sq((xzR - apronR * 0.72) / max(apronR * 0.55, 0.12)))
                        * (1.0 - smoothstep(0.04, 0.38, p.y)) * floorMask;
            float dirtD = (coneEdge * smoothstep(0.22, 0.74, cNoise) * 3.10 + apron * smoothstep(0.24, 0.76, cNoise) * 2.05) * coneLife;
            float throatDist = length(vec3(qp.xz * 1.32, max(0.0, p.y + craterBowl * 0.55) * 1.85));
            float spallHeat = exp(-throatDist * throatDist * 7.2)
                            * (0.35 + 0.65 * (1.0 - smoothstep(0.15, 1.45, safeAge)))
                            * (0.55 + 0.45 * (1.0 - cNoise));
            if (dirtD > 0.004 || spallHeat > 0.02) {
              float sunLit = 0.24 + 0.76 * saturate(dot(safeNormalize(qp + vec3(0.0, 0.25, 0.0), vec3(0.0, 1.0, 0.0)), sunDir) * 0.5 + 0.5);
              vec3 basaltCol = mix(vec3(0.018, 0.015, 0.012), vec3(0.27, 0.22, 0.175), sunLit);
              vec3 dustCol   = mix(vec3(0.036, 0.028, 0.020), vec3(0.35, 0.28, 0.20), sunLit);
              vec3 rockCol   = mix(basaltCol, dustCol, saturate(apron * 1.4 + hFrac * 0.35));
              vec3 slagGlow  = vec3(5.8, 1.65, 0.18) * spallHeat * 1.35 + vec3(8.2, 3.2, 0.48) * sq(spallHeat) * 1.15;
              sampleRad += rockCol * dirtD + slagGlow * max(dirtD * 0.55, spallHeat * 1.15);
              sampleDens += dirtD + spallHeat * 1.35;
            }
          }
        }

        // B) Tall rising buoyant wind-drifting dark smoke / steam column (ZERO flat top clip!)
        if (p.y > localFloorY - 0.05 && p.y < plumeTop + plumeSpread * 1.25) {
          float colT = saturate((qp.y - localFloorY) / max(plumeTop - localFloorY, 0.30));
          // Column follows canted ventDir near throat and transitions vertically under buoyancy
          vec2 axisXZ = ventDir.xz * (min(max(qp.y, 0.0), 1.6) * 0.45);
          vec2 sway = vec2(sin(qp.y * 2.3 - safeAge * 0.6 + uSeed), cos(qp.y * 2.9 - safeAge * 0.5 - uSeed)) * (0.08 + 0.14 * colT);
          vec2 relXZ = qp.xz - axisXZ - sway;
          float colR = length(relXZ);

          float crownCenterY = plumeTop * 0.90;
          float capY = qp.y - crownCenterY;
          float stemW = mix(0.20, plumeSpread * 0.58, colT) * (1.0 - 0.35 * plumeBreakup * (1.0 - colT));
          float dCol = max(colR - stemW, max(localFloorY - qp.y, qp.y - crownCenterY));
          float dCrown = length(vec3(relXZ.x, capY * 1.12, relXZ.y)) - plumeSpread * 0.78;
          float dRing = length(vec2(colR - plumeSpread * 0.52, capY + 0.06)) - plumeSpread * 0.34;
          float dPlume = softUnion(softUnion(dCrown, dRing, 0.22), dCol, 0.22);

          vec3 pFlow = vec3(relXZ.x, qp.y - (plumeTop * 0.52 + safeAge * 0.28), relXZ.y);
          vec3 pWarp = curlWarp3(pFlow * 1.32 + noiseOff, uNoiseTex, 0.38);
          float pBillow = billowFbm3(pWarp * 1.28, uNoiseTex);
          float pRidge = texture(uNoiseTex, pWarp * 0.80).a;
          float pTurb = (pBillow - 0.46) * 0.54 + (pRidge - 0.48) * 0.22;

          float erodeLo = mix(0.22, 0.62, plumeBreakup);
          float erodeHi = mix(0.70, 0.90, plumeBreakup);
          float sdfP = dPlume - pTurb * 0.44 + plumeBreakup * 0.24 * plumeSpread;
          float sDens = (1.0 - smoothstep(-0.09, 0.16, sdfP))
                      * smoothstep(erodeLo, erodeHi, pBillow * 0.72 + pRidge * 0.28)
                      * floorMask * plumeLife * (water ? 2.15 : 2.95);

          if (sDens > 0.004) {
            float sunTap = billowFbm2Fast(curlWarpFast((pFlow + sunDir * 0.18) * 1.32 + noiseOff, uNoiseTex, 0.30) * 1.28, uNoiseTex);
            float beer = exp(-sunTap * 2.15);
            float powder = 1.0 - exp(-sDens * 1.5);
            float sunVis = clamp(mix(beer, beer * (0.45 + 1.05 * powder), 0.56), 0.06, 1.0);

            vec3 pDark = water ? vec3(0.016, 0.022, 0.030) : vec3(0.018, 0.015, 0.012);
            vec3 pLit  = water ? vec3(0.32, 0.40, 0.48)    : mix(vec3(0.28, 0.22, 0.17), vec3(0.20, 0.19, 0.19), colT * 0.65);
            vec3 pCol = mix(pDark, pLit, sunVis);
            if (land) {
              float throatGlow = exp(-length(p) * 2.2) * (1.0 - smoothstep(0.18, 1.55, safeAge));
              pCol += vec3(3.2, 1.05, 0.14) * throatGlow * (0.4 + 0.6 * (1.0 - pBillow));
            } else {
              float blueGlow = exp(-length(p) * 2.4) * jetLife;
              pCol += vec3(0.16, 0.70, 1.45) * blueGlow * 0.55;
            }
            sampleRad += pCol * sDens;
            sampleDens += sDens;
          }
        }
      }
    }

    if (sampleDens > 0.002) {
      float alpha = (1.0 - exp(-sampleDens * segLen * 2.55)) * depthFade;
      light += trans * alpha * (sampleRad / max(sampleDens, 1e-4));
      trans *= 1.0 - alpha;
    }
  }

  float finalA = clamp(1.0 - trans, 0.0, 1.0);
  return vec4(light, finalA);
}

void main() {
  if (uAge <= 0.0005 || (uLife > 0.1 && uAge >= uLife)) discard;

  vec3 ray;
  float stopWorld;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  vec3 origin = (uEye - uCenter) / radius;
  float stopNorm = stopWorld / radius;
  float jitter = ignNoise(gl_FragCoord.xy);

  bool water = uSurface < 0.5;
  bool air = uSurface > 1.5;
  bool land = !water && !air;

  float craterNorm = land ? max(0.0, uCraterDepth) / radius : 0.0;
  vec2 rawWind = uWindXZ / radius;
  float wMag = length(rawWind);
  vec2 wVel = wMag > 1.65 ? rawWind * (1.65 / wMag) : rawWind;

  // Mode 1: Physically correct FORWARD FocusedJet (uWarhead == 7)
  if (uWarhead > 6.5) {
    vec4 jc = evalFocusedJetPro(origin, ray, stopNorm, uAge, uLife, water, land, air, jitter, wVel, craterNorm);
    if (jc.a <= 0.001) discard;
    fragColor = jc;
    return;
  }

  bool isCluster = uWarhead > 1.5 && uWarhead < 2.5;
  bool isInc = uWarhead > 3.5 && uWarhead < 4.5;
  bool isThermo = uWarhead > 5.5 && uWarhead < 6.5;

  // Per-surface palettes mirroring shockwave/land_interaction.hpp
  vec3 palShadow, palLit, palDust, palBounce;
  if (air) {
    palShadow = isInc ? vec3(0.012, 0.011, 0.012) : isThermo ? vec3(0.014, 0.015, 0.019) : isCluster ? vec3(0.018, 0.020, 0.024) : vec3(0.015, 0.017, 0.021);
    palLit    = isInc ? vec3(0.14, 0.13, 0.13)    : isThermo ? vec3(0.24, 0.25, 0.28)    : isCluster ? vec3(0.30, 0.31, 0.34)    : vec3(0.28, 0.29, 0.33);
    palDust   = isInc ? vec3(0.18, 0.16, 0.15)    : isThermo ? vec3(0.26, 0.28, 0.32)    : isCluster ? vec3(0.28, 0.30, 0.34)    : vec3(0.26, 0.28, 0.32);
    palBounce = isInc ? vec3(3.8, 0.46, 0.022)    : vec3(3.4, 0.56, 0.028);
  } else if (land) {
    palShadow = isInc ? vec3(0.011, 0.009, 0.008) : isThermo ? vec3(0.016, 0.012, 0.009) : isCluster ? vec3(0.019, 0.015, 0.011) : vec3(0.020, 0.015, 0.011);
    palLit    = isInc ? vec3(0.115, 0.095, 0.078) : isThermo ? vec3(0.22, 0.17, 0.125)   : isCluster ? vec3(0.29, 0.23, 0.17)    : vec3(0.28, 0.22, 0.165);
    palDust   = isInc ? vec3(0.24, 0.18, 0.13)    : isThermo ? vec3(0.34, 0.26, 0.18)    : isCluster ? vec3(0.39, 0.31, 0.22)    : vec3(0.38, 0.29, 0.20);
    palBounce = isInc ? vec3(4.2, 0.44, 0.018)    : isThermo ? vec3(3.8, 0.72, 0.032)    : vec3(3.3, 0.58, 0.026);
  } else {
    palShadow = isInc ? vec3(0.008, 0.009, 0.012) : isThermo ? vec3(0.008, 0.010, 0.014) : isCluster ? vec3(0.009, 0.011, 0.015) : vec3(0.008, 0.010, 0.013);
    palLit    = isInc ? vec3(0.075, 0.078, 0.088) : isThermo ? vec3(0.10, 0.11, 0.13)    : isCluster ? vec3(0.12, 0.14, 0.17)    : vec3(0.10, 0.115, 0.135);
    palDust   = isInc ? vec3(0.26, 0.32, 0.38)    : isThermo ? vec3(0.40, 0.48, 0.56)    : isCluster ? vec3(0.42, 0.50, 0.58)    : vec3(0.38, 0.46, 0.54);
    palBounce = isInc ? vec3(3.6, 0.44, 0.020)    : vec3(3.4, 0.56, 0.025);
  }

  vec3 sunDir = normalize(vec3(0.68, 0.38, -0.62));
  float phaseRim = 0.88 + 0.26 * sq(max(0.0, dot(ray, sunDir)));

  // Mode 2: Single-pass unified volumetric Cluster salvo (primary + active uSubBlasts[0..uSubCount-1])
  if (isCluster && uSubCount > 0) {
    PlumeParams plumes[9];
    int plumeCount = 0;

    if (uAge > 0.001) {
      plumes[0] = buildPlumeParams(
        vec3(0.0), uAge, 1.0, uSeed, uLife,
        true, false, false, land, water, air, wVel, craterNorm
      );
      plumeCount = 1;
    }

    int clampedSub = min(uSubCount, 8);
    for (int k = 0; k < 8; ++k) {
      if (k >= clampedSub) break;
      vec4 sb = uSubBlasts[k];
      float subAge = uAge - sb.w;
      if (subAge <= 0.001) continue;
      // Guard against duplicate submunition stacked identically at primary origin & t=0
      if (length(sb.xyz) < 0.05 && abs(sb.w) < 0.005) continue;

      float subSeed = uSeed + float(k + 1) * 31.73;
      float subScale = 0.72 + 0.16 * fract(sin(subSeed * 12.9898) * 43758.5453);
      plumes[plumeCount] = buildPlumeParams(
        sb.xyz / radius, subAge, subScale, subSeed, uLife,
        true, false, false, land, water, air, wVel, craterNorm * 0.75
      );
      plumeCount++;
    }

    if (plumeCount == 0) discard;

    // One tight bounding box enclosing primary + all active submunitions with generous margin
    vec3 boxLo = vec3(1e6);
    vec3 boxHi = vec3(-1e6);
    for (int k = 0; k < 9; ++k) {
      if (k >= plumeCount) break;
      vec3 rVec = vec3(plumes[k].boundR);
      boxLo = min(boxLo, plumes[k].boundCenter - rVec);
      boxHi = max(boxHi, plumes[k].boundCenter + rVec);
    }
    if (!air) {
      boxLo.y = min(boxLo.y, land ? -max(0.32, craterNorm + 0.16) : -0.14);
    }
    boxLo -= vec3(0.42);
    boxHi += vec3(0.42);

    vec2 span = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
    if (span.y <= span.x) discard;

    // Tighten raymarch strictly to the union of active plume bounding spheres (eliminates empty-corner waste!)
    float hitLo = span.y;
    float hitHi = span.x;
    for (int k = 0; k < 9; ++k) {
      if (k >= plumeCount) break;
      vec2 hs = intersectSphere(origin, ray, plumes[k].boundCenter, plumes[k].boundR, span.x, span.y);
      if (hs.y > hs.x) {
        hitLo = min(hitLo, hs.x);
        hitHi = max(hitHi, hs.y);
      }
    }
    if (hitHi <= hitLo) discard;

    // Guaranteed fine inside-plume step (<= 0.048) + re-jittered empty-space skip -> ZERO horizontal slice bands!
    float fineStep = clamp((hitHi - hitLo) / 96.0, 0.024, 0.048);
    float t = hitLo + jitter * fineStep;
    bool inFine = true;
    float trans = 1.0;
    vec3 result = vec3(0.0);

    for (int i = 0; i < 116; ++i) {
      if (t >= hitHi || trans < 0.015) break;
      float segLen = min(fineStep, hitHi - t);
      vec3 p = origin + ray * (t + segLen * 0.5);

      // Coarse empty-space skip between separated submunitions with stochastic re-jitter on entry
      float minBoundD = 1e6;
      for (int k = 0; k < 9; ++k) {
        if (k >= plumeCount) break;
        minBoundD = min(minBoundD, length(p - plumes[k].boundCenter) - plumes[k].boundR);
      }
      if (minBoundD > 0.07) {
        inFine = false;
        t += max(0.075, minBoundD * 0.78);
        continue;
      }
      if (!inFine) {
        inFine = true;
        t = max(hitLo + jitter * fineStep, t - fineStep * 0.5 + jitter * fineStep);
        segLen = min(fineStep, hitHi - t);
        if (segLen <= 1e-5) break;
        p = origin + ray * (t + segLen * 0.5);
      }

      float totalDens = 0.0;
      float maxTemp = 0.0;
      float dustAcc = 0.0;
      float bounceAcc = 0.0;

      for (int k = 0; k < 9; ++k) {
        if (k >= plumeCount) break;
        if (length(p - plumes[k].boundCenter) > plumes[k].boundR) continue;
        vec4 s = evalImpactPlumeField(
          p, plumes[k], true, false, false, land, water, air, wVel, craterNorm * (k == 0 ? 1.0 : 0.75)
        );
        if (s.x > 0.002) {
          totalDens += s.x;
          maxTemp = max(maxTemp, s.y);
          dustAcc += s.z * s.x;
          bounceAcc += s.w * s.x;
        }
      }

      if (totalDens > 0.004) {
        float invD = 1.0 / totalDens;
        float dustMix = clamp(dustAcc * invD, 0.0, 1.0);
        float coreBounce = bounceAcc * invD;

        // 2-tap cross-plume Beer-Powder directional sun self-shadowing!
        vec3 pSun1 = p + sunDir * 0.11;
        vec3 pSun2 = p + sunDir * 0.28;
        float dSun1 = 0.0;
        float dSun2 = 0.0;
        for (int k = 0; k < 9; ++k) {
          if (k >= plumeCount) break;
          float cNorm = craterNorm * (k == 0 ? 1.0 : 0.75);
          if (length(pSun1 - plumes[k].boundCenter) <= plumes[k].boundR) {
            dSun1 += evalImpactPlumeDensityFast(pSun1, plumes[k], true, false, false, land, water, air, wVel, cNorm);
          }
          if (length(pSun2 - plumes[k].boundCenter) <= plumes[k].boundR) {
            dSun2 += evalImpactPlumeDensityFast(pSun2, plumes[k], true, false, false, land, water, air, wVel, cNorm);
          }
        }
        float dSunAcc = dSun1 * 0.58 + dSun2 * 0.42;
        float beer = exp(-dSunAcc * 2.35);
        float powder = 1.0 - exp(-max(totalDens, dSun1) * 1.95);
        float sunVis = clamp(mix(beer, beer * (0.44 + 1.08 * powder), 0.58) * phaseRim, 0.06, 1.0);

        vec3 sootLitEff = mix(palLit, palDust, dustMix);
        vec3 sootShadowEff = mix(palShadow, palDust * (land ? 0.16 : 0.24), dustMix);
        vec3 colSoot = mix(sootShadowEff, sootLitEff, sunVis);
        if (land) {
          float underSoil = (1.0 - smoothstep(0.0, 0.72, max(p.y, 0.0))) * sunVis;
          colSoot += vec3(0.09, 0.055, 0.028) * underSoil * (0.4 + 0.6 * dustMix);
        } else if (air) {
          colSoot += vec3(0.032, 0.042, 0.058) * smoothstep(0.15, 0.95, sunVis);
        }

        vec3 innerBounce = palBounce * coreBounce * 1.25;
        vec3 emission = maxTemp > 0.12 ? blackbodyRamp(maxTemp) * smoothstep(0.12, 0.96, maxTemp) * 1.24 : vec3(0.0);
        float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.025), stopNorm - (t + segLen * 0.5));
        float alpha = (1.0 - exp(-totalDens * segLen)) * depthFade;

        result += trans * alpha * (colSoot + innerBounce + emission);
        trans *= 1.0 - alpha;
      }

      t += fineStep;
    }

    float finalA = clamp(1.0 - trans, 0.0, 1.0);
    if (finalA <= 0.001) discard;
    fragColor = vec4(result, finalA);
    return;
  }

  // Mode 3: Single buoyant multi-lobe vortex plume (HE / Thermobaric / Incendiary / Single Cluster)
  PlumeParams pr = buildPlumeParams(
    vec3(0.0), uAge, 1.0, uSeed, uLife,
    isCluster, isInc, isThermo, land, water, air, wVel, craterNorm
  );

  // Dynamic wind-shifted AABB intersected analytically with plume bounding sphere -> tight fine step, ZERO slices!
  float topY = pr.height + pr.spread * 1.25 + 0.65;
  float botY = air
    ? (pr.height - pr.spread * 1.45 - 0.65)
    : (land ? -max(0.32, craterNorm + 0.16) : -0.14);
  vec2 wTop = impactWindOffset(topY, pr.age, wVel, air);
  vec2 wBot = impactWindOffset(botY, pr.age, wVel, air);
  vec2 wMin = min(vec2(0.0), min(wTop, wBot));
  vec2 wMax = max(vec2(0.0), max(wTop, wBot));

  float skirtR = air ? 0.0 : (pr.spread * (land ? (isThermo ? 1.56 : isInc ? 1.12 : 1.38) : 1.24) + 0.22 * pow(pr.age, 0.72));
  float padXZ = max(pr.spread * 1.52, skirtR * 1.46) + 0.65;
  vec3 boxLo = vec3(wMin.x - padXZ, botY, wMin.y - padXZ);
  vec3 boxHi = vec3(wMax.x + padXZ, topY, wMax.y + padXZ);

  vec2 boxSpan = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
  if (boxSpan.y <= boxSpan.x) discard;

  vec2 span = intersectSphere(origin, ray, pr.boundCenter, pr.boundR, boxSpan.x, boxSpan.y);
  if (span.y <= span.x) discard;

  float stepLen = clamp((span.y - span.x) / 86.0, 0.020, 0.044);
  float t = span.x + jitter * stepLen;
  float trans = 1.0;
  vec3 result = vec3(0.0);

  for (int i = 0; i < 96; ++i) {
    if (t >= span.y || trans < 0.015) break;
    float segLen = min(stepLen, span.y - t);
    vec3 p = origin + ray * (t + segLen * 0.5);
    vec4 s = evalImpactPlumeField(p, pr, isCluster, isInc, isThermo, land, water, air, wVel, craterNorm);

    if (s.x > 0.004) {
      float dens = s.x;
      float sootTemp = s.y;
      float dustMix = s.z;
      float coreBounce = s.w;

      // 2-tap Beer-Powder directional sun occlusion + silver-lining rim scatter
      float dSun1 = evalImpactPlumeDensityFast(p + sunDir * 0.10, pr, isCluster, isInc, isThermo, land, water, air, wVel, craterNorm);
      float dSun2 = evalImpactPlumeDensityFast(p + sunDir * 0.26, pr, isCluster, isInc, isThermo, land, water, air, wVel, craterNorm);
      float dSunAcc = dSun1 * 0.58 + dSun2 * 0.42;
      float beer = exp(-dSunAcc * 2.40);
      float powder = 1.0 - exp(-max(dens, dSun1) * 2.05);
      float sunVis = clamp(mix(beer, beer * (0.44 + 1.08 * powder), 0.58) * phaseRim, 0.06, 1.0);

      vec3 sootLitEff = mix(palLit, palDust, dustMix);
      vec3 sootShadowEff = mix(palShadow, palDust * (land ? 0.16 : 0.24), dustMix);
      vec3 colSoot = mix(sootShadowEff, sootLitEff, sunVis);
      if (land) {
        float underSoil = (1.0 - smoothstep(0.0, 0.72, max(p.y, 0.0))) * sunVis;
        colSoot += vec3(0.09, 0.055, 0.028) * underSoil * (0.4 + 0.6 * dustMix);
      } else if (air) {
        colSoot += vec3(0.032, 0.042, 0.058) * smoothstep(0.15, 0.95, sunVis);
      }

      float bounceGain = isThermo ? 1.85 : isInc ? 1.55 : 1.20;
      vec3 innerBounce = palBounce * coreBounce * bounceGain;
      vec3 emission = sootTemp > 0.12 ? blackbodyRamp(sootTemp) * smoothstep(0.12, 0.96, sootTemp) * 1.24 : vec3(0.0);

      float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.025), stopNorm - (t + segLen * 0.5));
      float alpha = (1.0 - exp(-dens * segLen)) * depthFade;
      result += trans * alpha * (colSoot + innerBounce + emission);
      trans *= 1.0 - alpha;
    }

    t += stepLen;
  }

  float finalA = clamp(1.0 - trans, 0.0, 1.0);
  if (finalA <= 0.001) discard;
  fragColor = vec4(result, finalA);
}
`;

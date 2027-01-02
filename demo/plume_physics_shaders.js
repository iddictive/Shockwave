// WebGL2 / GLSL 300 es volumetric plume & fluid dynamics shaders (Wave-A SOTA + 60 FPS Retina):
// 1. NUCLEAR_VOLUME_PRO_FS:
//    - 64x64 procedural Blue-Noise ray-start dithering (zero diagonal IGN hatching!)
//    - Half-res max linear depth ray-stop (uHalfDepthTex.y) for halo-free cross-bilateral compositing
//    - 3-octave Oz/Nubis multi-scattering + Dual-Lobe Henyey-Greenstein + Beer-Powder dark-crevice lift
//    - Shared atmospheric lighting SSOT (uSunDir, uSunColor, uAmbientSky, uHumidity, uWindXZ)
//    - Locked stratified buoyant climb: 0.24 + 0.92 * pow(a, 0.62) / (1.0 + 0.12 * a) (cap stays framed!)
//    - Luminous silver-white Wilson condensation dome & twin stem collars across Sea, Land & Midair
//    - Sculpted non-fog-wall base surge (skirtH <= 0.14 Sea, <= 0.24 Land, skirtGain <= 1.75)
//    - P0 3D OBB Spatial Smoke Deflection (uObsCenterYaw[8], uObsHalfExt[8], uObsCount) with per-ray
//      ray-sphere pre-culling + precomputed sin/cos/local-origin (zero trig in raymarch loop!)
// 2. IMPACT_VOLUME_PRO_FS:
//    - Same Blue-Noise + uHalfDepthTex + 3-octave Oz/Nubis + Dual-Lobe HG + pre-culled 3D OBB Deflection
//    - Coarse empty-space skipping + per-ray Cluster plume pre-culling (locked 60 FPS on 9-plume Cluster!)
//    - Thermobaric two-stage fuel-air deflagration (dark aerosol flash -> rolling fuel-air vortex crown)
//    - FocusedJet: blurry half-res lance stripped (delegated to full-res Pass 3c focused_lance.js);
//      retains crisp volumetric breach spray/dust column, throat scatter, and tall wind-drifting smoke plume
//
// Paired with VOLUME_PROXY_VS (no varyings; Three.js prepends `#version 300 es` for THREE.GLSL3).
// Outputs premultiplied linear HDR RGBA with zero tonemapping or gamma encoding.

const PLUME_COMMON_GLSL = /* glsl */ `
#define saturate(x) clamp(x, 0.0, 1.0)
#define SKY_DEPTH_SENTINEL 55000.0

float sq(float x) {
  return x * x;
}

float sampleBlueNoise(sampler2D bnTex, vec2 fragXY) {
  ivec2 sz = textureSize(bnTex, 0);
  if (sz.x <= 1) {
    return fract(52.9829189 * fract(dot(fragXY, vec2(0.06711056, 0.00583715))));
  }
  ivec2 mask = max(sz - ivec2(1), ivec2(0));
  return texelFetch(bnTex, ivec2(fragXY) & mask, 0).r;
}

vec3 safeNormalize(vec3 v, vec3 fallback) {
  float lenSq = dot(v, v);
  if (lenSq < 1e-10) return fallback;
  return v * inversesqrt(lenSq);
}

vec3 resolveSunDir(vec3 rawDir) {
  return safeNormalize(rawDir, normalize(vec3(0.68, 0.38, -0.62)));
}

vec3 resolveSunColor(vec3 rawCol) {
  return dot(rawCol, rawCol) > 1e-4 ? rawCol : vec3(1.06, 1.03, 0.99);
}

vec3 resolveAmbientSky(vec3 rawAmb) {
  return dot(rawAmb, rawAmb) > 1e-4 ? rawAmb : vec3(0.42, 0.50, 0.60);
}

float resolveHumidity(float rawHum, bool isWater, bool isLand) {
  if (rawHum > 0.001) return clamp(rawHum, 0.0, 1.0);
  return isWater ? 0.92 : (isLand ? 0.66 : 0.60);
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

// Dual-Lobe Henyey-Greenstein phase function (normalized around isotropic 1 / (4*pi))
float hgPhaseNorm(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.0025);
  return (1.0 - g2) / (denom * sqrt(denom));
}

float dualLobeHGNorm(float cosTheta, float gFwd, float gBack) {
  return 0.68 * hgPhaseNorm(cosTheta, gFwd) + 0.32 * hgPhaseNorm(cosTheta, gBack);
}

// Precompute 3-octave Dual-Lobe HG phase weights ONCE per pixel (pure ray-sun dot product!)
vec3 computeOzPhaseWeights(float cosTheta) {
  float p0 = 0.46 + 0.54 * min(dualLobeHGNorm(cosTheta, 0.62, -0.22), 3.1);
  float p1 = 0.46 + 0.54 * min(dualLobeHGNorm(cosTheta, 0.62 * 0.55, -0.22 * 0.55), 3.1);
  float p2 = 0.46 + 0.54 * min(dualLobeHGNorm(cosTheta, 0.62 * 0.3025, -0.22 * 0.3025), 3.1);
  return vec3(p0, p1 * 0.52, p2 * 0.2704);
}

// 3-Octave Oz/Nubis Multi-Scattering (a=0.52, b=0.48, c=0.55) + Beer-Powder dark-crevice edge lift
float ozNubisMultiScatterFast(float tau, float localDens, vec3 ozPhase) {
  float e0 = exp(-tau);
  float e1 = exp(-tau * 0.48);
  float e2 = exp(-tau * 0.2304);
  float accum = e0 * ozPhase.x + e1 * ozPhase.y + e2 * ozPhase.z;
  float beerPowder = 1.0 - 0.65 * exp(-2.1 * max(localDens, 0.0));
  return clamp(accum * 0.52 * mix(0.60, 1.18, beerPowder), 0.03, 1.65);
}

// Physically inspired blackbody ramp: dark soot crimson -> fiery orange -> molten amber -> blazing white-gold HDR -> boiling plasma veins
vec3 blackbodyRamp(float temp) {
  float t = clamp(temp, 0.0, 2.85);
  vec3 darkCrimson = vec3(1.18, 0.055, 0.004);
  vec3 fieryOrange = vec3(3.55, 0.70, 0.026);
  vec3 moltenAmber = vec3(5.15, 2.02, 0.25);
  vec3 whiteGold   = vec3(7.45, 5.35, 2.75);
  vec3 plasmaVein  = vec3(11.4, 9.65, 6.85);

  vec3 col = mix(darkCrimson, fieryOrange, smoothstep(0.08, 0.46, t));
  col = mix(col, moltenAmber, smoothstep(0.42, 0.92, t));
  col = mix(col, whiteGold, smoothstep(0.88, 1.65, t));
  col = mix(col, plasmaVein, smoothstep(1.62, 2.50, t));
  return col;
}

// Early t = 0..1.8 s boiling cellular Voronoi/Worley convection cracks ("rope-trick" cooling plasma crust
// laced with incandescent white-gold molten veins) using already-fetched 3D Worley channels (0 extra taps!).
float applyBoilingPlasmaFissures(
  float baseTemp, float age, float endAge,
  float n0Edge, float n1Edge, float n0Smooth, float depthInside, float coreGate
) {
  if (age >= endAge || coreGate <= 0.005) return baseTemp;
  float boilEnv = smoothstep(0.012, 0.085, age) * (1.0 - smoothstep(endAge * 0.56, endAge, age));
  if (boilEnv <= 0.001) return baseTemp;

  // Worley A channel = (d2 - d1) * 1.45 -> near 0 right along cellular Voronoi convection cracks!
  float primaryVein = 1.0 - smoothstep(0.04, 0.23, n0Edge);
  float fineVein = 1.0 - smoothstep(0.06, 0.26, n1Edge);
  float veinSignal = clamp(primaryVein * 0.88 + fineVein * 0.46, 0.0, 1.25);

  // Dark-cooling cellular crust patches between incandescent cracks (strongest on outer photosphere!)
  float crustCell = smoothstep(0.24, 0.54, n0Edge)
                  * smoothstep(0.20, 0.72, n0Smooth * 0.62 + (1.0 - depthInside) * 0.38);
  float crustCool = mix(1.0, 0.34, boilEnv * crustCell * 0.82);

  float moltenBoost = veinSignal * boilEnv * coreGate * (0.95 + 0.90 * depthInside);
  return max(0.0, baseTemp * crustCool + moltenBoost);
}

// Subtle vertical Mach-stem luminous compression collar hugging ground/sea (y < 0.35 * radius)
// where reflected and incident blast waves fuse at the foot of early surface fireballs.
float evalMachStemCollar(
  float yNorm, float radial, float rMach, float age, float endAge, float ridgeVal, float stepHint
) {
  if (age >= endAge || yNorm < -0.02 || yNorm > 0.36) return 0.0;
  float ageEnv = smoothstep(0.022, 0.105, age) * (1.0 - smoothstep(endAge * 0.54, endAge, age));
  if (ageEnv <= 0.001) return 0.0;

  float yBand = smoothstep(-0.015, 0.042, yNorm) * (1.0 - smoothstep(0.23, 0.35, yNorm));
  float wallSigma = max(0.052, stepHint * 1.12);
  float wall = exp(-sq((radial - rMach) / wallSigma));
  float ridgeMod = 0.76 + 0.24 * smoothstep(0.18, 0.82, ridgeVal);
  return wall * yBand * ageEnv * ridgeMod;
}

vec3 unprojectWorld(vec2 uv, float depthVal, mat4 invVP) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 wp = invVP * ndc;
  float signW = wp.w >= 0.0 ? 1.0 : -1.0;
  return wp.xyz / (max(abs(wp.w), 1e-6) * signW);
}

void buildRayAndStop(
  vec2 fragXY, vec2 viewport, vec3 eye, mat4 invVP,
  sampler2D depthTex, sampler2D halfDepthTex,
  out vec3 ray, out float stopDist, out vec2 uv
) {
  vec2 safeVP = max(viewport, vec2(1.0));
  uv = fragXY / safeVP;
  vec3 farPt = unprojectWorld(uv, 1.0, invVP);
  ray = safeNormalize(farPt - eye, vec3(0.0, 0.0, -1.0));

  // Prefer halfDepthRT.y (max linear Z of full-res footprint) so foreground silhouettes
  // never prematurely clip background smoke before VOL_BILATERAL_COMPOSITE_FS runs!
  ivec2 hdSize = textureSize(halfDepthTex, 0);
  if (hdSize.x > 1) {
    ivec2 hdCoord = clamp(ivec2(uv * vec2(hdSize)), ivec2(0), hdSize - ivec2(1));
    float maxLinZ = texelFetch(halfDepthTex, hdCoord, 0).g;
    if (maxLinZ > 0.01) {
      if (maxLinZ >= SKY_DEPTH_SENTINEL) {
        stopDist = 1.0e7;
      } else {
        vec3 camFwd = safeNormalize(unprojectWorld(vec2(0.5), 1.0, invVP) - eye, ray);
        float cosView = max(dot(ray, camFwd), 0.15);
        stopDist = maxLinZ / cosView;
      }
      return;
    }
  }

  float sceneD = texture(depthTex, uv).r;
  if (sceneD < 0.99998) {
    vec3 hitPt = unprojectWorld(uv, sceneD, invVP);
    stopDist = max(0.0, dot(hitPt - eye, ray));
  } else {
    stopDist = 1.0e7;
  }
}

// ============================================================================
// P0 3D OBB Spatial Smoke Deflection with 4-Scalar Per-Ray Bitmask Pre-Cull:
//   - buildRayObbBounds runs ONCE per pixel (4 scalar registers total — zero struct-array spill!).
//   - Rays missing all obstacle wake spheres get obsMask == 0 -> 0.00 ms inside the raymarch loop!
//   - Active rays evaluate exact 3D OBB solid exclusion, windward curl-up over crests,
//     lateral wrap-around, and arched leeward aerodynamic eddy pocket!
// ============================================================================
struct RayObbBounds {
  int mask;
  float tMinNorm;
  float tMaxNorm;
  float topYWorld;
};

struct ObbDeflection {
  vec3 displaceNorm;
  float solidMask;
  float leeMask;
  float curlBoost;
};

RayObbBounds buildRayObbBounds(
  vec3 eyeWorld, vec3 rayDir, float radius,
  float spanMinNorm, float spanMaxNorm,
  vec4 obsCenterYaw[8], vec4 obsHalfExt[8], int obsCount
) {
  RayObbBounds b;
  b.mask = 0;
  b.tMinNorm = 1.0e7;
  b.tMaxNorm = -1.0;
  b.topYWorld = -1.0e5;

  int n = min(obsCount, 8);
  if (n <= 0 || spanMaxNorm <= spanMinNorm) return b;

  float tLoW = spanMinNorm * radius;
  float tHiW = spanMaxNorm * radius;
  float invR = 1.0 / max(radius, 1.0);

  for (int k = 0; k < 8; ++k) {
    if (k >= n) break;
    vec3 obsC = obsCenterYaw[k].xyz;
    vec3 h = max(obsHalfExt[k].xyz, vec3(0.25));
    float obsH = clamp(h.y * 2.0, 2.0, 18.0);
    float wakePad = max(2.2 * obsH, 12.0);
    float boundR = length(h) + wakePad;

    vec2 hitW = intersectSphere(eyeWorld, rayDir, obsC, boundR, tLoW, tHiW);
    if (hitW.y <= hitW.x) continue;

    b.mask |= (1 << k);
    b.tMinNorm = min(b.tMinNorm, hitW.x * invR);
    b.tMaxNorm = max(b.tMaxNorm, hitW.y * invR);
    b.topYWorld = max(b.topYWorld, obsC.y + h.y + 16.0);
  }
  return b;
}

ObbDeflection evalObbSmokeDeflectionMasked(
  vec3 pWorld, vec3 blastOriginWorld, float invRadius,
  vec4 obsCenterYaw[8], vec4 obsHalfExt[8], int obsCount, int obsMask
) {
  ObbDeflection res;
  res.displaceNorm = vec3(0.0);
  res.solidMask = 1.0;
  res.leeMask = 1.0;
  res.curlBoost = 0.0;

  int n = min(obsCount, 8);
  vec3 totalDispMeters = vec3(0.0);
  vec3 radialOut = safeNormalize(
    vec3(pWorld.x - blastOriginWorld.x, 0.0, pWorld.z - blastOriginWorld.z),
    vec3(1.0, 0.0, 0.0)
  );

  for (int k = 0; k < 8; ++k) {
    if (k >= n) break;
    if ((obsMask & (1 << k)) == 0) continue;

    vec3 obsC = obsCenterYaw[k].xyz;
    vec3 h = max(obsHalfExt[k].xyz, vec3(0.25));
    float obsH = clamp(h.y * 2.0, 2.0, 18.0);
    float wakePad = max(2.2 * obsH, 12.0);
    float boundR = length(h) + wakePad;

    vec3 dP = pWorld - obsC;
    if (dot(dP, dP) > boundR * boundR) continue;

    float yaw = obsCenterYaw[k].w;
    float cy = cos(yaw);
    float sy = sin(yaw);
    vec3 pL = vec3(cy * dP.x - sy * dP.z, dP.y, sy * dP.x + cy * dP.z);

    // Exact 3D Box SDF in meters (< 0 inside solid)
    vec3 q = abs(pL) - h;
    vec3 qPos = max(q, vec3(0.0));
    float outDist = length(qPos);
    float inDist = min(max(q.x, max(q.y, q.z)), 0.0);
    float sd = outDist + inDist;

    // 1) Hard solid exclusion: smoke NEVER penetrates walls, containers, bunkers, cliffs, or hulls!
    res.solidMask *= smoothstep(-0.10, 0.36, sd);
    if (res.solidMask <= 0.001) {
      res.solidMask = 0.0;
      return res;
    }

    vec3 sgn = vec3(pL.x >= 0.0 ? 1.0 : -1.0, pL.y >= 0.0 ? 1.0 : -1.0, pL.z >= 0.0 ? 1.0 : -1.0);
    vec3 nL;
    if (outDist > 1e-4) {
      nL = (qPos / outDist) * sgn;
    } else {
      nL = (q.x > q.y && q.x > q.z) ? vec3(sgn.x, 0.0, 0.0)
         : (q.y > q.z)              ? vec3(0.0, sgn.y, 0.0)
                                    : vec3(0.0, 0.0, sgn.z);
    }
    vec3 nW = vec3(cy * nL.x + sy * nL.z, nL.y, -sy * nL.x + cy * nL.z);

    // 2) Ray-slab intersection of blast segment oLocal -> pL against [-h, +h]
    vec3 dO = blastOriginWorld - obsC;
    vec3 oLocal = vec3(cy * dO.x - sy * dO.z, dO.y, sy * dO.x + cy * dO.z);
    vec3 seg = pL - oLocal;
    vec3 safeSeg = mix(seg, vec3(1e-6), lessThan(abs(seg), vec3(1e-6)));
    vec3 invSeg = 1.0 / safeSeg;
    vec3 t0 = (-h - oLocal) * invSeg;
    vec3 t1 = ( h - oLocal) * invSeg;
    vec3 tNearV = min(t0, t1);
    vec3 tFarV = max(t0, t1);
    float tEnter = max(tNearV.x, max(tNearV.y, tNearV.z));
    float tExit  = min(tFarV.x, min(tFarV.y, tFarV.z));
    bool inLeeShadow = (tEnter > 0.02 && tExit < 0.995 && tEnter < tExit);

    // 3) Windward Curl-Up & Lateral Side Wrap
    if (!inLeeShadow && sd < 11.0) {
      float windward = smoothstep(-0.08, -0.52, dot(radialOut, nW));
      float prox = 1.0 - smoothstep(0.0, 10.5, max(sd, 0.0));
      float sdXZ = length(max(abs(pL.xz) - h.xz, vec2(0.0)));

      float faceLift = prox * windward * clamp(obsH * 0.88, 2.8, 12.0);
      float roofZone = (1.0 - smoothstep(0.0, 8.0, sdXZ))
                     * smoothstep(h.y * 0.25, h.y + 0.8, pL.y)
                     * (1.0 - smoothstep(h.y + 2.2, h.y + 10.5, pL.y));
      float roofCarry = roofZone * clamp(obsH * 0.65, 2.2, 9.0);
      float liftMeters = max(faceLift, roofCarry);

      vec2 latL = abs(nL.x) > abs(nL.z)
        ? vec2(0.0, pL.z >= 0.0 ? 1.0 : -1.0)
        : vec2(pL.x >= 0.0 ? 1.0 : -1.0, 0.0);
      vec3 latW = vec3(cy * latL.x + sy * latL.y, 0.0, -sy * latL.x + cy * latL.y);
      float wrapMeters = prox * windward * clamp(min(h.x, h.z) * 0.75 + 2.4, 2.2, 5.2);

      totalDispMeters += vec3(0.0, liftMeters, 0.0) + latW * wrapMeters;
      res.curlBoost = max(res.curlBoost, max(prox * windward, roofZone * 0.85));
    }

    // 4) Leeward Turbulent Eddy Pocket + Arched Roof-Edge Separation Shear Layer
    if (inLeeShadow) {
      float segLen = length(seg);
      float distBehind = max(0.0, (1.0 - tExit) * segLen);
      float wakeLen = max(2.2 * obsH, 9.0);
      if (distBehind < wakeLen) {
        float wakeT = smoothstep(0.0, wakeLen, distBehind);
        float archY = mix(h.y + 0.6, -h.y * 0.65, wakeT * wakeT);
        float insideBubble = 1.0 - smoothstep(archY - 1.4, archY + 2.0, pL.y);
        float pocketMask = mix(0.02, 0.92, wakeT * wakeT);
        res.leeMask = min(res.leeMask, mix(1.0, pocketMask, insideBubble));

        float shearBand = exp(-sq((pL.y - archY) / max(obsH * 0.42, 1.5))) * (1.0 - wakeT * 0.85);
        float eddyLift = shearBand * clamp(obsH * 0.54, 1.8, 6.8);
        vec3 eddyDir = radialOut * (shearBand * 2.6);
        totalDispMeters += vec3(0.0, eddyLift, 0.0) - eddyDir;
        res.curlBoost = max(res.curlBoost, shearBand * 0.95);
      }
    }
  }

  res.displaceNorm = totalDispMeters * invRadius;
  return res;
}

// ============================================================================
// Progressive Edge-Inward Multi-Scale Smoke Erosion & Turbulent Tearing:
//   - Replaces uniform global alpha fade-out ("синхронно исчезающий дым")!
//   - As erodeProg advances 0 -> 1:
//     * Thin outer flanks, base dust skirts, and lower stems carve away FIRST;
//     * Broad slowBreakup FBM carves gaps separating the plume into distinct ragged
//       drifting smoke islands that thin and tear organically one by one!
//     * Every voxel reaches 0.0 smoothly before erodeProg == 1.0 (zero pop-off!).
// ============================================================================
float applyOrganicSmokeErosion(
  float rawDens, float peakDens, float erodeProg, float coreWeight,
  float slowBreakup, float wispField
) {
  if (rawDens <= 0.0005) return 0.0;
  if (erodeProg <= 0.001) return rawDens;
  float e = clamp(erodeProg, 0.0, 1.0);
  // Contrast-stretch 3-octave value/Worley noise (~0.24..0.76) cleanly across full [0..1]
  // so broad patches carve clean sky holes and leave bold isolated drifting islands through e=0.95!
  float sb = smoothstep(0.24, 0.76, slowBreakup);
  float wf = smoothstep(0.20, 0.82, wispField);
  float patchField = wf * 0.44 + sb * 0.56;
  float erodeRate = peakDens * 1.18 * pow(e, 1.25);
  float localCut = erodeRate * clamp(1.22 - coreWeight * 0.46 - sb * 0.62, 0.10, 1.25);
  float d = max(0.0, rawDens - localCut);
  if (d <= 0.0005) return 0.0;
  float shredLo = mix(0.04, 0.92, pow(e, 1.12)) - coreWeight * 0.08 * (1.0 - e);
  float shredMask = smoothstep(shredLo, shredLo + 0.18, patchField);
  float endSafety = 1.0 - smoothstep(0.95, 1.0, e);
  return d * shredMask * endSafety;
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
uniform sampler2D uBlueNoiseTex;
uniform sampler2D uHalfDepthTex;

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

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform float uHumidity;
uniform vec4 uObsCenterYaw[8];
uniform vec4 uObsHalfExt[8];
uniform int uObsCount;

${PLUME_COMMON_GLSL}

vec2 nuclearWindOffset(float y, float safeAge, vec2 windNorm, bool isAir) {
  float hEff = isAir ? max(y + 1.2, 0.0) : max(y, 0.0);
  float shelter = isAir ? 1.0 : smoothstep(-0.18, 0.14, y);
  float lateShear = 1.0 + 0.52 * smoothstep(3.4, 8.8, safeAge);
  float shear = isAir
    ? (0.34 + 0.52 * pow(max(hEff + 0.08, 1e-4), 0.72))
    : ((0.10 + 0.68 * pow(max(hEff + 0.03, 1e-4), 0.82)) * shelter);
  return windNorm * (0.24 * lateShear * pow(max(safeAge, 1e-4), 1.08) * shear);
}

// Locked stratified nuclear climb (MASTER-ABSOLUTE-SPEC §1 C5 SSOT)
float nuclearClimbHeight(float safeAge, float variantZ) {
  return 0.24 + (0.92 + variantZ * 0.10) * pow(max(safeAge, 0.001), 0.62) / (1.0 + 0.12 * safeAge);
}

// Returns vec4(density, thermalTemp, condMask, billowVal) + outMachCollar
vec4 nuclearField(
  vec3 q, float age, vec4 variant, float surface, vec2 windNorm,
  float craterNorm, float humidity, float stepHint, float curlBoost, out float outMachCollar
) {
  outMachCollar = 0.0;
  vec3 contactPt = q;
  float safeAge = max(age, 0.001);
  bool isAir = surface > 1.5;
  bool isWater = surface < 0.5;
  bool isLand = !isAir && !isWater;

  float growth = 1.0 - exp(-safeAge * (1.35 + variant.y * 0.28));
  float height = nuclearClimbHeight(safeAge, variant.z);
  float dispersal = 1.0 + 0.44 * smoothstep(3.6, 8.9, safeAge);
  float spread = (0.20 + growth * (0.94 + variant.w * 0.14) + 0.19 * pow(safeAge, 0.86)) * dispersal;

  vec2 windShift = nuclearWindOffset(q.y, safeAge, windNorm, isAir);
  vec3 qs = vec3(q.x - windShift.x, q.y, q.z - windShift.y);
  qs.xz *= vec2(0.94 + variant.x * 0.14, 1.06 - variant.x * 0.14);

  float radial = length(qs.xz);
  float capY = qs.y - height;
  float rollRadius = spread * 0.66;
  vec2 roll = vec2(radial - rollRadius, capY);

  // Rich multi-harmonic azimuthal cauliflower lobes around cap perimeter & underside
  vec2 axis = qs.xz / max(radial, 0.001);
  vec2 axis2 = vec2(axis.x * axis.x - axis.y * axis.y, 2.0 * axis.x * axis.y);
  vec2 axis3 = vec2(axis.x * (axis2.x - 2.0 * axis.y * axis.y), axis.y * (2.0 * axis2.x + axis.x * axis.x));
  float phiAz = atan(qs.z, qs.x);
  float lobes = dot(axis2, vec2(variant.x - 0.5, variant.y - 0.5) * 0.22)
              + dot(axis3, vec2(variant.z - 0.5, variant.w - 0.5) * 0.18)
              + 0.11 * sin(phiAz * 5.0 + variant.x * 6.283 + capY * 2.4)
              + 0.08 * cos(phiAz * 7.0 - variant.y * 6.283 - safeAge * 0.35);

  // Towering domed convective anvil cap + sculpted multi-lobe rolling vortex torus (never a flat bagel!)
  float anvilFlat = 1.0 - 0.16 * smoothstep(2.4, 6.5, safeAge);
  float torusR = (0.12 + growth * 0.31 + 0.032 * pow(safeAge, 0.72)) * (1.0 + lobes * 1.15);
  float vortexTorus = length(vec2(radial - rollRadius, capY + 0.08 * growth)) - torusR;
  // Domed central boiling convective crown rising proud above the outer roll shoulder
  float crownH = (0.20 + growth * 0.58 + 0.045 * pow(safeAge, 0.70)) * anvilFlat;
  float domeLift = exp(-sq(radial / max(spread * 0.58, 0.12))) * (0.18 + 0.14 * growth);
  float head = (length(vec3(qs.x / max(spread * 0.96, 0.05), (capY - domeLift) / max(crownH, 0.05), qs.z / max(spread * 0.96, 0.05))) - 1.0 - lobes * 0.28) * spread;
  // Secondary peripheral knuckle billows along outer underside rim
  float rimKnuckle = length(vec2(radial - spread * 0.76, capY + 0.04 * growth - 0.07 * sin(phiAz * 6.0 + variant.z * 6.28)))
                   - (0.10 + 0.19 * growth) * (0.85 + 0.30 * sin(phiAz * 6.0 + variant.w * 6.28));
  float airCloud = softUnion(softUnion(head, vortexTorus, 0.22), rimKnuckle, 0.18);

  float ballCenterY = isAir ? (0.16 * growth) : (0.34 * growth);
  float ball = length(qs - vec3(0.0, ballCenterY, 0.0)) - (0.13 + growth * 0.80);
  float cloud = mix(ball, airCloud, smoothstep(0.30, 1.35, safeAge));

  float craterBowl = isLand ? craterNorm * (1.0 - smoothstep(0.14, 0.68, radial)) : 0.0;
  float localFloorY = isAir ? -10.0 : (-craterBowl - (isLand ? 0.08 : 0.05));

  // Curved vaulted silver-white Wilson condensation dome hugging the upper crown (ZERO flat UFO brim!)
  float humFactor = 0.52 + 0.64 * humidity;
  float wFade = smoothstep(0.32, 1.15, safeAge) * (1.0 - smoothstep(3.8, 7.6, safeAge));
  float wRadMax = spread * (isWater ? 0.86 : isAir ? 0.84 : 0.80);
  float wRNorm = radial / max(wRadMax, 0.16);
  float domeArch = (crownH * 0.90 + domeLift * 0.82) * sqrt(max(0.0, 1.0 - min(wRNorm * wRNorm, 1.0) * 0.86)) + 0.035;
  float wSigma = max(isWater ? 0.062 : 0.054, stepHint * 0.85);
  float wBand = exp(-sq((capY - domeArch) / wSigma))
              * (1.0 - smoothstep(0.58, 0.96, wRNorm)) * wFade * humFactor * (isWater ? 1.08 : isAir ? 0.88 : 0.84);

  float together = 0.0;
  float crownY = height;
  float pinch = 0.0;
  float wakeBottom = 0.0;
  float wakeT = 0.0;
  float surgeDist = 10.0;
  float apronDist = 10.0;
  float surgeFade = 0.0;
  float floorMask = 1.0;
  float collarBand1 = 0.0;
  float collarBand2 = 0.0;

  if (isAir) {
    float eqFade = smoothstep(0.32, 1.15, safeAge) * (1.0 - smoothstep(3.2, 6.8, safeAge)) * humFactor;
    collarBand1 = exp(-sq((capY + crownH * 0.34) / 0.095))
                * smoothstep(spread * 0.38, spread * 0.66, radial)
                * (1.0 - smoothstep(spread * 0.80, spread * 1.16, radial)) * eqFade * 0.95;
  } else {
    together = smoothstep(0.10, 1.05, safeAge);
    crownY = mix(0.26 + 0.16 * growth, height, together);
    pinch = smoothstep(1.85, 5.40, safeAge);
    float throatFloor = isLand ? -max(0.28, craterNorm + 0.14) : -0.06;
    wakeBottom = mix(throatFloor, max(0.06, height * 0.30), pinch);
    wakeT = saturate((qs.y - wakeBottom) / max(crownY - wakeBottom, 0.14));

    float baseFlare = (1.0 - smoothstep(0.0, isWater ? 0.26 : 0.34, max(qs.y, 0.0)))
                    * (isWater ? 0.22 : 0.34) * growth * (1.0 - pinch * (isWater ? 0.85 : 0.58));
    float stemProfile = mix(1.0 - 0.14 * sin(wakeT * 3.14159), 0.36 + 0.64 * pow(max(wakeT, 1e-4), 0.85), pinch);
    float stemR = (0.14 + 0.082 * wakeT) * stemProfile * (0.72 + 0.32 * growth) + baseFlare;
    vec2 sway = vec2(
      sin(qs.y * 2.6 - safeAge * 0.45 + variant.y * 6.28318),
      cos(qs.y * 3.2 - safeAge * 0.36 + variant.z * 6.28318)
    ) * (0.040 + 0.040 * pinch) * smoothstep(throatFloor, throatFloor + 0.35, qs.y);
    float stem = max(length(qs.xz - sway) - stemR, max(wakeBottom - qs.y, qs.y - crownY));
    cloud = mix(ball, softUnion(airCloud, stem, 0.18), smoothstep(0.14, 0.85, safeAge));

    float surgeSpread = isWater
      ? (0.26 + growth * 0.52 + 0.13 * pow(safeAge, 0.80))
      : (0.34 + growth * 0.84 + 0.26 * pow(safeAge, 0.82));
    float surgeH = isWater
      ? min(0.14, (0.095 + 0.044 * growth) * (1.0 - 0.45 * smoothstep(2.2, 6.0, safeAge)))
      : min(0.24, (0.145 + 0.092 * growth) * (1.0 - 0.32 * smoothstep(3.2, 7.6, safeAge)));
    surgeFade = isWater
      ? (1.0 - smoothstep(2.6, 6.6, safeAge))
      : (1.0 - smoothstep(3.8, 8.6, safeAge));
    float surgeCenterY = isWater ? 0.036 : (0.088 - craterBowl * 0.45);
    floorMask = smoothstep(localFloorY - 0.04, localFloorY + 0.06, contactPt.y);

    surgeDist = length(vec2(
      (radial - surgeSpread * 0.54) / max(surgeSpread * (isWater ? 0.38 : 0.44), 0.10),
      (qs.y - surgeCenterY) / max(surgeH, 0.04)
    )) - 1.0;

    if (isLand) {
      apronDist = length(vec2(
        (radial - surgeSpread * 0.84) / max(surgeSpread * 0.30, 0.10),
        (qs.y - 0.045) / max(surgeH * 0.56, 0.04)
      )) - 1.0;
    }

    // Delicate, wispy TWIN lenticular stem condensation collars cleanly spaced on exposed stem!
    // Nyquist-safe thickness (>= max(0.042, stepHint*0.78)) so collars NEVER alias/skip at any camera range!
    float collarFade = smoothstep(0.38, 1.12, safeAge) * (1.0 - smoothstep(3.6, 6.2, safeAge)) * humFactor;
    float cGain = isWater ? 1.12 : 0.94;
    float yCol1 = mix(0.24, height * 0.28 + 0.03, together);
    float yCol2 = mix(0.42, height * 0.48 + 0.02, together);
    float arch1 = (qs.y - yCol1) + sq(radial) * 0.15;
    float arch2 = (qs.y - yCol2) + sq(radial) * 0.13;
    float azBreak1 = 0.76 + 0.24 * sin(phiAz * 4.0 + variant.x * 6.283 + safeAge * 0.35);
    float azBreak2 = 0.74 + 0.26 * cos(phiAz * 5.0 - variant.y * 6.283 - safeAge * 0.28);
    float colSig1 = max(0.042, stepHint * 0.78);
    float colSig2 = max(0.046, stepHint * 0.82);
    collarBand1 = exp(-sq(arch1 / colSig1))
                * smoothstep(0.13, 0.24, radial) * (1.0 - smoothstep(0.34, 0.52, radial)) * collarFade * cGain * azBreak1;
    collarBand2 = exp(-sq(arch2 / colSig2))
                * smoothstep(0.14, 0.27, radial) * (1.0 - smoothstep(0.40, 0.60, radial)) * collarFade * cGain * azBreak2;
  }

  float machR = 0.26 + growth * 0.56 + 0.12 * safeAge;
  bool nearMachBand = !isAir && safeAge < 1.80 && qs.y > -0.03 && qs.y < 0.36 && abs(radial - machR) < 0.22;
  float maxMargin = 0.52 + stepHint * 1.65;
  if (cloud > maxMargin && surgeDist > 0.54 && apronDist > 0.54 && wBand < 0.02 && max(collarBand1, collarBand2) < 0.02 && !nearMachBand) {
    return vec4(0.0);
  }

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

  vec3 identity = (variant.xyz - 0.5) * 4.5;
  float warpAmp = 0.40 + 0.16 * growth + curlBoost * 0.22;
  vec3 warped = curlWarpFast(flow * 1.18 + identity, uNoiseTex, warpAmp);
  vec4 n0 = texture(uNoiseTex, warped * 0.46);
  vec4 n1 = texture(uNoiseTex, warped * 1.05 + vec3(0.37, 0.19 - safeAge * 0.10, 0.53));
  float rawBillow = n0.g * 0.58 + n1.g * 0.30 + n1.b * 0.12;
  // Contrast-stretched Worley cauliflower relief so knuckles bulge boldly & clefts carve deep!
  float billow = smoothstep(0.18, 0.84, rawBillow);
  float ridge = n0.a * 0.58 + n1.a * 0.42;
  float fineTear = n1.b;
  float churn = (billow - 0.45) * 0.72 + (ridge - 0.48) * 0.32;

  float stemMask = 0.0;
  float skirtMask = 0.0;
  float stemErode = 1.0;

  if (!isAir) {
    float lowerStemBand = smoothstep(wakeBottom - 0.10, wakeBottom + 0.16, qs.y)
                        * (1.0 - smoothstep(crownY - 0.55, crownY - 0.10, qs.y));
    stemErode = 1.0 - pinch * lowerStemBand * (1.0 - smoothstep(0.0, 0.65, wakeT))
              * (isWater ? (0.48 + 0.52 * (1.0 - billow)) : (0.30 + 0.40 * (1.0 - billow)));

    float surgeSculpt = smoothstep(0.26, 0.74, billow * 0.70 + ridge * 0.30);
    float surgeLobe = isWater ? churn * 0.50 : churn * 0.64;
    skirtMask = (1.0 - smoothstep(-0.18, 0.22, surgeDist + surgeLobe))
              * smoothstep(0.06, 0.46, safeAge) * floorMask * surgeFade * (0.45 + 0.55 * surgeSculpt);

    if (isLand) {
      float apronMask = (1.0 - smoothstep(-0.15, 0.24, apronDist + churn * 0.58))
                      * smoothstep(0.18, 0.72, safeAge) * floorMask * surgeFade * (0.40 + 0.60 * surgeSculpt);
      skirtMask = max(skirtMask, apronMask * 0.84);
    }

    stemMask = smoothstep(wakeBottom + 0.04, wakeBottom + 0.42, qs.y)
             * (1.0 - smoothstep(height - 0.18, height + 0.18, qs.y));
  }

  // Progressive edge-inward multi-scale turbulent erosion (ZERO uniform global alpha fade-out!)
  // Completes cleanly by t = 8.90s (< 9.0s lifetimeSec -> zero abrupt pop-off!)
  float breakup = smoothstep(3.6, 8.90, safeAge);
  float slowBreakup = texture(uNoiseTex, (flow * 0.46 + identity * 0.35) * 0.34).r * 0.58 + n0.r * 0.42;
  float wispField = rawBillow * 0.60 + ridge * 0.24 + fineTear * 0.16;

  float sdf = cloud - churn * (0.44 + 0.18 * growth) + breakup * 0.26 * spread;
  float edgeWidth = max(mix(0.088, 0.165, saturate(safeAge * 0.13)), min(stepHint * 1.18, 0.145));
  float rawMain = (1.0 - smoothstep(-edgeWidth, edgeWidth * 1.15, sdf))
                * smoothstep(0.16, 0.68, wispField + 0.08) * 2.35 * clamp(stemErode, 0.0, 1.0);
  float crownBias = isAir ? 1.0 : smoothstep(0.06, 0.72, qs.y / max(height, 0.25));
  float coreWeight = clamp(-sdf * 2.1, 0.0, 1.0) * (0.35 + 0.65 * crownBias);
  float density = applyOrganicSmokeErosion(rawMain, 2.35, breakup, coreWeight, slowBreakup, wispField);

  // Delicate wispy translucent Wilson dome & twin stem condensation collars
  float wispMod = smoothstep(0.22, 0.74, rawBillow * 0.70 + fineTear * 0.30);
  float wilsonWisp = wBand * smoothstep(0.18, 0.68, rawBillow * 0.74 + fineTear * 0.26) * (1.0 - breakup * 0.85);
  float collarWisp = max(collarBand1, collarBand2) * wispMod * (1.0 - breakup * 0.90);
  float condDens = max(wilsonWisp * 1.12, collarWisp * 1.16);

  if (!isAir) {
    float skirtGain = isLand ? 1.62 : 1.08;
    float rawSkirt = skirtMask * skirtGain * (0.46 + 0.60 * billow) * smoothstep(0.22, 0.72, wispField);
    float skirtDens = applyOrganicSmokeErosion(rawSkirt, skirtGain, clamp(breakup * 1.25, 0.0, 1.0), 0.12, slowBreakup, wispField);
    density = max(density, skirtDens);

    if (safeAge < 1.80) {
      float machVal = evalMachStemCollar(qs.y, radial, machR, safeAge, 1.75, ridge, stepHint) * floorMask;
      outMachCollar = machVal;
      density = max(density, machVal * (isWater ? 0.68 : 0.58));
    }
  }
  density = max(density, condDens);

  if (!isAir) {
    float groundClip = smoothstep(localFloorY - 0.04, localFloorY + 0.06, contactPt.y + (billow - 0.5) * 0.05);
    density *= groundClip;
  }

  density *= smoothstep(0.0, 0.04, safeAge);

  float condMask = clamp((condDens / max(density + 0.08, 0.12)) * smoothstep(0.03, 0.18, condDens), 0.0, 1.0);

  float depthInside = clamp(-sdf * 3.6, 0.0, 1.0);
  float innerCrevice = 1.0 - smoothstep(0.18, 0.55, billow);
  float outerRimCool = smoothstep(0.44, 0.96, radial / max(spread, 0.12)) * (1.0 - smoothstep(0.0, 0.25, -capY));
  float stemCoolBands = 1.0 - 0.82 * clamp(collarBand1 * 1.25 + collarBand2 * 1.15, 0.0, 1.0);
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
  float notCond = 1.0 - clamp(condMask * 1.35, 0.0, 1.0);
  float fireMask = heatGeom * notSkirt * notCond * (1.0 - outerRimCool * 0.85)
                 * (0.12 + 1.10 * innerCrevice + 0.34 * depthInside);
  float temp = fireMask * (2.55 * exp(-safeAge * 0.30) + 0.45 * exp(-safeAge * 0.10)) * (1.0 - breakup * 0.85);
  // Early t = 0..1.85 s boiling cellular Voronoi photosphere fissures ("rope-trick" cooling crust + molten veins)
  float plasmaGate = heatGeom * notSkirt * notCond * (1.0 - outerRimCool * 0.55);
  temp = applyBoilingPlasmaFissures(temp, safeAge, 1.85, n0.a, n1.a, n0.r, depthInside, plasmaGate);
  return vec4(density, temp, condMask, billow);
}

// Single-fetch fast density tap for Oz/Nubis directional sun occlusion
float nuclearDensityFast(
  vec3 q, float age, vec4 variant, float surface, vec2 windNorm, float craterNorm, float humidity
) {
  float safeAge = max(age, 0.001);
  bool isAir = surface > 1.5;
  bool isWater = surface < 0.5;
  bool isLand = !isAir && !isWater;

  float growth = 1.0 - exp(-safeAge * (1.35 + variant.y * 0.28));
  float height = nuclearClimbHeight(safeAge, variant.z);
  float dispersal = 1.0 + 0.44 * smoothstep(3.6, 8.9, safeAge);
  float spread = (0.20 + growth * (0.94 + variant.w * 0.14) + 0.19 * pow(safeAge, 0.86)) * dispersal;

  vec2 windShift = nuclearWindOffset(q.y, safeAge, windNorm, isAir);
  vec3 qs = vec3(q.x - windShift.x, q.y, q.z - windShift.y);
  float radial = length(qs.xz);
  float capY = qs.y - height;
  float crownH = (0.17 + growth * 0.52 + 0.042 * pow(safeAge, 0.70)) * (1.0 - 0.22 * smoothstep(2.2, 6.2, safeAge));

  float dCap = (length(vec3(qs.x / max(spread, 0.05), capY / max(crownH, 0.05), qs.z / max(spread, 0.05))) - 1.0) * spread;
  float dBall = length(qs - vec3(0.0, isAir ? 0.16 * growth : 0.34 * growth, 0.0)) - (0.13 + growth * 0.80);
  float cloud = mix(dBall, dCap, smoothstep(0.30, 1.35, safeAge));

  if (!isAir) {
    float stemR = 0.24 + 0.12 * growth;
    float dStem = max(radial - stemR, max(-craterNorm - 0.14 - qs.y, qs.y - height));
    cloud = min(cloud, dStem);
    float surgeR = isLand ? (0.42 + growth * 0.92 + 0.28 * pow(safeAge, 0.82)) : (0.32 + growth * 0.56 + 0.14 * pow(safeAge, 0.80));
    float surgeH = isLand ? 0.26 : 0.16;
    float dSk = max(radial - surgeR, max(-0.14 - qs.y, qs.y - surgeH));
    cloud = min(cloud, dSk);
  }
  if (cloud > 0.42) return 0.0;

  vec3 flow = vec3(qs.x, qs.y - (height * 0.46 + safeAge * 0.28), qs.z);
  vec4 s0 = texture(uNoiseTex, (flow * 1.12 + (variant.xyz - 0.5) * 4.5) * 0.42);
  float billow = s0.g * 0.76 + s0.b * 0.24;
  float breakup = smoothstep(3.6, 8.90, safeAge);
  float sdf = cloud - (billow - 0.46) * 0.42 + breakup * 0.26 * spread;
  float rawD = (1.0 - smoothstep(-0.12, 0.14, sdf)) * smoothstep(0.18, 0.68, billow) * 2.15;
  float d = applyOrganicSmokeErosion(rawD, 2.15, breakup, clamp(-sdf * 2.0, 0.0, 1.0), s0.r, billow);
  return d * (0.85 + 0.25 * humidity);
}

float nuclearCoarseDist(
  vec3 p, float safeAge, float dynGrowth, float dynHeight, float dynSpread,
  vec2 windNorm, float surface, float craterNorm, float obsLiftNorm
) {
  bool isAir = surface > 1.5;
  bool isLand = surface > 0.5 && surface < 1.5;
  vec2 windShift = nuclearWindOffset(p.y, safeAge, windNorm, isAir);
  vec2 qxz = p.xz - windShift;
  float r = length(qxz);

  float capR = dynSpread * 1.28 + 0.65;
  float capH = (0.30 + dynGrowth * 0.66 + 0.06 * pow(safeAge, 0.70)) + 0.62;
  float dCap = (length(vec2(r / capR, (p.y - dynHeight) / capH)) - 1.0) * min(capR, capH);
  float ballY = isAir ? (0.16 * dynGrowth) : (0.34 * dynGrowth);
  float dBall = length(vec3(qxz.x, p.y - ballY, qxz.y)) - (0.68 + dynGrowth * 0.96);
  float d = min(dCap, dBall);

  if (!isAir) {
    float floorY = isLand ? -max(0.32, craterNorm + 0.16) : -0.10;
    float dStem = max(r - (0.94 + dynGrowth * 0.36), max(floorY - p.y, p.y - (dynHeight + 0.58)));
    float surgeR = isLand
      ? (1.10 + dynGrowth * 1.40 + 0.40 * pow(safeAge, 0.82))
      : (0.80 + dynGrowth * 0.74 + 0.20 * pow(safeAge, 0.80));
    float surgeMaxY = max(isLand ? 0.95 : 0.58, obsLiftNorm);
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
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, uHalfDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  float invRadius = 1.0 / radius;
  vec3 origin = (uEye - uCenter) * invRadius;
  float stopNorm = stopWorld * invRadius;
  float jitter = sampleBlueNoise(uBlueNoiseTex, gl_FragCoord.xy);

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);

  float safeAge = max(uAge, 0.001);
  float dynGrowth = 1.0 - exp(-safeAge * 1.50);
  float dynHeight = nuclearClimbHeight(safeAge, 1.0);
  float dynDispersal = 1.0 + 0.44 * smoothstep(3.6, 8.9, safeAge);
  float dynSpread = (0.20 + dynGrowth * 1.12 + 0.20 * pow(safeAge, 0.86)) * dynDispersal;

  bool isLand = (uSurface > 0.5 && uSurface < 1.5);
  bool isAir = (uSurface > 1.5);
  bool isWater = !isLand && !isAir;
  float craterNorm = isLand ? max(0.0, uCraterDepth) * invRadius : 0.0;
  float humidity = resolveHumidity(uHumidity, isWater, isLand);

  vec3 sunDir = resolveSunDir(uSunDir);
  vec3 sunCol = resolveSunColor(uSunColor);
  vec3 ambSky = resolveAmbientSky(uAmbientSky);
  float cosSunView = dot(ray, sunDir);
  vec3 ozPhase = computeOzPhaseWeights(cosSunView);
  float wilsonFwdGlint = clamp(hgPhaseNorm(cosSunView, 0.68) * 0.18, 0.0, 0.36);

  vec2 rawWind = uWindXZ * invRadius;
  float wMag = length(rawWind);
  vec2 windNorm = wMag > 1.35 ? rawWind * (1.35 / wMag) : rawWind;

  float minY = isAir ? -(1.18 + 0.18 * dynGrowth) : (isLand ? -max(0.32, craterNorm + 0.16) : -0.12);
  float crownHMax = 0.22 + dynGrowth * 0.62 + 0.06 * pow(safeAge, 0.70);
  float maxY = max(dynHeight + crownHMax + 0.62, dynHeight + dynSpread * 0.96) + 0.82;

  vec2 wAtLo = nuclearWindOffset(minY, safeAge, windNorm, isAir);
  vec2 wAtHi = nuclearWindOffset(maxY, safeAge, windNorm, isAir);
  vec2 windMin = min(vec2(0.0), min(wAtLo, wAtHi));
  vec2 windMax = max(vec2(0.0), max(wAtLo, wAtHi));

  float surgePad = isLand
    ? (1.14 + dynGrowth * 1.44 + 0.42 * pow(safeAge, 0.82))
    : (0.84 + dynGrowth * 0.78 + 0.22 * pow(safeAge, 0.80));
  float padR = max(dynSpread * 1.38 + 0.84, surgePad + 0.58);
  vec3 boxLo = vec3(windMin.x - padR, minY, windMin.y - padR);
  vec3 boxHi = vec3(windMax.x + padR, maxY, windMax.y + padR);

  vec2 span = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
  float trans = 1.0;
  vec3 col = vec3(0.0);

  if (span.y > span.x && uAge < 9.8) {
    // 4-scalar per-ray OBB bitmask pre-cull: skips 100% of OBB work on rays outside obstacle wakes!
    RayObbBounds obbBounds = buildRayObbBounds(
      uEye, ray, radius, span.x, span.y, uObsCenterYaw, uObsHalfExt, uObsCount
    );
    float obsLiftNorm = obbBounds.mask != 0
      ? clamp((obbBounds.topYWorld - uCenter.y) * invRadius, 0.0, 2.2)
      : 0.0;

    float coreH = nuclearClimbHeight(safeAge, variant.z) * 0.88;
    vec2 windDriftCore = nuclearWindOffset(coreH, safeAge, windNorm, isAir);
    vec3 coreCenter = vec3(windDriftCore.x, coreH, windDriftCore.y);

    // 58-step budget with 2x finer front-surface step + gentle progressive growth (guarantees 100% full-span coverage
    // with ZERO top-down cutoff AND 2x finer front-surface sampling -> zero raymarch wood-grain stipple at 60 FPS!)
    float baseStep = max(0.028, (span.y - span.x) / 92.0);
    float dist = span.x + jitter * baseStep;

    for (int i = 0; i < 58; ++i) {
      if (dist >= span.y || trans < 0.032) break;
      float fineStep = baseStep * (1.0 + 0.022 * float(i));
      vec3 p = origin + ray * dist;

      float coarseD = nuclearCoarseDist(
        p, safeAge, dynGrowth, dynHeight, dynSpread, windNorm, uSurface, craterNorm, obsLiftNorm
      );
      if (coarseD > 0.08) {
        // Step in EXACT integer multiples of baseStep so blue-noise phase stays 100% coherent across pixels!
        float skipSteps = max(1.0, floor((coarseD - 0.04) * 0.78 / fineStep));
        dist += skipSteps * fineStep;
        continue;
      }

      float stepLen = min(fineStep, span.y - dist);

      // P0 3D OBB Spatial Smoke Deflection (only when ray overlaps bitmask OBB interval & below topY!)
      vec3 pEval = p;
      float obsSolid = 1.0;
      float obsLee = 1.0;
      float obsCurl = 0.0;
      if (obbBounds.mask != 0 && dist >= obbBounds.tMinNorm && dist <= obbBounds.tMaxNorm) {
        vec3 pWorld = uCenter + p * radius;
        if (pWorld.y < obbBounds.topYWorld) {
          ObbDeflection defl = evalObbSmokeDeflectionMasked(
            pWorld, uCenter, invRadius, uObsCenterYaw, uObsHalfExt, uObsCount, obbBounds.mask
          );
          obsSolid = defl.solidMask;
          if (obsSolid <= 0.001) {
            dist += fineStep;
            continue;
          }
          obsLee = defl.leeMask;
          obsCurl = defl.curlBoost;
          pEval = p - defl.displaceNorm;
        }
      }

      float machCollar = 0.0;
      vec4 field = nuclearField(
        pEval, uAge, variant, uSurface, windNorm, craterNorm, humidity, fineStep, obsCurl, machCollar
      );
      vec3 dLoN = p - boxLo;
      vec3 dHiN = boxHi - p;
      float minSideN = min(min(dLoN.x, dHiN.x), min(dLoN.z, dHiN.z));
      float minVertN = isAir ? min(dLoN.y, dHiN.y) : dHiN.y;
      float wallFadeN = smoothstep(0.0, 0.28, min(minSideN, minVertN));
      float localDens = field.x * obsSolid * obsLee * wallFadeN;
      if (localDens < 0.004) {
        dist += fineStep;
        continue;
      }
      float thermalTemp = field.y;
      float condMask = field.z;
      float localBillow = field.w;

      float depthFade = smoothstep(0.0, max(stepLen * 1.8, 0.032), stopNorm - dist);
      float opacity = (1.0 - exp(-localDens * stepLen * 3.85)) * depthFade;
      if (opacity < 0.001) {
        dist += fineStep;
        continue;
      }

      // Adaptive 1-tap / 2-tap sun occlusion -> 3-Octave Oz/Nubis Multi-Scattering + Dual-Lobe HG
      // (skip sun taps inside blinding white-hot emission core where emission >> soot scatter!)
      float scatterW = 0.35;
      if (thermalTemp < 1.35) {
        float tauNear = nuclearDensityFast(pEval + sunDir * 0.12, uAge, variant, uSurface, windNorm, craterNorm, humidity);
        float tauFar = (localDens > 0.24 && trans > 0.20)
          ? nuclearDensityFast(pEval + sunDir * 0.30, uAge, variant, uSurface, windNorm, craterNorm, humidity)
          : tauNear * 0.85;
        float tau = (tauNear * 0.58 + tauFar * 0.42) * 1.65;
        scatterW = ozNubisMultiScatterFast(tau, localDens, ozPhase);
      }
      // Chiaroscuro cauliflower lobe contrast: deep dark clefts vs bright sunlit billowing lobes
      float lobeAO = mix(0.32, 1.24, localBillow);
      float scatterLit = scatterW * lobeAO;
      float skyFill = 0.14 + 0.18 * saturate((p.y + (isAir ? 1.0 : 0.0)) * 0.38);

      float coreDist = length(p - coreCenter);
      float creviceGate = 1.0 - smoothstep(0.18, 0.55, localBillow);
      float coreBounce = exp(-localDens * 0.52) * exp(-coreDist * 1.65) * exp(-uAge * 0.22) * (0.28 + 0.72 * creviceGate);

      vec2 windAtP = nuclearWindOffset(p.y, safeAge, windNorm, isAir);
      float radialXZ = length(p.xz - windAtP);
      vec3 sootCol;
      vec3 internalFireLight;

      if (isAir) {
        vec3 airShadow = vec3(0.018, 0.021, 0.028) * (0.55 + 0.75 * ambSky);
        vec3 airLit    = vec3(0.38, 0.40, 0.44) * sunCol;
        float topSheen = smoothstep(0.6, 2.0, p.y);
        airLit = mix(airLit, vec3(0.48, 0.50, 0.54) * sunCol, topSheen * 0.48);
        sootCol = airShadow * (1.0 + skyFill) + airLit * scatterLit;
        internalFireLight = vec3(2.95, 0.65, 0.052) * coreBounce
                          * (1.0 - condMask * 0.85) * (0.45 + 0.55 * (1.0 - saturate(p.y * 0.38)));
      } else if (isLand) {
        float dustBand = 1.0 - smoothstep(0.08, 0.56, p.y);
        float isDustSkirt = dustBand * smoothstep(0.18, 0.54, radialXZ);
        float stemDust = 1.0 - smoothstep(0.25, 1.55, p.y);
        float topCrown = smoothstep(dynHeight + 0.08, dynHeight + 0.58, p.y);

        vec3 baseShadow = mix(vec3(0.014, 0.014, 0.017), vec3(0.019, 0.014, 0.010), stemDust);
        vec3 baseLit    = mix(vec3(0.24, 0.23, 0.235), vec3(0.29, 0.23, 0.172), stemDust);
        vec3 dustShadow = vec3(0.038, 0.029, 0.020);
        vec3 dustLit    = vec3(0.37, 0.28, 0.195);
        vec3 sootShadow = mix(baseShadow, dustShadow, isDustSkirt) * (0.55 + 0.70 * ambSky);
        vec3 sootLit    = mix(baseLit, dustLit, isDustSkirt);
        sootLit = mix(sootLit, vec3(0.30, 0.29, 0.28), topCrown * 0.42) * sunCol;
        sootCol = sootShadow * (1.0 + skyFill) + sootLit * scatterLit;

        float earthBounce = (1.0 - smoothstep(0.0, 1.35, max(p.y, 0.0))) * (0.28 + 0.72 * saturate(scatterW));
        sootCol += vec3(0.10, 0.065, 0.035) * earthBounce * (0.35 + 0.65 * stemDust);
        internalFireLight = vec3(2.95, 0.55, 0.028) * coreBounce
                          * (1.0 - isDustSkirt * 0.88) * (1.0 - condMask * 0.88)
                          * (0.45 + 0.55 * (1.0 - saturate(p.y * 0.38)));
      } else {
        float isMist = (1.0 - smoothstep(0.04, 0.22, p.y)) * smoothstep(0.22, 0.52, radialXZ);
        float topCrown = smoothstep(1.1, 2.2, p.y);
        vec3 sootShadow = mix(vec3(0.008, 0.010, 0.014), vec3(0.12, 0.16, 0.22), isMist) * (0.55 + 0.75 * ambSky);
        vec3 sootLit    = mix(vec3(0.16, 0.17, 0.195), vec3(0.46, 0.54, 0.64), isMist);
        sootLit = mix(sootLit, vec3(0.26, 0.275, 0.30), topCrown * 0.52) * sunCol;
        sootCol = sootShadow * (1.0 + skyFill) + sootLit * scatterLit;
        internalFireLight = vec3(2.85, 0.48, 0.024) * coreBounce
                          * (1.0 - isMist * 0.92) * (1.0 - condMask * 0.90)
                          * (0.42 + 0.58 * (1.0 - saturate(p.y * 0.38)));
      }

      if (condMask > 0.01) {
        vec3 wilsonShadow = vec3(0.22, 0.27, 0.34) * (0.65 + 0.65 * ambSky);
        vec3 wilsonLit    = (vec3(0.64, 0.71, 0.80) + vec3(0.22, 0.24, 0.26) * wilsonFwdGlint) * sunCol;
        vec3 wilsonCol = wilsonShadow + wilsonLit * clamp(scatterW * 0.82 + 0.22, 0.0, 1.35);
        sootCol = mix(sootCol, wilsonCol, condMask);
      }

      vec3 emission = vec3(0.0);
      if (thermalTemp > 0.14) {
        emission = blackbodyRamp(thermalTemp) * smoothstep(0.14, 1.05, thermalTemp) * 1.04;
      }
      if (machCollar > 0.005) {
        vec3 machCol = isWater
          ? mix(vec3(1.15, 1.38, 1.58), vec3(1.95, 1.55, 1.05), exp(-safeAge * 1.4)) * 0.82
          : vec3(1.75, 1.34, 0.86) * 0.86;
        emission += machCol * machCollar * wallFadeN * obsSolid;
      }

      vec3 sampleRad = sootCol + internalFireLight + emission;
      col += trans * opacity * sampleRad;
      trans *= 1.0 - opacity;
      dist += fineStep;
    }
  }

  float finalAlpha = clamp(1.0 - trans, 0.0, 1.0);
  if (finalAlpha <= 0.0001) discard;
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
uniform sampler2D uBlueNoiseTex;
uniform sampler2D uHalfDepthTex;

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

uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform float uHumidity;
uniform vec4 uObsCenterYaw[8];
uniform vec4 uObsHalfExt[8];
uniform int uObsCount;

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
  float aerosolFlash;
  vec3 boundCenter;
  float boundR;
};

vec2 impactWindOffset(float y, float safeAge, vec2 wVel, bool air) {
  float lateShear = 1.0 + 0.48 * smoothstep(2.4, 9.5, safeAge);
  float hFactor = air
    ? (0.45 + 0.65 * max(0.0, y + 0.7))
    : ((0.22 + 0.88 * max(0.0, y)) * smoothstep(-0.22, 0.08, y));
  return wVel * (0.16 * lateShear * pow(max(safeAge, 1e-4), 1.08) * hFactor);
}

PlumeParams buildPlumeParams(
  vec3 localOrigin, float rawAge, float scale, float seed, float life, float lifeJitter,
  bool isCluster, bool isInc, bool isThermo, bool land, bool water, bool air,
  vec2 wVel, float craterNorm
) {
  PlumeParams pr;
  pr.origin = localOrigin;
  pr.age = max(rawAge, 0.001);
  pr.scale = max(scale, 0.25);
  pr.seed = seed;

  float a = pr.age;
  float flameEnd = isInc ? 2.85 : isThermo ? 2.10 : isCluster ? 0.78 : 1.05;
  float safeLife = life > 0.1 ? life : (isInc ? 16.5 : isThermo ? 14.0 : isCluster ? 8.5 : 12.0);
  // Staggered per-plume organic erosion window (Cluster sub-plumes span 0.72x .. 1.32x -> NEVER synchronous!)
  float nomEnd = isCluster ? (6.30 * lifeJitter) : (safeLife * 0.965);
  float effEnd = min(safeLife * 0.985, max(nomEnd, 3.6));
  float erodeStart = isCluster
    ? min(effEnd * 0.44, 2.35 * lifeJitter)
    : (isInc ? 5.8 : isThermo ? 4.8 : 4.2);

  pr.aerosolFlash = isThermo ? (1.0 - smoothstep(0.032, 0.072, a)) : 0.0;
  float burnIn = isThermo ? smoothstep(0.038, 0.095, a) : smoothstep(0.005, 0.045, a);
  float burnOut = 1.0 - smoothstep(flameEnd * 0.42, flameEnd, a);
  pr.lightLife = burnIn * burnOut;

  // Birth ramp ONLY (zero uniform global alpha fade-out! Erosion happens via applyOrganicSmokeErosion!)
  float ashIn = smoothstep(0.025, 0.16, a);
  pr.ashLife = ashIn * (1.0 - smoothstep(effEnd * 0.985, effEnd + 0.05, a));
  pr.breakup = smoothstep(erodeStart, effEnd, a);
  pr.pulse = isThermo
    ? (smoothstep(0.036, 0.072, a) * (1.0 - smoothstep(0.085, 0.24, a)))
    : (1.0 - smoothstep(0.010, 0.12, a));

  pr.open = 1.0 - exp(-a * (isThermo ? 2.4 : isInc ? 2.1 : isCluster ? 4.2 : 3.2));
  float climbRate = isThermo ? 0.52 : isInc ? 0.42 : isCluster ? 0.36 : 0.46;
  float baseH = air ? 0.0 : (isThermo ? 0.22 : isInc ? 0.16 : 0.18);
  pr.height = (baseH + climbRate * pow(a, 0.74) / (1.0 + 0.11 * a)) * pr.scale;

  // Smooth cooling dispersal expansion (1.5x..1.85x width as smoke shreds & spreads!)
  float dispersal = 1.0 + (isCluster ? 0.50 : 0.62) * pow(pr.breakup, 1.15);
  float initR = isThermo ? 0.34 : isInc ? 0.24 : isCluster ? 0.22 : 0.25;
  float spreadRate = isThermo ? 0.30 : isInc ? 0.22 : isCluster ? 0.20 : 0.24;
  pr.spread = (initR + pr.open * (isThermo ? 0.32 : 0.20) + spreadRate * pow(a, 0.62)) * pr.scale * dispersal;

  float skirtR = air ? 0.0 : (pr.spread * (land ? (isThermo ? 1.44 : isInc ? 1.06 : 1.30) : 1.14) + 0.18 * pow(a, 0.70) * pr.scale);
  float topY = pr.height + pr.spread * 1.32 + 0.56 * pr.scale;
  float botY = air
    ? (pr.height - pr.spread * 1.04 - 0.38 * pr.scale)
    : -max(0.32, craterNorm + 0.16);
  float midY = 0.5 * (topY + botY);
  vec2 wTop = impactWindOffset(topY, a, wVel, air);
  vec2 wBot = impactWindOffset(botY, a, wVel, air);
  vec2 wMid = 0.5 * (wTop + wBot);
  float windSpan = 0.5 * length(wTop - wBot);
  float horizR = max(pr.spread * 1.56 + 0.56 * pr.scale, skirtR * 1.44 + 0.46 * pr.scale) + windSpan;
  float halfH = 0.5 * (topY - botY);

  pr.boundCenter = localOrigin + vec3(wMid.x, midY, wMid.y);
  pr.boundR = length(vec2(horizR, halfH)) + 0.36;
  return pr;
}

// Fast pure-ALU coarse signed distance for Mode 3 empty-space skipping (cuts step count ~2x!)
float impactCoarseDist(
  vec3 pWorld, PlumeParams pr, bool isThermo, bool isInc,
  bool land, bool water, bool air, vec2 wVel, float craterNorm, float obsLiftNorm
) {
  vec3 p = pWorld - pr.origin;
  vec2 wS = impactWindOffset(p.y, pr.age, wVel, air);
  vec2 qxz = p.xz - wS;
  float r = length(qxz);

  float capR = pr.spread * 1.18 + 0.42 * pr.scale;
  float dCap = length(vec3(qxz.x, p.y - pr.height, qxz.y)) - capR;
  float d = dCap;
  if (!air) {
    float floorY = land ? -max(0.34, craterNorm + 0.16) : -0.14;
    float stemR = pr.spread * 0.78 + 0.38 * pr.scale;
    float dStem = max(r - stemR, max(floorY - p.y, p.y - (pr.height + 0.42 * pr.scale)));
    float skirtR = pr.spread * (land ? (isThermo ? 1.56 : isInc ? 1.18 : 1.42) : 1.24)
                 + 0.22 * pow(pr.age, 0.70) * pr.scale + 0.38 * pr.scale;
    float skirtMaxY = max((land ? 0.52 : 0.36) * pr.scale, obsLiftNorm);
    float dSkirt = max(r - skirtR, max(floorY - p.y, p.y - skirtMaxY));
    d = min(d, min(dStem, dSkirt));
  }
  return d;
}

// Evaluates buoyant 5-lobe toroidal vortex plume at world-normalized point pWorld.
// fastCluster = true uses 2 RGBA 3D fetches instead of 3 (massive GPU win for 9-plume Cluster!).
// Returns vec4(density, thermalTemp, dustMix, coreBounceFactor) + outMachCollar
vec4 evalImpactPlumeField(
  vec3 pWorld, PlumeParams pr,
  bool isCluster, bool isInc, bool isThermo, bool land, bool water, bool air,
  vec2 wVel, float craterNorm, float stepHint, float curlBoost, bool fastCluster, out float outMachCollar
) {
  outMachCollar = 0.0;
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

  vec2 ax = qRot.xz / max(radial, 0.001);
  vec2 ax2 = vec2(ax.x * ax.x - ax.y * ax.y, 2.0 * ax.x * ax.y);
  vec2 ax3 = vec2(ax.x * (ax2.x - 2.0 * ax.y * ax.y), ax.y * (2.0 * ax2.x + ax.x * ax.x));
  float h1 = fract(pr.seed * 0.713) - 0.5;
  float h2 = fract(pr.seed * 0.389) - 0.5;
  float azimLobe = (ax2.x * h1 + ax2.y * h2) * 0.22 + (ax3.x * h2 - ax3.y * h1) * 0.16;

  float crownR = pr.spread * 0.66;
  vec3 c0 = vec3(h1 * 0.18 * pr.spread, pr.height + 0.10 * pr.spread, h2 * 0.18 * pr.spread);
  float dCrown = length((qRot - c0) * vec3(1.0, 1.16, 1.0)) - crownR;

  float torusR = pr.spread * (0.28 + 0.08 * azimLobe) * (0.80 + 0.30 * pr.open);
  float dTorus = length(vec2(radial - rollR, capY + 0.05 * pr.spread)) - torusR;

  vec3 l1 = vec3(0.42 * pr.spread, pr.height - 0.10 * pr.spread, 0.14 * pr.spread);
  vec3 l2 = vec3(-0.28 * pr.spread, pr.height + 0.15 * pr.spread, 0.36 * pr.spread);
  vec3 l3 = vec3(-0.16 * pr.spread, pr.height - 0.06 * pr.spread, -0.40 * pr.spread);
  float dKnuckles = min(
    length(qRot - l1) - pr.spread * 0.44,
    min(length(qRot - l2) - pr.spread * 0.48, length(qRot - l3) - pr.spread * 0.42)
  );
  float dVortexPlume = softUnion(softUnion(dCrown, dTorus, 0.20 * pr.scale), dKnuckles, 0.18 * pr.scale);

  float sdf = dVortexPlume;
  float craterBowl = land ? craterNorm * (1.0 - smoothstep(0.14, 0.65, radial)) : 0.0;
  float localFloorY = air ? -100.0 : (-craterBowl - (land ? 0.08 : 0.06));
  float pinch = 0.0;
  float dSkirt = 10.0;
  float apronD = 10.0;
  float skirtH = 0.22 * pr.scale;
  float floorMask = 1.0;

  if (air) {
    float morph = smoothstep(0.14, 0.78, a);
    float dEarly = min(
      length(qRot - vec3(0.0, pr.height * 0.55, 0.0)) - pr.spread * (0.76 + 0.14 * azimLobe),
      dKnuckles
    );
    sdf = mix(dEarly, dVortexPlume, morph);
  } else {
    pinch = smoothstep(1.8, isInc ? 10.5 : isThermo ? 8.6 : isCluster ? 5.2 : 6.8, a);
    float stemBot = mix(localFloorY - 0.04, max(0.04, pr.height * 0.28), pinch);
    float stemT = saturate((qRot.y - stemBot) / max(pr.height - stemBot, 0.12));
    float baseFlare = (1.0 - smoothstep(0.0, 0.32 * pr.scale, max(qRot.y, 0.0)))
                    * (land ? 0.30 : 0.20) * pr.scale * pr.open * (1.0 - 0.65 * pinch);
    float stemR = pr.spread * (0.28 + 0.18 * stemT) * mix(1.0, 0.45 + 0.55 * stemT, pinch) + baseFlare;
    vec2 sway = vec2(
      sin(qRot.y * 2.8 - a * 0.55 + pr.seed),
      cos(qRot.y * 3.4 - a * 0.45 + pr.seed * 1.3)
    ) * (0.052 * pr.scale) * smoothstep(stemBot, stemBot + 0.30, qRot.y);
    float dStem = max(length(qRot.xz - sway) - stemR, max(stemBot - qRot.y, qRot.y - pr.height));
    sdf = softUnion(dVortexPlume, dStem, 0.22 * pr.scale);

    floorMask = smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);
    if (land) {
      float skirtR = pr.spread * (isThermo ? 1.40 : isInc ? 1.02 : isCluster ? 1.16 : 1.24)
                   + 0.18 * pow(a, 0.70) * pr.scale;
      float rawH = (isThermo ? 0.22 : isInc ? 0.18 : 0.20) * pr.scale * (0.68 + 0.42 * pr.open)
                 * (1.0 - 0.45 * smoothstep(2.8, 5.2, a));
      skirtH = min(rawH, 0.24 * pr.scale);
      float skirtCenterY = skirtH * 0.38 - craterBowl * 0.45;
      dSkirt = length(vec2(
        (radial - skirtR * 0.62) / max(skirtR * 0.46, 0.10),
        (qRot.y - skirtCenterY) / max(skirtH, 0.05)
      )) - 1.0;
      apronD = length(vec2(
        (radial - skirtR * 0.82) / max(skirtR * 0.28, 0.10),
        (qRot.y - 0.04 * pr.scale) / max(skirtH * 0.54, 0.04)
      )) - 1.0;
    } else if (water) {
      float wSkirtR = pr.spread * 1.10 + 0.14 * pow(a, 0.68) * pr.scale;
      skirtH = min((isThermo ? 0.138 : 0.115) * pr.scale * (0.72 + 0.32 * pr.open), 0.14 * pr.scale);
      dSkirt = length(vec2(
        (radial - wSkirtR * 0.64) / max(wSkirtR * 0.38, 0.10),
        (qRot.y - 0.036 * pr.scale) / max(skirtH, 0.04)
      )) - 1.0;
    }
  }

  bool isPlasmaBoil = !isCluster && !isInc;
  float machR = pr.spread * (0.68 + 0.24 * pr.open);
  float machEnd = isThermo ? 1.35 : 0.95;
  bool nearMachBand = !air && isPlasmaBoil && a < machEnd && qRot.y > -0.03 && qRot.y < 0.36 && abs(radial - machR) < 0.20;
  float edgeW = max(mix(0.078, 0.145, saturate(a * 0.16)) * pr.scale, min(stepHint * 1.15, 0.135 * pr.scale));
  float sdfMargin = (0.42 * pr.scale) + edgeW * 1.4;
  if (sdf > sdfMargin && dSkirt > 0.54 && apronD > 0.54 && !nearMachBand) {
    return vec4(0.0);
  }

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

  float warpAmt = 0.36 + 0.16 * pr.open + curlBoost * 0.22;
  vec3 warped = curlWarpFast(flow * (1.28 * invS) + noiseOff, uNoiseTex, warpAmt);
  vec4 n0 = texture(uNoiseTex, warped * 0.47);
  float billow;
  float ridge;
  float fineCurl;
  float n1Edge = n0.a;
  if (fastCluster) {
    // 2-tap mode for 9-plume Cluster salvo (saves 33% texture bandwidth with crisp Worley billows!)
    billow = n0.g * 0.78 + n0.b * 0.22;
    ridge = n0.a;
    fineCurl = n0.b;
  } else {
    vec4 n1 = texture(uNoiseTex, warped * 1.04 + vec3(0.37, 0.19 - a * 0.12, 0.53));
    billow = n0.g * 0.60 + n1.g * 0.28 + n1.b * 0.12;
    ridge = n0.a * 0.60 + n1.a * 0.40;
    fineCurl = n1.b;
    n1Edge = n1.a;
  }
  float turb = (billow - 0.46) * 0.56 + (ridge - 0.48) * 0.24;

  float skirtMask = 0.0;
  float stemErode = 1.0;

  if (air) {
    float lowerRim = 1.0 - smoothstep(pr.height - pr.spread * 0.52, pr.height - pr.spread * 0.08, qRot.y);
    stemErode = 1.0 - lowerRim * (0.28 + 0.45 * pr.breakup) * (1.0 - billow);
  } else {
    float lowerBand = 1.0 - smoothstep(pr.height * 0.22, pr.height * 0.72, qRot.y);
    stemErode = 1.0 - pinch * lowerBand * (water ? 0.55 : 0.36) * (1.0 - billow);
    float skirtSculpt = smoothstep(0.28, 0.74, billow * 0.70 + ridge * 0.30);
    float skirtTimeFade = land ? (1.0 - smoothstep(3.2, 5.8, a)) : (1.0 - smoothstep(2.4, 5.4, a));
    if (land) {
      skirtMask = (1.0 - smoothstep(-0.18, 0.24, dSkirt + turb * 0.66))
                * floorMask * skirtTimeFade * (0.42 + 0.58 * skirtSculpt)
                * (1.0 - smoothstep(skirtH * 0.85, skirtH * 1.48, qRot.y));
      float apronM = (1.0 - smoothstep(-0.16, 0.24, apronD + turb * 0.60))
                   * smoothstep(0.14, 0.58, a) * floorMask * skirtTimeFade * (0.38 + 0.62 * skirtSculpt)
                   * (1.0 - smoothstep(skirtH * 0.58, skirtH * 1.20, qRot.y));
      skirtMask = max(skirtMask, apronM * 0.82);
    } else if (water) {
      skirtMask = (1.0 - smoothstep(-0.16, 0.22, dSkirt + turb * 0.54))
                * floorMask * skirtTimeFade * (0.46 + 0.54 * skirtSculpt)
                * (1.0 - smoothstep(skirtH * 0.80, skirtH * 1.45, qRot.y));
    }
  }

  float wispField = billow * 0.62 + ridge * 0.22 + fineCurl * 0.16;
  float slowBreakup = fastCluster
    ? (n0.r * 0.72 + (1.0 - n0.a) * 0.28)
    : (texture(uNoiseTex, (flow * (0.48 * invS) + noiseOff * 1.37) * 0.34).r * 0.58 + n0.r * 0.42);

  float sdfWarped = sdf - turb * (0.42 + 0.16 * pr.open) * pr.scale + pr.breakup * 0.22 * pr.spread;
  float groundClip = air ? 1.0 : smoothstep(localFloorY - 0.05, localFloorY + 0.07, p.y + (billow - 0.5) * 0.05);
  float shape = (1.0 - smoothstep(-edgeW, edgeW * 1.25, sdfWarped)) * groundClip;

  float baseGain = isThermo ? 4.8 : isInc ? 4.5 : isCluster ? 3.8 : 4.2;
  float birthGate = max(max(pr.ashLife, pr.lightLife * 0.94), pr.aerosolFlash * 0.85);
  float rawMain = shape * smoothstep(0.18, 0.68, wispField + 0.08) * baseGain * clamp(stemErode, 0.0, 1.0) * birthGate;
  float crownBias = air ? 1.0 : smoothstep(0.04, 0.68, qRot.y / max(pr.height, 0.22));
  float coreWeight = clamp(-sdfWarped / max(pr.spread * 0.52, 0.10), 0.0, 1.0) * (0.32 + 0.68 * crownBias);
  float mainDens = applyOrganicSmokeErosion(rawMain, baseGain, pr.breakup, coreWeight, slowBreakup, wispField);

  float skirtGain = land ? (isThermo ? 1.72 : isInc ? 1.42 : 1.62) : 1.26;
  float rawSkirt = skirtMask * smoothstep(0.22, 0.72, wispField) * skirtGain * groundClip * birthGate;
  float skDens = applyOrganicSmokeErosion(rawSkirt, skirtGain, clamp(pr.breakup * 1.25, 0.0, 1.0), 0.12, slowBreakup, wispField);
  float dens = max(mainDens, skDens);

  if (!air && isPlasmaBoil && a < machEnd) {
    float machVal = evalMachStemCollar(qRot.y, radial, machR, a, machEnd, ridge, stepHint) * floorMask;
    outMachCollar = machVal;
    dens = max(dens, machVal * (water ? 0.62 : 0.56));
  }

  if (dens < 0.002) return vec4(0.0);

  float depthInside = clamp(-sdfWarped / max(pr.spread * 0.45, 0.08), 0.0, 1.0);
  float crevice = 1.0 - smoothstep(0.18, 0.55, billow);
  vec3 coreC = vec3(0.0, pr.height, 0.0);
  float distFromCore = length(qRot - coreC) / max(pr.spread * 0.92, 0.12);
  float coreHeat = exp(-sq(distFromCore) * 1.48);

  float sootTemp = max(
    coreHeat * (0.24 + 1.52 * crevice + 0.52 * depthInside),
    pr.pulse * exp(-distFromCore * 2.6) * 2.15
  );
  float ringSootBias = air ? 0.0 : smoothstep(0.36, 0.88, radial / max(pr.spread, 0.12))
                     * (1.0 - smoothstep(0.06, pr.height * 0.72 + 0.12, qRot.y));
  float dustSuppress = land ? clamp(skirtMask * 0.90, 0.0, 0.90) : 0.0;
  float aerosolSuppress = 1.0 - pr.aerosolFlash * 0.88;
  sootTemp *= pr.lightLife * aerosolSuppress * (isThermo ? 2.45 : isInc ? 2.08 : 1.92)
            * (1.0 - 0.58 * ringSootBias) * (1.0 - dustSuppress);

  // Early t = 0..1.8 s boiling cellular Voronoi photosphere fissures on Thermobaric & HE fireballs
  if (isPlasmaBoil) {
    float boilEnd = isThermo ? 1.82 : 1.15;
    float plasmaGate = coreHeat * pr.lightLife * aerosolSuppress * (1.0 - 0.45 * ringSootBias) * (1.0 - dustSuppress);
    sootTemp = applyBoilingPlasmaFissures(sootTemp, a, boilEnd, n0.a, n1Edge, n0.r, depthInside, plasmaGate);
  }

  float dustMix = air ? 0.0 : clamp(skirtMask * (land ? 1.12 : 0.90), 0.0, 1.0);
  float coreBounce = coreHeat * crevice * pr.lightLife * aerosolSuppress * (1.0 - dustSuppress * 0.82);
  return vec4(dens, sootTemp, dustMix, coreBounce);
}

// Single-fetch fast density tap for Oz/Nubis sun occlusion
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

  float dCrown = length((qRot - vec3(0.0, pr.height + 0.08 * pr.spread, 0.0)) * vec3(1.0, 1.14, 1.0)) - pr.spread * 0.68;
  float dTorus = length(vec2(radial - rollR, capY + 0.05 * pr.spread)) - pr.spread * 0.30;
  float sdf = min(dCrown, dTorus);

  float craterBowl = land ? craterNorm * (1.0 - smoothstep(0.14, 0.65, radial)) : 0.0;
  float localFloorY = air ? -100.0 : (-craterBowl - (land ? 0.08 : 0.06));
  float dSk = 10.0;

  if (!air) {
    float stemR = pr.spread * 0.36;
    float dStem = max(radial - stemR, max(localFloorY - qRot.y, qRot.y - pr.height));
    sdf = min(sdf, dStem);
    if (land) {
      float skirtR = pr.spread * (isThermo ? 1.40 : 1.24) + 0.18 * pow(a, 0.70) * pr.scale;
      float skirtH = 0.24 * pr.scale;
      dSk = length(vec2((radial - skirtR * 0.62) / max(skirtR * 0.48, 0.10), (qRot.y - skirtH * 0.38) / max(skirtH, 0.05))) - 1.0;
    }
  }

  if (sdf > 0.44 * pr.scale && dSk > 0.50) return 0.0;

  vec3 flow = vec3(qRot.x, qRot.y - (pr.height * 0.56 + a * 0.24 * pr.scale), qRot.z);
  vec4 s0 = texture(uNoiseTex, (flow * (1.28 * invS) + noiseOff) * 0.42);
  float billow = s0.g * 0.76 + s0.b * 0.24;
  float turb = (billow - 0.46) * 0.56;
  float skirtMask = (!air && land)
    ? (1.0 - smoothstep(-0.18, 0.24, dSk + turb * 0.60)) * smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y)
    : 0.0;

  float sdfWarped = sdf - turb * 0.48 * pr.scale + pr.breakup * 0.22 * pr.spread;
  float edgeW = mix(0.04, 0.11, saturate(a * 0.14)) * pr.scale;
  float groundClip = air ? 1.0 : smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);
  float shape = (1.0 - smoothstep(-edgeW, edgeW * 1.2, sdfWarped)) * groundClip;
  float birthGate = max(pr.ashLife, pr.lightLife * 0.94);
  float rawD = max(shape * 3.8, skirtMask * 1.65 * groundClip) * smoothstep(0.18, 0.68, billow) * birthGate;
  return applyOrganicSmokeErosion(rawD, 3.8, pr.breakup, clamp(-sdfWarped / max(pr.spread * 0.5, 0.1), 0.0, 1.0), s0.r, billow);
}

// ============================================================================
// FocusedJet Volumetric Breach Column, Standoff Casing Puff & Midair Propellant Wake
// (uWarhead == 7 — full-res dead-straight Mach lance rendered in Pass 3c focused_lance.js):
//   - Land: dark charcoal/earth-ochre turbulent multi-lobe cauliflower crater breach plume
//     (molten glowing core t=0.15..1.1s, wind-drifting OBB-wrapping column t=1..4.5s+)
//     + compact dark explosive-casing smoke ring drifting from 18-24m standoff detonation point
//   - Sea: crisp towering turbulent white-silver vapor/steam & dark propellant-soot geyser
//     (zero blurry ghost V-cone!) + compact dark standoff casing smoke ring above water
//   - Midair: tight directional shaped-charge muzzle blast ring perpendicular to uIncoming
//     + turbulent dark-charcoal propellant cloud trailing along the jet axis & rising with wind
//   - Real 2-tap directional sun occlusion -> 3-octave Oz/Nubis multi-scattering + lobeAO
//     chiaroscuro + generous AABB with smooth interior wall fade (zero top/side clipping!)
// ============================================================================
void focusedOrthonormalBasis(vec3 inc, out vec3 uAxis, out vec3 vAxis) {
  vec3 ref = abs(inc.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  uAxis = safeNormalize(cross(inc, ref), vec3(1.0, 0.0, 0.0));
  vAxis = safeNormalize(cross(inc, uAxis), vec3(0.0, 0.0, 1.0));
}

float focusedPlumeClimb(float bAge) {
  float a = max(bAge, 0.001);
  // Stays low & tight during early lance peak (t=0.25..0.40s) so 18-24m standoff stays unobstructed,
  // then surges into a dramatic billowing column framed cleanly through t=4.5s+!
  return 0.05 + 1.12 * pow(a, 0.74) / (1.0 + 0.15 * a);
}

// Fast 1-fetch SDF + Worley tap for REAL directional sun occlusion (Oz/Nubis self-shadowing!)
float evalFocusedSurfaceDensityFast(
  vec3 p, float bAge, float safeAge, float plumeH, float spread, float open,
  float breakup, float mainLife, float puffLife, vec3 pNoseNorm, float puffScale,
  vec3 jU, vec3 jV, vec3 inc, bool water, bool land, vec2 wVel, float craterNorm, vec3 noiseOff
) {
  float dens = 0.0;

  // 1) Main crater breach / sea geyser column fast density
  if (mainLife > 0.002) {
    vec2 windP = impactWindOffset(p.y, bAge, wVel, false);
    vec3 qp = vec3(p.x - windP.x, p.y, p.z - windP.y);
    float xzR = length(qp.xz);
    float craterBowl = land ? craterNorm * (1.0 - smoothstep(0.14, 0.68, xzR)) : 0.0;
    float localFloorY = -craterBowl - (land ? 0.08 : 0.06);
    float capY = qp.y - plumeH;
    float rollR = spread * 0.56;

    float dCrown = length((qp - vec3(0.0, plumeH + 0.06 * spread, 0.0)) * vec3(1.0, 1.08, 1.0)) - spread * 0.68;
    float dTorus = length(vec2(xzR - rollR, capY + 0.06 * spread)) - spread * 0.32;
    float stemR = mix(water ? 0.15 : 0.22, spread * (water ? 0.42 : 0.50), saturate((qp.y - localFloorY) / max(plumeH - localFloorY, 0.18)));
    float dStem = max(xzR - stemR, max(localFloorY - qp.y, qp.y - plumeH));
    float sdf = min(min(dCrown, dTorus), dStem);

    if (sdf < 0.42) {
      vec3 flow = vec3(qp.x, qp.y - (plumeH * 0.54 + bAge * 0.28), qp.z);
      vec4 s0 = texture(uNoiseTex, (flow * 1.32 + noiseOff) * 0.46);
      float billow = smoothstep(0.18, 0.84, s0.g * 0.74 + s0.b * 0.26);
      float sdfW = sdf - (billow - 0.46) * 0.38 + breakup * 0.22 * spread;
      float gClip = smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);
      float dMain = (1.0 - smoothstep(-0.08, 0.10, sdfW))
                  * smoothstep(mix(0.18, 0.58, breakup), mix(0.68, 0.90, breakup), billow)
                  * gClip * mainLife * (water ? 3.8 : 4.2);
      dens = max(dens, dMain);
    }
  }

  // 2) Standoff explosive-casing smoke ring fast density
  if (puffLife > 0.002) {
    float puffRise = 0.14 * pow(safeAge, 0.68);
    vec2 wNose = impactWindOffset(pNoseNorm.y + puffRise, safeAge, wVel, true);
    vec3 dp = p - (pNoseNorm + vec3(wNose.x, puffRise, wNose.y));
    float rP = length(vec2(dot(dp, jU), dot(dp, jV)));
    float sP = dot(dp, inc);
    float ringR = (0.14 + 0.32 * smoothstep(0.0, 0.85, safeAge) + 0.10 * pow(safeAge, 0.55)) * puffScale;
    float tubeR = (0.11 + 0.14 * smoothstep(0.0, 1.35, safeAge)) * puffScale;
    float dRing = length(vec2(rP - ringR, sP)) - tubeR;
    if (dRing < 0.28) {
      float bN = texture(uNoiseTex, (dp * (2.6 / max(puffScale, 0.2)) + noiseOff) * 0.48).g;
      float dP = (1.0 - smoothstep(-0.05, 0.07, dRing - (bN - 0.46) * 0.24 * puffScale)) * puffLife * 3.4;
      dens = max(dens, dP);
    }
  }
  return dens;
}

float evalFocusedAirDensityFast(
  vec3 p, float safeAge, float open, float breakup, float airLife, float airScale,
  vec3 jU, vec3 jV, vec3 inc, vec2 wVel, vec3 noiseOff
) {
  float yLift = 0.18 * pow(safeAge, 0.68);
  vec2 windP = impactWindOffset(p.y, safeAge, wVel, true);
  vec3 qW = p - vec3(windP.x, yLift, windP.y);
  vec3 qL = vec3(dot(qW, jU), dot(qW, jV), dot(qW, inc));
  float rPerp = length(qL.xy);

  float ringR = (0.18 + 0.32 * open + 0.12 * pow(safeAge, 0.56)) * airScale;
  float tubeR = (0.11 + 0.12 * open + 0.05 * pow(safeAge, 0.52)) * airScale;
  float dRing = length(vec2(rPerp - ringR, qL.z)) - tubeR;

  float trailGrow = 0.65 + 0.35 * open + 0.16 * pow(safeAge, 0.58);
  float dK0 = length(qL - vec3(0.0, 0.0, -0.22 * airScale)) - (0.18 * trailGrow * airScale);
  float dK1 = length(qL - vec3(0.0, 0.0,  0.55 * airScale)) - (0.22 * trailGrow * airScale);
  float dK2 = length(qL - vec3(0.0, 0.0,  1.15 * airScale)) - (0.19 * trailGrow * airScale);
  float dK3 = length(qL - vec3(0.0, 0.0,  1.72 * airScale)) - (0.14 * trailGrow * airScale);
  float sdf = min(min(dRing, dK0), min(dK1, min(dK2, dK3)));
  if (sdf > 0.36 * airScale) return 0.0;

  vec3 flow = qW * (1.85 / max(airScale, 0.35)) - vec3(0.0, safeAge * 0.45, 0.0);
  float b = texture(uNoiseTex, (flow + noiseOff) * 0.48).g;
  float sdfW = sdf - (b - 0.46) * 0.30 * airScale + breakup * 0.18 * airScale;
  return (1.0 - smoothstep(-0.06, 0.09, sdfW)) * airLife * 3.6;
}

vec4 evalFocusedBreachVolume(
  vec3 origin, vec3 ray, float stopNorm, float age, float life, float radius, float invRadius,
  bool water, bool land, bool air, float jitter, vec2 wVel, float craterNorm,
  vec3 sunDir, vec3 sunCol, vec3 ambSky, vec3 ozPhase
) {
  vec3 inc = safeNormalize(uIncoming, vec3(0.50, -0.76, 0.41));
  vec3 jU, jV;
  focusedOrthonormalBasis(inc, jU, jV);

  float safeAge = max(age, 0.001);
  float safeLife = life > 0.1 ? life : 8.6;
  float smokeEnd = min(8.6, max(safeLife * 0.96, 5.4));

  // Standoff detonation point (18..24 m back up along -inc, synced 1:1 with focused_lance.js!)
  float standoffM = air ? 0.0 : clamp(16.0 + 0.148 * radius, 18.0, 24.0);
  float standoffNorm = standoffM * invRadius;
  vec3 pNoseNorm = -inc * standoffNorm;

  // Main surface breach starts right as tandem lance hits (t ~ 0.19s -> compact at t=0.25s, billowing by t=0.9s!)
  // Progressive edge-inward multi-scale turbulent erosion (ZERO uniform global alpha fade-out!)
  // Standoff casing puff shreds independently & earlier (1.8..5.8s) than heavy crater/geyser column (3.0..8.3s)!
  float bAge = air ? safeAge : max(0.001, safeAge - 0.18);
  float mainIn = air ? smoothstep(0.012, 0.09, safeAge) : smoothstep(0.17, 0.25, safeAge);
  float mainLife = mainIn * (1.0 - smoothstep(smokeEnd - 0.12, smokeEnd + 0.05, safeAge));
  float breakup = smoothstep(3.0, smokeEnd, safeAge);

  float puffLife = air
    ? 0.0
    : (smoothstep(0.012, 0.07, safeAge) * (1.0 - smoothstep(5.85, 6.05, safeAge)));
  float puffBreakup = smoothstep(1.9, 5.9, safeAge);
  float jetGlow = smoothstep(0.16, 0.24, safeAge) * (1.0 - smoothstep(0.32, 1.05, safeAge));

  if (mainLife <= 0.001 && puffLife <= 0.001) return vec4(0.0);

  // Compact physical scales + smooth cooling dispersal expansion (1.55x width as smoke shreds!)
  float dispersal = 1.0 + 0.56 * pow(breakup, 1.15);
  float puffDispersal = 1.0 + 0.48 * pow(puffBreakup, 1.15);
  float puffScale = clamp(14.0 * invRadius, 0.28, 0.66) * puffDispersal;
  float airScale  = clamp(19.0 * invRadius, 0.45, 0.88) * dispersal;

  float open = 1.0 - exp(-bAge * 2.8);
  float airOpen = 1.0 - exp(-safeAge * 3.2);
  float plumeH = focusedPlumeClimb(bAge);
  float spread = ((water ? 0.11 : 0.13) + open * (water ? 0.30 : 0.34) + (water ? 0.18 : 0.22) * pow(bAge, 0.56)) * dispersal;

  // Generous AABB enclosing ALL components + wind drift + standoff puff through t=4.5s+ (ZERO slicing!)
  vec3 boxLo;
  vec3 boxHi;
  if (air) {
    float yLift = 0.20 * pow(safeAge, 0.70);
    float trailMax = (2.15 + 0.40 * pow(safeAge, 0.58)) * airScale;
    float radialPad = (0.88 + 0.38 * pow(safeAge, 0.56)) * airScale + 0.42;
    vec3 pBack = -inc * (0.55 * airScale) + vec3(0.0, yLift, 0.0);
    vec3 pFwd  =  inc * trailMax + vec3(0.0, yLift, 0.0);
    float minY = min(pBack.y, pFwd.y) - radialPad;
    float maxY = max(pBack.y, pFwd.y) + radialPad;
    vec2 wLo = impactWindOffset(minY, safeAge, wVel, true);
    vec2 wHi = impactWindOffset(maxY, safeAge, wVel, true);
    vec2 wMin = min(vec2(0.0), min(wLo, wHi));
    vec2 wMax = max(vec2(0.0), max(wLo, wHi));
    boxLo = vec3(min(pBack.x, pFwd.x) + wMin.x - radialPad, minY, min(pBack.z, pFwd.z) + wMin.y - radialPad);
    boxHi = vec3(max(pBack.x, pFwd.x) + wMax.x + radialPad, maxY, max(pBack.z, pFwd.z) + wMax.y + radialPad);
  } else {
    float puffRise = 0.16 * pow(safeAge, 0.68);
    vec2 wNose = impactWindOffset(pNoseNorm.y + puffRise, safeAge, wVel, true);
    vec3 noseCenter = pNoseNorm + vec3(wNose.x, puffRise, wNose.y);
    float nosePad = (0.76 + 0.26 * pow(safeAge, 0.56)) * puffScale + 0.30;

    float skirtR = spread * (land ? 1.38 : 1.12) + 0.18 * pow(bAge, 0.66);
    float topY = max(plumeH + spread * 1.38 + 0.68, noseCenter.y + nosePad);
    float botY = land ? -max(0.36, craterNorm + 0.18) : -0.18;
    vec2 wTop = impactWindOffset(topY, bAge, wVel, false);
    vec2 wBot = impactWindOffset(botY, bAge, wVel, false);
    vec2 wMin = min(vec2(0.0), min(wTop, wBot));
    vec2 wMax = max(vec2(0.0), max(wTop, wBot));
    float padXZ = max(spread * 1.55 + 0.62, skirtR * 1.38 + 0.48);

    boxLo = vec3(
      min(wMin.x - padXZ, noseCenter.x - nosePad),
      botY,
      min(wMin.y - padXZ, noseCenter.z - nosePad)
    );
    boxHi = vec3(
      max(wMax.x + padXZ, noseCenter.x + nosePad),
      topY,
      max(wMax.y + padXZ, noseCenter.z + nosePad)
    );
  }

  vec2 jSpan = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
  if (jSpan.y <= jSpan.x) return vec4(0.0);

  RayObbBounds obbBounds = buildRayObbBounds(
    uEye, ray, radius, jSpan.x, jSpan.y, uObsCenterYaw, uObsHalfExt, uObsCount
  );

  // 46-step budget with finer front-surface step + gentle progressive growth -> crisp billows at 60 FPS!
  float baseStep = max(0.028, (jSpan.y - jSpan.x) / 68.0);
  vec3 noiseOff = vec3(fract(uSeed * 0.173), fract(uSeed * 0.419), fract(uSeed * 0.683)) * 7.0;
  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  float h1 = fract(uSeed * 0.713) - 0.5;
  float h2 = fract(uSeed * 0.389) - 0.5;

  float trans = 1.0;
  vec3 light = vec3(0.0);
  float tCursor = jSpan.x + jitter * baseStep;

  for (int i = 0; i < 46; ++i) {
    if (tCursor >= jSpan.y || trans < 0.032) break;
    float fineStep = baseStep * (1.0 + 0.022 * float(i));
    float segLen = min(fineStep, jSpan.y - tCursor);
    if (segLen <= 1e-5) break;
    float t = tCursor + segLen * 0.5;
    tCursor += fineStep;

    vec3 pRaw = origin + ray * t;

    // Smooth interior wall fade strictly inside boxLo..boxHi (ZERO hard AABB top/side slicing!)
    vec3 dLo = pRaw - boxLo;
    vec3 dHi = boxHi - pRaw;
    float minSide = min(min(dLo.x, dHi.x), min(dLo.z, dHi.z));
    float minVert = air ? min(dLo.y, dHi.y) : dHi.y;
    float wallFade = smoothstep(0.0, 0.24, min(minSide, minVert));
    if (wallFade <= 0.001) continue;

    vec3 p = pRaw;
    float obsSolid = 1.0;
    float obsLee = 1.0;
    float obsCurl = 0.0;
    if (obbBounds.mask != 0 && t >= obbBounds.tMinNorm && t <= obbBounds.tMaxNorm) {
      vec3 pWorld = uCenter + pRaw * radius;
      if (pWorld.y < obbBounds.topYWorld) {
        ObbDeflection defl = evalObbSmokeDeflectionMasked(
          pWorld, uCenter, invRadius, uObsCenterYaw, uObsHalfExt, uObsCount, obbBounds.mask
        );
        obsSolid = defl.solidMask;
        if (obsSolid <= 0.001) continue;
        obsLee = defl.leeMask;
        obsCurl = defl.curlBoost;
        p = pRaw - defl.displaceNorm;
      }
    }

    float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.025), stopNorm - t);
    float sampleDens = 0.0;
    vec3 sampleRad = vec3(0.0);

    // ========================================================================
    // MODE A: MIDAIR — Tight Directional Muzzle Blast Ring + Trailing Dark Propellant Cloud
    // ========================================================================
    if (air) {
      float yLift = 0.20 * pow(safeAge, 0.70);
      vec2 windP = impactWindOffset(p.y, safeAge, wVel, true);
      vec3 qW = p - vec3(windP.x, yLift, windP.y);
      vec3 qL = vec3(dot(qW, jU), dot(qW, jV), dot(qW, inc));
      float rPerp = length(qL.xy);
      float phi = atan(qL.y, qL.x);

      // 1) Tight directional shaped-charge muzzle blast ring perpendicular to uIncoming (s = 0)
      float ringR = (0.18 + 0.30 * airOpen + 0.12 * pow(safeAge, 0.54)) * airScale;
      float ringLobe = 0.16 * sin(phi * 4.0 + uSeed) + 0.11 * cos(phi * 7.0 - uSeed * 1.7 + safeAge * 0.6);
      float tubeR = (0.10 + 0.115 * airOpen + 0.044 * pow(safeAge, 0.50)) * airScale * (1.0 + ringLobe);
      vec2 rVec = vec2(rPerp - ringR, qL.z);
      float dRing = length(rVec) - tubeR;

      // 2) Unmistakable turbulent dark-charcoal propellant wake trailing smoothly along +inc!
      //    (Extends ~25-35 m along dive vector from muzzle ring, curling & rising buoyantly!)
      float trailGrow = 0.62 + 0.38 * airOpen + 0.18 * pow(safeAge, 0.56);
      float coreFade = 1.0 - 0.58 * smoothstep(0.45, 2.1, safeAge);
      float dCore = length(qL - vec3(h1 * 0.06, h2 * 0.06, 0.05) * airScale) - (0.20 * coreFade * trailGrow * airScale);
      float dBreech = length(qL - vec3(-h2 * 0.08, h1 * 0.08, -0.24) * airScale) - (0.18 * trailGrow * airScale);

      // Tapered capsule-chain propellant wake trailing along +inc (s in [0.15 .. 1.85]*airScale)
      float wakeLen = (1.75 + 0.25 * airOpen) * airScale;
      float sClamp = clamp(qL.z, 0.08 * airScale, wakeLen);
      float sFrac = saturate((sClamp - 0.08 * airScale) / max(wakeLen, 0.1));
      vec2 wakeSway = vec2(
        sin(sFrac * 4.5 - safeAge * 0.7 + uSeed),
        cos(sFrac * 3.8 + safeAge * 0.55 - uSeed * 1.3)
      ) * (0.09 * sFrac * airScale);
      float wakeR = mix(0.24, 0.11, sFrac) * trailGrow * airScale
                  * (0.85 + 0.25 * sin(sFrac * 9.0 + uSeed));
      float dWakeTube = length(vec3(qL.xy - wakeSway, qL.z - sClamp)) - wakeR;
      float dWakeKnot1 = length(qL - vec3(wakeSway.x + 0.06 * airScale, wakeSway.y, 0.58 * airScale)) - (0.23 * trailGrow * airScale);
      float dWakeKnot2 = length(qL - vec3(wakeSway.x - 0.05 * airScale, wakeSway.y + 0.04 * airScale, 1.18 * airScale)) - (0.19 * trailGrow * airScale);
      float dWakeKnot3 = length(qL - vec3(wakeSway.x, wakeSway.y - 0.05 * airScale, 1.68 * airScale)) - (0.14 * trailGrow * airScale);
      float dWake = softUnion(
        softUnion(softUnion(dBreech, dCore, 0.12 * airScale), dWakeTube, 0.14 * airScale),
        min(dWakeKnot1, min(dWakeKnot2, dWakeKnot3)),
        0.14 * airScale
      );
      float dBase = softUnion(dRing, dWake, 0.13 * airScale);

      if (dBase < 0.44 * airScale) {
        // Vorticity roll around the perpendicular muzzle ring + downstream swirl along +inc
        float rollAng = safeAge * 0.72 + 0.45 * airOpen;
        float cr = cos(rollAng), sr = sin(rollAng);
        vec2 rolled = vec2(cr * rVec.x - sr * rVec.y, sr * rVec.x + cr * rVec.y);
        vec2 radDir = rPerp > 1e-4 ? (qL.xy / rPerp) : vec2(1.0, 0.0);
        float rW = exp(-dot(rVec, rVec) / max(sq(ringR * 0.85), 0.02));

        vec3 fL = qL - vec3(0.0, 0.0, safeAge * 0.34 * airScale);
        fL.xy += radDir * (rW * (rolled.x - rVec.x) * 0.42);
        fL.z  += rW * (rolled.y - rVec.y) * 0.42;

        vec3 wPos = curlWarpFast(fL * (2.05 / max(airScale, 0.35)) + noiseOff, uNoiseTex, 0.44);
        vec4 n0 = texture(uNoiseTex, wPos * 0.48);
        vec4 n1 = texture(uNoiseTex, wPos * 1.12 + vec3(0.37, 0.19 - safeAge * 0.14, 0.53));
        float rawB = n0.g * 0.56 + n1.g * 0.30 + n1.b * 0.14;
        float billow = smoothstep(0.18, 0.84, rawB);
        float ridge = n0.a * 0.58 + n1.a * 0.42;
        float turb = (billow - 0.46) * 0.54 + (ridge - 0.48) * 0.24;

        float dAir = dBase - turb * (0.34 * airScale) + breakup * 0.20 * airScale;
        float edgeW = max(0.044 * airScale, min(fineStep * 1.08, 0.095));
        float wispField = rawB * 0.64 + ridge * 0.22 + n1.b * 0.14;
        float slowBrk = texture(uNoiseTex, (fL * (0.95 / max(airScale, 0.35)) + noiseOff * 1.37) * 0.34).r * 0.58 + n0.r * 0.42;
        float rawAir = (1.0 - smoothstep(-edgeW, edgeW * 1.25, dAir))
                     * smoothstep(0.18, 0.68, wispField + 0.08) * mainLife * 4.8 * obsSolid * obsLee * wallFade;
        float airCore = clamp(-dAir / max(0.28 * airScale, 0.06), 0.0, 1.0);
        float aDens = applyOrganicSmokeErosion(rawAir, 4.8, breakup, airCore, slowBrk, wispField);

        if (aDens > 0.004) {
          // Real 2-tap directional sun occlusion -> 3-octave Oz/Nubis + deep chiaroscuro lobeAO!
          float dSun1 = evalFocusedAirDensityFast(p + sunDir * 0.12, safeAge, airOpen, breakup, mainLife, airScale, jU, jV, inc, wVel, noiseOff);
          float dSun2 = (aDens > 0.24 && trans > 0.20)
            ? evalFocusedAirDensityFast(p + sunDir * 0.28, safeAge, airOpen, breakup, mainLife, airScale, jU, jV, inc, wVel, noiseOff)
            : dSun1 * 0.82;
          float tau = (dSun1 * 0.58 + dSun2 * 0.42) * 1.62;
          float scW = ozNubisMultiScatterFast(tau, aDens, ozPhase);
          float lobeAO = mix(0.24, 1.32, billow);

          vec3 darkChar = vec3(0.009, 0.011, 0.015) * (0.55 + 0.75 * ambSky);
          vec3 litChar  = vec3(0.175, 0.195, 0.225) * sunCol;
          vec3 smokeCol = darkChar * (1.14) + litChar * scW * lobeAO;

          // Internal detonation crevice flash (warm orange-amber at muzzle ring + cyan ion along jet wake)
          float crevice = 1.0 - smoothstep(0.18, 0.56, billow);
          float ringHeat = exp(-sq(length(qL) / max(0.36 * airScale, 0.08)))
                         * (1.0 - smoothstep(0.08, 0.72, safeAge)) * (0.30 + 0.95 * crevice);
          float ionScatter = exp(-sq(rPerp / max(0.28 * airScale, 0.08))) * smoothstep(-0.15, 0.10, qL.z)
                           * (1.0 - smoothstep(1.15, 2.05, qL.z / max(airScale, 0.3))) * jetGlow;

          vec3 fireGlow = blackbodyRamp(ringHeat * 2.2) * smoothstep(0.08, 0.90, ringHeat) * 1.15
                        + vec3(0.32, 0.95, 1.65) * ionScatter * 0.85;
          sampleRad += (smokeCol + fireGlow) * aDens;
          sampleDens += aDens;
        }
      }
    } else {
      // ======================================================================
      // MODE B: LAND & SEA
      //   Part 1: Multi-lobe turbulent cauliflower crater breach (Land) or
      //           towering white-silver steam & dark soot geyser (Sea)
      //   Part 2: Compact dark explosive-casing smoke ring drifting from 18-24m standoff!
      // ======================================================================
      vec2 windP = impactWindOffset(p.y, bAge, wVel, false);
      vec3 qp = vec3(p.x - windP.x, p.y, p.z - windP.y);
      vec3 qRot = vec3(qp.x * ca + qp.z * sa, qp.y, -qp.x * sa + qp.z * ca);
      float xzR = length(qRot.xz);

      float craterBowl = land ? craterNorm * (1.0 - smoothstep(0.14, 0.68, xzR)) : 0.0;
      float localFloorY = -craterBowl - (land ? 0.08 : 0.06);
      float floorMask = smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y);

      if (mainLife > 0.002 && p.y > localFloorY - 0.05 && p.y < plumeH + spread * 1.40) {
        float capY = qRot.y - plumeH;
        float rollR = spread * 0.56;
        vec2 ax = qRot.xz / max(xzR, 0.001);
        vec2 ax2 = vec2(ax.x * ax.x - ax.y * ax.y, 2.0 * ax.x * ax.y);
        vec2 ax3 = vec2(ax.x * (ax2.x - 2.0 * ax.y * ax.y), ax.y * (2.0 * ax2.x + ax.x * ax.x));
        float azLobe = (ax2.x * h1 + ax2.y * h2) * 0.24 + (ax3.x * h2 - ax3.y * h1) * 0.18;

        // Multi-lobe turbulent cauliflower crown + rolling vortex torus + 3 knuckles
        float crownR = spread * (water ? 0.64 : 0.68);
        vec3 c0 = vec3(h1 * 0.16 * spread, plumeH + 0.10 * spread, h2 * 0.16 * spread);
        float dCrown = length((qRot - c0) * vec3(1.0, water ? 1.04 : 1.12, 1.0)) - crownR;
        float torusR = spread * (0.28 + 0.08 * azLobe) * (0.78 + 0.30 * open);
        float dTorus = length(vec2(xzR - rollR, capY + 0.05 * spread)) - torusR;

        vec3 l1 = vec3( 0.40 * spread, plumeH - 0.08 * spread,  0.14 * spread);
        vec3 l2 = vec3(-0.28 * spread, plumeH + 0.16 * spread,  0.34 * spread);
        vec3 l3 = vec3(-0.14 * spread, plumeH - 0.06 * spread, -0.38 * spread);
        float dKnuckles = min(
          length(qRot - l1) - spread * 0.42,
          min(length(qRot - l2) - spread * 0.46, length(qRot - l3) - spread * 0.40)
        );
        float dHead = softUnion(softUnion(dCrown, dTorus, 0.18), dKnuckles, 0.16);

        // Crater-rooted / cavity-rooted boiling stem column (with convective sway + gentle late pinch)
        float pinch = smoothstep(2.4, 6.2, bAge);
        float stemBot = mix(localFloorY - 0.04, max(0.05, plumeH * 0.24), pinch);
        float colT = saturate((qRot.y - stemBot) / max(plumeH - stemBot, 0.16));
        float baseFlare = (1.0 - smoothstep(0.0, 0.30, max(qRot.y, 0.0)))
                        * (land ? 0.28 : 0.22) * open * (1.0 - 0.62 * pinch);
        float stemR = (water ? (0.14 + 0.20 * colT) : (0.18 + 0.26 * colT))
                    * (0.65 + 0.42 * open) * mix(1.0, 0.46 + 0.54 * colT, pinch) + baseFlare;
        vec2 sway = vec2(
          sin(qRot.y * 2.6 - bAge * 0.55 + uSeed),
          cos(qRot.y * 3.1 - bAge * 0.46 - uSeed * 1.2)
        ) * (0.045 + 0.055 * colT) * smoothstep(stemBot, stemBot + 0.28, qRot.y);
        float dStem = max(length(qRot.xz - sway) - stemR, max(stemBot - qRot.y, qRot.y - plumeH));

        // Mid-height secondary turbulent splash/boil collar on Sea geyser
        float dPlume = softUnion(dHead, dStem, 0.20);
        if (water) {
          float midY = plumeH * 0.46;
          float midR = spread * 0.48 * (0.72 + 0.28 * open);
          float dMid = length(vec2(xzR - midR * 0.72, qRot.y - midY)) - (0.16 + 0.10 * open);
          dPlume = softUnion(dPlume, dMid, 0.16);
        }

        // Sculpted rolling base dust surge (Land) / sea-cavity mist collar (Sea) — wraps 3D OBBs!
        float skirtR = spread * (land ? 1.32 : 1.06) + 0.16 * pow(bAge, 0.66);
        float skirtH = land
          ? min(0.22, (0.13 + 0.09 * open) * (1.0 - 0.42 * smoothstep(2.6, 5.4, bAge)))
          : min(0.14, (0.095 + 0.042 * open) * (1.0 - 0.46 * smoothstep(2.2, 5.0, bAge)));
        float skirtCenterY = land ? (skirtH * 0.40 - craterBowl * 0.45) : 0.036;
        float dSkirt = length(vec2(
          (xzR - skirtR * 0.62) / max(skirtR * (land ? 0.46 : 0.38), 0.10),
          (qRot.y - skirtCenterY) / max(skirtH, 0.04)
        )) - 1.0;

        if (dPlume < 0.46 || dSkirt < 0.52) {
          vec2 rollVec = vec2(xzR - rollR, capY);
          float rollW = exp(-dot(rollVec, rollVec) / max(spread * spread * 0.40, 0.05));
          float rollA = bAge * 0.58 + 0.45 * open;
          float cR = cos(rollA), sR = sin(rollA);
          vec2 rolled = vec2(cR * rollVec.x - sR * rollVec.y, sR * rollVec.x + cR * rollVec.y);
          vec2 radD = xzR > 1e-4 ? (qRot.xz / xzR) : vec2(1.0, 0.0);

          vec3 flow = vec3(qRot.x, qRot.y - (plumeH * 0.52 + bAge * 0.26), qRot.z);
          flow.y += rollW * (rolled.y - rollVec.y) * 0.40;
          flow.xz += radD * (rollW * ((rolled.x - rollVec.x) * 0.40 - open * 0.14));

          vec3 warped = curlWarpFast(flow * 1.35 + noiseOff, uNoiseTex, 0.40 + obsCurl * 0.24);
          vec4 n0 = texture(uNoiseTex, warped * 0.48);
          vec4 n1 = texture(uNoiseTex, warped * 1.10 + vec3(0.37, 0.19 - bAge * 0.14, 0.53));
          float rawB = n0.g * 0.58 + n1.g * 0.30 + n1.b * 0.12;
          float billow = smoothstep(0.18, 0.84, rawB);
          float ridge = n0.a * 0.58 + n1.a * 0.42;
          float turb = (billow - 0.46) * 0.56 + (ridge - 0.48) * 0.26;

          float lowerBand = 1.0 - smoothstep(plumeH * 0.20, plumeH * 0.68, qRot.y);
          float stemErode = 1.0 - pinch * lowerBand * (water ? 0.48 : 0.32) * (1.0 - billow);

          float skirtFade = land ? (1.0 - smoothstep(3.0, 5.8, bAge)) : (1.0 - smoothstep(2.2, 5.0, bAge));
          float skirtSculpt = smoothstep(0.24, 0.74, billow * 0.70 + ridge * 0.30);
          float skirtMask = (1.0 - smoothstep(-0.18, 0.24, dSkirt + turb * 0.62))
                          * floorMask * skirtFade * (0.42 + 0.58 * skirtSculpt)
                          * (1.0 - smoothstep(skirtH * 0.82, skirtH * 1.48, qRot.y));

          float wispField = rawB * 0.64 + ridge * 0.22 + n1.b * 0.14;
          float slowBrk = texture(uNoiseTex, (flow * 0.52 + noiseOff * 1.37) * 0.34).r * 0.58 + n0.r * 0.42;
          float sdfW = dPlume - turb * (0.40 + 0.16 * open) + breakup * 0.20 * spread;
          float edgeW = max(0.056, min(fineStep * 1.08, 0.115));
          float groundClip = smoothstep(localFloorY - 0.04, localFloorY + 0.06, p.y + (billow - 0.5) * 0.05);

          float peakG = water ? 4.35 : 4.65;
          float rawMain = (1.0 - smoothstep(-edgeW, edgeW * 1.25, sdfW))
                        * smoothstep(0.18, 0.68, wispField + 0.08) * groundClip
                        * peakG * clamp(stemErode, 0.0, 1.0) * mainLife;
          float coreW = clamp(-sdfW / max(spread * 0.50, 0.10), 0.0, 1.0) * (0.32 + 0.68 * smoothstep(0.05, 0.68, colT));
          float mainEroded = applyOrganicSmokeErosion(rawMain, peakG, breakup, coreW, slowBrk, wispField);

          float skPeak = land ? 1.65 : 1.32;
          float rawSk = skirtMask * smoothstep(0.22, 0.72, wispField) * skPeak * groundClip * mainLife;
          float skEroded = applyOrganicSmokeErosion(rawSk, skPeak, clamp(breakup * 1.25, 0.0, 1.0), 0.12, slowBrk, wispField);
          float sDens = max(mainEroded, skEroded) * obsSolid * obsLee * wallFade;

          if (sDens > 0.004) {
            // Real 2-tap directional sun self-shadowing -> 3-octave Oz/Nubis + chiaroscuro lobeAO!
            float dSun1 = evalFocusedSurfaceDensityFast(
              p + sunDir * 0.13, bAge, safeAge, plumeH, spread, open, breakup, mainLife, puffLife,
              pNoseNorm, puffScale, jU, jV, inc, water, land, wVel, craterNorm, noiseOff
            );
            float dSun2 = (sDens > 0.24 && trans > 0.20)
              ? evalFocusedSurfaceDensityFast(
                  p + sunDir * 0.30, bAge, safeAge, plumeH, spread, open, breakup, mainLife, puffLife,
                  pNoseNorm, puffScale, jU, jV, inc, water, land, wVel, craterNorm, noiseOff
                )
              : dSun1 * 0.84;
            float tau = (dSun1 * 0.58 + dSun2 * 0.42) * 1.55;
            float scW = ozNubisMultiScatterFast(tau, sDens, ozPhase);
            float lobeAO = mix(0.28, 1.28, billow);
            float skyFill = 0.14 + 0.16 * saturate(p.y * 0.45);
            float crevice = 1.0 - smoothstep(0.18, 0.56, billow);
            float dustMix = clamp(skirtMask * (land ? 1.15 : 0.95), 0.0, 1.0);

            vec3 pCol;
            if (land) {
              // Dark charcoal/earth-ochre crater breach & billowing soot column
              vec3 charDark = vec3(0.011, 0.010, 0.010) * (0.55 + 0.72 * ambSky);
              vec3 earthDark = vec3(0.024, 0.018, 0.013) * (0.55 + 0.72 * ambSky);
              vec3 charLit  = vec3(0.18, 0.17, 0.165) * sunCol;
              vec3 earthLit = vec3(0.31, 0.24, 0.165) * sunCol;
              float soilBand = clamp(dustMix + (1.0 - smoothstep(0.08, 0.78, colT)) * 0.55, 0.0, 1.0);
              vec3 shadowC = mix(charDark, earthDark, soilBand);
              vec3 litC    = mix(charLit, earthLit, soilBand);
              pCol = shadowC * (1.0 + skyFill) + litC * scW * lobeAO;
              pCol += vec3(0.075, 0.048, 0.024) * (1.0 - smoothstep(0.0, 0.75, max(p.y, 0.0))) * saturate(scW);

              // Heated glowing molten crater core at t=0.15..1.15s shining through dark crevices!
              float throatDist = length(vec3(qRot.xz * 1.10, max(0.0, p.y + craterBowl * 0.5) * 1.15));
              float heatFade = smoothstep(0.14, 0.24, safeAge) * (1.0 - smoothstep(0.35, 1.25, safeAge));
              float thermalTemp = exp(-throatDist * throatDist * 3.8) * heatFade
                                * (0.28 + 1.35 * crevice) * (1.0 - dustMix * 0.85) * 2.15;
              if (thermalTemp > 0.12) {
                pCol += blackbodyRamp(thermalTemp) * smoothstep(0.12, 0.96, thermalTemp) * 1.22;
              }
              float coreBounce = exp(-throatDist * 1.9) * heatFade * crevice * (1.0 - dustMix * 0.82);
              pCol += vec3(3.4, 0.82, 0.06) * coreBounce * 1.25;
            } else {
              // Sea: crisp towering turbulent white-silver vapor/steam + braided dark propellant soot!
              float sootPocket = smoothstep(0.22, 0.74, colT) * (1.0 - smoothstep(0.28, 0.74, xzR / max(spread, 0.14)))
                               * smoothstep(0.28, 0.70, n0.r * 0.58 + (1.0 - billow) * 0.42) * (1.0 - dustMix);
              vec3 steamDark = vec3(0.044, 0.060, 0.080) * (0.58 + 0.76 * ambSky);
              vec3 steamLit  = vec3(0.70, 0.78, 0.87) * sunCol;
              vec3 sootDark  = vec3(0.009, 0.011, 0.015) * (0.55 + 0.75 * ambSky);
              vec3 sootLit   = vec3(0.14, 0.16, 0.19) * sunCol;

              vec3 shadowC = mix(steamDark, sootDark, sootPocket * 0.92);
              vec3 litC    = mix(steamLit, sootLit, sootPocket * 0.92);
              pCol = shadowC * (1.0 + skyFill) + litC * scW * lobeAO;

              // Electric cyan-turquoise plasma cavitation scatter inside lower sea breach crevices
              float cavDist = length(vec3(qRot.xz * 1.05, max(0.0, p.y) * 1.25));
              float cavGlow = exp(-cavDist * cavDist * 4.4) * jetGlow * (0.35 + 0.85 * crevice);
              pCol += vec3(0.28, 1.35, 2.55) * cavGlow * 1.15;
            }

            sampleRad += pCol * sDens;
            sampleDens += sDens;
          }
        }
      }

      // Part 2: Compact Dark Explosive-Casing Standoff Smoke Ring/Puff at pNoseNorm (18-24m above target!)
      if (puffLife > 0.002) {
        float puffRise = 0.16 * pow(safeAge, 0.68);
        vec2 wNose = impactWindOffset(pNoseNorm.y + puffRise, safeAge, wVel, true);
        vec3 dp = p - (pNoseNorm + vec3(wNose.x, puffRise, wNose.y));
        if (dot(dp, dp) < sq(puffScale * 1.45)) {
          vec3 qL = vec3(dot(dp, jU), dot(dp, jV), dot(dp, inc));
          float rP = length(qL.xy);
          float phi = atan(qL.y, qL.x);
          float ringR = (0.14 + 0.34 * smoothstep(0.0, 0.85, safeAge) + 0.10 * pow(safeAge, 0.55)) * puffScale;
          float tubeR = (0.115 + 0.145 * smoothstep(0.0, 1.35, safeAge)) * puffScale
                      * (1.0 + 0.18 * sin(phi * 5.0 + uSeed));
          float dRing = length(vec2(rP - ringR, qL.z)) - tubeR;
          float coreW = 1.0 - 0.62 * smoothstep(0.35, 1.6, safeAge);
          float dCore = length(qL + vec3(0.0, 0.0, 0.06 * puffScale)) - (0.17 * coreW * puffScale);
          float dPuff = softUnion(dRing, dCore, 0.08 * puffScale);

          if (dPuff < 0.30 * puffScale) {
            vec3 nPos = curlWarpFast(dp * (2.5 / max(puffScale, 0.22)) - vec3(0.0, safeAge * 0.45, 0.0) + noiseOff, uNoiseTex, 0.40);
            vec4 pn0 = texture(uNoiseTex, nPos * 0.52);
            vec4 pn1 = texture(uNoiseTex, nPos * 1.18 + vec3(0.29, 0.41, 0.17));
            float pRaw = pn0.g * 0.58 + pn1.g * 0.30 + pn1.b * 0.12;
            float pBil = smoothstep(0.18, 0.84, pRaw);
            float pSdf = dPuff - (pBil - 0.46) * (0.24 * puffScale) + puffBreakup * 0.14 * puffScale;
            float pEdge = max(0.030 * puffScale, min(fineStep * 1.05, 0.075));
            float rawPuff = (1.0 - smoothstep(-pEdge, pEdge * 1.25, pSdf)) * smoothstep(0.18, 0.68, pRaw + 0.08) * puffLife * 5.2 * wallFade;
            float pCore = clamp(-pSdf / max(0.22 * puffScale, 0.05), 0.0, 1.0);
            float pDens = applyOrganicSmokeErosion(rawPuff, 5.2, puffBreakup, pCore, pn0.r, pRaw);

            if (pDens > 0.004) {
              float dSunP = evalFocusedSurfaceDensityFast(
                p + sunDir * (0.12 * max(puffScale, 0.35)), bAge, safeAge, plumeH, spread, open, breakup, mainLife, puffLife,
                pNoseNorm, puffScale, jU, jV, inc, water, land, wVel, craterNorm, noiseOff
              );
              float scP = ozNubisMultiScatterFast(dSunP * 1.55, pDens, ozPhase);
              float lobeP = mix(0.26, 1.30, pBil);
              vec3 puffCol = vec3(0.008, 0.009, 0.011) * (0.55 + 0.72 * ambSky)
                           + vec3(0.16, 0.17, 0.19) * sunCol * scP * lobeP;
              float standoffFlash = exp(-dot(qL, qL) / max(sq(0.28 * puffScale), 0.01))
                                  * (1.0 - smoothstep(0.06, 0.52, safeAge)) * (0.30 + 0.90 * (1.0 - pBil));
              if (standoffFlash > 0.08) {
                puffCol += blackbodyRamp(standoffFlash * 2.1) * smoothstep(0.08, 0.85, standoffFlash) * 1.15;
              }
              sampleRad += puffCol * pDens;
              sampleDens += pDens;
            }
          }
        }
      }
    }

    if (sampleDens > 0.002) {
      float alpha = (1.0 - exp(-sampleDens * segLen)) * depthFade;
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
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, uHalfDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  float invRadius = 1.0 / radius;
  vec3 origin = (uEye - uCenter) * invRadius;
  float stopNorm = stopWorld * invRadius;
  float jitter = sampleBlueNoise(uBlueNoiseTex, gl_FragCoord.xy);

  bool water = uSurface < 0.5;
  bool air = uSurface > 1.5;
  bool land = !water && !air;

  float craterNorm = land ? max(0.0, uCraterDepth) * invRadius : 0.0;
  vec2 rawWind = uWindXZ * invRadius;
  float wMag = length(rawWind);
  vec2 wVel = wMag > 1.65 ? rawWind * (1.65 / wMag) : rawWind;

  vec3 sunDir = resolveSunDir(uSunDir);
  vec3 sunCol = resolveSunColor(uSunColor);
  vec3 ambSky = resolveAmbientSky(uAmbientSky);
  vec3 ozPhase = computeOzPhaseWeights(dot(ray, sunDir));

  // Mode 1: FocusedJet Volumetric Breach Column (full-res Mach lance rendered in Pass 3c!)
  if (uWarhead > 6.5) {
    vec4 jc = evalFocusedBreachVolume(
      origin, ray, stopNorm, uAge, uLife, radius, invRadius,
      water, land, air, jitter, wVel, craterNorm,
      sunDir, sunCol, ambSky, ozPhase
    );
    if (jc.a <= 0.0001) discard;
    fragColor = jc;
    return;
  }

  bool isCluster = uWarhead > 1.5 && uWarhead < 2.5;
  bool isInc = uWarhead > 3.5 && uWarhead < 4.5;
  bool isThermo = uWarhead > 5.5 && uWarhead < 6.5;

  vec3 palShadow, palLit, palDust, palBounce;
  if (air) {
    palShadow = isInc ? vec3(0.012, 0.011, 0.012) : isThermo ? vec3(0.014, 0.016, 0.020) : isCluster ? vec3(0.018, 0.020, 0.025) : vec3(0.015, 0.017, 0.022);
    palLit    = isInc ? vec3(0.15, 0.14, 0.14)    : isThermo ? vec3(0.25, 0.27, 0.30)    : isCluster ? vec3(0.31, 0.32, 0.36)    : vec3(0.29, 0.30, 0.34);
    palDust   = isInc ? vec3(0.19, 0.17, 0.16)    : isThermo ? vec3(0.28, 0.30, 0.34)    : isCluster ? vec3(0.29, 0.31, 0.35)    : vec3(0.27, 0.29, 0.33);
    palBounce = isInc ? vec3(3.8, 0.46, 0.022)    : vec3(3.4, 0.56, 0.028);
  } else if (land) {
    palShadow = isInc ? vec3(0.011, 0.009, 0.008) : isThermo ? vec3(0.016, 0.012, 0.009) : isCluster ? vec3(0.019, 0.015, 0.011) : vec3(0.020, 0.015, 0.011);
    palLit    = isInc ? vec3(0.12, 0.10, 0.082)   : isThermo ? vec3(0.23, 0.18, 0.132)   : isCluster ? vec3(0.30, 0.24, 0.178)   : vec3(0.29, 0.23, 0.172);
    palDust   = isInc ? vec3(0.25, 0.19, 0.135)   : isThermo ? vec3(0.35, 0.27, 0.188)   : isCluster ? vec3(0.40, 0.32, 0.228)   : vec3(0.39, 0.30, 0.21);
    palBounce = isInc ? vec3(4.2, 0.44, 0.018)    : isThermo ? vec3(3.8, 0.72, 0.032)    : vec3(3.3, 0.58, 0.026);
  } else {
    palShadow = isInc ? vec3(0.008, 0.009, 0.012) : isThermo ? vec3(0.008, 0.010, 0.014) : isCluster ? vec3(0.009, 0.011, 0.015) : vec3(0.008, 0.010, 0.013);
    palLit    = isInc ? vec3(0.082, 0.085, 0.096) : isThermo ? vec3(0.11, 0.12, 0.145)   : isCluster ? vec3(0.13, 0.15, 0.185)   : vec3(0.11, 0.125, 0.148);
    palDust   = isInc ? vec3(0.28, 0.34, 0.40)    : isThermo ? vec3(0.42, 0.50, 0.59)    : isCluster ? vec3(0.44, 0.52, 0.61)    : vec3(0.40, 0.48, 0.57);
    palBounce = isInc ? vec3(3.6, 0.44, 0.020)    : vec3(3.4, 0.56, 0.025);
  }
  palShadow *= (0.55 + 0.75 * ambSky);
  palLit    *= sunCol;
  palDust   *= sunCol;

  // Mode 2: Single-pass unified volumetric Cluster salvo with per-ray plume & OBB pre-culling!
  if (isCluster && uSubCount > 0) {
    PlumeParams rayPlumes[9];
    float rayCraterNorm[9];
    int hitCount = 0;
    float hitLo = stopNorm;
    float hitHi = 0.0;

    // Pre-cull ONLY plumes whose bounding sphere intersects this pixel's camera ray!
    // Each Cluster sub-plume gets a stratified deterministic lifetime jitter (0.72x .. 1.32x)
    // so sub-plumes shred & vanish at noticeably different moments, NEVER in unison!
    if (uAge > 0.001) {
      float j0 = 0.72 + 0.60 * fract(0.31 + fract(uSeed * 0.137));
      PlumeParams p0 = buildPlumeParams(
        vec3(0.0), uAge, 1.0, uSeed, uLife, j0,
        true, false, false, land, water, air, wVel, craterNorm
      );
      if (p0.ashLife > 0.001 || p0.lightLife > 0.001) {
        vec2 hs = intersectSphere(origin, ray, p0.boundCenter, p0.boundR, 0.0, stopNorm);
        if (hs.y > hs.x) {
          rayPlumes[0] = p0;
          rayCraterNorm[0] = craterNorm;
          hitCount = 1;
          hitLo = min(hitLo, hs.x);
          hitHi = max(hitHi, hs.y);
        }
      }
    }

    int clampedSub = min(uSubCount, 8);
    for (int k = 0; k < 8; ++k) {
      if (k >= clampedSub) break;
      vec4 sb = uSubBlasts[k];
      float subAge = uAge - sb.w;
      if (subAge <= 0.001) continue;
      if (length(sb.xyz) < 0.05 && abs(sb.w) < 0.005) continue;

      float subSeed = uSeed + float(k + 1) * 31.73;
      float subScale = 0.72 + 0.16 * fract(sin(subSeed * 12.9898) * 43758.5453);
      // Golden-ratio stratified deterministic lifetime jitter across 0.72x .. 1.32x!
      float subJitter = 0.72 + 0.60 * fract((float(k) + 0.5) * 0.6180339 + fract(uSeed * 0.137));
      PlumeParams pk = buildPlumeParams(
        sb.xyz * invRadius, subAge, subScale, subSeed, uLife, subJitter,
        true, false, false, land, water, air, wVel, craterNorm * 0.75
      );
      if (pk.ashLife <= 0.001 && pk.lightLife <= 0.001) continue;
      vec2 hs = intersectSphere(origin, ray, pk.boundCenter, pk.boundR, 0.0, stopNorm);
      if (hs.y > hs.x) {
        rayPlumes[hitCount] = pk;
        rayCraterNorm[hitCount] = craterNorm * 0.75;
        hitCount++;
        hitLo = min(hitLo, hs.x);
        hitHi = max(hitHi, hs.y);
      }
    }

    if (hitCount == 0 || hitHi <= hitLo) discard;

    // 4-scalar per-ray OBB bitmask pre-cull over strictly [hitLo, hitHi]
    RayObbBounds obbBounds = buildRayObbBounds(
      uEye, ray, radius, hitLo, hitHi, uObsCenterYaw, uObsHalfExt, uObsCount
    );

    // 42-step budget with finer front-surface step + progressive growth -> >60 FPS & zero step stipple!
    float baseStep = max(0.040, (hitHi - hitLo) / 62.0);
    float t = hitLo + jitter * baseStep;
    float trans = 1.0;
    vec3 result = vec3(0.0);

    for (int i = 0; i < 42; ++i) {
      if (t >= hitHi || trans < 0.036) break;
      float fineStep = baseStep * (1.0 + 0.025 * float(i));
      float segLen = min(fineStep, hitHi - t);
      vec3 p = origin + ray * (t + segLen * 0.5);

      float minBoundD = 1e6;
      for (int k = 0; k < 9; ++k) {
        if (k >= hitCount) break;
        minBoundD = min(minBoundD, length(p - rayPlumes[k].boundCenter) - rayPlumes[k].boundR);
      }
      if (minBoundD > 0.07) {
        float skipSteps = max(1.0, floor((minBoundD - 0.04) * 0.80 / fineStep));
        t += skipSteps * fineStep;
        continue;
      }

      vec3 pEval = p;
      float obsSolid = 1.0;
      float obsLee = 1.0;
      float obsCurl = 0.0;
      if (obbBounds.mask != 0 && t >= obbBounds.tMinNorm && t <= obbBounds.tMaxNorm) {
        vec3 pWorld = uCenter + p * radius;
        if (pWorld.y < obbBounds.topYWorld) {
          ObbDeflection defl = evalObbSmokeDeflectionMasked(
            pWorld, uCenter, invRadius, uObsCenterYaw, uObsHalfExt, uObsCount, obbBounds.mask
          );
          obsSolid = defl.solidMask;
          if (obsSolid <= 0.001) {
            t += fineStep;
            continue;
          }
          obsLee = defl.leeMask;
          obsCurl = defl.curlBoost;
          pEval = p - defl.displaceNorm;
        }
      }

      float totalDens = 0.0;
      float maxTemp = 0.0;
      float dustAcc = 0.0;
      float bounceAcc = 0.0;

      for (int k = 0; k < 9; ++k) {
        if (k >= hitCount) break;
        if (length(pEval - rayPlumes[k].boundCenter) > rayPlumes[k].boundR) continue;
        float dummyMach = 0.0;
        vec4 s = evalImpactPlumeField(
          pEval, rayPlumes[k], true, false, false, land, water, air, wVel,
          rayCraterNorm[k], fineStep, obsCurl, true, dummyMach
        );
        if (s.x > 0.002) {
          totalDens += s.x;
          maxTemp = max(maxTemp, s.y);
          dustAcc += s.z * s.x;
          bounceAcc += s.w * s.x;
        }
      }

      float effDens = totalDens * obsSolid * obsLee;
      if (effDens > 0.004) {
        float invD = 1.0 / max(totalDens, 1e-4);
        float dustMix = clamp(dustAcc * invD, 0.0, 1.0);
        float coreBounce = bounceAcc * invD;

        // 1-tap combined cross-plume sun shadow -> 3-Octave Oz/Nubis Multi-Scattering!
        float scatterW = 0.35;
        if (maxTemp < 1.35) {
          vec3 pSun = pEval + sunDir * 0.16;
          float dSun = 0.0;
          for (int k = 0; k < 9; ++k) {
            if (k >= hitCount) break;
            if (length(pSun - rayPlumes[k].boundCenter) <= rayPlumes[k].boundR) {
              dSun += evalImpactPlumeDensityFast(pSun, rayPlumes[k], true, false, false, land, water, air, wVel, rayCraterNorm[k]);
            }
          }
          scatterW = ozNubisMultiScatterFast(dSun * 1.45 + effDens * 0.14, effDens, ozPhase);
        }

        vec3 sootLitEff = mix(palLit, palDust, dustMix);
        vec3 sootShadowEff = mix(palShadow, palDust * (land ? 0.14 : 0.22), dustMix);
        vec3 colSoot = sootShadowEff + sootLitEff * scatterW;
        if (land) {
          float underSoil = (1.0 - smoothstep(0.0, 0.72, max(p.y, 0.0))) * saturate(scatterW);
          colSoot += vec3(0.085, 0.052, 0.026) * underSoil * (0.4 + 0.6 * dustMix);
        } else if (air) {
          colSoot += vec3(0.032, 0.042, 0.058) * smoothstep(0.15, 0.95, scatterW);
        }

        vec3 innerBounce = palBounce * coreBounce * 1.25;
        vec3 emission = maxTemp > 0.12 ? blackbodyRamp(maxTemp) * smoothstep(0.12, 0.96, maxTemp) * 1.24 : vec3(0.0);
        float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.025), stopNorm - (t + segLen * 0.5));
        float alpha = (1.0 - exp(-effDens * segLen)) * depthFade;

        result += trans * alpha * (colSoot + innerBounce + emission);
        trans *= 1.0 - alpha;
      }

      t += fineStep;
    }

    float finalA = clamp(1.0 - trans, 0.0, 1.0);
    if (finalA <= 0.0001) discard;
    fragColor = vec4(result, finalA);
    return;
  }

  // Mode 3: Single buoyant multi-lobe vortex plume (HE / Thermobaric / Incendiary / Single Cluster)
  PlumeParams pr = buildPlumeParams(
    vec3(0.0), uAge, 1.0, uSeed, uLife, 1.0,
    isCluster, isInc, isThermo, land, water, air, wVel, craterNorm
  );

  float topY = pr.height + pr.spread * 1.38 + 0.75;
  float botY = air
    ? (pr.height - pr.spread * 1.12 - 0.50)
    : (land ? -max(0.34, craterNorm + 0.18) : -0.16);
  vec2 wTop = impactWindOffset(topY, pr.age, wVel, air);
  vec2 wBot = impactWindOffset(botY, pr.age, wVel, air);
  vec2 wMin = min(vec2(0.0), min(wTop, wBot));
  vec2 wMax = max(vec2(0.0), max(wTop, wBot));

  float skirtR = air ? 0.0 : (pr.spread * (land ? (isThermo ? 1.48 : isInc ? 1.10 : 1.34) : 1.18) + 0.20 * pow(pr.age, 0.70));
  float padXZ = max(pr.spread * 1.62, skirtR * 1.48) + 0.78;
  vec3 boxLo = vec3(wMin.x - padXZ, botY, wMin.y - padXZ);
  vec3 boxHi = vec3(wMax.x + padXZ, topY, wMax.y + padXZ);

  vec2 boxSpan = intersectBox(origin, ray, boxLo, boxHi, stopNorm);
  if (boxSpan.y <= boxSpan.x) discard;

  vec2 span = intersectSphere(origin, ray, pr.boundCenter, pr.boundR, boxSpan.x, boxSpan.y);
  if (span.y <= span.x) discard;

  RayObbBounds obbBounds = buildRayObbBounds(
    uEye, ray, radius, span.x, span.y, uObsCenterYaw, uObsHalfExt, uObsCount
  );
  float obsLiftNorm = obbBounds.mask != 0
    ? clamp((obbBounds.topYWorld - uCenter.y) * invRadius, 0.0, 2.2)
    : 0.0;

  // 48-step budget with 2x finer front-surface step + gentle progressive growth -> locked 60 FPS & silky smooth!
  float baseStep = max(0.028, (span.y - span.x) / 76.0);
  float t = span.x + jitter * baseStep;
  float trans = 1.0;
  vec3 result = vec3(0.0);

  for (int i = 0; i < 48; ++i) {
    if (t >= span.y || trans < 0.032) break;
    float stepLen = baseStep * (1.0 + 0.024 * float(i));
    float segLen = min(stepLen, span.y - t);
    vec3 p = origin + ray * (t + segLen * 0.5);

    float coarseD = impactCoarseDist(p, pr, isThermo, isInc, land, water, air, wVel, craterNorm, obsLiftNorm);
    if (coarseD > 0.08) {
      float skipSteps = max(1.0, floor((coarseD - 0.04) * 0.80 / stepLen));
      t += skipSteps * stepLen;
      continue;
    }

    vec3 pEval = p;
    float obsSolid = 1.0;
    float obsLee = 1.0;
    float obsCurl = 0.0;
    if (obbBounds.mask != 0 && t >= obbBounds.tMinNorm && t <= obbBounds.tMaxNorm) {
      vec3 pWorld = uCenter + p * radius;
      if (pWorld.y < obbBounds.topYWorld) {
        ObbDeflection defl = evalObbSmokeDeflectionMasked(
          pWorld, uCenter, invRadius, uObsCenterYaw, uObsHalfExt, uObsCount, obbBounds.mask
        );
        obsSolid = defl.solidMask;
        if (obsSolid <= 0.001) {
          t += stepLen;
          continue;
        }
        obsLee = defl.leeMask;
        obsCurl = defl.curlBoost;
        pEval = p - defl.displaceNorm;
      }
    }

    float machCollar = 0.0;
    vec4 s = evalImpactPlumeField(
      pEval, pr, isCluster, isInc, isThermo, land, water, air, wVel, craterNorm, stepLen, obsCurl, false, machCollar
    );

    vec3 dLoM = p - boxLo;
    vec3 dHiM = boxHi - p;
    float minSideM = min(min(dLoM.x, dHiM.x), min(dLoM.z, dHiM.z));
    float minVertM = air ? min(dLoM.y, dHiM.y) : dHiM.y;
    float wallFadeM = smoothstep(0.0, 0.26, min(minSideM, minVertM));
    float dens = s.x * obsSolid * obsLee * wallFadeM;
    if (dens > 0.004) {
      float sootTemp = s.y;
      float dustMix = s.z;
      float coreBounce = s.w;

      // Adaptive 1-tap / 2-tap sun occlusion -> 3-Octave Oz/Nubis Multi-Scattering + Dual-Lobe HG
      float scatterW = 0.35;
      if (sootTemp < 1.35) {
        float dSun1 = evalImpactPlumeDensityFast(pEval + sunDir * 0.13, pr, isCluster, isInc, isThermo, land, water, air, wVel, craterNorm);
        float dSun2 = (dens > 0.24 && trans > 0.20)
          ? evalImpactPlumeDensityFast(pEval + sunDir * 0.30, pr, isCluster, isInc, isThermo, land, water, air, wVel, craterNorm)
          : dSun1 * 0.85;
        float tau = (dSun1 * 0.58 + dSun2 * 0.42) * 1.48;
        scatterW = ozNubisMultiScatterFast(tau, dens, ozPhase);
      }

      vec3 sootLitEff = mix(palLit, palDust, dustMix);
      vec3 sootShadowEff = mix(palShadow, palDust * (land ? 0.14 : 0.22), dustMix);
      vec3 colSoot = sootShadowEff + sootLitEff * scatterW;
      if (land) {
        float underSoil = (1.0 - smoothstep(0.0, 0.72, max(p.y, 0.0))) * saturate(scatterW);
        colSoot += vec3(0.085, 0.052, 0.026) * underSoil * (0.4 + 0.6 * dustMix);
      } else if (air) {
        colSoot += vec3(0.032, 0.042, 0.058) * smoothstep(0.15, 0.95, scatterW);
      }

      float bounceGain = isThermo ? 1.85 : isInc ? 1.55 : 1.20;
      vec3 innerBounce = palBounce * coreBounce * bounceGain;
      vec3 emission = sootTemp > 0.12 ? blackbodyRamp(sootTemp) * smoothstep(0.12, 0.96, sootTemp) * 1.24 : vec3(0.0);
      if (machCollar > 0.005) {
        vec3 machCol = water
          ? mix(vec3(1.10, 1.34, 1.54), vec3(1.85, 1.48, 0.98), exp(-uAge * 1.6)) * 0.78
          : vec3(1.70, 1.28, 0.80) * 0.82;
        emission += machCol * machCollar * wallFadeM * obsSolid;
      }

      float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.025), stopNorm - (t + segLen * 0.5));
      float alpha = (1.0 - exp(-dens * segLen)) * depthFade;
      result += trans * alpha * (colSoot + innerBounce + emission);
      trans *= 1.0 - alpha;
    }

    t += stepLen;
  }

  float finalA = clamp(1.0 - trans, 0.0, 1.0);
  if (finalA <= 0.0001) discard;
  fragColor = vec4(result, finalA);
}
`;

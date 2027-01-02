// 100% GPU Polar Disc Storm Ocean (5,800 m radius, 35,201 verts, ZERO 90-degree horizon corners!)
// Evaluates 8 incommensurate wind-fan Gerstner swells (Nyquist band-limited), 6 Nuclear waves,
// 8 Impact waves, PressureFront, 6 SplashCrowns, DDG-51 Kelvin V-wake + conformal hull-SDF
// waterline foam, 3D OBB Sea Wave Cliff Reflection (1.8x) & Leeward Diffraction Wake, and
// 3D OBB radial blast-light shadows purely on the GPU.

import * as THREE from 'three';
import {
  GERSTNER_WAVES,
  IMPACT_WAVE_CONSTANTS,
  NUCLEAR_WAVE_CONSTANTS,
  clamp,
} from './explosion_math.js?v=23';
import { OBB_DIFFRACTION_GLSL, STORM_SKY_GLSL } from './shaders.js?v=23';

export const MAX_GPU_NUC_WAVES = 6;
export const MAX_GPU_IMP_WAVES = 8;
export const MAX_GPU_SPLASH_CROWNS = 6;
export const MAX_GPU_OBSTACLES = 8;

// Build GLSL constant vec4/vec3 arrays matching explosion_math.js GERSTNER_WAVES 1:1
// (plain vec arrays guarantee 100% ANGLE/Metal WebGL2 GLSL 300 es compatibility)
const GERSTNER_DIR_KO_INIT = GERSTNER_WAVES.map(
  (w) => `  vec4(${w.nx.toFixed(6)}, ${w.nz.toFixed(6)}, ${w.k.toFixed(6)}, ${w.omega.toFixed(6)})`
).join(',\n');

const GERSTNER_AMP_QP_INIT = GERSTNER_WAVES.map(
  (w) => `  vec3(${w.amp.toFixed(6)}, ${w.qi.toFixed(6)}, ${w.phase.toFixed(6)})`
).join(',\n');

// ============================================================================
// Shared GPU Ocean Wave Evaluation GLSL (imported by sea_environment.js so
// wave-conformed cliff surf collars ride the EXACT same wave heightfield!)
// ============================================================================
export const OCEAN_WAVE_GPU_GLSL = /* glsl */ `
const vec4 kGerstnerDirKO[8] = vec4[8](
${GERSTNER_DIR_KO_INIT}
);

const vec3 kGerstnerAmpQP[8] = vec3[8](
${GERSTNER_AMP_QP_INIT}
);

float gpuSmooth01(float t) {
  float c = clamp(t, 0.0, 1.0);
  return c * c * (3.0 - 2.0 * c);
}

float gpuFastExpNeg(float x) {
  if (x <= 0.0) return 1.0;
  if (x >= 12.0) return 0.0;
  float t = 1.0 + x * (0.25 + x * (0.03125 + x * 0.0026));
  float t2 = t * t;
  return 1.0 / (t2 * t2);
}

// 1:1 GPU port of pseudoAzimuthNoise in explosion_math.js
vec2 gpuPseudoAzimuthNoise(float nx, float nz, float dist, float phase) {
  float theta = atan(nz, nx);
  float w1 = sin(theta * 3.0 + phase * 1.13 + dist * 0.011);
  float w2 = cos(theta * 5.0 - phase * 0.87 + sin(theta * 2.0 + 0.4) * 1.15);
  float w3 = sin(theta * 7.0 + phase * 1.71 - dist * 0.019 + w1 * 0.65);
  float w4 = cos(theta * 11.0 - phase * 2.13 + w2 * 0.72 + dist * 0.027);
  float w5 = sin(theta * 17.0 + phase * 1.43 - w3 * 0.55);
  float value = w1 * 0.34 + w2 * 0.26 + w3 * 0.20 + w4 * 0.12 + w5 * 0.08;
  float deriv =
    cos(theta * 3.0 + phase * 1.13 + dist * 0.011) * 3.0 * 0.34 -
    sin(theta * 5.0 - phase * 0.87 + sin(theta * 2.0 + 0.4) * 1.15) * 5.0 * 0.26 +
    cos(theta * 7.0 + phase * 1.71 - dist * 0.019 + w1 * 0.65) * 7.0 * 0.20 -
    sin(theta * 11.0 - phase * 2.13 + w2 * 0.72 + dist * 0.027) * 11.0 * 0.12;
  return vec2(value, deriv);
}

// 2D horizontal bypass helper for sea waves wrapping laterally around cliffs & ship hulls
bool gpuCanSeeBypass2D(vec2 q, int axis, float sgn, vec2 h) {
  if (axis == 0) {
    return sgn * q.x >= h.x - 1e-4 || abs(q.y) >= h.y - 1e-4;
  }
  return sgn * q.y >= h.y - 1e-4 || abs(q.x) >= h.x - 1e-4;
}

float gpuBypassPath2D(vec2 oL, vec2 pL, int axis, float sgn, vec2 h) {
  if (!gpuCanSeeBypass2D(oL, axis, sgn, h) || !gpuCanSeeBypass2D(pL, axis, sgn, h)) {
    return 1e8;
  }
  vec2 c0 = axis == 0 ? vec2(sgn * h.x, clamp(oL.y, -h.y, h.y)) : vec2(clamp(oL.x, -h.x, h.x), sgn * h.y);
  vec2 c1 = axis == 0 ? vec2(sgn * h.x, clamp(pL.y, -h.y, h.y)) : vec2(clamp(pL.x, -h.x, h.x), sgn * h.y);
  return length(c0 - oL) + length(c1 - c0) + length(pL - c1);
}

struct SeaWaveDiffResult {
  float lagMeters;
  float transmission;
  float reflectionBoost;
  vec2 reflNormalXZ;
  float shadowMask;
};

// Exact GPU 3D OBB Sea Wave Cliff Reflection (1.8x) & Leeward Diffraction Wake
SeaWaveDiffResult evalGpuSeaWaveDiffraction(
  vec2 pXZ,
  vec2 oXZ,
  float frontR,
  float waveW,
  vec4 obsCenterYaw[8],
  vec4 obsHalfExt[8],
  int obsCount
) {
  SeaWaveDiffResult res;
  res.lagMeters = 0.0;
  res.transmission = 1.0;
  res.reflectionBoost = 0.0;
  res.reflNormalXZ = vec2(0.0);
  res.shadowMask = 0.0;

  float safeW = max(waveW, 4.0);
  for (int i = 0; i < 8; ++i) {
    if (i >= obsCount) break;
    vec2 h = obsHalfExt[i].xz;
    if (h.x < 0.1 || h.y < 0.1) continue;

    vec2 cXZ = obsCenterYaw[i].xz;
    float yaw = obsCenterYaw[i].w;
    float cs = cos(yaw);
    float sn = sin(yaw);

    vec2 dp = pXZ - cXZ;
    vec2 pL = vec2(dp.x * cs - dp.y * sn, dp.x * sn + dp.y * cs);
    vec2 doV = oXZ - cXZ;
    vec2 oL = vec2(doV.x * cs - doV.y * sn, doV.x * sn + doV.y * cs);

    vec2 q = abs(pL) - h;
    vec2 e = max(q, vec2(0.0));
    float outsideD = length(e);
    float insideD = min(max(q.x, q.y), 0.0);
    float sd2 = outsideD + insideD;

    vec2 nL;
    if (outsideD > 1e-4) {
      nL = (e / outsideD) * sign(pL);
    } else if (q.x >= q.y) {
      nL = vec2(pL.x >= 0.0 ? 1.0 : -1.0, 0.0);
    } else {
      nL = vec2(0.0, pL.y >= 0.0 ? 1.0 : -1.0);
    }

    vec2 seg = pL - oL;
    float segLen = length(seg);
    if (segLen < 1e-3) continue;

    // 2D horizontal ray-slab test against [-h, +h]
    vec2 safeSeg = mix(seg, vec2(1e-6), lessThan(abs(seg), vec2(1e-6)));
    vec2 invSeg = 1.0 / safeSeg;
    vec2 t0 = (-h - oL) * invSeg;
    vec2 t1 = ( h - oL) * invSeg;
    vec2 tMin = min(t0, t1);
    vec2 tMax = max(t0, t1);
    float tEnter = max(tMin.x, tMin.y);
    float tExit  = min(tMax.x, tMax.y);
    bool occluded = (tEnter < tExit) && (tEnter > 0.002) && (tEnter < 0.998) && (tExit > 0.002);

    if (occluded) {
      float best = 1e8;
      best = min(best, gpuBypassPath2D(oL, pL, 0, -1.0, h));
      best = min(best, gpuBypassPath2D(oL, pL, 0,  1.0, h));
      best = min(best, gpuBypassPath2D(oL, pL, 1, -1.0, h));
      best = min(best, gpuBypassPath2D(oL, pL, 1,  1.0, h));
      float lag = best < 1e7 ? max(0.0, best - segLen) : 0.0;
      float trans = clamp(0.30 + 0.70 / (1.0 + 1.65 * sqrt(lag / max(safeW * 0.45, 4.0))), 0.30, 1.0);
      res.lagMeters = max(res.lagMeters, lag);
      res.transmission = min(res.transmission, trans);
      res.shadowMask = max(res.shadowMask, clamp(1.0 - trans, 0.0, 1.0));
    } else if (sd2 >= -1.5 && sd2 < max(safeW * 1.45, 38.0)) {
      vec2 pFace = clamp(pL, -h, h);
      vec2 toB = oL - pFace;
      float dOB = length(toB);
      if (dOB > 1e-3) {
        float cosInc = dot(nL, toB / dOB);
        if (cosInc > 0.10) {
          float rRefl = dOB + max(sd2, 0.0);
          float kind = obsHalfExt[i].w;
          // Solid basalt cliff reflects up to +0.80x (1.80x total breaking surge!); ship hull +0.45x
          float coeff = (kind > 1.5) ? 0.45 : 0.80;
          float prox = exp(-max(sd2, 0.0) / max(safeW * 0.55, 12.0));
          float rq = (rRefl - frontR) / max(safeW * 0.65, 6.0);
          float reflPulse = exp(-rq * rq);
          float arrived = smoothstep(dOB - safeW * 0.75, dOB + safeW * 0.25, frontR);
          float waveGate = max(reflPulse, prox * arrived);
          float boost = pow(max(cosInc, 0.0), 1.25) * coeff * waveGate;
          if (boost > res.reflectionBoost) {
            res.reflectionBoost = clamp(boost, 0.0, 0.85);
            res.reflNormalXZ = vec2(nL.x * cs + nL.y * sn, -nL.x * sn + nL.y * cs);
          }
        }
      }
    }
  }
  return res;
}

struct GpuOceanEval {
  vec3 disp;
  vec2 slopeXZ;
  float foam;
  float load;
  float steepness;
  float waveShadow;
  float cliffReflect;
  float filteredVar;
};

GpuOceanEval evaluateGpuOceanSurfaceWithFootprint(
  vec2 xz,
  float timeSec,
  float windSpeed,
  float useBlastWaves,
  vec4 nucPos[6],
  vec4 nucParams[6],
  vec4 nucCrater[6],
  int nucCount,
  vec4 impPos[8],
  vec4 impParams[8],
  int impCount,
  vec4 pressureFront,
  float pressureStrength,
  vec4 splashPos[6],
  vec4 splashParams[6],
  int splashCount,
  vec4 shipPose,
  vec4 shipDim,
  vec4 obsCenterYaw[8],
  vec4 obsHalfExt[8],
  int obsCount,
  float vertexFootprint
) {
  GpuOceanEval outS;
  outS.disp = vec3(0.0);
  outS.slopeXZ = vec2(0.0);
  outS.foam = 0.0;
  outS.load = 0.0;
  outS.steepness = 0.0;
  outS.waveShadow = 0.0;
  outS.cliffReflect = 0.0;
  outS.filteredVar = 0.0;

  // Smooth distance taper keeps outer circular horizon rock-steady at 5,800 m
  float farDist = abs(xz.x) + abs(xz.y);
  float swellFade = 1.0 - smoothstep(780.0, 2230.0, farDist);

  // 1. Eight Incommensurate Wind-Fan Trochoidal Gerstner Swells
  //    (exact 1:1 match with CPU 5-pt buoyancy near ship, Nyquist band-limited on outer polar rings!)
  if (swellFade > 0.001) {
    float windNorm = clamp(windSpeed / 12.0, 0.35, 2.0);
    float ampScale = (0.72 + 0.38 * windNorm) * swellFade;
    float speedScale = 0.85 + 0.22 * windNorm;

    float dXdx = 1.0;
    float dXdz = 0.0;
    float dZdz = 1.0;
    float dYdx = 0.0;
    float dYdz = 0.0;
    float crestSum = 0.0;

    for (int i = 0; i < 8; ++i) {
      vec4 wA = kGerstnerDirKO[i]; // nx, nz, k, omega
      vec3 wB = kGerstnerAmpQP[i]; // amp, qi, phase
      float wNx = wA.x;
      float wNz = wA.y;
      float wK = wA.z;
      float wOmega = wA.w;
      float rawAmp = wB.x * ampScale;
      float freq = wK * 0.15915494; // 1.0 / (2.0 * PI) cycles per meter
      float nyq = vertexFootprint > 0.001 ? smoothstep(0.45, 0.14, freq * vertexFootprint) : 1.0;
      float rawSlope = wK * rawAmp;
      outS.filteredVar += rawSlope * rawSlope * 0.5 * (1.0 - nyq * nyq);
      if (nyq <= 0.001) continue;

      float amp = rawAmp * nyq;
      float q = min(wB.y * 0.65, 0.85 / (wK * max(rawAmp, 0.05) * 8.0 * 0.42));
      float ph = wK * (wNx * xz.x + wNz * xz.y) - wOmega * speedScale * timeSec + wB.z;
      float c = cos(ph);
      float s = sin(ph);
      float qA = q * amp;
      float wKa = wK * amp;

      outS.disp.x += qA * wNx * c;
      outS.disp.z += qA * wNz * c;
      outS.disp.y += amp * s;

      float sTerm = q * wKa * s;
      dXdx -= wNx * wNx * sTerm;
      dXdz -= wNx * wNz * sTerm;
      dZdz -= wNz * wNz * sTerm;

      float cTerm = wKa * c;
      dYdx += wNx * cTerm;
      dYdz += wNz * cTerm;

      if (s > 0.35) crestSum += (s - 0.35) * amp;
    }

    float jacobian = dXdx * dZdz - dXdz * dXdz;
    float compression = clamp((0.92 - jacobian) * 1.45, 0.0, 1.0);
    outS.steepness = clamp(crestSum * 0.62 + compression * 0.72, 0.0, 1.0);
    float invJac = 1.0 / max(0.45, jacobian);
    outS.slopeXZ = clamp(vec2(dYdx, dYdz) * (invJac * 0.82), vec2(-1.1), vec2(1.1));
    outS.foam = clamp(smoothstep(0.32, 0.78, compression + crestSum * 0.28) * swellFade * (0.45 + 0.55 * windNorm), 0.0, 0.88);
    outS.load = outS.steepness * 0.28;
  }

  // 2. Active Nuclear Wave Trains + 3D OBB Cliff Reflection (1.8x) & Leeward Diffraction
  if (useBlastWaves > 0.5 && nucCount > 0) {
    float accH = 0.0;
    vec2 accDisp = vec2(0.0);
    vec2 accSlope = vec2(0.0);
    float accFoam = 0.0;
    float accLoad = 0.0;

    for (int i = 0; i < 6; ++i) {
      if (i >= nucCount) break;
      if (nucParams[i].w < 0.5) continue;

      vec2 wOrig = nucPos[i].xy;
      float front = nucPos[i].z;
      float width = max(nucPos[i].w, 1.0);
      float invWidth = 1.0 / width;
      float amp = nucParams[i].x;
      float normAmp = nucParams[i].y;
      float age = nucParams[i].z;
      float craterAmp = nucCrater[i].x;
      float craterR = max(nucCrater[i].y, 1.0);
      float craterNorm = nucCrater[i].z;

      float outer = max(craterR * 1.18, front + width * 0.92);
      vec2 dVec = xz - wOrig;
      float d2 = dot(dVec, dVec);
      if (d2 >= outer * outer) continue;

      float dist = sqrt(d2);
      float invDist = dist > 0.001 ? 1.0 / dist : 0.0;
      vec2 nDir = dist > 0.001 ? dVec * invDist : vec2(1.0, 0.0);

      // Evaluate OBB sea-wave reflection (cliff 1.8x) & leeward diffraction wake
      SeaWaveDiffResult diff = evalGpuSeaWaveDiffraction(xz, wOrig, front, width, obsCenterYaw, obsHalfExt, obsCount);
      float effDist = dist + diff.lagMeters;
      outS.waveShadow = max(outS.waveShadow, diff.shadowMask);
      outS.cliffReflect = max(outS.cliffReflect, diff.reflectionBoost);

      float phase = age * 0.24 + wOrig.x * 0.037 + wOrig.y * 0.053;
      vec2 az = gpuPseudoAzimuthNoise(nDir.x, nDir.y, dist, phase);
      vec2 az2 = gpuPseudoAzimuthNoise(nDir.y, -nDir.x, dist * 1.35 + 17.0, -phase * 0.72 + 1.4);
      float lobe = az.x;
      float lobeDeriv = az.y;

      float localH = 0.0;
      float dispR = 0.0;
      float radSlope = 0.0;
      float angSlope = 0.0;
      float localFoam = 0.0;
      float localLoad = 0.0;

      // Scalloped cavitation crater + collapse lip
      if (craterAmp > 0.01 && dist < craterR * 1.2) {
        float warpedR = craterR * (0.94 + 0.16 * lobe);
        if (dist < warpedR) {
          float q = dist / max(1.0, warpedR);
          float rim = 1.0 - q * q;
          float cavity = rim * rim;
          float rebound = exp(-q * q * 18.0) * gpuSmooth01((age - 0.35) / 0.65) * 0.52;
          float lq = (q - 0.84) / 0.16;
          float lipBump = exp(-lq * lq) * (0.28 + 0.24 * max(0.0, az2.x));
          float chop = 0.08 * sin(q * 21.0 - age * 5.0 + az2.x * 2.8) * rim;
          localH += craterAmp * (-cavity * 1.15 + rebound + lipBump + chop);
          if (dist > 0.001) {
            float dCav = (-4.0 * q * rim) / max(1.0, warpedR);
            radSlope += craterAmp * (-1.15 * dCav + (lipBump * (-2.0 * lq / 0.16)) / max(1.0, warpedR));
          }
          localFoam = max(localFoam, craterNorm * clamp(lipBump * 1.85 + cavity * 0.55 + abs(chop) * 2.5, 0.0, 1.0));
        }
      }

      // Asymmetric steep-fronted breaking surge wall + leeward diffraction + windward reflection
      if (amp > 0.01) {
        float radialWarp = width * (0.17 * lobe + 0.06 * az2.x);
        float u = (front - (effDist - radialWarp)) * invWidth;
        if (u > -0.78 && u < 2.75) {
          float surgeFace = gpuSmooth01((u + 0.42) / 0.44);
          float surgeBack = gpuFastExpNeg(max(0.0, u - 0.02) * 1.48);
          float mainWall = surgeFace * surgeBack * (1.0 + 0.22 * gpuSmooth01(1.0 - abs(u - 0.02) / 0.26));
          float wakeEnv = gpuSmooth01((u - 0.24) / 0.42) * gpuFastExpNeg(max(0.0, u - 0.35) * 0.85);
          float wPhi = 5.4 * (u - 0.22) + 0.45 * sin(5.4 * (u - 0.22)) + az2.x * 1.45;
          float wakeChop = sin(wPhi) * 0.42 + sin(wPhi * 2.13 + az.x * 2.4) * 0.14;
          float wake = wakeEnv * wakeChop;
          float dd = (u + 0.42) / 0.28;
          float drawDown = -0.26 * exp(-dd * dd);
          float shape = mainWall * 1.18 + wake + drawDown;
          float sector = clamp(0.76 + 0.34 * lobe + 0.16 * az2.x, 0.40, 1.38);

          float ampMod = diff.transmission * (1.0 + diff.reflectionBoost);
          float hLoc = amp * sector * shape * ampMod;
          localH += hLoc;
          dispR += hLoc * 0.46 * (mainWall > 0.15 ? 1.0 : 0.35);

          float eps = 0.035;
          float u2 = u + eps;
          float wall2 = gpuSmooth01((u2 + 0.42) / 0.44) * gpuFastExpNeg(max(0.0, u2 - 0.02) * 1.48);
          float dd2 = (u2 + 0.42) / 0.28;
          float dDraw2 = -0.26 * exp(-dd2 * dd2);
          float wakeEnv2 = gpuSmooth01((u2 - 0.24) / 0.42) * gpuFastExpNeg(max(0.0, u2 - 0.35) * 0.85);
          float wPhi2 = 5.4 * (u2 - 0.22) + 0.45 * sin(5.4 * (u2 - 0.22)) + az2.x * 1.45;
          float shape2 = wall2 * 1.18 + wakeEnv2 * (sin(wPhi2) * 0.42 + sin(wPhi2 * 2.13 + az.x * 2.4) * 0.14) + dDraw2;
          float dShapeDu = (shape2 - shape) / eps;
          radSlope += amp * sector * (-dShapeDu * invWidth) * ampMod;
          if (dist > 0.001) {
            angSlope += amp * (0.34 * lobeDeriv * shape + sector * dShapeDu * (-0.17 * lobeDeriv)) * invDist * ampMod;
          }

          localLoad = normAmp * sector * clamp(mainWall * 1.15 + max(0.0, wake) * 0.65, 0.0, 1.3) * ampMod;
          float faceBreak = clamp((u + 0.28) / 0.32, 0.0, 1.0) * clamp(1.0 - (u - 0.16) / 0.46, 0.0, 1.0);
          float crestBreak = clamp((shape - 0.28) / 0.52, 0.0, 1.0);
          float wakeTurb = wakeEnv * clamp(0.45 + 0.55 * (az2.x * 0.6 + abs(wakeChop)), 0.0, 1.0) * 0.68;
          float irrFoam = clamp(0.60 + 0.45 * az2.x + 0.25 * lobe, 0.2, 1.2);
          float fBase = normAmp * sector * max(faceBreak * 0.96 * irrFoam, max(crestBreak * crestBreak * irrFoam, wakeTurb));
          localFoam = max(localFoam, clamp(fBase * diff.transmission + diff.reflectionBoost * normAmp * 0.95, 0.0, 1.0));
        }

        // Standing reflected clapotic crest surging back off basalt cliff face
        if (diff.reflectionBoost > 0.02) {
          float reflH = amp * diff.reflectionBoost * 0.42;
          localH += reflH;
          accSlope += diff.reflNormalXZ * (reflH * 0.055);
          localFoam = max(localFoam, clamp(diff.reflectionBoost * normAmp * 1.15, 0.0, 1.0));
          localLoad = max(localLoad, clamp(diff.reflectionBoost * normAmp * 1.2, 0.0, 1.3));
        }
      }

      accH += localH;
      accDisp += nDir * dispR;
      accSlope += vec2(radSlope * nDir.x - angSlope * nDir.y, radSlope * nDir.y + angSlope * nDir.x);
      accFoam = max(accFoam, localFoam);
      accLoad = max(accLoad, localLoad);
    }

    float maxH = ${NUCLEAR_WAVE_CONSTANTS.maxCombinedHeight.toFixed(2)};
    if (abs(accH) > maxH * 0.5) accH = maxH * tanh(accH / maxH);
    float maxS = ${NUCLEAR_WAVE_CONSTANTS.maxCombinedSlope.toFixed(2)};
    float sSq = dot(accSlope, accSlope);
    if (sSq > 0.01) {
      float sLen = sqrt(sSq);
      accSlope *= (maxS * tanh(sLen / maxS)) / sLen;
    }

    outS.disp.y += accH;
    outS.disp.xz += accDisp * 0.65;
    outS.slopeXZ += accSlope;
    outS.foam = max(outS.foam, accFoam);
    outS.load = max(outS.load, accLoad);
  }

  // 3. Active Impact Waves + OBB Cliff Reflection & Leeward Wake
  if (useBlastWaves > 0.5 && impCount > 0) {
    float impH = 0.0;
    vec2 impDisp = vec2(0.0);
    vec2 impSlope = vec2(0.0);
    float impFoam = 0.0;
    float impLifetime = ${IMPACT_WAVE_CONSTANTS.lifetime.toFixed(2)};
    float impSpeed = ${IMPACT_WAVE_CONSTANTS.speed.toFixed(2)};
    float impWidth = ${IMPACT_WAVE_CONSTANTS.width.toFixed(2)};
    float impBaseH = ${IMPACT_WAVE_CONSTANTS.height.toFixed(2)};

    for (int i = 0; i < 8; ++i) {
      if (i >= impCount) break;
      if (impParams[i].z < 0.5) continue;

      vec2 wOrig = impPos[i].xy;
      float age = impPos[i].z;
      float scale = impPos[i].w;
      float sScale = impParams[i].x;
      float craterStr = max(1.0, impParams[i].y);

      float waveWidth = impWidth * sScale * (1.0 + 0.38 * (age / impLifetime));
      float front = impSpeed * sScale * age;
      float outer = front + waveWidth * 1.45;
      vec2 dVec = xz - wOrig;
      float d2 = dot(dVec, dVec);
      if (d2 >= outer * outer) continue;

      float dist = sqrt(d2);
      vec2 nDir = dist > 1e-4 ? dVec / dist : vec2(1.0, 0.0);
      vec2 az = gpuPseudoAzimuthNoise(nDir.x, nDir.y, dist, age * 0.45 + wOrig.x * 0.11);

      SeaWaveDiffResult diff = evalGpuSeaWaveDiffraction(xz, wOrig, front, waveWidth, obsCenterYaw, obsHalfExt, obsCount);
      float effDist = dist + diff.lagMeters;
      outS.waveShadow = max(outS.waveShadow, diff.shadowMask);
      outS.cliffReflect = max(outS.cliffReflect, diff.reflectionBoost);

      float craterR = max(12.0, waveWidth * 1.45) * (0.85 + 0.35 * gpuSmooth01(age / 0.45));
      if (dist < craterR * 1.45) {
        float cLife = gpuSmooth01(age / 0.04) * exp(-age / 1.35);
        float cq = dist / max(1.0, craterR);
        float cAmp = impBaseH * scale * 2.15 * craterStr * cLife;
        if (cq < 1.0) {
          float rim = 1.0 - cq * cq;
          impH -= cAmp * rim * rim;
          if (dist > 1e-4) {
            impSlope += nDir * ((4.0 * cq * rim * cAmp) / craterR);
          }
          impFoam = max(impFoam, clamp(cLife * smoothstep(0.55, 0.96, cq) * 0.65, 0.0, 0.72));
        }
        float lq = (cq - 0.96) / 0.28;
        float lip = exp(-lq * lq) * (0.78 + 0.26 * az.x);
        impH += cAmp * 0.56 * lip;
        impFoam = max(impFoam, clamp(cLife * lip * 0.92, 0.0, 0.88));
      }

      float u = (front - (effDist - waveWidth * 0.16 * az.x)) / max(1.0, waveWidth);
      if (u > -0.82 && u < 2.2) {
        float radialFall = 1.0 / sqrt(1.0 + dist / max(5.0, waveWidth));
        float envTime = gpuSmooth01(age / 0.18) * gpuSmooth01((impLifetime - age) / 2.2);
        float sector = clamp(0.75 + 0.35 * az.x, 0.35, 1.35);
        float ampMod = diff.transmission * (1.0 + diff.reflectionBoost);
        float amp = impBaseH * 1.65 * scale * radialFall * envTime * sector * ampMod;

        float leadFace = gpuSmooth01((u + 0.42) / 0.40);
        float trailBack = gpuFastExpNeg(max(0.0, u - 0.02) * 1.65);
        float ripple = sin(u * 5.2 + az.x * 1.2) * 0.26 * gpuFastExpNeg(max(0.0, u) * 0.9);
        float shape = leadFace * trailBack * 1.25 + ripple * gpuSmooth01(u + 0.1);
        float hLoc = amp * shape;
        impH += hLoc;
        impDisp += nDir * (hLoc * 0.35);

        float slopeMag = (amp * (shape - ripple * 0.5) * 0.65) / max(2.0, waveWidth);
        impSlope += nDir * (slopeMag * (u < 0.0 ? -2.2 : 0.9));
        if (shape > 0.16) {
          impFoam = max(impFoam, clamp(((shape - 0.14) / 0.62) * envTime * sector * diff.transmission + diff.reflectionBoost * 0.72, 0.0, 0.95));
        }
      }
    }

    outS.disp.y += impH;
    outS.disp.xz += impDisp * 0.55;
    outS.slopeXZ += impSlope;
    outS.foam = max(outS.foam, impFoam);
    outS.load = max(outS.load, clamp(abs(impH) / 1.4, 0.0, 0.95));
  }

  // 4. Shockwave Pressure-Front Water Skim Depression
  if (useBlastWaves > 0.5 && pressureStrength > 0.001 && pressureFront.z > 0.5 && pressureFront.w > 0.5) {
    vec2 dVec = xz - pressureFront.xy;
    float outer = pressureFront.z + pressureFront.w * 2.2;
    float inner = max(0.0, pressureFront.z - pressureFront.w * 2.2);
    float d2 = dot(dVec, dVec);
    if (d2 <= outer * outer && d2 >= inner * inner) {
      float dist = sqrt(d2);
      vec2 nDir = dist > 0.001 ? dVec / dist : vec2(1.0, 0.0);
      float q = (dist - pressureFront.z) / pressureFront.w;
      float dip = -0.85 * exp(-q * q);
      float rimQ = (dist - (pressureFront.z + pressureFront.w * 0.65)) / (pressureFront.w * 0.6);
      float rim = 0.55 * exp(-rimQ * rimQ);
      outS.disp.y += (dip + rim) * pressureStrength;
      float dH = (((-2.0 * q) / pressureFront.w) * dip + ((-2.0 * rimQ) / (pressureFront.w * 0.6)) * rim) * pressureStrength;
      outS.slopeXZ += nDir * dH;
      outS.foam = max(outS.foam, clamp(exp(-rimQ * rimQ) * pressureStrength * 0.65, 0.0, 0.92));
    }
  }

  // 5. Dynamic Splash Crowns (up to 6 active)
  if (splashCount > 0) {
    for (int i = 0; i < 6; ++i) {
      if (i >= splashCount) break;
      if (splashParams[i].w < 0.5) continue;
      vec2 sOrig = splashPos[i].xy;
      float age = splashPos[i].z;
      float life = max(splashPos[i].w, 0.01);
      float radius = splashParams[i].x;
      float peakH = splashParams[i].y;
      float t = clamp(age / life, 0.0, 1.0);
      float ringR = radius * (0.35 + 1.05 * sqrt(t));
      float thick = max(2.2, radius * (0.28 + 0.16 * t));
      float maxR = ringR + thick * 2.2;
      vec2 dVec = xz - sOrig;
      float d2 = dot(dVec, dVec);
      if (d2 > maxR * maxR) continue;
      float dist = sqrt(d2);
      vec2 nDir = dist > 0.001 ? dVec / dist : vec2(1.0, 0.0);
      float q = (dist - ringR) / thick;
      float envTime = clamp(age / 0.08, 0.0, 1.0) * pow(max(1.0 - t, 0.0), 1.45);
      float crown = exp(-q * q);
      float h = peakH * 0.42 * crown * envTime;
      float cavity = 0.0;
      if (dist < ringR * 0.92) {
        float cq = dist / max(ringR * 0.92, 1.0);
        float rim = 1.0 - cq * cq;
        cavity = -peakH * 0.28 * rim * rim * envTime * (1.0 - t);
      }
      outS.disp.y += h + cavity;
      outS.slopeXZ += nDir * (h * (-2.0 * q / thick));
      outS.foam = max(outS.foam, clamp(crown * envTime * 1.15, 0.0, 1.0));
    }
  }

  // 6. DDG-51 Kelvin V-Wake Divergent Waves & Stern Wash
  if (shipDim.z > 0.5 && shipPose.w > 0.1) {
    float hd = shipPose.z;
    float spd = clamp(shipPose.w, 0.0, 30.0);
    float halfLen = max(shipDim.x, 4.0);
    float halfBeam = max(shipDim.y, 1.5);
    vec2 fwd = vec2(sin(hd), cos(hd));
    vec2 rgt = vec2(cos(hd), -sin(hd));
    vec2 dShip = xz - shipPose.xy;
    float along = dot(dShip, fwd);
    float across = dot(dShip, rgt);
    float absAcross = abs(across);

    float aftDist = halfLen * 0.88 - along;
    if (aftDist > 0.0 && aftDist < 240.0) {
      float armCenter = halfBeam * 0.55 + aftDist * 0.35355339;
      float armWidth = 2.6 + aftDist * 0.072;
      float fade = exp(-aftDist / 135.0) * clamp(spd / 9.0, 0.15, 1.25);
      float armDist = (absAcross - armCenter) / armWidth;
      float armEnv = exp(-armDist * armDist);
      float wavePhase = aftDist * 0.42 - timeSec * (2.6 + spd * 0.22);
      float cuspH = armEnv * (0.36 + 0.28 * cos(wavePhase)) * fade;
      float dCuspAcross = cuspH * ((-2.0 * armDist) / armWidth) * (across >= 0.0 ? 1.0 : -1.0);

      float sternDist = -halfLen * 0.85 - along;
      float sternFoam = 0.0;
      if (sternDist > 0.0 && sternDist < 180.0) {
        float propW = halfBeam * (0.58 + sternDist * 0.018);
        float pq = absAcross / max(propW, 0.5);
        sternFoam = exp(-pq * pq) * exp(-sternDist / 95.0) * 0.72 * clamp(spd / 9.0, 0.15, 1.25);
      }

      outS.disp.y += cuspH;
      outS.slopeXZ += rgt * dCuspAcross;
      outS.foam = max(outS.foam, max(armEnv * fade * 0.76, sternFoam));
    }
  }

  outS.foam = clamp(outS.foam, 0.0, 1.0);
  outS.load = clamp(outS.load, 0.0, 1.0);
  return outS;
}

// Backward-compatible 21-arg entry point used by CLIFF_SURF_GPU_VS (sea_environment.js)
GpuOceanEval evaluateGpuOceanSurface(
  vec2 xz,
  float timeSec,
  float windSpeed,
  float useBlastWaves,
  vec4 nucPos[6],
  vec4 nucParams[6],
  vec4 nucCrater[6],
  int nucCount,
  vec4 impPos[8],
  vec4 impParams[8],
  int impCount,
  vec4 pressureFront,
  float pressureStrength,
  vec4 splashPos[6],
  vec4 splashParams[6],
  int splashCount,
  vec4 shipPose,
  vec4 shipDim,
  vec4 obsCenterYaw[8],
  vec4 obsHalfExt[8],
  int obsCount
) {
  return evaluateGpuOceanSurfaceWithFootprint(
    xz, timeSec, windSpeed, useBlastWaves,
    nucPos, nucParams, nucCrater, nucCount,
    impPos, impParams, impCount,
    pressureFront, pressureStrength,
    splashPos, splashParams, splashCount,
    shipPose, shipDim,
    obsCenterYaw, obsHalfExt, obsCount,
    0.0
  );
}
`;

// ============================================================================
// 100% GPU Polar Disc Ocean Vertex & Fragment Shaders
// ============================================================================
export const OCEAN_GPU_VS = /* glsl */ `
precision highp float;
precision highp int;

in float aFoot;

uniform float uTime;
uniform vec3 uEye;
uniform float uWindSpeed;
uniform float uUseBlastWaves;

uniform vec4 uNucWavesPos[6];    // x, z, front, sampleWidth
uniform vec4 uNucWavesParams[6]; // amplitude, normalizedAmplitude, age, active
uniform vec4 uNucWavesCrater[6]; // craterAmplitude, craterRadius, craterNorm, lengthScale
uniform int uNucWaveCount;

uniform vec4 uImpWavesPos[8];    // x, z, age, scale
uniform vec4 uImpWavesParams[8]; // spatialScale, craterStrength, active, 0
uniform int uImpWaveCount;

uniform vec4 uPressureFront;     // x, z, frontRadius, width
uniform float uPressureStrength;

uniform vec4 uSplashPos[6];      // x, z, age, lifetime
uniform vec4 uSplashParams[6];   // radius, peakHeight, strength, active
uniform int uSplashCount;

uniform vec4 uShipPose;          // x, z, headingRad, speedMps
uniform vec4 uShipDim;           // halfLength, halfBeam, visible, 0

uniform vec4 uObsCenterYaw[8];   // xyz = center, w = yaw
uniform vec4 uObsHalfExt[8];     // xyz = halfExtents, w = kind (1=cliff, 2=ship)
uniform int uObsCount;

out vec3 vWorldPos;
out vec2 vWorldXZ;
out vec3 vNormal;
out float vFoam;
out float vWaveLoad;
out float vSteepness;
out float vWaveShadow;
out float vCliffReflect;
out float vFoot;
out float vMacroVar;

${OCEAN_WAVE_GPU_GLSL}

void main() {
  // Keep inner 0..1,400 m world-anchored (zero vertex swimming on waves/ship/cliff) while
  // smoothly sliding outer 5,800 m circular horizon rings with uEye.xz so edge is unreachable!
  float restR = length(position.xz);
  float horizonFollow = smoothstep(1400.0, 4400.0, restR);
  vec2 baseXZ = position.xz + uEye.xz * horizonFollow;

  GpuOceanEval ev = evaluateGpuOceanSurfaceWithFootprint(
    baseXZ,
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
    uPressureFront,
    uPressureStrength,
    uSplashPos,
    uSplashParams,
    uSplashCount,
    uShipPose,
    uShipDim,
    uObsCenterYaw,
    uObsHalfExt,
    uObsCount,
    aFoot
  );

  vec3 wp = vec3(baseXZ.x + ev.disp.x, ev.disp.y, baseXZ.y + ev.disp.z);
  vWorldPos = wp;
  vWorldXZ = wp.xz;
  vNormal = normalize(vec3(-ev.slopeXZ.x, 1.0, -ev.slopeXZ.y));
  vFoam = ev.foam;
  vWaveLoad = ev.load;
  vSteepness = ev.steepness;
  vWaveShadow = ev.waveShadow;
  vCliffReflect = ev.cliffReflect;
  vFoot = aFoot;
  vMacroVar = ev.filteredVar;

  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const OCEAN_GPU_FS = /* glsl */ `
precision highp float;
precision highp int;

in vec3 vWorldPos;
in vec2 vWorldXZ;
in vec3 vNormal;
in float vFoam;
in float vWaveLoad;
in float vSteepness;
in float vWaveShadow;
in float vCliffReflect;
in float vFoot;
in float vMacroVar;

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
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform float uBlastRadius;
uniform vec2 uWindXZ;
uniform float uWindSpeed;
uniform sampler2D uFoamTex;
uniform float uFogDensity;
uniform float uRainIntensity;
uniform float uRainPhase;
uniform float uMarineAerosol;
uniform vec4 uShipPose;          // x, z, headingRad, speedMps
uniform vec4 uShipDim;           // halfLength, halfBeam, visible, 0
uniform vec4 uObsCenterYaw[8];
uniform vec4 uObsHalfExt[8];
uniform int uObsCount;

${STORM_SKY_GLSL}
${OBB_DIFFRACTION_GLSL}

// Mood-aware sky evaluation (Day = 100% bit-identical to evalStormSkyWeather;
// Dusk = warm golden-copper rim sky; Night = deep moonlit indigo-charcoal sky + full blast bounce)
vec3 evalOceanMoodSky(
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

vec3 evalOceanMicroNormal(
  vec2 worldXZ,
  vec3 macroN,
  float timeSec,
  vec2 windDir,
  float windFactor,
  float dist,
  float leeCalm,
  float vertFoot,
  float macroVar,
  out float crestChop,
  out float toksvigVar
) {
  // True footprint Nyquist band-limiting using fwidth(worldXZ) + polar ring spacing
  vec2 fwXZ = fwidth(worldXZ);
  float fx = length(dFdx(worldXZ));
  float fz = length(dFdy(worldXZ));
  float maxPx = max(max(fx, fz), length(fwXZ) * 0.5);
  float geomPx = sqrt(max(fx * fz, 1e-6));
  float pxFoot = max(mix(geomPx, maxPx, 0.72), 0.02);
  float broadFoot = max(pxFoot, vertFoot * 0.14);

  // Low-frequency two-component domain warp destroys ALL grid periodicity from camY=290m & Overview!
  vec2 warpDrift = windDir * (timeSec * 0.04);
  vec3 warpA = seaGradNoiseD(worldXZ * 0.011 + warpDrift);
  vec3 warpB = seaGradNoiseD(worldXZ * 0.017 + vec2(-windDir.y, windDir.x) * (timeSec * 0.022) + vec2(31.7, -19.4));
  vec2 warpedXZ = worldXZ + vec2(warpA.x, warpB.x) * 14.5;

  // Asymmetric wind-fan rotation matrices (spread within -24..+29 deg of windDir — ZERO 45/90 deg diamond pairs!)
  mat2 rWind = mat2(windDir.x, -windDir.y, windDir.y, windDir.x);
  mat2 r0 = mat2( 0.9945, -0.1045,  0.1045,  0.9945) * rWind; //  +6 deg
  mat2 r1 = mat2( 0.9135,  0.4067, -0.4067,  0.9135) * rWind; // -24 deg
  mat2 r2 = mat2( 0.8746, -0.4848,  0.4848,  0.8746) * rWind; // +29 deg
  mat2 r3 = mat2( 0.9816,  0.1908, -0.1908,  0.9816) * rWind; // -11 deg
  mat2 r4 = mat2( 0.9455, -0.3256,  0.3256,  0.9455) * rWind; // +19 deg

  // True Nyquist band-limiting per octave (smoothstep(0.45, 0.14, freq * footprint)) + early branch-skip
  float nyq0 = smoothstep(0.45, 0.14, 0.044 * broadFoot);
  float nyq1 = smoothstep(0.45, 0.14, 0.097 * pxFoot);
  float nyq2 = smoothstep(0.45, 0.14, 0.213 * pxFoot);
  float nyq3 = smoothstep(0.45, 0.14, 0.478 * pxFoot);
  float nyq4 = smoothstep(0.45, 0.14, 1.090 * pxFoot);

  float windAmp = mix(0.82, 1.38, windFactor) * mix(1.0, 0.62, leeCalm);
  float distFade = 1.0 - 0.46 * smoothstep(320.0, 1800.0, dist);
  float ampGain = windAmp * distFade;

  const float kW0 = 0.092;
  const float kW1 = 0.098;
  const float kW2 = 0.088;
  const float kW3 = 0.068;
  const float kW4 = 0.044;

  vec2 slope = vec2(0.0);
  float chopSum = 0.0;
  float chopW = 0.0001;

  // All octaves travel coherently along the wind fan at weighty Atlantic speeds (ZERO opposing standing waves!)
  if (nyq0 > 0.001) {
    vec2 p0 = r0 * warpedXZ;
    vec3 n0 = seaGradNoiseD(vec2(p0.x * 0.044 - timeSec * 0.14, p0.y * 0.025 + timeSec * 0.03));
    slope += (transpose(r0) * n0.yz) * (kW0 * nyq0);
    chopSum += n0.x * (0.40 * nyq0);
    chopW += 0.40 * nyq0;
  }
  if (nyq1 > 0.001) {
    vec2 p1 = r1 * (warpedXZ + vec2(warpB.y, -warpA.z) * 3.5);
    vec3 n1 = seaGradNoiseD(vec2(p1.x * 0.097 - timeSec * 0.21, p1.y * 0.061 - timeSec * 0.04) + vec2(17.3, -9.1));
    slope += (transpose(r1) * n1.yz) * (kW1 * nyq1);
    chopSum += n1.x * (0.36 * nyq1);
    chopW += 0.36 * nyq1;
  }
  if (nyq2 > 0.001) {
    vec2 p2 = r2 * (warpedXZ + vec2(-warpA.y, warpB.z) * 2.2);
    vec3 n2 = seaGradNoiseD(vec2(p2.x * 0.213 - timeSec * 0.31, p2.y * 0.142 + timeSec * 0.07) + vec2(-5.4, 21.7));
    slope += (transpose(r2) * n2.yz) * (kW2 * nyq2);
    chopSum += n2.x * (0.24 * nyq2);
    chopW += 0.24 * nyq2;
  }
  if (nyq3 > 0.001) {
    vec2 p3 = r3 * warpedXZ;
    vec3 n3 = seaGradNoiseD(vec2(p3.x * 0.478 - timeSec * 0.44, p3.y * 0.352 - timeSec * 0.11) + vec2(3.1, 14.8));
    slope += (transpose(r3) * n3.yz) * (kW3 * nyq3);
  }
  if (nyq4 > 0.001) {
    vec2 p4 = r4 * warpedXZ;
    vec3 n4 = seaGradNoiseD(vec2(p4.x * 1.090 - timeSec * 0.62, p4.y * 0.860 + timeSec * 0.16) + vec2(-11.7, 6.4));
    slope += (transpose(r4) * n4.yz) * (kW4 * nyq4);
  }

  slope *= ampGain;

  // Attenuate macro normal cleanly if screen-space footprint ever exceeds polar swell scale
  float macroAtten = smoothstep(42.0, 12.0, pxFoot);
  vec2 filtMacroXZ = macroN.xz * macroAtten;
  float extraMacroVar = dot(macroN.xz, macroN.xz) * (1.0 - macroAtten * macroAtten);

  // Exact filtered slope variance folded into Toksvig GGX specular roughness
  float wa2 = windAmp * windAmp;
  float df2 = distFade * distFade;
  toksvigVar = macroVar + extraMacroVar
             + wa2 * (
                 (kW0 * kW0) * max(0.0, 1.0 - nyq0 * nyq0 * df2)
               + (kW1 * kW1) * max(0.0, 1.0 - nyq1 * nyq1 * df2)
               + (kW2 * kW2) * max(0.0, 1.0 - nyq2 * nyq2 * df2)
               + (kW3 * kW3) * max(0.0, 1.0 - nyq3 * nyq3 * df2)
               + (kW4 * kW4) * max(0.0, 1.0 - nyq4 * nyq4 * df2)
             );

  float chopNorm = clamp((chopSum / chopW) * 0.5 + 0.5, 0.0, 1.0);
  crestChop = mix(0.5 + 0.22 * warpA.x, chopNorm, nyq0);

  return normalize(vec3(filtMacroXZ.x - slope.x, max(macroN.y, 0.30), filtMacroXZ.y - slope.y));
}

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

// Per-pixel conformal DDG-51 tapered hull-SDF waterline foam & bow breaking wave (retires flat collarMesh!)
float evalShipHullWaterlineFoam(vec2 worldXZ, vec4 shipPose, vec4 shipDim, float timeSec) {
  if (shipDim.z < 0.5) return 0.0;
  float hd = shipPose.z;
  float halfLen = max(shipDim.x, 8.0);
  float halfBeam = max(shipDim.y, 2.0);
  vec2 fwd = vec2(sin(hd), cos(hd));
  vec2 rgt = vec2(cos(hd), -sin(hd));
  vec2 d = worldXZ - shipPose.xy;
  float along = dot(d, fwd);
  float across = abs(dot(d, rgt));

  if (abs(along) > halfLen + 26.0 || across > halfBeam + 20.0) return 0.0;

  // Tapered destroyer bow hull profile (sharp clipper bow forward of +10 m, flared beam midships)
  float bowT = smoothstep(8.0, halfLen * 1.02, along);
  float sternT = smoothstep(-halfLen * 0.72, -halfLen * 1.02, along);
  float localBeam = halfBeam * (1.0 - 0.88 * bowT * bowT) * (1.0 - 0.24 * sternT);

  // Distance outside tapered waterline contour
  float dxOut = max(across - localBeam, 0.0);
  float dzOut = max(abs(along) - halfLen * 1.02, 0.0);
  float outDist = length(vec2(dxOut, dzOut));
  float inMask = smoothstep(-1.4, 0.2, max(across - localBeam, abs(along) - halfLen * 1.02));

  // Crisp aerated bow wave V-collar + hull-side bubbling foam + stern transom boil
  float collarWidth = mix(3.4, 7.2, bowT) + 0.85 * sin(along * 0.45 - timeSec * 4.2);
  float hullCollar = exp(-pow(max(outDist / max(collarWidth, 1.0), 0.0), 1.65)) * inMask;
  float bowCrest = smoothstep(halfLen * 0.52, halfLen * 1.02, along) * exp(-outDist * 0.16) * 0.55;
  float sternQ = across / max(halfBeam * 0.85, 1.5);
  float sternBoil = smoothstep(-halfLen * 0.82, -halfLen * 1.04, along)
                  * smoothstep(-halfLen - 22.0, -halfLen * 0.96, along)
                  * exp(-sternQ * sternQ) * 0.78;
  return clamp(max(hullCollar * (0.76 + 0.44 * bowT), max(bowCrest, sternBoil)), 0.0, 1.0);
}

vec4 evalLacyFoam(
  vec2 worldXZ,
  vec3 macroN,
  float blastFoam,
  float hullFoam,
  float cliffReflFoam,
  float gerstnerSteep,
  vec2 windDir,
  float windFactor,
  float dist,
  float timeSec
) {
  float scale = mix(11.0, 15.5, smoothstep(80.0, 320.0, dist));
  vec2 uv = worldXZ / scale + windDir * (timeSec * 0.028 * (0.6 + windFactor));

  vec2 bend = vec2(
    texture(uFoamTex, uv * 0.117 + vec2(0.371, 0.619)).r,
    texture(uFoamTex, uv * 0.193 + vec2(0.733, 0.127)).r
  ) - 0.5;
  uv += bend * 1.15;
  uv += vec2(sin(uv.y * 0.43 + sin(uv.x * 0.17)), sin(uv.x * 0.37 + sin(uv.y * 0.19))) * 0.72;

  vec4 pat = antiTilingSampleNatural(uFoamTex, uv, 0x5453554eu);
  float finePat = antiTilingSampleNatural(uFoamTex, uv * 2.35 + bend * 0.6, 0x4e55434cu).r;

  // Wind-aligned Langmuir streaks strictly matching WeatherEngine.windXZ()
  vec2 streakUV = vec2(dot(worldXZ, windDir) * 0.018 - timeSec * 0.022, dot(worldXZ, vec2(-windDir.y, windDir.x)) * 0.14);
  float streakNoise = seaGradNoiseD(streakUV * 3.8).x * 0.5 + 0.5;
  float streakMask = smoothstep(0.56, 0.88, streakNoise)
                   * smoothstep(0.18, 0.72, gerstnerSteep + blastFoam * 0.8)
                   * (1.0 - smoothstep(140.0, 520.0, dist));

  float crestMask = smoothstep(0.34, 0.82, gerstnerSteep) * (0.48 + 0.52 * windFactor) * (1.0 - smoothstep(220.0, 820.0, dist));
  float forcedFoam = max(blastFoam * 1.18, max(hullFoam * 1.16, cliffReflFoam * 1.28));
  float combined = clamp(max(forcedFoam, max(crestMask * 0.82, streakMask * 0.46)), 0.0, 1.0);
  if (combined <= 0.01) return vec4(0.0);

  float lace = pat.r * 0.74 + finePat * 0.42;
  float feather = max(0.07, fwidth(lace) * 1.20);
  float threshold = mix(0.75, 0.22, combined);
  float webCov = smoothstep(threshold, threshold + feather + 0.10, lace);
  float denseCrest = smoothstep(0.50, 0.94, forcedFoam) * smoothstep(0.20, 0.66, pat.r) * 0.66;
  float alpha = clamp(max(webCov * (0.38 + 0.56 * combined), denseCrest), 0.0, 0.92);

  float illum = 0.66 + 0.34 * clamp(macroN.y, 0.0, 1.0);
  return vec4(vec3(illum), alpha);
}

void main() {
  vec3 toEye = uEye - vWorldPos;
  float dist = length(toEye);
  float distXZ = length(vWorldXZ - uEye.xz);
  vec3 eye = toEye / max(dist, 1e-4);
  vec3 macroN = normalize(vNormal);
  float windFactor = clamp(uWindSpeed / 20.0, 0.0, 1.2);
  vec2 windDir = length(uWindXZ) > 1e-3 ? normalize(uWindXZ) : normalize(vec2(0.5141, 0.8577));
  vec2 safeWindXZ = length(uWindXZ) > 1e-3 ? uWindXZ : windDir * max(uWindSpeed, 1.0);

  vec3 sunCol = length(uSunColor) > 0.001 ? uSunColor : vec3(0.86, 0.93, 1.0);
  vec3 rawHor = dot(uHorizonCol, uHorizonCol) > 1e-5 ? uHorizonCol : uSkyHorizon;
  vec3 horCol = length(rawHor) > 0.001 ? rawHor : vec3(0.068, 0.098, 0.138);
  vec3 zenCol = length(uSkyZenith) > 0.001 ? uSkyZenith : vec3(0.010, 0.016, 0.026);
  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  float cov = uCloudCover > 0.001 ? uCloudCover : 0.55;

  float crestChop;
  float toksvigVar;
  vec3 n = evalOceanMicroNormal(
    vWorldXZ, macroN, uTime, windDir, windFactor, dist, vWaveShadow, vFoot, vMacroVar, crestChop, toksvigVar
  );

  // Rain-impact capillary meniscus ripples across nearby storm sea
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

  // Deep brooding North-Atlantic storm ocean palette + subsurface translucent teal crest scatter
  // Responds cleanly to Dusk (copper-slate contrast) and Night (deep moonlit indigo-charcoal)
  float hNorm = clamp((vWorldPos.y + 4.5) / 15.0, 0.0, 1.0);
  float steep = clamp(vSteepness + vWaveLoad * 0.85, 0.0, 1.2);
  float stormDim = mix(1.0, 0.68, clamp(uStormFactor, 0.0, 1.0));
  vec3 deepTrough = vec3(0.003, 0.013, 0.030) * stormDim;
  vec3 midBody    = vec3(0.008, 0.034, 0.064) * stormDim;
  vec3 crestTeal  = vec3(0.016, 0.110, 0.138) * mix(1.0, 0.78, clamp(uStormFactor, 0.0, 1.0));
  if (duskF > 0.001) {
    deepTrough = mix(deepTrough, vec3(0.004, 0.009, 0.024) * stormDim, duskF);
    midBody    = mix(midBody, vec3(0.014, 0.026, 0.048) * stormDim, duskF);
    crestTeal  = mix(crestTeal, vec3(0.048, 0.072, 0.078) * stormDim, duskF);
  }
  if (nightF > 0.001) {
    vec3 ambTint = dot(uAmbientSky, uAmbientSky) > 1e-4 ? clamp(uAmbientSky, vec3(0.01), vec3(0.18)) : vec3(0.024, 0.038, 0.068);
    deepTrough = mix(deepTrough, vec3(0.0018, 0.0048, 0.0135) + ambTint * 0.05, nightF);
    midBody    = mix(midBody, vec3(0.0042, 0.0115, 0.0280) + ambTint * 0.12, nightF);
    crestTeal  = mix(crestTeal, vec3(0.0085, 0.0260, 0.0480) + ambTint * 0.18, nightF);
  }
  vec3 waterBody  = mix(deepTrough, midBody, smoothstep(0.14, 0.78, hNorm * 0.58 + crestChop * 0.42));

  vec3 sunL = normalize(uSunDir);
  float backSun = pow(clamp(dot(eye, -sunL + n * 0.6), 0.0, 1.0), 3.0);
  float sss = clamp(steep * 0.62 + vWaveLoad * 0.65, 0.0, 1.0)
            * (0.28 + 0.72 * backSun + 0.35 * smoothstep(0.55, 0.98, hNorm));
  waterBody = mix(waterBody, crestTeal, sss * mix(0.68, 0.42, nightF));

  // Calmer leeward diffraction wake behind basalt cliff / DDG-51 reads slightly glossier & darker
  waterBody *= mix(1.0, 0.82, vWaveShadow * 0.65);

  // Schlick Fresnel sky reflection matching SKY_FS 1:1 (mood-aware for Dusk & Night)
  float fresnel = clamp(seaFresnel(max(dot(n, eye), 0.0)) * mix(0.84, 0.92, max(duskF, nightF)), 0.03, 0.76);
  vec3 reflDir = reflect(-eye, n);
  reflDir.y = max(reflDir.y, 0.012);
  vec3 blastSkyDir = normalize(vec3(uBlastPos.x - uEye.x, max(28.0, uBlastPos.y + 42.0 - uEye.y), uBlastPos.z - uEye.z));
  vec3 skyRefl = evalOceanMoodSky(
    reflDir, uTime, uSunDir, sunCol, horCol, zenCol, cov, uStormFactor, safeWindXZ, uLightningFlash,
    blastSkyDir, uBlastColor, uBlastIntensity, duskF, nightF
  );

  // Crisp sun-break / fiery Dusk copper / silver Night moon GGX glint with Toksvig anti-aliasing!
  vec3 sunH = normalize(eye + sunL);
  float sunBaseAlpha = 0.015;
  float sunEffAlpha = sqrt(sunBaseAlpha * sunBaseAlpha + toksvigVar * 1.85);
  float sunRough = clamp(sqrt(sunEffAlpha), 0.11, 0.62);
  float sunSpec = seaGGXDistribution(max(dot(n, sunH), 0.0), sunRough);
  vec3 glintTint = sunCol;
  glintTint = mix(glintTint, vec3(1.42, 0.66, 0.24), duskF * 0.82);
  glintTint = mix(glintTint, vec3(0.46, 0.62, 0.92), nightF * 0.85);
  float glintGain = mix(0.088, 0.025, clamp(uStormFactor, 0.0, 1.0)) * (1.0 + 1.35 * duskF - 0.42 * nightF);
  vec3 sunGlint = glintTint * sunSpec * max(dot(n, sunL), 0.0) * max(glintGain, 0.012);

  // Dynamic blast reflection + subsurface crest scatter WITH 3D OBB radial blast-light shadows!
  vec3 blastRefl = vec3(0.0);
  vec3 blastDiffuse = vec3(0.0);
  if (uBlastIntensity > 0.001) {
    vec3 bCore = uBlastPos + vec3(0.0, max(12.0, uBlastRadius * 0.50), 0.0);
    float obbShadow = uObsCount > 0
      ? evalObbBlastShadow(vWorldPos + vec3(0.0, 0.35, 0.0), bCore, max(6.0, uBlastRadius * 0.36), uObsCenterYaw, uObsHalfExt, uObsCount)
      : 0.0;
    float blastVis = 1.0 - obbShadow * 0.90;

    vec3 toBlast = bCore - vWorldPos;
    float d2 = dot(toBlast, toBlast);
    float bDist = sqrt(max(d2, 1.0));
    vec3 bL = toBlast / bDist;

    vec3 bH = normalize(eye + bL);
    float blastBaseRough = clamp(0.13 + 0.07 * windFactor - 0.03 * vWaveShadow, 0.10, 0.26);
    float blastBaseAlpha = blastBaseRough * blastBaseRough;
    float blastEffAlpha = sqrt(blastBaseAlpha * blastBaseAlpha + toksvigVar * 1.65);
    float rough = clamp(sqrt(blastEffAlpha), 0.11, 0.60);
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
    float nightBlastBoost = 1.0 + 0.30 * nightF + 0.10 * duskF;
    blastRefl = (fireCore * ggx * (0.36 + 2.5 * bF) * nlBlast * atten * blastVis
              +  uBlastColor * capGgx * (0.24 + 1.45 * fresnel) * nlCap * broadAtten * 0.55 * mix(0.35, 1.0, blastVis))
              * uBlastIntensity * 0.90 * nightBlastBoost;

    float faceBlast = max(dot(n, bL), 0.0);
    blastDiffuse = uBlastColor * (faceBlast * 0.28 + 0.04) * broadAtten * uBlastIntensity * 0.54 * blastVis * nightBlastBoost;
  }

  vec3 color = waterBody * (1.0 - fresnel * 0.56) + skyRefl * fresnel + sunGlint + blastRefl + blastDiffuse * 0.26;

  // Conformal DDG-51 hull SDF waterline foam + lacy blast/breaking-crest/cliff-reflection foam
  float hullFoam = evalShipHullWaterlineFoam(vWorldXZ, uShipPose, uShipDim, uTime);
  float combinedBlastFoam = max(vFoam, smoothstep(0.14, 0.62, vWaveLoad) * 0.90);
  vec4 foam = evalLacyFoam(
    vWorldXZ, macroN, combinedBlastFoam, hullFoam, vCliffReflect,
    clamp(vSteepness + crestChop * 0.32, 0.0, 1.0),
    windDir, windFactor, dist, uTime
  );
  if (foam.a > 0.002) {
    vec3 foamBase = mix(vec3(0.34, 0.46, 0.56), vec3(0.90, 0.95, 1.00), clamp(macroN.y * 0.75 + 0.25 * foam.r, 0.0, 1.0));
    foamBase *= mix(1.0, 0.76, clamp(uStormFactor, 0.0, 1.0));
    foamBase = mix(foamBase, foamBase * vec3(1.08, 0.80, 0.60), duskF * 0.72);
    foamBase = mix(foamBase, foamBase * vec3(0.18, 0.25, 0.38), nightF * 0.88);
    vec3 foamTint = foamBase + blastDiffuse * 0.66;
    color = mix(color, foamTint, foam.a);
  }

  // Seamless elevation-aware marine aerosol + circular outer-disc horizon sky blend
  // Mathematically eliminates visible ocean plane edges/corners at EVERY altitude (3 m to 600 m!)
  float rainMix = clamp((uMarineAerosol - 30e-6) / 240e-6, 0.0, 1.0);
  float scaleH = mix(200.0, 420.0, rainMix);
  float marineCol = (scaleH * scaleH) / ((scaleH + max(uEye.y, 0.0)) * (scaleH + max(vWorldPos.y, 0.0)));
  float aerosolFactor = uMarineAerosol * mix(marineCol, 1.0, mix(0.40, 0.75, rainMix));
  float effFogDens = max(uFogDensity, aerosolFactor * 4.2 + 0.00042);
  float aeroFog = 1.0 - exp(-pow(max(dist * effFogDens, 0.0), 1.24));
  float circularHorizonFade = smoothstep(2600.0, 5400.0, distXZ);
  float fogFactor = clamp(max(aeroFog, circularHorizonFade), 0.0, 1.0);

  vec3 horizonDir = normalize(vec3(-eye.x, min(0.0, -eye.y * 0.18), -eye.z));
  vec3 fogCol = evalOceanMoodSky(
    horizonDir, uTime, uSunDir, sunCol, horCol, zenCol, cov, uStormFactor, safeWindXZ, uLightningFlash,
    blastSkyDir, uBlastColor, uBlastIntensity, duskF, nightF
  );
  vec3 rainCol = mix(mix(vec3(0.55, 0.65, 0.76), vec3(0.62, 0.48, 0.40), duskF * 0.65), vec3(0.10, 0.15, 0.24), nightF * 0.85);
  color = mix(color, rainCol, rainReturn);
  color = mix(color, fogCol, fogFactor);

  fragColor = vec4(color, 1.0);
}
`;

// ============================================================================
// Deterministic 3-Octave Domain-Warped Tileable Worley Lacy Foam Texture
// (matches app.js buildSeamlessFoamTexture contrast profile: dark voids, lacy webs!)
// ============================================================================
export function createProceduralFoamTexture(size = 256) {
  const data = new Uint8Array(size * size * 4);
  function hash2(x, y, seed) {
    let h = ((x * 374761393) ^ (y * 668265263) ^ (seed * 1442695041)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    h ^= h >>> 16;
    return h / 4294967295;
  }
  function makeSites(n, seed) {
    const pts = new Float32Array(n * n * 2);
    for (let cy = 0; cy < n; cy++) {
      for (let cx = 0; cx < n; cx++) {
        const i = (cy * n + cx) * 2;
        pts[i] = cx + 0.14 + hash2(cx, cy, seed) * 0.72;
        pts[i + 1] = cy + 0.14 + hash2(cx, cy, seed + 79) * 0.72;
      }
    }
    return { n, pts };
  }
  function worleyWeb(u, v, layer) {
    const n = layer.n;
    const pts = layer.pts;
    const gx = u * n;
    const gy = v * n;
    const cx0 = Math.floor(gx);
    const cy0 = Math.floor(gy);
    let d1 = 9.0;
    let d2 = 9.0;
    for (let oy = -1; oy <= 1; oy++) {
      const cy = ((cy0 + oy) % n + n) % n;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ((cx0 + ox) % n + n) % n;
        const idx = (cy * n + cx) * 2;
        let dx = pts[idx] - gx;
        let dy = pts[idx + 1] - gy;
        if (dx > n * 0.5) dx -= n;
        if (dx < -n * 0.5) dx += n;
        if (dy > n * 0.5) dy -= n;
        if (dy < -n * 0.5) dy += n;
        const d = Math.hypot(dx, dy);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    const edge = d2 - d1;
    return Math.exp(-edge * edge * 34.0);
  }
  function tileValNoise(u, v, freq, seed) {
    const px = u * freq;
    const py = v * freq;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    let fx = px - ix;
    let fy = py - iy;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const x0 = ((ix % freq) + freq) % freq;
    const x1 = (x0 + 1) % freq;
    const y0 = ((iy % freq) + freq) % freq;
    const y1 = (y0 + 1) % freq;
    const a = hash2(x0, y0, seed);
    const b = hash2(x1, y0, seed);
    const c = hash2(x0, y1, seed);
    const d = hash2(x1, y1, seed);
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }

  const s1 = makeSites(7, 101);
  const s2 = makeSites(13, 211);
  const s3 = makeSites(23, 307);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const wx = u + (tileValNoise(u, v, 5, 401) - 0.5) * 0.08 + (tileValNoise(u, v, 10, 419) - 0.5) * 0.035;
      const wy = v + (tileValNoise(u, v, 5, 431) - 0.5) * 0.08 + (tileValNoise(u, v, 10, 449) - 0.5) * 0.035;
      const wu = ((wx % 1) + 1) % 1;
      const wv = ((wy % 1) + 1) % 1;
      const w1 = worleyWeb(wu, wv, s1);
      const w2 = worleyWeb(wu, wv, s2);
      const w3 = worleyWeb(wu, wv, s3);
      const clumping =
        tileValNoise(u, v, 4, 503) * 0.55 +
        tileValNoise(u, v, 8, 521) * 0.30 +
        tileValNoise(u, v, 16, 541) * 0.15;
      const lace = w1 * 0.48 + w2 * 0.34 + w3 * 0.24;
      const foam = clamp((lace * (0.40 + 0.72 * clumping) + Math.max(0, clumping - 0.62) * 0.42) * 0.96, 0, 1);
      const val = Math.round(foam * 255);
      const o = (y * size + x) * 4;
      data[o] = val;
      data[o + 1] = val;
      data[o + 2] = val;
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ============================================================================
// Polar Radial Disc Ocean Geometry: 220 x 160 = 35,201 verts, 5,800 m radius
// r(u) = 320 * u^1.35 + 5480 * u^5.2 — crisp ~1.4 m blast-zone resolution, ZERO 90-deg corners!
// ============================================================================
export function buildPolarOceanGeometry(angSegs = 220, radRings = 160) {
  const vertCount = 1 + angSegs * radRings;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const feet = new Float32Array(vertCount);

  const ringRadius = (rIdx) => {
    const u = rIdx / radRings;
    return 320.0 * Math.pow(u, 1.35) + 5480.0 * Math.pow(u, 5.2);
  };

  // Center vertex at index 0
  positions[0] = 0;
  positions[1] = 0;
  positions[2] = 0;
  uvs[0] = 0.5;
  uvs[1] = 0.5;
  feet[0] = ringRadius(1);

  let ptr = 1;
  for (let rIdx = 1; rIdx <= radRings; rIdx++) {
    const u = rIdx / radRings;
    const radius = ringRadius(rIdx);
    const prevR = rIdx > 1 ? ringRadius(rIdx - 1) : 0.0;
    const nextR = rIdx < radRings ? ringRadius(rIdx + 1) : radius + (radius - prevR);
    const dr = Math.max(radius - prevR, nextR - radius);
    const dArc = (Math.PI * 2.0 * radius) / angSegs;
    const vertFoot = Math.max(dr, dArc);
    for (let aIdx = 0; aIdx < angSegs; aIdx++) {
      const ang = (aIdx / angSegs) * Math.PI * 2.0;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      positions[ptr * 3] = radius * ca;
      positions[ptr * 3 + 1] = 0;
      positions[ptr * 3 + 2] = radius * sa;
      uvs[ptr * 2] = 0.5 + 0.5 * u * ca;
      uvs[ptr * 2 + 1] = 0.5 + 0.5 * u * sa;
      feet[ptr] = vertFoot;
      ptr++;
    }
  }

  const indices = new Uint32Array(angSegs * 3 + (radRings - 1) * angSegs * 6);
  let iPtr = 0;

  // Inner fan around center vertex (CCW upward +Y normal: 0 -> next -> cur)
  for (let aIdx = 0; aIdx < angSegs; aIdx++) {
    const cur = 1 + aIdx;
    const nxt = 1 + ((aIdx + 1) % angSegs);
    indices[iPtr++] = 0;
    indices[iPtr++] = nxt;
    indices[iPtr++] = cur;
  }

  // Concentric quads (CCW upward +Y normal: v00 -> v01 -> v10, v01 -> v11 -> v10)
  for (let rIdx = 1; rIdx < radRings; rIdx++) {
    const ring0 = 1 + (rIdx - 1) * angSegs;
    const ring1 = 1 + rIdx * angSegs;
    for (let aIdx = 0; aIdx < angSegs; aIdx++) {
      const aNext = (aIdx + 1) % angSegs;
      const v00 = ring0 + aIdx;
      const v01 = ring0 + aNext;
      const v10 = ring1 + aIdx;
      const v11 = ring1 + aNext;
      indices[iPtr++] = v00;
      indices[iPtr++] = v01;
      indices[iPtr++] = v10;
      indices[iPtr++] = v01;
      indices[iPtr++] = v11;
      indices[iPtr++] = v10;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aFoot', new THREE.BufferAttribute(feet, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 6200);
  return geo;
}

function assignVec3(target, src) {
  if (!src) return;
  if (Array.isArray(src)) {
    target.set(src[0] ?? 0, src[1] ?? 0, src[2] ?? 0);
  } else if (src.isColor) {
    target.set(src.r, src.g, src.b);
  } else if (typeof src.x === 'number') {
    target.set(src.x, src.y, src.z);
  }
}

function assignColor(target, src) {
  if (!src) return;
  if (src.isColor) {
    target.copy(src);
  } else if (Array.isArray(src)) {
    target.setRGB(src[0] ?? 0, src[1] ?? 0, src[2] ?? 0);
  } else if (typeof src.r === 'number') {
    target.setRGB(src.r, src.g, src.b);
  } else if (typeof src.x === 'number') {
    target.setRGB(src.x, src.y, src.z);
  }
}

function assignVec2(target, src) {
  if (!src) return;
  if (Array.isArray(src)) {
    target.set(src[0] ?? 0, src[1] ?? 0);
  } else if (typeof src.x === 'number') {
    target.set(src.x, src.y);
  }
}

// ============================================================================
// Factory: createGpuOceanSystem(opts?)
// ============================================================================
export function createGpuOceanSystem(opts = {}) {
  const ownedFoamTex = opts.foamTex ? null : createProceduralFoamTexture(256);
  const foamTex = opts.foamTex || ownedFoamTex;
  const geometry = buildPolarOceanGeometry(opts.angSegs ?? 220, opts.radRings ?? 160);

  const nucPos = Array.from({ length: MAX_GPU_NUC_WAVES }, () => new THREE.Vector4(0, 0, 0, 1));
  const nucParams = Array.from({ length: MAX_GPU_NUC_WAVES }, () => new THREE.Vector4(0, 0, 0, 0));
  const nucCrater = Array.from({ length: MAX_GPU_NUC_WAVES }, () => new THREE.Vector4(0, 1, 0, 1));
  const impPos = Array.from({ length: MAX_GPU_IMP_WAVES }, () => new THREE.Vector4(0, 0, 0, 1));
  const impParams = Array.from({ length: MAX_GPU_IMP_WAVES }, () => new THREE.Vector4(1, 1, 0, 0));
  const splashPos = Array.from({ length: MAX_GPU_SPLASH_CROWNS }, () => new THREE.Vector4(0, 0, 0, 1));
  const splashParams = Array.from({ length: MAX_GPU_SPLASH_CROWNS }, () => new THREE.Vector4(1, 0, 0, 0));
  const obsCenterYaw = Array.from({ length: MAX_GPU_OBSTACLES }, () => new THREE.Vector4(0, 0, 0, 0));
  const obsHalfExt = Array.from({ length: MAX_GPU_OBSTACLES }, () => new THREE.Vector4(0, 0, 0, 0));

  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: OCEAN_GPU_VS,
    fragmentShader: OCEAN_GPU_FS,
    uniforms: {
      uTime: { value: 0.0 },
      uEye: { value: new THREE.Vector3(0, 30, 140) },
      uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
      uSunColor: { value: new THREE.Color(0.86, 0.93, 1.0) },
      uAmbientSky: { value: new THREE.Color(0.32, 0.40, 0.50) },
      uSkyHorizon: { value: new THREE.Color(0.068, 0.098, 0.138) },
      uHorizonCol: { value: new THREE.Color(0.0, 0.0, 0.0) },
      uSkyZenith: { value: new THREE.Color(0.010, 0.016, 0.026) },
      uNightFactor: { value: 0.0 },
      uDuskFactor: { value: 0.0 },
      uCloudCover: { value: 0.55 },
      uStormFactor: { value: 0.0 },
      uLightningFlash: { value: 0.0 },
      uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
      uBlastColor: { value: new THREE.Color(1.0, 0.44, 0.06) },
      uBlastIntensity: { value: 0.0 },
      uBlastRadius: { value: 60.0 },
      uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
      uWindSpeed: { value: opts.windSpeed ?? 12.0 },
      uFoamTex: { value: foamTex },
      uFogDensity: { value: opts.fogDensity ?? 0.00112 },
      uRainIntensity: { value: 0.0 },
      uRainPhase: { value: 0.0 },
      uMarineAerosol: { value: 30e-6 },
      uUseBlastWaves: { value: 1.0 },
      uNucWavesPos: { value: nucPos },
      uNucWavesParams: { value: nucParams },
      uNucWavesCrater: { value: nucCrater },
      uNucWaveCount: { value: 0 },
      uImpWavesPos: { value: impPos },
      uImpWavesParams: { value: impParams },
      uImpWaveCount: { value: 0 },
      uPressureFront: { value: new THREE.Vector4(0, 0, 0, 18) },
      uPressureStrength: { value: 0.0 },
      uSplashPos: { value: splashPos },
      uSplashParams: { value: splashParams },
      uSplashCount: { value: 0 },
      uShipPose: { value: new THREE.Vector4(82, -28, 0.62, 9.5) },
      uShipDim: { value: new THREE.Vector4(41.0, 6.2, 1.0, 0.0) },
      uObsCenterYaw: { value: obsCenterYaw },
      uObsHalfExt: { value: obsHalfExt },
      uObsCount: { value: 0 },
    },
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  const wireMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    wireframe: true,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
  });
  const wireMesh = new THREE.Mesh(geometry, wireMat);
  wireMesh.position.y = 0.20;
  wireMesh.visible = false;
  wireMesh.frustumCulled = false;
  wireMesh.renderOrder = 1;

  function updateUniforms(params = {}) {
    const u = material.uniforms;
    if (Number.isFinite(params.time)) u.uTime.value = params.time;
    if (params.camPos) assignVec3(u.uEye.value, params.camPos);
    if (params.sunDir) assignVec3(u.uSunDir.value, params.sunDir);
    if (params.sunColor) assignColor(u.uSunColor.value, params.sunColor);
    if (params.ambientSky) assignColor(u.uAmbientSky.value, params.ambientSky);
    if (params.skyHorizon) assignColor(u.uSkyHorizon.value, params.skyHorizon);
    if (params.horizonCol) assignColor(u.uHorizonCol.value, params.horizonCol);
    if (params.skyZenith) assignColor(u.uSkyZenith.value, params.skyZenith);
    if (Number.isFinite(params.nightFactor)) u.uNightFactor.value = clamp(params.nightFactor, 0.0, 1.0);
    if (Number.isFinite(params.duskFactor)) u.uDuskFactor.value = clamp(params.duskFactor, 0.0, 1.0);
    if (typeof params.lightingMood === 'string') {
      const m = params.lightingMood.toLowerCase();
      u.uNightFactor.value = m === 'night' ? 1.0 : 0.0;
      u.uDuskFactor.value = m === 'dusk' ? 1.0 : 0.0;
    }
    if (Number.isFinite(params.cloudCover)) u.uCloudCover.value = clamp(params.cloudCover, 0.15, 1.0);
    if (Number.isFinite(params.stormFactor)) u.uStormFactor.value = clamp(params.stormFactor, 0.0, 1.0);
    if (Number.isFinite(params.lightningFlash)) u.uLightningFlash.value = clamp(params.lightningFlash, 0.0, 1.0);

    if (params.windXZ) assignVec2(u.uWindXZ.value, params.windXZ);
    if (Number.isFinite(params.windSpeed)) {
      u.uWindSpeed.value = params.windSpeed;
    } else if (params.windXZ) {
      u.uWindSpeed.value = u.uWindXZ.value.length();
    }

    if (params.blastPos) assignVec3(u.uBlastPos.value, params.blastPos);
    if (params.blastCol || params.blastColor) assignColor(u.uBlastColor.value, params.blastCol || params.blastColor);
    if (Number.isFinite(params.blastIntensity)) u.uBlastIntensity.value = Math.max(0.0, params.blastIntensity);
    if (Number.isFinite(params.blastRadius)) u.uBlastRadius.value = Math.max(1.0, params.blastRadius);

    if (Number.isFinite(params.fogDensity)) u.uFogDensity.value = Math.max(0.0, params.fogDensity);
    if (Number.isFinite(params.rainIntensity)) u.uRainIntensity.value = clamp(params.rainIntensity, 0.0, 1.0);
    if (Number.isFinite(params.rainPhase)) u.uRainPhase.value = params.rainPhase;
    if (Number.isFinite(params.marineAerosol)) u.uMarineAerosol.value = Math.max(0.0, params.marineAerosol);
    if (typeof params.useBlastWaves === 'boolean') u.uUseBlastWaves.value = params.useBlastWaves ? 1.0 : 0.0;
    if (typeof params.showWire === 'boolean') wireMesh.visible = params.showWire;

    // Pack ship pose & hull dimensions for conformal hull-SDF foam + Kelvin V-wake
    if (params.shipPose) {
      const sp = params.shipPose;
      u.uShipPose.value.set(
        sp.x ?? 0,
        sp.z ?? 0,
        sp.heading ?? sp.headingRad ?? 0,
        sp.speed ?? sp.speedMps ?? 9.5
      );
      u.uShipDim.value.set(
        sp.halfLength ?? 41.0,
        sp.halfBeam ?? 6.2,
        sp.visible === false ? 0.0 : 1.0,
        0.0
      );
    }

    // Pack up to 6 active Nuclear waves
    if (params.nuclearWaves !== undefined) {
      const list = Array.isArray(params.nuclearWaves) ? params.nuclearWaves : [];
      let count = 0;
      for (let i = 0; i < list.length && count < MAX_GPU_NUC_WAVES; i++) {
        const w = list[i];
        if (!w || !w.active) continue;
        nucPos[count].set(w.x, w.z, w.front ?? 0, w.sampleWidth ?? 76.0);
        nucParams[count].set(w.amplitude ?? 0, w.normalizedAmplitude ?? 0, w.age ?? 0, 1.0);
        nucCrater[count].set(w.craterAmplitude ?? 0, w.craterRadius ?? 64.0, w.craterNorm ?? 0, w.lengthScale ?? 1.0);
        count++;
      }
      for (let i = count; i < MAX_GPU_NUC_WAVES; i++) nucParams[i].w = 0.0;
      u.uNucWaveCount.value = count;
    }

    // Pack up to 8 active Impact waves (accepts SeaImpactWaves instance OR raw array)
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
        count++;
      }
      for (let i = count; i < MAX_GPU_IMP_WAVES; i++) impParams[i].z = 0.0;
      u.uImpWaveCount.value = count;
    }

    // Pack PressureFront skim wave
    if (params.pressureFront !== undefined) {
      const pf = params.pressureFront;
      if (pf && pf.strength > 0.001) {
        u.uPressureFront.value.set(pf.x ?? 0, pf.z ?? 0, pf.frontRadius ?? 0, pf.width ?? 18.0);
        u.uPressureStrength.value = pf.strength;
      } else {
        u.uPressureStrength.value = 0.0;
      }
    }

    // Pack up to 6 active SplashCrowns (accepts SplashCrownSystem instance OR raw array)
    if (params.splashCrowns !== undefined) {
      const list = Array.isArray(params.splashCrowns)
        ? params.splashCrowns
        : (params.splashCrowns?.crowns || []);
      let count = 0;
      for (let i = 0; i < list.length && count < MAX_GPU_SPLASH_CROWNS; i++) {
        const c = list[i];
        if (!c) continue;
        splashPos[count].set(c.x, c.z, c.age ?? 0, c.lifetime ?? 2.4);
        splashParams[count].set(c.radius ?? 12.0, c.peakHeight ?? 4.5, c.strength ?? 1.0, 1.0);
        count++;
      }
      for (let i = count; i < MAX_GPU_SPLASH_CROWNS; i++) splashParams[i].w = 0.0;
      u.uSplashCount.value = count;
    }

    // Pack up to 8 active 3D OBBs for cliff reflection, leeward wave diffraction & blast shadows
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
      u.uObsCount.value = n;
    } else if (typeof params.obsCount === 'number') {
      u.uObsCount.value = clamp(Math.floor(params.obsCount), 0, MAX_GPU_OBSTACLES);
    }
  }

  function dispose() {
    geometry.dispose();
    material.dispose();
    wireMat.dispose();
    if (ownedFoamTex) ownedFoamTex.dispose();
  }

  function setLightingMood(mood) {
    const u = material.uniforms;
    if (mood && typeof mood === 'object') {
      if (Number.isFinite(mood.nightFactor)) u.uNightFactor.value = clamp(mood.nightFactor, 0.0, 1.0);
      if (Number.isFinite(mood.duskFactor)) u.uDuskFactor.value = clamp(mood.duskFactor, 0.0, 1.0);
      return;
    }
    const m = String(mood || 'day').toLowerCase();
    u.uNightFactor.value = m === 'night' ? 1.0 : 0.0;
    u.uDuskFactor.value = m === 'dusk' ? 1.0 : 0.0;
  }

  return {
    mesh,
    wireMesh,
    material,
    geometry,
    updateUniforms,
    setLightingMood,
    dispose,
  };
}

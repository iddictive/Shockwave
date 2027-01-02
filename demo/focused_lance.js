// Full-Resolution Pass 3c FocusedJet Analytical Supersonic Mach-Diamond Plasma/Copper Lance
// Physics & Geometry (100% dead-straight ballistic axis, ZERO helical/sinusoidal wobble!):
//   - On Sea & Land: shaped-charge warhead detonates at realistic standoff (~18-24 m back up
//     along the inbound dive axis -uInc above the target impact point uOrigin), with a compact
//     fiery incandescent standoff detonation ring right at the nose, firing a RAZOR-STRAIGHT
//     coaxial hypervelocity plasma lance FORWARD & DOWNWARD straight into the target surface!
//   - Right where the jet slams into water/ground (s = standoffM), renders an intense molten
//     white-hot contact splash / crater breach flare + radially spraying molten slag crown.
//   - On Midair: fires the same razor-straight coaxial forward lance along +uInc from the
//     perpendicular shaped-charge muzzle ring, terminating in a crisp Mach shock-cone bow wave.
//   - Uses exact analytical cylinder + tight 3D sphere/slab intersections in world meters so every
//     raymarch step concentrates strictly inside the lance/torus/splash cores (zero 2D flat planes,
//     zero grid stipple, zero wasted empty-air steps, razor-sharp 6-8 standing Mach shock diamonds!).

import * as THREE from 'three';
import { SurfaceKind, TANDEM_DELAY } from './explosion_math.js?v=23';

const PRECURSOR_DURATION = 0.16;
const MAIN_DURATION = 1.05;

export function computeFocusedStandoffMeters(renderRadius, surface = SurfaceKind.Land) {
  if (surface > 1.5) return 0.0;
  const r = Number.isFinite(renderRadius) ? Math.max(renderRadius, 1.0) : 24.0;
  // renderRadius = radius * 2.6 * 0.65 (= radius * 1.69); clamp strictly to 18..24 m!
  const raw = 16.0 + 0.148 * r;
  return Math.max(18.0, Math.min(24.0, raw));
}

export const FOCUSED_LANCE_VS = /* glsl */ `
out vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const FOCUSED_LANCE_FS = /* glsl */ `
precision highp float;

in vec3 vWorldPos;
out vec4 fragColor;

uniform mat4 uInvVP;
uniform vec3 uEye;
uniform vec2 uViewport;
uniform sampler2D uSceneDepthTex;

uniform vec3 uOrigin;      // World target impact point (Sea/Land) or midair detonation origin
uniform vec3 uInc;         // Normalized incoming dive vector pointing FORWARD & DOWNWARD (+z)
uniform vec3 uAxisU;       // Orthonormal tangent 1
uniform vec3 uAxisV;       // Orthonormal tangent 2
uniform float uRadius;     // renderRadius (m)
uniform float uStandoffM;  // Exact standoff distance in meters (18..24 m Sea/Land, 0 m Air)
uniform float uAge;        // Elapsed seconds since FocusedJet detonation
uniform float uDelay;      // Tandem main delay (0.22s)
uniform float uSurface;    // 0=Sea, 1=Land, 2=Midair
uniform float uSeed;
uniform float uTime;

#define saturate(x) clamp(x, 0.0, 1.0)

float sq(float x) {
  return x * x;
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float smoothNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Strictly axisymmetric 2D noise in (radius, axialZ) so centerline NEVER wobbles or corkscrews!
float fbmAxis(vec2 p) {
  return smoothNoise2(p) * 0.65 + smoothNoise2(p * 2.17 + vec2(5.3, 11.7)) * 0.35;
}

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float smoothNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float x00 = mix(n000, n100, f.x);
  float x10 = mix(n010, n110, f.x);
  float x01 = mix(n001, n101, f.x);
  float x11 = mix(n011, n111, f.x);
  return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
}

vec3 unprojectWorld(vec2 uv, float depthVal, mat4 invVP) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 wp = invVP * ndc;
  float signW = wp.w >= 0.0 ? 1.0 : -1.0;
  return wp.xyz / (max(abs(wp.w), 1e-6) * signW);
}

vec2 intersectSphere(vec3 ro, vec3 rd, vec3 center, float r, float tMin, float tMax) {
  if (tMax <= tMin) return vec2(1.0, -1.0);
  vec3 oc = ro - center;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - r * r;
  float disc = b * b - c;
  if (disc <= 0.0) return vec2(1.0, -1.0);
  float root = sqrt(disc);
  float t0 = max(tMin, -b - root);
  float t1 = min(tMax, -b + root);
  return t1 > t0 ? vec2(t0, t1) : vec2(1.0, -1.0);
}

// Tight convex intersection of a bounding sphere around (0,0,0) with axial slab |z| <= maxAxialZ
// so rays stay strictly concentrated inside the 3D volumetric torus + fireball core from every angle.
vec2 intersectNoseVolume(vec3 ro, vec3 rd, float sphereR, float maxAxialZ, float maxT) {
  vec2 span = intersectSphere(ro, rd, vec3(0.0), sphereR, 0.0, maxT);
  if (span.y <= span.x) return vec2(1.0, -1.0);
  if (abs(rd.z) > 1e-6) {
    float iz = 1.0 / rd.z;
    float za = (-maxAxialZ - ro.z) * iz;
    float zb = ( maxAxialZ - ro.z) * iz;
    span.x = max(span.x, min(za, zb));
    span.y = min(span.y, max(za, zb));
  } else if (abs(ro.z) > maxAxialZ) {
    return vec2(1.0, -1.0);
  }
  return span.y > span.x ? span : vec2(1.0, -1.0);
}

// Exact analytical intersection of ray with Z-aligned capped cylinder: x^2 + y^2 <= cylR^2, z in [zLo, zHi]
vec2 intersectZCylinder(vec3 ro, vec3 rd, float cylR, float zLo, float zHi, float maxT) {
  float a = dot(rd.xy, rd.xy);
  float b = dot(ro.xy, rd.xy);
  float c = dot(ro.xy, ro.xy) - cylR * cylR;
  float t0 = 0.0;
  float t1 = maxT;

  if (a > 1e-8) {
    float disc = b * b - a * c;
    if (disc <= 0.0) return vec2(1.0, -1.0);
    float s = sqrt(disc);
    t0 = max(t0, (-b - s) / a);
    t1 = min(t1, (-b + s) / a);
  } else if (c > 0.0) {
    return vec2(1.0, -1.0);
  }

  if (abs(rd.z) > 1e-6) {
    float iz = 1.0 / rd.z;
    float za = (zLo - ro.z) * iz;
    float zb = (zHi - ro.z) * iz;
    t0 = max(t0, min(za, zb));
    t1 = min(t1, max(za, zb));
  } else if (ro.z < zLo || ro.z > zHi) {
    return vec2(1.0, -1.0);
  }

  return t1 > t0 ? vec2(t0, t1) : vec2(1.0, -1.0);
}

void main() {
  if (uAge <= 0.0005) discard;

  bool isWater = uSurface < 0.5;
  bool isAir = uSurface > 1.5;
  bool isLand = !isWater && !isAir;

  // Tandem phase timing:
  //   Precursor: uAge in [0 .. 0.16s] (compact standoff ignition + thin precursor flash)
  //   Main lance: mainAge = uAge - uDelay in [0 .. 1.05s] (peak at 0.02..0.35s, vapor wake to 0.95s)
  float preLife = smoothstep(0.002, 0.016, uAge) * (1.0 - smoothstep(0.055, ${PRECURSOR_DURATION.toFixed(2)}, uAge));
  float mainAge = uAge - uDelay;
  float safeMain = max(mainAge, 0.0);
  float jetPunch = smoothstep(0.001, 0.024, mainAge);
  float jetLife = mainAge > 0.0 ? (1.0 - smoothstep(0.26, 0.92, mainAge)) : 0.0;
  float wakeLife = mainAge > 0.0 ? (smoothstep(0.02, 0.12, mainAge) * (1.0 - smoothstep(0.32, 0.96, mainAge))) : 0.0;
  float throatFlash = mainAge > 0.0 ? (1.0 - smoothstep(0.008, 0.30, mainAge)) : 0.0;
  float ringLife = mainAge > 0.0
    ? (smoothstep(0.002, 0.024, mainAge) * (1.0 - smoothstep(0.18, 0.52, mainAge)))
    : (preLife * 0.78);
  float spallLife = mainAge > 0.0
    ? (smoothstep(0.004, 0.032, mainAge) * (1.0 - smoothstep(0.22, 0.58, mainAge)))
    : 0.0;

  if (preLife <= 0.001 && jetLife <= 0.001 && wakeLife <= 0.001 && throatFlash <= 0.001 && ringLife <= 0.001) {
    discard;
  }

  vec2 safeVP = max(uViewport, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / safeVP;
  float sceneD = texture(uSceneDepthTex, uv).r;

  vec3 rayVec = vWorldPos - uEye;
  float rayLen = length(rayVec);
  if (rayLen < 1e-5) discard;
  vec3 ray = rayVec / rayLen;

  float stopWorld = 1.0e7;
  if (sceneD < 0.99998) {
    vec3 hitPt = unprojectWorld(uv, sceneD, uInvVP);
    stopWorld = max(0.0, dot(hitPt - uEye, ray));
  }

  // Transform camera ray into WORLD-METER lance-aligned local frame:
  //   local.x = uAxis (m), local.y = vAxis (m), local.z = axial distance forward from standoff nose (m)
  //   z = 0           -> Standoff warhead detonation nose (18..24 m above impact on Sea/Land; origin on Air)
  //   z = standoffM   -> Target surface impact point (Sea/Land)
  float standoffM = isAir ? 0.0 : clamp(uStandoffM, 18.0, 24.0);
  vec3 pNoseWorld = uOrigin - uInc * standoffM;
  vec3 relEye = uEye - pNoseWorld;
  vec3 ro = vec3(dot(relEye, uAxisU), dot(relEye, uAxisV), dot(relEye, uInc));
  vec3 rd = vec3(dot(ray, uAxisU), dot(ray, uAxisV), dot(ray, uInc));

  // Physical lance reach in meters:
  //   Sea & Land: fires strictly FORWARD & DOWNWARD from standoff nose (z=0) straight into impact (z=standoffM+2m)
  //   Midair: fires forward & downward ~64 m along dive vector with sharp bow-shock spear tip
  float airReachM = clamp(uRadius * 1.95, 52.0, 74.0);
  float fwdLenM = isAir
    ? mix(12.0, airReachM, jetPunch) * (1.0 - 0.10 * smoothstep(0.40, 0.94, safeMain))
    : mix(standoffM * 0.48, standoffM + 2.2, jetPunch);
  float backLenM = isAir ? 3.2 : 2.6;

  float seedOff = fract(uSeed * 0.317) * 23.0;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));

  vec3 accum = vec3(0.0);
  float opacityAcc = 0.0;

  // ==========================================================================
  // SUB-PASS 1: DEAD-STRAIGHT COAXIAL HYPERVELOCITY PLASMA LANCE (Tight Cylinder!)
  //   - Exact cylinder intersection -> ~0.24 m step size (zero grid stipple!)
  //   - Strictly axisymmetric radial profile -> ZERO corkscrew / DNA wobble!
  //   - 6-8 crisp, symmetric, collinear Mach shock diamonds + white-cyan core
  //     + hot golden-amber outer shear envelope + subtle tapered bow-shock sheath
  // ==========================================================================
  if (mainAge > 0.0 && (jetLife > 0.001 || wakeLife > 0.001)) {
    float cylR = isAir ? 4.6 : 3.8;
    vec2 cylSpan = intersectZCylinder(ro, rd, cylR, -backLenM - 0.8, fwdLenM + 2.5, stopWorld);
    if (cylSpan.y > cylSpan.x) {
      const int LANCE_STEPS = 24;
      float segLen = (cylSpan.y - cylSpan.x) / float(LANCE_STEPS);
      float t = cylSpan.x + jitter * segLen;

      // 6-8 crisp standing collinear Mach shock diamonds (7 on Sea/Land, 8 on Midair)
      float diamondCount = isAir ? 8.0 : 7.0;
      float coreBaseM = isAir ? 0.58 : 0.48;
      float coreTipM  = isAir ? 0.16 : 0.34;

      for (int i = 0; i < LANCE_STEPS; ++i) {
        vec3 p = ro + rd * t;
        float z = p.z;
        float rPerp = length(p.xy);

        // Soft hardware-depth termination cleanly at water/terrain/hull surface
        float depthFade = smoothstep(0.0, max(segLen * 1.6, 0.35), stopWorld - t);

        float zNorm = z < 0.0 ? (-z / max(backLenM, 0.5)) : (z / max(fwdLenM, 1.0));
        float axialEnv = smoothstep(-backLenM, 0.35, z)
                       * (1.0 - smoothstep(isAir ? 0.88 : 0.96, 1.03, zNorm));
        float dirGain = mix(0.38 * (1.0 - smoothstep(0.0, backLenM, max(-z, 0.0))), 1.0, smoothstep(-0.65, 0.45, z));

        // Smooth cylindrical outer taper to 0 before cylinder edge
        float cylTaper = 1.0 - smoothstep(cylR * 0.76, cylR * 0.98, rPerp);

        if (axialEnv > 0.001 && cylTaper > 0.001) {
          // Tapered razor-straight core radius (strictly axisymmetric — never wobbles!)
          float coreR = mix(coreBaseM, coreTipM, smoothstep(0.0, 0.96, zNorm))
                      * (0.62 + 0.38 * jetLife);

          // Standing collinear Mach shock diamonds strictly along straight axis
          float machZone = smoothstep(0.03, 0.10, zNorm) * (1.0 - smoothstep(0.88, 0.98, zNorm)) * step(0.0, z);
          float cellCoord = max(z, 0.0) / max(fwdLenM, 1.0) * diamondCount;
          float cellU = fract(cellCoord);       // 0..1 within each standing shock cell
          float dNodeZ = abs(cellU - 0.5) * 2.0; // 0 at crisp Mach shock node, 1 at expansion waist
          float nodePulse = exp(-sq(dNodeZ / 0.42));
          float shimmer = 0.88 + 0.12 * sin(safeMain * 42.0 - floor(cellCoord) * 1.9 + seedOff);

          // Subtle symmetric pinch-swell of straight plasma core (±20% — strictly straight!)
          float pinchR = coreR * (0.86 + 0.28 * nodePulse);

          // Strictly axisymmetric supersonic plasma flow streaks streaming FORWARD (+z)
          float fastStream = fbmAxis(vec2(rPerp * 1.35, z * 0.58 - safeMain * 78.0 + seedOff));
          float shearTex = fbmAxis(vec2(rPerp * 2.15, z * 1.05 - safeMain * 54.0 + seedOff * 1.7));

          // 1) Blazing razor-straight white-cyan central plasma core (modulated cleanly at nodes)
          float coreQ = rPerp / max(pinchR, 0.05);
          float coreGlow = exp(-coreQ * coreQ * 3.9) * axialEnv * jetLife * dirGain
                         * (0.68 + 0.42 * nodePulse) * (0.88 + 0.24 * fastStream);

          // 2) Crisp, unmistakably legible standing Mach shock diamonds (true diamond |r|/rD + |dz|/zD!)
          float dDiamond = (rPerp / max(coreR * 2.40, 0.12)) + (dNodeZ / 0.56);
          float machDiamond = exp(-dDiamond * dDiamond * 5.2) * machZone * jetLife * shimmer;
          float focalQ = length(vec2(rPerp / max(coreR * 1.18, 0.07), dNodeZ / 0.28));
          float machFocal = exp(-focalQ * focalQ * 4.5) * machZone * jetLife * shimmer;

          // 3) Hot golden-amber copper-liner outer shear envelope coaxial around the straight jet
          float sheathR = mix(coreBaseM * 2.55, coreTipM * 2.35, smoothstep(0.0, 0.96, zNorm))
                        * (0.72 + 0.28 * jetLife);
          float sheathQ = rPerp / max(sheathR, 0.16);
          float outerSheath = exp(-sheathQ * sheathQ * 2.35) * (1.0 - 0.55 * exp(-coreQ * coreQ * 3.0))
                            * axialEnv * jetLife * (0.58 + 0.52 * shearTex) * dirGain;

          // 4) Subtle, seamless supersonic Mach shock-cone bow wave at spear tip (ZERO cartoon arrowhead!)
          float bowWave = 0.0;
          float tipZ = isAir ? (fwdLenM * 0.97) : min(fwdLenM, standoffM - 0.5);
          float backFromTip = tipZ - z;
          if (backFromTip > 0.0 && backFromTip < (isAir ? 16.0 : 5.0)) {
            float coneSlope = isAir ? 0.145 : 0.24;
            float bowR = coreTipM * 0.55 + backFromTip * coneSlope;
            float bowW = 0.18 + backFromTip * 0.048;
            float bowQ = abs(rPerp - bowR) / bowW;
            // Smooth exponential decay backwards -> ZERO hard flat rear cutoff edge!
            float bowFade = smoothstep(0.0, 0.85, backFromTip)
                          * exp(-backFromTip * (isAir ? 0.26 : 0.65))
                          * (1.0 - smoothstep(isAir ? 10.0 : 3.2, isAir ? 16.0 : 5.0, backFromTip));
            bowWave = exp(-bowQ * bowQ * 4.4) * bowFade * sq(jetLife) * (0.65 + 0.35 * fastStream);
          }

          // 5) Tapered ionized vaporized jet wake lingering cleanly after main plasma fades (0.3..0.92s)
          float wakeR = mix(0.95, 0.30, zNorm) * (0.72 + 0.42 * safeMain);
          float wakeQ = rPerp / max(wakeR, 0.16);
          float vaporWake = exp(-wakeQ * wakeQ * 2.6) * axialEnv * wakeLife * (1.0 - jetLife * 0.72)
                          * (0.42 + 0.58 * shearTex) * dirGain;

          // Spectral palette:
          //   Core: intense electric white-cyan HDR
          //   Mach diamonds: blazing white-cyan-violet standing shock focal nodes
          //   Outer shear envelope: electric cyan ionization near nozzle -> hot golden-amber copper vapor along jet
          //   Bow wave: delicate translucent ice-cyan shock envelope
          vec3 coreCol    = vec3(3.4, 9.8, 17.6);
          vec3 diamondCol = vec3(7.2, 12.6, 19.2);
          vec3 sheathCol  = isWater
            ? mix(vec3(0.48, 3.9, 9.6), vec3(5.4, 2.35, 0.30), smoothstep(0.48, 0.92, zNorm))
            : mix(vec3(0.45, 3.8, 9.6), vec3(6.4, 2.35, 0.24), smoothstep(0.46, 0.88, zNorm));
          vec3 bowCol     = vec3(2.2, 6.2, 11.4);
          vec3 wakeCol    = isLand
            ? vec3(1.55, 0.88, 0.42)
            : isWater
              ? vec3(0.75, 2.10, 3.45)
              : vec3(1.15, 1.75, 2.75);

          vec3 stepRad = coreCol * coreGlow * 3.3
                       + diamondCol * (machDiamond * 4.6 + machFocal * 6.0)
                       + sheathCol * outerSheath * 1.45
                       + bowCol * bowWave * 0.92
                       + wakeCol * vaporWake * 0.64;

          vec3 contrib = stepRad * cylTaper * depthFade * segLen * 0.56;
          accum += contrib;
          opacityAcc += dot(contrib, vec3(0.2126, 0.7152, 0.0722)) * 0.085;
        }
        t += segLen;
      }
    }
  }

  // ==========================================================================
  // SUB-PASS 2: TRUE 3D VOLUMETRIC STANDOFF BLAST TORUS + BILLOWING FIREBALL CORE AT z = 0
  //   - ZERO 2D flat planes anywhere! 100% genuine 3D raymarched volumetric vortex torus
  //     with front-to-back Beer-Lambert self-occlusion & 3-octave poloidal curl turbulence,
  //     fused seamlessly with the turbulent detonation fireball core around pNoseWorld!
  //   - True 3D perspective, thickness & sculptural fiery relief from EVERY viewing angle:
  //     side-on (0 deg elevation), 3/4 oblique, top-down, and underneath!
  // ==========================================================================
  if (ringLife > 0.001 || preLife > 0.001 || throatFlash > 0.001) {
    float ringAge = mainAge > 0.0 ? safeMain : uAge;
    float ringGrow = pow(max(ringAge, 0.001), 0.66);
    float ringRadiusM = isAir
      ? (1.85 + 9.8 * ringGrow)
      : (1.15 + 5.2 * ringGrow);
    float tubeR = clamp((isAir ? 0.96 : 0.85) + ringAge * (isAir ? 2.15 : 1.75), 0.85, 2.10);

    float maxSphereR = isAir ? 13.5 : 9.5;
    float coreBoundR = isAir ? 5.2 : 4.0;
    float ringOuterR = ringRadiusM + tubeR * 2.05;
    float noseSphereR = min(maxSphereR, max(coreBoundR, ringLife > 0.001 ? ringOuterR : coreBoundR));
    float maxAxialZ = min(noseSphereR, max(coreBoundR, tubeR * 2.25 + 0.55));

    vec2 noseSpan = intersectNoseVolume(ro, rd, noseSphereR, maxAxialZ, stopWorld);
    if (noseSpan.y > noseSpan.x) {
      const int NOSE_STEPS = 16;
      float segLen = (noseSpan.y - noseSpan.x) / float(NOSE_STEPS);
      float t = noseSpan.x + jitter * segLen;
      float noseBright = max(preLife * 1.35, throatFlash * 1.48 + jetLife * 0.44);
      float coreScale = (isAir ? 1.15 : 0.92) * (0.86 + 0.22 * smoothstep(0.0, 0.22, ringAge));
      float tubeNorm = 1.10 / (0.54 + 0.46 * tubeR);
      float rollAng = ringAge * 4.2;
      float cRoll = cos(rollAng);
      float sRoll = sin(rollAng);

      // Front-to-back Beer-Lambert volumetric integration so near turbulent fiery coils
      // physically sculpt & self-occlude far coils (eliminates creamy whiteout at limbs!)
      vec3 noseRad = vec3(0.0);
      float noseTrans = 1.0;

      for (int i = 0; i < NOSE_STEPS; ++i) {
        if (noseTrans < 0.03) break;
        vec3 p = ro + rd * t;
        float rLen = length(p);
        float sTaper = 1.0 - smoothstep(noseSphereR * 0.78, noseSphereR, rLen);
        float zTaper = 1.0 - smoothstep(maxAxialZ * 0.76, maxAxialZ, abs(p.z));
        float envTaper = sTaper * zTaper;
        float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.35), stopWorld - t);

        if (envTaper > 0.001 && depthFade > 0.001) {
          float rXY = length(p.xy);
          vec2 radDir = rXY > 1e-4 ? (p.xy / rXY) : vec2(1.0, 0.0);
          vec2 qRaw = vec2(rXY - ringRadiusM, p.z);

          // Poloidal vortex roll + radial blast advection in true 3D (seamless across 360 deg!)
          vec2 qRolled = vec2(cRoll * qRaw.x - sRoll * qRaw.y, sRoll * qRaw.x + cRoll * qRaw.y);
          vec3 pCurl = vec3(radDir * (ringRadiusM + qRolled.x), qRolled.y);
          vec3 pFlow = mix(p, pCurl, 0.55) - vec3(radDir * (ringAge * 2.4), 0.0);

          // 3-scale 3D billowing turbulence matched to the 0.85..2.1 m torus tube (zero closeup hatching!)
          float n0 = smoothNoise3(pFlow * 0.62 + vec3(seedOff, -ringAge * 3.4, seedOff * 0.63));
          float n1 = smoothNoise3(pFlow * 1.42 + vec3(-seedOff * 0.71, ringAge * 6.2, seedOff * 1.13));
          float n2 = smoothNoise3(pFlow * 2.15 + vec3(seedOff * 1.37, 11.4, -ringAge * 8.5));
          float fbm3 = n0 * 0.54 + n1 * 0.32 + n2 * 0.14;
          float signedTurb = fbm3 - 0.5;
          float ridge = 1.0 - abs(n1 * 2.0 - 1.0);
          float fineRidge = 1.0 - abs(n2 * 2.0 - 1.0);

          float stepExt = 0.0;
          vec3 stepEmit = vec3(0.0);

          // 2A) True 3D sculpted turbulent volumetric blast torus (thick fleshy 0.85..2.1 m tube!)
          if (ringLife > 0.001) {
            vec2 qWarped = qRaw + vec2(signedTurb * tubeR * 1.05, (n1 - 0.5) * tubeR * 0.82 + (n0 - 0.5) * tubeR * 0.52);
            float dTorus = length(vec2(qWarped.x, qWarped.y * 0.92));
            float tq = dTorus / tubeR;

            if (tq < 1.80) {
              // Crisp displaced billowing flame body (zero blurry sausage edge!)
              float shellEdge = tq + (0.48 - fbm3) * 0.66 - fineRidge * 0.12;
              float bodyMask = 1.0 - smoothstep(0.28, 1.18, shellEdge);
              float wispMask = (1.0 - smoothstep(0.74, 1.58, shellEdge)) * smoothstep(0.46, 0.86, n1 * 0.55 + n2 * 0.45);
              float torusDens = (bodyMask * (0.58 + 0.62 * fbm3) + wispMask * 0.38) * ringLife * tubeNorm;

              if (torusDens > 0.002) {
                // High-contrast 3D blackbody temperature: scorching crimson-orange outer curls ->
                // roaring fiery amber billows -> blazing molten golden-white core fissures!
                float coreHeat = exp(-tq * tq * 4.4);
                float fissure = smoothstep(0.40, 0.92, ridge * 0.65 + fineRidge * 0.35);
                float temp = saturate(
                  coreHeat * (0.54 + 0.46 * fissure)
                  + (1.0 - smoothstep(0.15, 1.12, tq)) * (0.28 * fbm3 + 0.22 * ridge)
                  - wispMask * 0.18
                );
                // Cool slightly as ring expands & dissipates into fiery amber-ember vortex
                float coolFade = mix(1.0, 0.72, smoothstep(0.16, 0.50, ringAge));
                temp *= coolFade;

                // AgX-calibrated fiery blackbody palette (rich orange/amber relief, ZERO flat marshmallow!)
                vec3 deepEmber  = vec3(1.15, 0.16, 0.02);
                vec3 fieryAmber = vec3(3.15, 0.92, 0.08);
                vec3 moltenGold = vec3(6.10, 3.85, 1.28);
                vec3 fireCol = mix(deepEmber, fieryAmber, smoothstep(0.06, 0.50, temp));
                fireCol = mix(fireCol, moltenGold, smoothstep(0.54, 0.95, temp));

                // Volumetric sculpting: outer turbulent crests darken slightly to carve 3D relief
                float relief = 0.52 + 0.72 * smoothstep(0.18, 0.86, temp * 0.75 + ridge * 0.35);
                float tExt = torusDens * 1.22;
                stepExt += tExt;
                stepEmit += fireCol * relief * tExt;
              }
            }
          }

          // 2B) Billowing 3D turbulent detonation fireball core at (0, 0, 0)
          if (noseBright > 0.001) {
            float dCoreRaw = length(vec3(p.xy, p.z * 1.16));
            float dCoreWarp = max(0.0, dCoreRaw + signedTurb * (0.85 * coreScale));
            float fbCore = exp(-sq(dCoreWarp / (1.06 * coreScale))) * noseBright;
            float fbBillow = exp(-sq(dCoreWarp / (1.88 * coreScale))) * noseBright
                           * smoothstep(0.24, 0.86, fbm3 + 0.14 * ridge);
            float fbExt = (fbCore * 1.55 + fbBillow * 0.38) * 0.95;
            if (fbExt > 0.002) {
              vec3 coreHue = mainAge > 0.0
                ? vec3(6.0, 9.6, 15.8)
                : vec3(6.0, 4.1, 1.55);
              vec3 billowHue = mix(vec3(1.85, 0.38, 0.04), vec3(3.8, 1.35, 0.18), smoothstep(0.25, 0.82, fbm3 + ridge * 0.25));
              stepExt += fbExt;
              stepEmit += coreHue * fbCore * 1.40 + billowHue * fbBillow * 0.32;
            }
          }

          if (stepExt > 0.001) {
            float stepAlpha = (1.0 - exp(-stepExt * segLen)) * envTaper * depthFade;
            vec3 avgCol = stepEmit / max(stepExt, 1e-4);
            noseRad += noseTrans * stepAlpha * avgCol;
            noseTrans *= (1.0 - stepAlpha * 0.82);
          }
        }
        t += segLen;
      }

      float noseOp = 1.0 - noseTrans;
      if (noseOp > 0.0005) {
        accum += noseRad;
        opacityAcc = max(opacityAcc, noseOp);
      }
    }
  }

  // ==========================================================================
  // SUB-PASS 3: MOLTEN WHITE-HOT CONTACT SPLASH & CRATER BREACH AT z = standoffM (Sea & Land!)
  //   - Exact spot where the downward lance slams into water/ground!
  //   - White-hot superheated impact center + molten golden-amber slag crown (Land)
  //     or electric turquoise-white cavitation burst (Sea)
  // ==========================================================================
  if (!isAir && mainAge > 0.0 && (throatFlash > 0.001 || spallLife > 0.001 || jetLife > 0.001)) {
    float splashR = 8.5;
    vec3 impactLocal = vec3(0.0, 0.0, standoffM);
    vec2 impSpan = intersectSphere(ro, rd, impactLocal, splashR, 0.0, stopWorld);
    if (impSpan.y > impSpan.x) {
      const int IMP_STEPS = 12;
      float segLen = (impSpan.y - impSpan.x) / float(IMP_STEPS);
      float t = impSpan.x + jitter * segLen;

      for (int i = 0; i < IMP_STEPS; ++i) {
        vec3 p = ro + rd * t;
        vec3 q = p - impactLocal; // q.z = 0 at surface impact, q.z < 0 flares back up above surface!
        float rPerp = length(q.xy);
        float sTaper = 1.0 - smoothstep(splashR * 0.72, splashR, length(q));
        float depthFade = smoothstep(0.0, max(segLen * 1.5, 0.35), stopWorld - t);

        // White-hot molten contact breach core right at surface impact
        float coreD = length(vec3(q.xy * 0.85, q.z * 1.15));
        float hotCore = exp(-sq(coreD / 1.95)) * (throatFlash * 1.55 + jetLife * 0.72);
        float hotHalo = exp(-sq(coreD / 4.20)) * (throatFlash * 0.78 + jetLife * 0.36);

        // Upward-flaring molten contact splash / spall crown (strictly around impact throat)
        float crown = 0.0;
        if (spallLife > 0.001 && q.z < 1.2 && q.z > -6.8) {
          float backM = max(0.0, -q.z + 0.45);
          float crownR = 1.2 + backM * 0.82;
          float crownW = 0.65 + backM * 0.24;
          float cq = abs(rPerp - crownR) / crownW;
          float cFade = smoothstep(-6.8, -1.6, q.z) * (1.0 - smoothstep(0.4, 1.2, q.z));
          float nSpall = smoothNoise3(q * 0.85 + vec3(seedOff, 0.0, safeMain * 14.0));
          crown = exp(-cq * cq * 2.8) * cFade * smoothstep(0.24, 0.78, nSpall) * spallLife * 1.65;
        }

        vec3 impCoreCol = isLand ? vec3(10.5, 8.6, 5.4) : vec3(7.2, 10.8, 14.6);
        vec3 impHaloCol = isLand ? vec3(6.8, 2.65, 0.38) : vec3(1.6, 6.2, 10.4);
        vec3 spallCol   = isLand ? vec3(7.4, 2.55, 0.28) : vec3(2.4, 6.8, 10.2);

        vec3 stepRad = impCoreCol * hotCore * 1.65
                     + impHaloCol * hotHalo * 1.15
                     + spallCol * crown * 1.75;

        vec3 contrib = stepRad * sTaper * depthFade * segLen * 0.36;
        accum += contrib;
        opacityAcc += dot(contrib, vec3(0.2126, 0.7152, 0.0722)) * 0.09;
        t += segLen;
      }
    }
  }

  // Soft asymptotic HDR ceiling: preserves crisp electric cyan-white core & fiery golden sheath without whiteout blob
  vec3 softHdr = accum / (vec3(1.0) + accum * 0.085);
  float peak = max(softHdr.r, max(softHdr.g, softHdr.b));
  if (peak < 0.00004) discard;

  fragColor = vec4(softHdr, clamp(opacityAcc, 0.0, 1.0));
}
`;

function toVec3(v, target, fx = 0, fy = 0, fz = 0) {
  if (!v) return target.set(fx, fy, fz);
  if (Array.isArray(v)) return target.set(v[0] ?? fx, v[1] ?? fy, v[2] ?? fz);
  return target.set(v.x ?? fx, v.y ?? fy, v.z ?? fz);
}

function buildOrthonormalBasis(inc, outU, outV) {
  const ref = Math.abs(inc.y) < 0.9
    ? new THREE.Vector3(0, 1, 0)
    : new THREE.Vector3(1, 0, 0);
  outU.crossVectors(inc, ref);
  if (outU.lengthSq() < 1e-10) outU.set(1, 0, 0);
  else outU.normalize();
  outV.crossVectors(inc, outU).normalize();
}

export function createFocusedLancePool(maxSlots = 4) {
  const slotCount = Math.max(1, Math.floor(maxSlots));
  const lanceScene = new THREE.Scene();
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);

  const tmpVP = new THREE.Matrix4();
  const tmpInvVP = new THREE.Matrix4();
  const tmpDrawSize = new THREE.Vector2();
  const tmpBasisMat = new THREE.Matrix4();
  const tmpCenter = new THREE.Vector3();
  const tmpNose = new THREE.Vector3();

  let spawnCounter = 1;

  const slots = [];
  for (let i = 0; i < slotCount; i++) {
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FOCUSED_LANCE_VS,
      fragmentShader: FOCUSED_LANCE_FS,
      uniforms: {
        uInvVP: { value: new THREE.Matrix4() },
        uEye: { value: new THREE.Vector3() },
        uViewport: { value: new THREE.Vector2(1280, 720) },
        uSceneDepthTex: { value: null },
        uOrigin: { value: new THREE.Vector3() },
        uInc: { value: new THREE.Vector3(0.50, -0.76, 0.41).normalize() },
        uAxisU: { value: new THREE.Vector3(1, 0, 0) },
        uAxisV: { value: new THREE.Vector3(0, 0, 1) },
        uRadius: { value: 24.0 },
        uStandoffM: { value: 21.0 },
        uAge: { value: 0.0 },
        uDelay: { value: TANDEM_DELAY },
        uSurface: { value: SurfaceKind.Land },
        uSeed: { value: 1.0 + i * 7.13 },
        uTime: { value: 0.0 },
      },
      side: THREE.BackSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });

    const mesh = new THREE.Mesh(boxGeo, mat);
    mesh.visible = false;
    mesh.frustumCulled = false;
    lanceScene.add(mesh);

    slots.push({
      active: false,
      age: 0,
      delay: TANDEM_DELAY,
      life: TANDEM_DELAY + MAIN_DURATION,
      radius: 24.0,
      standoffM: 21.0,
      surface: SurfaceKind.Land,
      origin: new THREE.Vector3(),
      inc: new THREE.Vector3(0.50, -0.76, 0.41).normalize(),
      axisU: new THREE.Vector3(1, 0, 0),
      axisV: new THREE.Vector3(0, 0, 1),
      seed: 1.0,
      mat,
      mesh,
    });
  }

  function updateSlotTransform(slot) {
    const isAir = slot.surface > 1.5;
    const standoffM = isAir ? 0.0 : slot.standoffM;
    const airReachM = Math.max(52.0, Math.min(74.0, slot.radius * 1.95));
    const fwdMaxM = isAir ? (airReachM + 6.0) : (standoffM + 10.5);
    const backMaxM = isAir ? 14.5 : 10.5;
    const axialLen = fwdMaxM + backMaxM;
    // Generous radial bounding proxy so the 3D volumetric standoff blast torus (up to 13.5 m Air / 9.5 m Surface) never clips
    const radialSpan = (isAir ? 16.0 : 12.0) * 2.0;

    tmpNose.copy(slot.origin).addScaledVector(slot.inc, -standoffM);
    const midS = 0.5 * (fwdMaxM - backMaxM);
    tmpCenter.copy(tmpNose).addScaledVector(slot.inc, midS);

    tmpBasisMat.makeBasis(slot.axisU, slot.axisV, slot.inc);
    slot.mesh.position.copy(tmpCenter);
    slot.mesh.quaternion.setFromRotationMatrix(tmpBasisMat);
    slot.mesh.scale.set(radialSpan, radialSpan, axialLen);
    slot.mesh.updateMatrixWorld(true);
  }

  function spawn(pos, incomingDir, radius, surface = SurfaceKind.Land, opts = null) {
    let slot = slots[0];
    let bestAge = -1;
    for (let i = 0; i < slots.length; i++) {
      if (!slots[i].active) {
        slot = slots[i];
        break;
      }
      if (slots[i].age > bestAge) {
        bestAge = slots[i].age;
        slot = slots[i];
      }
    }

    toVec3(pos, slot.origin, 0, 0, 0);
    toVec3(incomingDir, slot.inc, 0.50, -0.76, 0.41);
    if (slot.inc.lengthSq() < 1e-8) {
      slot.inc.set(0.50, -0.76, 0.41);
    }
    slot.inc.normalize();
    buildOrthonormalBasis(slot.inc, slot.axisU, slot.axisV);

    const delay = opts && Number.isFinite(opts.delay) ? Math.max(0, opts.delay) : TANDEM_DELAY;
    slot.radius = Number.isFinite(radius) && radius > 0.5 ? radius : 24.0;
    slot.surface = Number.isFinite(surface) ? surface : SurfaceKind.Land;
    slot.standoffM = opts && Number.isFinite(opts.standoffM)
      ? opts.standoffM
      : computeFocusedStandoffMeters(slot.radius, slot.surface);
    slot.delay = delay;
    slot.life = delay + MAIN_DURATION;
    slot.age = 0.001;
    slot.seed = opts && Number.isFinite(opts.seed) ? opts.seed : (spawnCounter++ * 17.371);
    slot.active = true;
    slot.mesh.visible = true;

    const u = slot.mat.uniforms;
    u.uOrigin.value.copy(slot.origin);
    u.uInc.value.copy(slot.inc);
    u.uAxisU.value.copy(slot.axisU);
    u.uAxisV.value.copy(slot.axisV);
    u.uRadius.value = slot.radius;
    u.uStandoffM.value = slot.standoffM;
    u.uAge.value = slot.age;
    u.uDelay.value = slot.delay;
    u.uSurface.value = slot.surface;
    u.uSeed.value = slot.seed;

    updateSlotTransform(slot);
    return slot;
  }

  function update(dt, time = 0) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const safeTime = Number.isFinite(time) ? time : 0;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s.active) continue;
      s.age += safeDt;
      if (s.age >= s.life) {
        s.active = false;
        s.mesh.visible = false;
        s.mat.uniforms.uAge.value = 0.0;
        continue;
      }
      s.mat.uniforms.uAge.value = s.age;
      s.mat.uniforms.uTime.value = safeTime;
    }
  }

  function renderPass3c(renderer, camera, sceneDepthTex, viewport = null) {
    if (!renderer || !camera) return;
    let anyActive = false;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].active) {
        anyActive = true;
        break;
      }
    }
    if (!anyActive) return;

    camera.updateMatrixWorld();
    tmpVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    tmpInvVP.copy(tmpVP).invert();

    let vw;
    let vh;
    if (viewport && typeof viewport === 'object') {
      if (Array.isArray(viewport)) {
        vw = viewport[0];
        vh = viewport[1];
      } else {
        vw = viewport.x ?? viewport.width;
        vh = viewport.y ?? viewport.height;
      }
    }
    if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw < 1 || vh < 1) {
      renderer.getDrawingBufferSize(tmpDrawSize);
      vw = Math.max(1, tmpDrawSize.x);
      vh = Math.max(1, tmpDrawSize.y);
    }

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s.active) continue;
      const u = s.mat.uniforms;
      u.uInvVP.value.copy(tmpInvVP);
      u.uEye.value.copy(camera.position);
      u.uViewport.value.set(vw, vh);
      u.uSceneDepthTex.value = sceneDepthTex || null;
    }

    renderer.render(lanceScene, camera);
  }

  function clear() {
    for (let i = 0; i < slots.length; i++) {
      slots[i].active = false;
      slots[i].age = 0;
      slots[i].mesh.visible = false;
      slots[i].mat.uniforms.uAge.value = 0.0;
    }
  }

  function warmUp(renderer, camera) {
    if (!renderer || !camera) return;
    const s0 = slots[0];
    const prevVis = s0.mesh.visible;
    s0.mesh.visible = true;
    renderer.compile(lanceScene, camera);
    s0.mesh.visible = prevVis;
  }

  function dispose() {
    clear();
    for (let i = 0; i < slots.length; i++) {
      slots[i].mat.dispose();
    }
    boxGeo.dispose();
  }

  return {
    spawn,
    update,
    renderPass3c,
    clear,
    warmUp,
    dispose,
  };
}

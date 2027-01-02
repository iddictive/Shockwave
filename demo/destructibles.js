// Shockwave Physical Destruction & Dynamic Rigid-Body System (Land Proving Range + Sea DDG-51)
// 100% deterministic (ZERO Math.random() — uses createSeededRng), ZERO runtime geometry/material
// allocation (everything pre-allocated & compiled at boot), 60 FPS locked at Retina 2x,
// cumulative across Click-to-Detonate strikes, and cleanly restored on Clear.

import * as THREE from 'three';
import {
  EXPLOSION_SPECS,
  SurfaceKind,
  clamp,
  createSeededRng,
  evaluateNuclearState,
  evaluateObstacleDiffraction,
  smoothstep,
} from './explosion_math.js?v=23';

const GRAVITY = 24.5;
const MAX_PENDING_EVENTS = 96;
const MAX_CONCRETE_CHUNKS = 20;
const CONTAINER_PANEL_COUNT = 7;
const SHIP_SCORCH_SLOTS = 3;
const MAX_LAND_FIRES = 16;
const MAX_SEA_FIRES = 6;
const MAX_FUEL_HALVES = 4;
const MAX_FUEL_CAPS = 6;
const MAX_SHIP_DEBRIS = 8;
const BLEVE_COOKOFF_DELAY_SEC = 0.45;

// Scratch objects reused every frame — ZERO per-frame heap allocations!
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const _m1 = new THREE.Matrix4();
const _objDummy = new THREE.Object3D();
const _colA = new THREE.Color();
const _colB = new THREE.Color();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _cornerSigns = [
  [-1, -1, -1],
  [1, -1, -1],
  [-1, 1, -1],
  [1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [-1, 1, 1],
  [1, 1, 1],
];

// Reusable typed buffers for dust puff emission (zero allocation on impact)
const _dustPosBuf = new Float32Array(32 * 3);
const _dustMetaBuf = new Float32Array(32 * 4);
const _dustNormBuf = new Float32Array(32 * 3);

// ============================================================================
// Ship Superstructure Deck-Scorch Flash Shader (zero discard, smooth Gaussian)
// ============================================================================
const SHIP_SCORCH_VS = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SHIP_SCORCH_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform float uScorch;
uniform float uFlash;
uniform float uSeed;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float vNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  vec2 centered = (vUv - 0.5) * 2.0;
  float r2 = dot(centered, centered);
  float n1 = vNoise(vUv * 5.2 + vec2(uSeed * 1.7, uSeed * 2.3));
  float n2 = vNoise(vUv * 12.5 - vec2(uSeed * 3.1, uSeed * 0.9));
  float fbm = n1 * 0.65 + n2 * 0.35;

  // Smooth Gaussian falloff to exact 0 well inside quad edge (zero hard boundary, zero discard)
  float edgeFade = smoothstep(1.0, 0.62, sqrt(max(r2, 0.0)));
  float sootMask = exp(-r2 * (2.6 + (1.0 - fbm) * 1.9)) * edgeFade * clamp(uScorch, 0.0, 1.0);
  float coreMask = exp(-r2 * (5.2 + (1.0 - n2) * 2.8)) * edgeFade * clamp(uFlash, 0.0, 1.0);

  vec3 sootCol = vec3(0.018, 0.016, 0.015) * (0.65 + 0.55 * n2);
  vec3 emberCol = mix(vec3(1.8, 0.36, 0.04), vec3(6.8, 3.6, 1.15), clamp(coreMask * 1.35, 0.0, 1.0));
  vec3 col = mix(sootCol, emberCol, clamp(coreMask * 1.45, 0.0, 1.0));
  float alpha = clamp(sootMask * 0.86 + coreMask * 0.92, 0.0, 0.96);
  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// GPU-Instanced Persistent Wreckage Fire & Rising Dark Diesel Smoke Shaders
// Zero runtime alloc, world-space vertical smoke rise (works on 22-deg listing ship!),
// optional soft-depth against sceneRT, and full Day / Dusk / Night mood awareness.
// ============================================================================
function buildWreckageSmokeVS(maxSlots) {
  return /* glsl */ `
precision highp float;

in float aSlot;
in float aPhase;
in vec3 aJitter; // spreadX, spreadZ, sizeScale

uniform float uTime;
uniform vec2 uWindXZ;
uniform vec4 uEmitterPos[${maxSlots}];   // xyz = local anchor, w = intensity01
uniform vec4 uEmitterParam[${maxSlots}]; // x = radiusM, y = riseH, z = jetMode01, w = seed

out vec2 vQuad;
out float vAge;
out float vIntensity;
out float vSeed;
out float vJet;
out float vViewZ;
out vec3 vWorldPos;

void main() {
  int slot = clamp(int(aSlot + 0.5), 0, ${maxSlots - 1});
  vec4 ep = uEmitterPos[slot];
  vec4 prm = uEmitterParam[slot];
  float inten = clamp(ep.w, 0.0, 1.5);
  if (inten <= 0.002 || prm.x <= 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vQuad = vec2(0.0);
    vAge = 1.0;
    vIntensity = 0.0;
    vSeed = 0.0;
    vJet = 0.0;
    vViewZ = 1.0;
    vWorldPos = vec3(0.0);
    return;
  }

  float jet = clamp(prm.z, 0.0, 1.0);
  float rate = mix(0.20, 0.34, jet);
  float age = fract(uTime * rate + aPhase);
  float baseR = prm.x;
  float riseH = max(prm.y, 8.0);
  float seed = prm.w + aPhase * 19.7;

  // Transform anchor with parent (tracks rolling/listing DDG-51 hull!) then rise in WORLD +Y!
  vec3 anchorW = (modelMatrix * vec4(ep.xyz, 1.0)).xyz;
  float riseCurve = pow(max(age, 0.0001), 0.88) * riseH;
  float swayX = sin(age * 6.2 + seed) * baseR * (0.32 + 0.95 * age);
  float swayZ = cos(age * 5.4 - seed * 1.3) * baseR * (0.32 + 0.95 * age);
  vec2 windD = uWindXZ * (age * (riseH * 0.068));

  vec3 centerW = anchorW + vec3(
    aJitter.x * baseR * 0.48 + swayX + windD.x,
    riseCurve + baseR * 0.55,
    aJitter.y * baseR * 0.48 + swayZ + windD.y
  );

  float puffR = baseR * aJitter.z * mix(0.62, 2.65, pow(max(age, 0.0001), 0.68)) * (0.78 + 0.28 * min(inten, 1.2));
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

  float ang = (aPhase * 6.283185 + uTime * mix(0.32, -0.28, step(0.5, fract(seed * 0.37))));
  float ca = cos(ang);
  float sa = sin(ang);
  vec2 rotP = vec2(position.x * ca - position.y * sa, position.x * sa + position.y * ca);
  vec3 wp = centerW + camRight * (rotP.x * puffR) + camUp * (rotP.y * puffR);

  vec4 viewP = viewMatrix * vec4(wp, 1.0);
  vQuad = position.xy;
  vAge = age;
  vIntensity = inten;
  vSeed = seed;
  vJet = jet;
  vViewZ = -viewP.z;
  vWorldPos = wp;
  gl_Position = projectionMatrix * viewP;
}
`;
}

const WRECKAGE_SMOKE_FS = /* glsl */ `
precision highp float;

in vec2 vQuad;
in float vAge;
in float vIntensity;
in float vSeed;
in float vJet;
in float vViewZ;
in vec3 vWorldPos;

out vec4 fragColor;

uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientSky;
uniform float uNightFactor;
uniform float uDuskFactor;
uniform vec3 uBlastPos;
uniform vec3 uBlastColor;
uniform float uBlastIntensity;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;
uniform float uCamNear;
uniform float uCamFar;

float wHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float wNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(wHash21(i), wHash21(i + vec2(1.0, 0.0)), f.x),
    mix(wHash21(i + vec2(0.0, 1.0)), wHash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float wFbm(vec2 p) {
  return wNoise2(p) * 0.56 + wNoise2(p * 2.13 + vec2(4.7, -3.1)) * 0.30 + wNoise2(p * 4.31 - vec2(1.9, 6.2)) * 0.14;
}

float wLinearZ(float rawD) {
  if (rawD >= 0.99999) return 1.0e7;
  float n = uCamNear > 1e-5 ? uCamNear : 0.5;
  float f = uCamFar > n ? uCamFar : 12000.0;
  float ndc = rawD * 2.0 - 1.0;
  return (2.0 * n * f) / max(f + n - ndc * (f - n), 1e-4);
}

void main() {
  if (vIntensity <= 0.002) discard;
  float r = length(vQuad);
  if (r >= 0.99) discard;

  vec2 uvN = vQuad * 2.35 + vec2(vSeed * 3.1, -vAge * 2.4 - uTime * 0.25);
  float n1 = wFbm(uvN);
  float n2 = wFbm(uvN * 2.1 + vec2(-vSeed * 1.7, vAge * 1.9));
  float billow = smoothstep(0.18, 0.80, n1 * 0.62 + n2 * 0.38 + (1.0 - r) * 0.28);
  float radialSoft = 1.0 - smoothstep(0.12, 0.96, r + (n1 - 0.5) * 0.36);

  float lifeEnv = smoothstep(0.0, 0.14, vAge) * pow(max(1.0 - vAge, 0.0), 1.35);
  float depthSoft = 1.0;
  if (uUseSceneDepth > 0.5 && uViewport.x > 1.0 && uViewport.y > 1.0) {
    float rawD = texture(uSceneDepthTex, gl_FragCoord.xy / uViewport).r;
    if (rawD < 0.99999) {
      depthSoft = smoothstep(-0.25, 1.8, wLinearZ(rawD) - vViewZ);
    }
  }

  float alpha = clamp(radialSoft * billow * lifeEnv * min(vIntensity, 1.2) * depthSoft * 0.78, 0.0, 0.82);
  if (alpha <= 0.0001) discard;

  float duskF = clamp(uDuskFactor, 0.0, 1.0);
  float nightF = clamp(uNightFactor, 0.0, 1.0);
  vec3 sunL = normalize(dot(uSunDir, uSunDir) > 1e-4 ? uSunDir : vec3(0.68, 0.38, -0.62));
  float nz = sqrt(max(0.0, 1.0 - min(r * r, 0.98)));
  vec3 approxN = normalize(vec3(vQuad.x * 0.65, vQuad.y * 0.70 + 0.32, nz));
  float sunWrap = 0.24 + 0.76 * clamp(dot(approxN, sunL) * 0.5 + 0.5, 0.0, 1.0);

  // Thick hydrocarbon diesel-soot charcoal with backlit golden Dusk edge & moonlit Night silhouette
  vec3 sootDark = vec3(0.012, 0.012, 0.014);
  vec3 sootRim  = mix(vec3(0.092, 0.098, 0.108), vec3(0.24, 0.12, 0.06), duskF * 0.75);
  sootRim = mix(sootRim, vec3(0.022, 0.032, 0.056), nightF * 0.88);
  vec3 col = mix(sootDark, sootRim, sunWrap * (0.45 + 0.55 * n2));

  // Warm orange-amber fire under-lighting illuminating base of dark smoke column!
  float fireUnder = (1.0 - smoothstep(0.02, 0.42, vAge)) * smoothstep(0.45, -0.55, vQuad.y) * (0.55 + 0.45 * n2);
  float flicker = 0.82 + 0.18 * sin(uTime * 11.4 + vSeed * 2.3);
  col += vec3(2.2, 0.58, 0.07) * fireUnder * min(vIntensity, 1.3) * flicker * (1.0 + 0.45 * nightF);

  if (uBlastIntensity > 0.001) {
    vec3 toB = uBlastPos - vWorldPos;
    float d2 = dot(toB, toB);
    float atten = 1.0 / (1.0 + d2 * 0.00018);
    col += uBlastColor * atten * uBlastIntensity * 0.52;
  }

  fragColor = vec4(col, alpha);
}
`;

function buildWreckageFireVS(maxSlots) {
  return /* glsl */ `
precision highp float;

in float aSlot;
in float aPhase;
in vec3 aJitter; // spreadX, spreadZ, sizeScale

uniform float uTime;
uniform vec2 uWindXZ;
uniform vec4 uEmitterPos[${maxSlots}];   // xyz = local anchor, w = intensity01
uniform vec4 uEmitterParam[${maxSlots}]; // x = radiusM, y = riseH, z = jetMode01, w = seed

out vec2 vQuad;
out float vAge;
out float vIntensity;
out float vSeed;
out float vJet;
out float vViewZ;

void main() {
  int slot = clamp(int(aSlot + 0.5), 0, ${maxSlots - 1});
  vec4 ep = uEmitterPos[slot];
  vec4 prm = uEmitterParam[slot];
  float inten = clamp(ep.w, 0.0, 1.8);
  if (inten <= 0.002 || prm.x <= 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vQuad = vec2(0.0);
    vAge = 1.0;
    vIntensity = 0.0;
    vSeed = 0.0;
    vJet = 0.0;
    vViewZ = 1.0;
    return;
  }

  float jet = clamp(prm.z, 0.0, 1.0);
  float rate = mix(1.35, 2.75, jet);
  float age = fract(uTime * rate + aPhase);
  float baseR = prm.x;
  float seed = prm.w + aPhase * 23.1;

  // Pressurized cook-off / tank rupture jet shoots taller & tighter than open pool flames
  float flameH = baseR * mix(2.2, 4.8, jet) * (0.75 + 0.35 * min(inten, 1.4));
  vec3 anchorW = (modelMatrix * vec4(ep.xyz, 1.0)).xyz;
  float swayAmp = baseR * mix(0.28, 0.12, jet) * age;
  vec2 windLean = uWindXZ * (age * mix(0.11, 0.04, jet));

  vec3 centerW = anchorW + vec3(
    aJitter.x * baseR * mix(0.52, 0.16, jet) + sin(uTime * 8.5 + seed) * swayAmp + windLean.x,
    age * flameH + baseR * 0.28,
    aJitter.y * baseR * mix(0.52, 0.16, jet) + cos(uTime * 7.8 - seed) * swayAmp + windLean.y
  );

  float widthS = baseR * aJitter.z * mix(0.88, 0.44, jet) * mix(1.05, 0.32, age);
  float heightS = baseR * aJitter.z * mix(1.35, 2.15, jet) * mix(0.95, 0.55, age);
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = centerW + camRight * (position.x * widthS) + camUp * (position.y * heightS);

  vec4 viewP = viewMatrix * vec4(wp, 1.0);
  vQuad = position.xy;
  vAge = age;
  vIntensity = inten;
  vSeed = seed;
  vJet = jet;
  vViewZ = -viewP.z;
  gl_Position = projectionMatrix * viewP;
}
`;
}

const WRECKAGE_FIRE_FS = /* glsl */ `
precision highp float;

in vec2 vQuad;
in float vAge;
in float vIntensity;
in float vSeed;
in float vJet;
in float vViewZ;

out vec4 fragColor;

uniform float uTime;
uniform float uNightFactor;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform float uUseSceneDepth;
uniform float uCamNear;
uniform float uCamFar;

float fHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float fNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(fHash21(i), fHash21(i + vec2(1.0, 0.0)), f.x),
    mix(fHash21(i + vec2(0.0, 1.0)), fHash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fLinearZ(float rawD) {
  if (rawD >= 0.99999) return 1.0e7;
  float n = uCamNear > 1e-5 ? uCamNear : 0.5;
  float f = uCamFar > n ? uCamFar : 12000.0;
  float ndc = rawD * 2.0 - 1.0;
  return (2.0 * n * f) / max(f + n - ndc * (f - n), 1e-4);
}

void main() {
  if (vIntensity <= 0.002) {
    fragColor = vec4(0.0);
    return;
  }

  // Tapered teardrop flame tongue with turbulent licking edges (smooth Gaussian -> zero hard cutoff!)
  vec2 q = vQuad;
  float taper = mix(0.88, 1.95, smoothstep(-0.85, 0.95, q.y));
  vec2 shaped = vec2(q.x * taper, q.y * 0.92 + 0.08);
  float r2 = dot(shaped, shaped);

  float scrollY = uTime * mix(4.6, 8.8, vJet) + vSeed * 2.1;
  float turb = fNoise2(vec2(q.x * 3.8 + vSeed, q.y * 3.2 - scrollY)) * 0.65
             + fNoise2(vec2(q.x * 7.6 - vSeed, q.y * 6.4 - scrollY * 1.6)) * 0.35;

  float edgeFade = smoothstep(1.0, 0.32, sqrt(max(r2, 0.0)));
  float body = exp(-r2 * (3.2 + (1.0 - turb) * 2.8)) * edgeFade;
  float lifeEnv = smoothstep(0.0, 0.14, vAge) * pow(max(1.0 - vAge, 0.0), 1.45);

  float depthSoft = 1.0;
  if (uUseSceneDepth > 0.5 && uViewport.x > 1.0 && uViewport.y > 1.0) {
    float rawD = texture(uSceneDepthTex, gl_FragCoord.xy / uViewport).r;
    if (rawD < 0.99999) {
      depthSoft = smoothstep(-0.20, 1.25, fLinearZ(rawD) - vViewZ);
    }
  }

  float energy = clamp(body * lifeEnv * depthSoft * (0.65 + 0.65 * turb), 0.0, 1.0);
  float hotCore = clamp(energy * (1.35 - vAge * 0.85) * (1.0 + 0.45 * vJet), 0.0, 1.0);
  vec3 crimson = vec3(1.15, 0.14, 0.015);
  vec3 amber   = vec3(3.40, 1.12, 0.14);
  vec3 whiteHot = vec3(6.20, 4.65, 2.35);
  vec3 col = mix(crimson, amber, smoothstep(0.10, 0.58, hotCore));
  col = mix(col, whiteHot, smoothstep(0.55, 0.96, hotCore));

  float flicker = 0.78 + 0.22 * sin(uTime * 15.2 + vSeed * 4.1);
  float moodGain = 1.0 + 0.32 * clamp(uNightFactor, 0.0, 1.0);
  vec3 finalRgb = col * energy * min(vIntensity, 1.6) * flicker * moodGain * 0.74;
  fragColor = vec4(finalRgb, 1.0);
}
`;

function createWreckageFireSmokeSystem(parentGroup, maxSlots, smokePerSlot, firePerSlot, seedBase) {
  const rng = createSeededRng(seedBase);
  const emitterPos = Array.from({ length: maxSlots }, () => new THREE.Vector4(0, 0, 0, 0));
  const emitterParam = Array.from({ length: maxSlots }, () => new THREE.Vector4(1.4, 14.0, 0.0, 1.0));
  const slotsMeta = Array.from({ length: maxSlots }, (_, i) => ({
    active: false,
    seed: 1.7 + i * 7.31,
  }));

  function buildInstancedQuadGeo(perSlot) {
    const total = maxSlots * perSlot;
    const base = new THREE.PlaneGeometry(2.0, 2.0, 1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.attributes.position = base.attributes.position;
    geo.instanceCount = total;

    const aSlot = new Float32Array(total);
    const aPhase = new Float32Array(total);
    const aJitter = new Float32Array(total * 3);
    let idx = 0;
    for (let s = 0; s < maxSlots; s++) {
      for (let p = 0; p < perSlot; p++) {
        aSlot[idx] = s;
        aPhase[idx] = (p + rng() * 0.75) / perSlot;
        aJitter[idx * 3] = (rng() - 0.5) * 2.0;
        aJitter[idx * 3 + 1] = (rng() - 0.5) * 2.0;
        aJitter[idx * 3 + 2] = 0.72 + rng() * 0.56;
        idx++;
      }
    }
    geo.setAttribute('aSlot', new THREE.InstancedBufferAttribute(aSlot, 1));
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(aPhase, 1));
    geo.setAttribute('aJitter', new THREE.InstancedBufferAttribute(aJitter, 3));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 12, 0), 260);
    return geo;
  }

  const smokeGeo = buildInstancedQuadGeo(smokePerSlot);
  const fireGeo = buildInstancedQuadGeo(firePerSlot);

  const smokeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: buildWreckageSmokeVS(maxSlots),
    fragmentShader: WRECKAGE_SMOKE_FS,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0.0 },
      uWindXZ: { value: new THREE.Vector2(5.2, 8.6) },
      uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
      uSunColor: { value: new THREE.Color(0.92, 0.96, 1.0) },
      uAmbientSky: { value: new THREE.Color(0.24, 0.30, 0.38) },
      uNightFactor: { value: 0.0 },
      uDuskFactor: { value: 0.0 },
      uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
      uBlastColor: { value: new THREE.Color(1.0, 0.45, 0.08) },
      uBlastIntensity: { value: 0.0 },
      uEmitterPos: { value: emitterPos },
      uEmitterParam: { value: emitterParam },
      uSceneDepthTex: { value: null },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uUseSceneDepth: { value: 0.0 },
      uCamNear: { value: 0.5 },
      uCamFar: { value: 12000.0 },
    },
  });

  const fireMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: buildWreckageFireVS(maxSlots),
    fragmentShader: WRECKAGE_FIRE_FS,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0.0 },
      uWindXZ: { value: new THREE.Vector2(5.2, 8.6) },
      uNightFactor: { value: 0.0 },
      uEmitterPos: { value: emitterPos },
      uEmitterParam: { value: emitterParam },
      uSceneDepthTex: { value: null },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uUseSceneDepth: { value: 0.0 },
      uCamNear: { value: 0.5 },
      uCamFar: { value: 12000.0 },
    },
  });

  const smokeMesh = new THREE.Mesh(smokeGeo, smokeMat);
  smokeMesh.frustumCulled = false;
  smokeMesh.renderOrder = 6;
  smokeMesh.visible = false;

  const fireMesh = new THREE.Mesh(fireGeo, fireMat);
  fireMesh.frustumCulled = false;
  fireMesh.renderOrder = 7;
  fireMesh.visible = false;

  if (parentGroup) {
    parentGroup.add(smokeMesh, fireMesh);
  }

  let activeCount = 0;

  function setEmitter(slotIdx, x, y, z, intensity, radiusM = 1.6, riseH = 16.0, jetMode = 0.0) {
    if (slotIdx < 0 || slotIdx >= maxSlots) return;
    const inten = clamp(intensity, 0.0, 1.8);
    const wasActive = slotsMeta[slotIdx].active;
    const nowActive = inten > 0.002;
    if (!wasActive && nowActive) activeCount++;
    else if (wasActive && !nowActive) activeCount = Math.max(0, activeCount - 1);
    slotsMeta[slotIdx].active = nowActive;
    emitterPos[slotIdx].set(x, y, z, inten);
    emitterParam[slotIdx].set(radiusM, riseH, clamp(jetMode, 0.0, 1.0), slotsMeta[slotIdx].seed);
    const show = activeCount > 0;
    smokeMesh.visible = show;
    fireMesh.visible = show;
  }

  function updateEmitterPos(slotIdx, x, y, z) {
    if (slotIdx < 0 || slotIdx >= maxSlots || !slotsMeta[slotIdx].active) return;
    emitterPos[slotIdx].x = x;
    emitterPos[slotIdx].y = y;
    emitterPos[slotIdx].z = z;
  }

  function clear() {
    for (let i = 0; i < maxSlots; i++) {
      slotsMeta[i].active = false;
      emitterPos[i].set(0, 0, 0, 0);
    }
    activeCount = 0;
    smokeMesh.visible = false;
    fireMesh.visible = false;
  }

  function setTimeAndMood(timeSec, duskF, nightF, windX, windZ, envOpts = null) {
    const su = smokeMat.uniforms;
    const fu = fireMat.uniforms;
    su.uTime.value = timeSec;
    fu.uTime.value = timeSec;
    su.uDuskFactor.value = duskF;
    su.uNightFactor.value = nightF;
    fu.uNightFactor.value = nightF;
    if (Number.isFinite(windX) && Number.isFinite(windZ)) {
      su.uWindXZ.value.set(windX, windZ);
      fu.uWindXZ.value.set(windX, windZ);
    }
    if (envOpts) {
      if (envOpts.sunDir) su.uSunDir.value.copy(envOpts.sunDir);
      if (envOpts.sunColor) su.uSunColor.value.copy(envOpts.sunColor);
      if (envOpts.ambientSky) su.uAmbientSky.value.copy(envOpts.ambientSky);
      if (envOpts.blastPos) su.uBlastPos.value.copy(envOpts.blastPos);
      if (envOpts.blastColor) su.uBlastColor.value.copy(envOpts.blastColor);
      if (Number.isFinite(envOpts.blastIntensity)) su.uBlastIntensity.value = Math.max(0.0, envOpts.blastIntensity);
    }
  }

  function setSceneDepthTexture(depthTex, viewport, near = 0.5, far = 12000.0) {
    const valid = Boolean(depthTex);
    smokeMat.uniforms.uSceneDepthTex.value = depthTex || null;
    fireMat.uniforms.uSceneDepthTex.value = depthTex || null;
    smokeMat.uniforms.uUseSceneDepth.value = valid ? 1.0 : 0.0;
    fireMat.uniforms.uUseSceneDepth.value = valid ? 1.0 : 0.0;
    if (viewport) {
      smokeMat.uniforms.uViewport.value.set(viewport.x ?? viewport[0] ?? 1, viewport.y ?? viewport[1] ?? 1);
      fireMat.uniforms.uViewport.value.set(viewport.x ?? viewport[0] ?? 1, viewport.y ?? viewport[1] ?? 1);
    }
    smokeMat.uniforms.uCamNear.value = near;
    smokeMat.uniforms.uCamFar.value = far;
    fireMat.uniforms.uCamNear.value = near;
    fireMat.uniforms.uCamFar.value = far;
  }

  function setWarmUpVisible(show) {
    if (show) {
      smokeMesh.visible = true;
      fireMesh.visible = true;
    } else {
      smokeMesh.visible = activeCount > 0;
      fireMesh.visible = activeCount > 0;
    }
  }

  return {
    smokeMesh,
    fireMesh,
    smokeMat,
    fireMat,
    setEmitter,
    updateEmitterPos,
    clear,
    setTimeAndMood,
    setSceneDepthTexture,
    setWarmUpVisible,
    getActiveCount: () => activeCount,
  };
}

// ============================================================================
// Procedural Tank Hazard Striping DataTexture (100% deterministic, zero Canvas2D text)
// ============================================================================
function buildFuelHazardStripeTexture(width = 128, height = 64) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const diag = ((x + y * 2) % 32) < 16;
      const grit = (((x * 37 + y * 91) ^ (x * 13)) & 31) / 31.0;
      const wear = 0.84 + 0.16 * grit;
      const o = (y * width + x) * 4;
      if (diag) {
        data[o] = Math.round(188 * wear);
        data[o + 1] = Math.round(38 * wear);
        data[o + 2] = Math.round(28 * wear);
      } else {
        data[o] = Math.round(224 * wear);
        data[o + 1] = Math.round(218 * wear);
        data[o + 2] = Math.round(206 * wear);
      }
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Curved torn flying steel half-shell for FUEL-01 BLEVE shatter (built once at boot!)
function buildCurvedTankHalfGeometry(radius, length, seed) {
  const rng = createSeededRng(seed);
  const geo = new THREE.CylinderGeometry(radius, radius, length, 16, 4, true, 0, Math.PI);
  geo.rotateZ(Math.PI * 0.5);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let vx = pos.getX(i);
    let vy = pos.getY(i);
    let vz = pos.getZ(i);
    const edgeFactor = Math.abs(vy) < 0.25 ? 1.0 : 0.25;
    const dent = (Math.sin(vx * 1.4 + seed) * 0.14 + (rng() - 0.5) * 0.16) * edgeFactor;
    vy += dent * 0.65;
    vz += dent * 0.85;
    vx += (rng() - 0.5) * 0.12 * edgeFactor;
    pos.setXYZ(i, vx, vy, vz);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildArmoredHullGeometry(len, width, height) {
  // Sloped glacis armored hull profile extruded with crisp beveled edges
  const hl = len * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hl * 0.92, 0.0);
  shape.lineTo(hl * 0.84, 0.0);
  shape.lineTo(hl, height * 0.42);
  shape.lineTo(hl * 0.62, height);
  shape.lineTo(-hl * 0.88, height * 0.94);
  shape.lineTo(-hl, height * 0.52);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.07,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(Math.PI * 0.5); // Align hull length along local +Z!
  geo.computeVertexNormals();
  return geo;
}

function buildSlopedTurretGeometry(len, width, height) {
  const hl = len * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hl * 0.95, 0.0);
  shape.lineTo(hl, 0.0);
  shape.lineTo(hl * 0.72, height * 0.95);
  shape.lineTo(-hl * 0.78, height);
  shape.lineTo(-hl, height * 0.48);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: 0.07,
    bevelSize: 0.06,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(Math.PI * 0.5); // Align turret nose along local +Z!
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// Friedlander / Sadovsky Overpressure & Shock-Arrival Physics
// ============================================================================
export function computeBlastMetrics(blast, targetPos, intactBaffleObb = null) {
  const dx = targetPos.x - blast.origin.x;
  const dy = targetPos.y - blast.origin.y;
  const dz = targetPos.z - blast.origin.z;
  const distHoriz = Math.hypot(dx, dz);
  const dist3d = Math.hypot(dx, dy, dz);
  const typeId = blast.typeId;
  const radius = Math.max(4.0, blast.radius);
  const renderRadius = Math.max(6.0, blast.renderRadius);

  // Calibrated equivalent characteristic blast length L_scale (meters)
  // Designed so default HE at (0,0) -> baffle at 26m stays in 38..68 kPa (holds firm + intact 2.25x diffraction!),
  // while close HE (<16m), direct FocusedJet, 2nd cumulative strike, or Nuclear (>250 kPa) cleanly breach the wall!
  let lScale = (Math.min(radius, 20.0) * 0.33 + Math.max(0.0, radius - 20.0) * 0.11);
  let shockSpeed = Math.max(58.0, 2.15 * renderRadius);
  let arrivalBase = 0.0;
  let thermalGain = 1.0;
  let directionalKpa = 0.0;
  let directionalBoost = false;

  if (typeId === 'nuclear') {
    const tierScale = Math.cbrt(Math.max(1, blast.tier || 1));
    lScale = 26.0 * tierScale;
    shockSpeed = 131.25 * Math.pow(Math.max(1, blast.tier || 1), 0.35);
    thermalGain = 2.2;
  } else if (typeId === 'thermobaric') {
    lScale = radius * 0.30;
    shockSpeed = Math.max(82.0, 2.75 * renderRadius);
    thermalGain = 1.45;
  } else if (typeId === 'focused') {
    lScale = radius * 0.22;
    shockSpeed = Math.max(78.0, 2.65 * renderRadius);
    arrivalBase = 0.16;
    thermalGain = 1.55;

    // Intense tight coaxial directional shaped-charge breach jet aligned with incomingDir
    const inc = blast.incomingDir;
    if (inc) {
      const axial = dx * inc.x + dy * inc.y + dz * inc.z;
      const perpX = dx - inc.x * axial;
      const perpY = dy - inc.y * axial;
      const perpZ = dz - inc.z * axial;
      const perpDist = Math.hypot(perpX, perpY, perpZ);
      if (axial > -6.5 && axial < 20.0 && perpDist < 9.5) {
        const perpEnv = Math.exp(-Math.pow(perpDist / 4.2, 2.0));
        const axialEnv = Math.exp(-Math.max(0.0, axial) / 14.5) * smoothstep(-6.5, -1.0, axial);
        directionalKpa = 360.0 * perpEnv * axialEnv;
      }
      if (distHoriz < 11.5) {
        const prox = 1.0 - smoothstep(2.5, 11.5, distHoriz);
        directionalKpa = Math.max(directionalKpa, 290.0 * prox);
      }
      if (directionalKpa > 65.0) directionalBoost = true;
    }
  } else if (typeId === 'cluster') {
    lScale = radius * (blast.isSub ? 0.32 : 0.26);
    shockSpeed = Math.max(54.0, 2.15 * renderRadius);
    thermalGain = 0.92;
  } else if (typeId === 'incendiary') {
    lScale = radius * 0.20;
    shockSpeed = Math.max(52.0, 2.05 * renderRadius);
    thermalGain = 2.65;
  }

  const effDist = Math.max(dist3d, 2.4);
  const zScaled = effDist / Math.max(lScale, 1.5);
  // Smooth Friedlander/Sadovsky surface-burst peak overpressure (kPa) with mild far-field atmospheric decay
  const farAtten = Math.exp(-zScaled * 0.036);
  let overpressureKpa =
    ((85.0 / zScaled) + (310.0 / (zScaled * zScaled)) + (880.0 / (zScaled * zScaled * zScaled))) * farAtten;

  // Thermobaric sustained long-tail impulse pushes farther props (radar whip, outer bollards);
  // Incendiary burster charge delivers intense thermal scorch with much lighter blast overpressure.
  if (typeId === 'thermobaric') {
    overpressureKpa *= 1.0 + 0.56 * smoothstep(3.0, 10.0, zScaled);
  } else if (typeId === 'incendiary') {
    overpressureKpa *= 0.14;
  }
  overpressureKpa += directionalKpa;

  // Intact blast baffle OBB attenuates shockwave behind its shadow cone; breached gap lets full blast through!
  if (intactBaffleObb && !directionalBoost) {
    const diff = evaluateObstacleDiffraction(
      targetPos.x,
      targetPos.y,
      targetPos.z,
      blast.origin.x,
      blast.origin.y,
      blast.origin.z,
      dist3d,
      Math.max(4.0, renderRadius * 0.22),
      [intactBaffleObb]
    );
    if (diff.shadowMask > 0.5 && diff.signedDist > 0.5) {
      overpressureKpa *= clamp(diff.transmission * 0.85, 0.38, 0.72);
    }
  }

  // Causal shock-arrival time (NEVER instant teleport on t=0 — minimum 0.02s even on point-blank hit)
  const travelSec = distHoriz / Math.max(shockSpeed, 25.0);
  const tArrive = arrivalBase + Math.max(0.02, travelSec);

  const thermalDist = lScale * (typeId === 'incendiary' ? 9.5 : 5.2);
  const scorchDelta = clamp(
    (1.0 - smoothstep(thermalDist * 0.18, thermalDist, dist3d)) * 0.72 * thermalGain,
    0.0,
    1.0
  );

  return {
    distHoriz,
    dist3d,
    overpressureKpa,
    tArrive,
    shockSpeed,
    scorchDelta,
    directionalBoost,
  };
}

// ============================================================================
// Deterministic Geometry Helpers (Built ONCE at Boot — Zero Runtime Alloc!)
// ============================================================================
function buildJaggedConcreteSlabGeometry(seed, sx, sy, sz) {
  const rng = createSeededRng(seed);
  const geo = new THREE.BoxGeometry(sx, sy, sz, 2, 2, 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    // Deterministic vertex cleavage so every slab reads as jagged broken concrete
    const h =
      0.78 +
      0.28 * Math.sin(vx * 3.7 + vy * 5.1 + seed * 0.31) +
      0.16 * Math.cos(vz * 4.3 - vx * 2.9 + seed * 0.73);
    const jitter = 0.88 + rng() * 0.24;
    pos.setXYZ(i, vx * h * jitter, vy * (0.86 + 0.22 * h), vz * (0.84 + 0.24 * jitter));
  }
  geo.computeVertexNormals();
  return geo;
}

function buildBuckledPanelGeometry(w, h, d, seed) {
  const geo = new THREE.BoxGeometry(w, h, d, 4, 2, 4);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const bend = Math.sin((vz / Math.max(d, 0.5)) * Math.PI * 1.3 + seed) * 0.16;
    const crease = Math.cos((vx / Math.max(w, 0.5)) * Math.PI + seed * 0.7) * 0.08;
    if (w < h && w < d) {
      pos.setX(i, vx + bend + crease);
    } else if (h < w && h < d) {
      pos.setY(i, vy + bend + crease);
    } else {
      pos.setZ(i, vz + bend + crease);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

function buildBreachedBafflePierGeometry(isLeft) {
  const shape = new THREE.Shape();
  if (isLeft) {
    shape.moveTo(-7.25, -0.35);
    shape.lineTo(-2.35, -0.35);
    shape.lineTo(-2.65, 0.85);
    shape.lineTo(-3.25, 1.85);
    shape.lineTo(-2.75, 2.95);
    shape.lineTo(-3.65, 4.15);
    shape.lineTo(-3.20, 5.15);
    shape.lineTo(-7.25, 5.15);
  } else {
    shape.moveTo(2.25, -0.35);
    shape.lineTo(7.25, -0.35);
    shape.lineTo(7.25, 5.15);
    shape.lineTo(3.05, 5.15);
    shape.lineTo(3.75, 4.30);
    shape.lineTo(2.85, 3.25);
    shape.lineTo(3.40, 2.10);
    shape.lineTo(2.70, 1.05);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 1.72,
    bevelEnabled: true,
    bevelThickness: 0.14,
    bevelSize: 0.12,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -0.86);
  geo.computeVertexNormals();
  return geo;
}

function buildBreachedRubbleSillGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(-2.85, -0.40);
  shape.lineTo(2.85, -0.40);
  shape.lineTo(2.65, 0.72);
  shape.lineTo(1.75, 0.52);
  shape.lineTo(0.85, 0.86);
  shape.lineTo(-0.25, 0.42);
  shape.lineTo(-1.35, 0.78);
  shape.lineTo(-2.45, 0.55);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 1.84,
    bevelEnabled: true,
    bevelThickness: 0.12,
    bevelSize: 0.10,
    bevelSegments: 1,
  });
  geo.translate(0, 0, -0.92);
  geo.computeVertexNormals();
  return geo;
}

function setShadowFlags(obj, cast = true, receive = true) {
  obj.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = cast;
      child.receiveShadow = receive;
    }
  });
}

// ============================================================================
// Rigid-Body 6-DOF Physics Integrator with Heightfield 8-Corner Collision
// ============================================================================
function stepRigidBody6DOF(body, dt, evalTerrain, onImpact) {
  if (!body.active || body.sleeping) return false;

  // Integrate linear velocity & position
  body.vel.y -= GRAVITY * dt;
  const airDrag = Math.exp(-body.linearDrag * dt);
  body.vel.x *= airDrag;
  body.vel.z *= airDrag;

  body.pos.x += body.vel.x * dt;
  body.pos.y += body.vel.y * dt;
  body.pos.z += body.vel.z * dt;

  // Integrate quaternion via angular velocity
  const wSq = body.angVel.lengthSq();
  if (wSq > 1e-8) {
    const wMag = Math.sqrt(wSq);
    _v1.copy(body.angVel).multiplyScalar(1.0 / wMag);
    _q1.setFromAxisAngle(_v1, wMag * dt);
    body.quat.premultiply(_q1).normalize();
  }
  const angDrag = Math.exp(-body.angularDrag * dt);
  body.angVel.multiplyScalar(angDrag);

  // Broad-phase terrain check: skip all 8 corner evaluations while clearly airborne (~80% fewer evalTerrain calls!)
  const centerGy = evalTerrain(body.pos.x, body.pos.z);
  let maxPen = 0.0;
  let deepCornerLocalX = 0.0;
  let deepCornerLocalY = 0.0;
  let deepCornerLocalZ = 0.0;
  let deepWorldX = body.pos.x;
  let deepWorldY = centerGy;
  let deepWorldZ = body.pos.z;

  if (body.pos.y - centerGy <= body.boundingR + 0.55) {
    if (body.isSphere) {
      const pen = centerGy + body.radiusY - body.pos.y;
      if (pen > 0.0) {
        maxPen = pen;
        deepCornerLocalY = -body.radiusY;
      }
    } else {
      const hx = body.hx;
      const hy = body.hy;
      const hz = body.hz;
      for (let c = 0; c < 8; c++) {
        const s = _cornerSigns[c];
        _v2.set(s[0] * hx, s[1] * hy, s[2] * hz).applyQuaternion(body.quat);
        const wx = body.pos.x + _v2.x;
        const wy = body.pos.y + _v2.y;
        const wz = body.pos.z + _v2.z;
        const gy = evalTerrain(wx, wz);
        const pen = gy - wy;
        if (pen > maxPen) {
          maxPen = pen;
          deepCornerLocalX = _v2.x;
          deepCornerLocalY = _v2.y;
          deepCornerLocalZ = _v2.z;
          deepWorldX = wx;
          deepWorldY = gy;
          deepWorldZ = wz;
        }
      }
    }
  }

  if (maxPen > 0.0) {
    body.pos.y += maxPen;

    // Terrain normal via central finite difference
    const eps = 0.55;
    const hL = evalTerrain(deepWorldX - eps, deepWorldZ);
    const hR = evalTerrain(deepWorldX + eps, deepWorldZ);
    const hD = evalTerrain(deepWorldX, deepWorldZ - eps);
    const hU = evalTerrain(deepWorldX, deepWorldZ + eps);
    _v3.set(-(hR - hL) / (2.0 * eps), 1.0, -(hU - hD) / (2.0 * eps)).normalize();

    // Contact point velocity: v_c = v + w x r
    _v4.set(deepCornerLocalX, deepCornerLocalY, deepCornerLocalZ);
    _v5.copy(body.angVel).cross(_v4).add(body.vel);

    const vn = _v5.dot(_v3);
    if (vn < 0.0) {
      const impactSpeed = -vn;
      const e = impactSpeed > 1.75 ? body.restitution : 0.0;
      const jn = -(1.0 + e) * vn;

      // Apply normal bounce impulse
      body.vel.addScaledVector(_v3, jn);

      // Tangential ground friction
      const tx = _v5.x - vn * _v3.x;
      const ty = _v5.y - vn * _v3.y;
      const tz = _v5.z - vn * _v3.z;
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 1e-4) {
        const jt = Math.min(tLen * 0.62, jn * body.friction);
        body.vel.x -= (tx / tLen) * jt;
        body.vel.y -= (ty / tLen) * jt;
        body.vel.z -= (tz / tLen) * jt;
      }

      // Off-center lever-arm torque from terrain contact (authentic cartwheel/tumble + settling!)
      const invInertia = 1.0 / Math.max(0.65, body.inertiaScale);
      _v2.set(
        _v4.y * _v3.z - _v4.z * _v3.y,
        _v4.z * _v3.x - _v4.x * _v3.z,
        _v4.x * _v3.y - _v4.y * _v3.x
      );
      body.angVel.addScaledVector(_v2, jn * invInertia * 0.42);
      body.angVel.multiplyScalar(0.76);
      body.bounces++;

      if (impactSpeed > 2.6 && body.impactCooldown <= 0.0 && typeof onImpact === 'function') {
        body.impactCooldown = 0.22;
        onImpact(body, deepWorldX, deepWorldY, deepWorldZ, _v3, impactSpeed);
      }
    }

    // Check resting / sleep criterion
    const speedSq = body.vel.lengthSq();
    const spinSq = body.angVel.lengthSq();
    if (speedSq < 0.09 && spinSq < 0.08 && body.pos.y - evalTerrain(body.pos.x, body.pos.z) < Math.max(body.hy, body.hx, body.hz) + 0.45) {
      body.settleTimer += dt;
      if (body.settleTimer > 0.35) {
        body.vel.set(0, 0, 0);
        body.angVel.set(0, 0, 0);
        body.sleeping = true;
      }
    } else {
      body.settleTimer = 0.0;
    }
  } else {
    body.settleTimer = 0.0;
  }

  if (body.impactCooldown > 0.0) {
    body.impactCooldown = Math.max(0.0, body.impactCooldown - dt);
  }

  if (body.mesh) {
    body.mesh.position.copy(body.pos);
    body.mesh.quaternion.copy(body.quat);
  }
  return true;
}

function makeBodyState(mesh, hx, hy, hz, opts = {}) {
  return {
    mesh,
    active: false,
    sleeping: true,
    isSphere: Boolean(opts.isSphere),
    radiusY: opts.radiusY || hy,
    hx,
    hy,
    hz,
    boundingR: opts.isSphere ? (opts.radiusY || hy) : Math.hypot(hx, hy, hz),
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    angVel: new THREE.Vector3(),
    restitution: opts.restitution ?? 0.34,
    friction: opts.friction ?? 0.58,
    linearDrag: opts.linearDrag ?? 0.14,
    angularDrag: opts.angularDrag ?? 0.48,
    inertiaScale: opts.inertiaScale ?? Math.max(1.2, hx * hx + hy * hy + hz * hz),
    bounces: 0,
    settleTimer: 0.0,
    impactCooldown: 0.0,
    isMetal: Boolean(opts.isMetal),
    dustScale: opts.dustScale ?? 1.0,
  };
}

// ============================================================================
// Main Factory: createDestructiblesSystem
// ============================================================================
export function createDestructiblesSystem(opts) {
  const {
    landmarks,
    shipTarget,
    baffle,
    bunker,
    containers,
    radar,
    bollards,
    boulders,
    materials,
    evalLandTerrainHeight,
    callbacks = {},
  } = opts;

  const evalTerrain =
    typeof evalLandTerrainHeight === 'function' ? evalLandTerrainHeight : () => 0.0;
  const emitDustCb = typeof callbacks.onEmitDust === 'function' ? callbacks.onEmitDust : null;
  const emitSparksCb = typeof callbacks.onEmitSparks === 'function' ? callbacks.onEmitSparks : null;
  const onObstaclesDirty = typeof callbacks.onObstaclesDirty === 'function' ? callbacks.onObstaclesDirty : null;
  const onSecondaryDetonation =
    typeof callbacks.onSecondaryDetonation === 'function' ? callbacks.onSecondaryDetonation : null;
  const onDestructionEvent =
    typeof callbacks.onDestructionEvent === 'function' ? callbacks.onDestructionEvent : null;

  const simRng = createSeededRng(48151623);
  let simClock = 0.0;
  let globalSparkCooldown = 0.0;
  let globalDustCooldown = 0.0;
  let bollardAudioCooldown = 0.0;
  let obbsDirty = false;
  let lightingMood = 'day';
  let duskFactor = 0.0;
  let nightFactor = 0.0;

  const pendingBlasts = [];

  function emitDestructionAudio(kind, pos, intensity = 0.8) {
    if (!onDestructionEvent) return;
    if (kind === 'metal' && intensity < 0.32) {
      if (bollardAudioCooldown > 0.0) return;
      bollardAudioCooldown = 0.14;
    }
    const p = pos
      ? (pos.isVector3 ? pos.clone() : new THREE.Vector3(pos.x ?? 0, pos.y ?? 0, pos.z ?? 0))
      : new THREE.Vector3();
    onDestructionEvent({ kind, pos: p, intensity: clamp(intensity, 0.05, 1.5) });
  }

  // Dedicated dynamic wreckage root inside Land landmarks (automatically toggles with Land visibility!)
  const wreckageGroup = new THREE.Group();
  wreckageGroup.name = 'destructible-wreckage';
  landmarks.add(wreckageGroup);

  // Pre-allocated GPU-instanced Persistent Wreckage Fire & Rising Dark Diesel Smoke Pools
  const landFireSystem = createWreckageFireSmokeSystem(wreckageGroup, MAX_LAND_FIRES, 14, 8, 902101);
  const seaFireSystem = createWreckageFireSmokeSystem(shipTarget, MAX_SEA_FIRES, 16, 10, 774123);

  // --------------------------------------------------------------------------
  // Pre-allocated Shared Scorch & Fracture Materials (ZERO runtime compilation!)
  // --------------------------------------------------------------------------
  const scorchDarkColor = new THREE.Color('#141210');
  const emberGlowColor = new THREE.Color('#ff5e14');

  const concreteFractureMat = materials.concreteMat.clone();
  concreteFractureMat.color = new THREE.Color('#5a554e');
  concreteFractureMat.roughness = 0.96;

  const concreteScorchedMat = materials.concreteMat.clone();
  concreteScorchedMat.color = new THREE.Color('#3c3934');
  concreteScorchedMat.roughness = 0.95;

  const concreteChunkMat = new THREE.MeshStandardMaterial({
    color: '#6b655c',
    bumpMap: materials.concreteMat.bumpMap,
    bumpScale: 0.45,
    roughness: 0.94,
    metalness: 0.04,
  });

  const concreteSpallMat = new THREE.MeshStandardMaterial({
    color: '#4c4740',
    bumpMap: materials.concreteMat.bumpMap,
    bumpScale: 0.38,
    roughness: 0.95,
    metalness: 0.04,
  });

  const baffleScorchMat = materials.concreteMat.clone();
  const baffleBaseColor = baffleScorchMat.color.clone();

  const bunkerScorchMat = materials.concreteMat.clone();
  const bunkerBaseColor = bunkerScorchMat.color.clone();

  const rebarMat = new THREE.MeshStandardMaterial({
    color: '#4c3426',
    roughness: 0.72,
    metalness: 0.78,
  });

  const burntSteelMat = new THREE.MeshStandardMaterial({
    color: '#22262b',
    roughness: 0.54,
    metalness: 0.74,
  });

  const doorwayInteriorMat = new THREE.MeshStandardMaterial({
    color: '#030406',
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.04,
  });

  const panelMatA = materials.paintedContainerMatA.clone();
  panelMatA.color.lerp(scorchDarkColor, 0.34);
  panelMatA.roughness = 0.84;

  const panelMatB = materials.paintedContainerMatB.clone();
  panelMatB.color.lerp(scorchDarkColor, 0.34);
  panelMatB.roughness = 0.84;

  // Bind cloned scorchable concrete material onto baffle intact wall & bunker body so scorching is per-structure!
  baffle.group.traverse((ch) => {
    if (ch.isMesh && ch.material === materials.concreteMat) {
      ch.material = baffleScorchMat;
    }
  });
  bunker.group.traverse((ch) => {
    if (ch.isMesh && ch.material === materials.concreteMat) {
      ch.material = bunkerScorchMat;
    }
  });

  // --------------------------------------------------------------------------
  // 1) Reinforced Concrete Blast Baffle Wall (Intact + Pre-Allocated Breached Kit)
  // --------------------------------------------------------------------------
  const baffleBreachedGroup = new THREE.Group();
  baffleBreachedGroup.position.set(baffle.pos.x, baffle.pos.y, baffle.pos.z);
  baffleBreachedGroup.rotation.y = baffle.yaw;
  baffleBreachedGroup.visible = false;

  const leftPierMesh = new THREE.Mesh(buildBreachedBafflePierGeometry(true), concreteFractureMat);
  const rightPierMesh = new THREE.Mesh(buildBreachedBafflePierGeometry(false), concreteFractureMat);
  const rubbleSillMesh = new THREE.Mesh(buildBreachedRubbleSillGeometry(), concreteScorchedMat);
  baffleBreachedGroup.add(leftPierMesh, rightPierMesh, rubbleSillMesh);

  // Remaining flanking buttresses, sheared center buttress stump, coping stubs & hazard stripe stubs
  const buttGeo = new THREE.BoxGeometry(0.95, 4.6, 2.5);
  for (const ox of [-5.2, 5.2]) {
    const butt = new THREE.Mesh(buttGeo, concreteFractureMat);
    butt.position.set(ox, 1.9, -1.65);
    butt.rotation.x = 0.32;
    baffleBreachedGroup.add(butt);
  }
  const centerButtStump = new THREE.Mesh(
    buildJaggedConcreteSlabGeometry(9421, 1.05, 1.25, 1.65),
    concreteScorchedMat
  );
  centerButtStump.position.set(0.0, 0.38, -1.85);
  centerButtStump.rotation.x = 0.28;
  baffleBreachedGroup.add(centerButtStump);
  const copeLeft = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.28, 1.95), materials.darkSteelMat);
  copeLeft.position.set(-5.25, 5.3, 0);
  const copeRight = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.28, 1.95), materials.darkSteelMat);
  copeRight.position.set(5.25, 5.3, 0);
  const stripeLeft = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.42, 0.08), materials.hazardMat);
  stripeLeft.position.set(-5.25, 4.6, 1.04);
  const stripeRight = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.42, 0.08), materials.hazardMat);
  stripeRight.position.set(5.25, 4.6, 1.04);
  baffleBreachedGroup.add(copeLeft, copeRight, stripeLeft, stripeRight);

  // Low fractured rubble blocks resting inside the breached sill
  const sillRubbleSpecs = [
    [-1.6, 0.42, 0.85, 1.15, 0.65, 0.92, 0.22],
    [1.45, 0.38, -0.78, 1.05, 0.58, 0.85, -0.35],
    [-0.4, 0.34, 1.15, 0.92, 0.52, 0.78, 0.48],
    [0.55, 0.32, -1.12, 0.88, 0.48, 0.74, -0.28],
  ];
  for (let i = 0; i < sillRubbleSpecs.length; i++) {
    const rs = sillRubbleSpecs[i];
    const m = new THREE.Mesh(
      buildJaggedConcreteSlabGeometry(9100 + i * 37, rs[3], rs[4], rs[5]),
      concreteScorchedMat
    );
    m.position.set(rs[0], rs[1], rs[2]);
    m.rotation.set(0.15 * (i % 2 ? 1 : -1), rs[6], 0.12);
    baffleBreachedGroup.add(m);
  }

  // 16 Exposed Bent Steel Rebar Stubs protruding from both jagged pier faces & floor sill!
  const rebarCylGeo = new THREE.CylinderGeometry(0.045, 0.052, 1.0, 6);
  rebarCylGeo.translate(0, 0.5, 0);
  const rebarStubs = [];
  const rebarSeeds = [
    // Left jagged face (pointing +X across breach)
    { x: -2.55, y: 0.75, z: -0.42, side: -1, len: 1.45 },
    { x: -2.90, y: 1.55, z: 0.38, side: -1, len: 1.65 },
    { x: -3.15, y: 2.30, z: -0.25, side: -1, len: 1.35 },
    { x: -2.80, y: 3.10, z: 0.45, side: -1, len: 1.72 },
    { x: -3.45, y: 3.95, z: -0.35, side: -1, len: 1.50 },
    { x: -3.25, y: 4.70, z: 0.20, side: -1, len: 1.25 },
    // Right jagged face (pointing -X across breach)
    { x: 2.55, y: 0.85, z: 0.40, side: 1, len: 1.55 },
    { x: 2.85, y: 1.65, z: -0.38, side: 1, len: 1.68 },
    { x: 3.25, y: 2.45, z: 0.28, side: 1, len: 1.40 },
    { x: 2.95, y: 3.30, z: -0.42, side: 1, len: 1.75 },
    { x: 3.55, y: 4.15, z: 0.32, side: 1, len: 1.42 },
    { x: 3.15, y: 4.75, z: -0.18, side: 1, len: 1.22 },
    // Floor sill vertical jagged rebar
    { x: -1.65, y: 0.55, z: 0.20, side: 0, len: 1.25 },
    { x: -0.45, y: 0.42, z: -0.30, side: 0, len: 1.10 },
    { x: 0.65, y: 0.58, z: 0.32, side: 0, len: 1.30 },
    { x: 1.70, y: 0.48, z: -0.22, side: 0, len: 1.18 },
  ];
  for (let i = 0; i < rebarSeeds.length; i++) {
    const rd = rebarSeeds[i];
    const pivot = new THREE.Group();
    pivot.position.set(rd.x, rd.y, rd.z);
    const seg1 = new THREE.Mesh(rebarCylGeo, rebarMat);
    seg1.scale.set(1.0, rd.len * 0.58, 1.0);
    const seg2 = new THREE.Mesh(rebarCylGeo, rebarMat);
    seg2.position.y = rd.len * 0.56;
    seg2.scale.set(0.88, rd.len * 0.50, 0.88);
    seg2.rotation.set(0.35 + (i % 3) * 0.14, 0, (i % 2 === 0 ? 1 : -1) * 0.42);
    pivot.add(seg1, seg2);
    baffleBreachedGroup.add(pivot);
    rebarStubs.push({ pivot, side: rd.side, idx: i });
  }

  setShadowFlags(baffleBreachedGroup, true, true);
  landmarks.add(baffleBreachedGroup);

  const baffleState = {
    breached: false,
    damage: 0.0,
    scorch: 0.0,
    pos: new THREE.Vector3(baffle.pos.x, baffle.pos.y, baffle.pos.z),
    yaw: baffle.yaw,
    intactObb: {
      cx: baffle.pos.x,
      cy: baffle.pos.y + 2.6,
      cz: baffle.pos.z,
      hx: 7.4,
      hy: 2.9,
      hz: 1.25,
      yaw: baffle.yaw,
      kind: 0,
      restitution: 0.48,
      center: [baffle.pos.x, baffle.pos.y + 2.6, baffle.pos.z],
      halfExtents: [7.4, 2.9, 1.25],
    },
    leftStubObb: null,
    rightStubObb: null,
  };
  {
    const cw = Math.cos(baffle.yaw);
    const sw = Math.sin(baffle.yaw);
    const lxL = -5.05;
    const lxR = 5.05;
    const cxL = baffle.pos.x + cw * lxL;
    const czL = baffle.pos.z - sw * lxL;
    const cxR = baffle.pos.x + cw * lxR;
    const czR = baffle.pos.z - sw * lxR;
    baffleState.leftStubObb = {
      cx: cxL,
      cy: baffle.pos.y + 2.55,
      cz: czL,
      hx: 2.35,
      hy: 2.85,
      hz: 1.25,
      yaw: baffle.yaw,
      kind: 0,
      restitution: 0.48,
      center: [cxL, baffle.pos.y + 2.55, czL],
      halfExtents: [2.35, 2.85, 1.25],
    };
    baffleState.rightStubObb = {
      cx: cxR,
      cy: baffle.pos.y + 2.55,
      cz: czR,
      hx: 2.35,
      hy: 2.85,
      hz: 1.25,
      yaw: baffle.yaw,
      kind: 0,
      restitution: 0.48,
      center: [cxR, baffle.pos.y + 2.55, czR],
      halfExtents: [2.35, 2.85, 1.25],
    };
  }

  // Pre-allocated Concrete Slab & Spall Chunk Pool (8 heavy breach slabs + 12 spall chips)
  const concreteChunks = [];
  for (let i = 0; i < MAX_CONCRETE_CHUNKS; i++) {
    const isHeavy = i < 8;
    const sx = isHeavy ? 1.15 + (i % 4) * 0.28 : 0.34 + (i % 3) * 0.16;
    const sy = isHeavy ? 0.78 + (i % 3) * 0.24 : 0.24 + (i % 2) * 0.14;
    const sz = isHeavy ? 0.72 + ((i + 1) % 3) * 0.22 : 0.28 + (i % 3) * 0.12;
    const geo = buildJaggedConcreteSlabGeometry(3300 + i * 71, sx, sy, sz);
    const holder = new THREE.Group();
    const slabMesh = new THREE.Mesh(geo, isHeavy ? concreteChunkMat : concreteSpallMat);
    holder.add(slabMesh);
    // Add protruding sheared rebar whiskers on the 4 largest heavy concrete slabs!
    if (i < 4) {
      for (let r = 0; r < 2; r++) {
        const bar = new THREE.Mesh(rebarCylGeo, rebarMat);
        bar.scale.set(0.85, 0.75 + r * 0.32, 0.85);
        bar.position.set((r === 0 ? 1 : -1) * sx * 0.42, (r - 0.5) * sy * 0.35, 0);
        bar.rotation.z = (r === 0 ? -1 : 1) * 1.25;
        bar.rotation.x = 0.28 * (i % 2 ? 1 : -1);
        holder.add(bar);
      }
    }
    setShadowFlags(holder, false, true);
    holder.visible = false;
    wreckageGroup.add(holder);
    concreteChunks.push(
      makeBodyState(holder, sx * 0.5, sy * 0.5, sz * 0.5, {
        restitution: isHeavy ? 0.26 : 0.38,
        friction: 0.68,
        linearDrag: isHeavy ? 0.08 : 0.18,
        angularDrag: 0.55,
        isMetal: false,
        dustScale: isHeavy ? 1.45 : 0.55,
      })
    );
  }
  let spallCursor = 8;

  // --------------------------------------------------------------------------
  // 2) ISO Shipping Containers (4 containers + Pre-Allocated 7-Piece Shatter Kits)
  // --------------------------------------------------------------------------
  const sharedPanelGeos = {
    long: {
      side: buildBuckledPanelGeometry(0.15, 2.55, 11.1, 11.3),
      roof: buildBuckledPanelGeometry(2.55, 0.15, 11.1, 23.7),
      end: buildBuckledPanelGeometry(2.55, 2.55, 0.16, 37.1),
      door: new THREE.BoxGeometry(1.22, 2.52, 0.14),
      skid: new THREE.BoxGeometry(2.58, 0.22, 11.15),
      post: new THREE.BoxGeometry(0.16, 2.55, 0.16),
      bar: new THREE.CylinderGeometry(0.032, 0.032, 2.38, 6),
    },
    short: {
      side: buildBuckledPanelGeometry(0.15, 2.55, 6.1, 41.9),
      roof: buildBuckledPanelGeometry(2.55, 0.15, 6.1, 53.3),
      end: buildBuckledPanelGeometry(2.55, 2.55, 0.16, 61.7),
      door: new THREE.BoxGeometry(1.22, 2.52, 0.14),
      skid: new THREE.BoxGeometry(2.58, 0.22, 6.15),
      post: new THREE.BoxGeometry(0.16, 2.55, 0.16),
      bar: new THREE.CylinderGeometry(0.032, 0.032, 2.38, 6),
    },
  };

  const containerRecords = containers.map((entry, idx) => {
    const def = entry.def;
    const isShort = def.len < 8.5;
    const gSet = isShort ? sharedPanelGeos.short : sharedPanelGeos.long;
    const baseMat = def.variant === 'A' ? materials.paintedContainerMatA : materials.paintedContainerMatB;
    const clonedMat = baseMat.clone();
    const baseColor = clonedMat.color.clone();
    const baseRoughness = clonedMat.roughness;
    entry.mesh.material = clonedMat;

    const restPos = entry.mesh.position.clone();
    const restQuat = new THREE.Quaternion().setFromAxisAngle(_axisY, def.rot);
    const panelMat = def.variant === 'A' ? panelMatA : panelMatB;
    const halfLen = def.len * 0.5;

    // Build 7 pre-allocated shatter wreckage pieces (2 sidewalls, roof, rear wall, 2 doors, frame skid)
    const pieces = [];
    const makePiece = (meshObj, lx, ly, lz, hx, hy, hz, dustScale = 1.0) => {
      setShadowFlags(meshObj, false, true);
      meshObj.visible = false;
      wreckageGroup.add(meshObj);
      const body = makeBodyState(meshObj, hx, hy, hz, {
        restitution: 0.32,
        friction: 0.56,
        linearDrag: 0.16,
        angularDrag: 0.44,
        isMetal: true,
        dustScale,
      });
      pieces.push({ body, localOffset: new THREE.Vector3(lx, ly, lz) });
    };

    makePiece(new THREE.Mesh(gSet.side, panelMat), -1.25, 0.0, 0.0, 0.12, 1.28, halfLen, 1.15);
    makePiece(new THREE.Mesh(gSet.side, panelMat), 1.25, 0.0, 0.0, 0.12, 1.28, halfLen, 1.15);
    makePiece(new THREE.Mesh(gSet.roof, panelMat), 0.0, 1.30, 0.0, 1.28, 0.12, halfLen, 1.25);
    makePiece(new THREE.Mesh(gSet.end, panelMat), 0.0, 0.0, -halfLen + 0.08, 1.28, 1.28, 0.12, 0.95);

    // 2 steel cargo doors with locking bars
    for (const sgn of [-1, 1]) {
      const doorGrp = new THREE.Group();
      doorGrp.add(new THREE.Mesh(gSet.door, panelMat));
      const lockBar = new THREE.Mesh(gSet.bar, burntSteelMat);
      lockBar.position.set(sgn * -0.28, 0, 0.10);
      doorGrp.add(lockBar);
      makePiece(doorGrp, sgn * 0.63, 0.0, halfLen - 0.08, 0.62, 1.26, 0.12, 0.85);
    }

    // Twisted structural steel base skid + 4 corner posts
    const frameGrp = new THREE.Group();
    const skid = new THREE.Mesh(gSet.skid, burntSteelMat);
    skid.position.y = -1.20;
    frameGrp.add(skid);
    for (const sx of [-1.20, 1.20]) {
      for (const sz of [-halfLen + 0.12, halfLen - 0.12]) {
        const post = new THREE.Mesh(gSet.post, burntSteelMat);
        post.position.set(sx, 0.0, sz);
        post.rotation.set(sz > 0 ? 0.14 : -0.11, 0, sx > 0 ? -0.16 : 0.13);
        frameGrp.add(post);
      }
    }
    makePiece(frameGrp, 0.0, 0.0, 0.0, 1.28, 0.95, halfLen, 1.35);

    const body = makeBodyState(entry.mesh, 1.30, 1.35, halfLen, {
      restitution: 0.34,
      friction: 0.60,
      linearDrag: 0.12,
      angularDrag: 0.52,
      isMetal: true,
      dustScale: 1.55,
    });
    body.pos.copy(restPos);
    body.quat.copy(restQuat);

    return {
      idx,
      code: def.code || (def.variant === 'A' ? 'RNG-02' : 'TGT-04'),
      mesh: entry.mesh,
      def,
      mat: clonedMat,
      baseColor,
      baseRoughness,
      restPos,
      restQuat,
      state: 'intact', // 'intact' | 'rocking' | 'launched' | 'shattered'
      damage: 0.0,
      scorch: 0.0,
      thermalGlow: 0.0,
      // Corner-rock spring state (8..25 kPa regime)
      rockAngle: 0.0,
      rockVel: 0.0,
      rockAxis: new THREE.Vector3(0, 0, 1),
      rockPivotLocal: new THREE.Vector3(0, -1.35, 0),
      body,
      pieces,
      obb: {
        cx: restPos.x,
        cy: restPos.y + 0.3,
        cz: restPos.z,
        hx: 1.35,
        hy: 1.4,
        hz: halfLen,
        yaw: def.rot,
        kind: 0,
        restitution: 0.52,
        center: [restPos.x, restPos.y + 0.3, restPos.z],
        halfExtents: [1.35, 1.4, halfLen],
      },
    };
  });

  // --------------------------------------------------------------------------
  // 3) Reinforced Concrete Bunker: Armored Blast Door + Recessed Doorway
  // --------------------------------------------------------------------------
  const bunkerDoorAlcove = new THREE.Group();
  bunkerDoorAlcove.position.set(6.30, 1.08, 4.78);
  const frameOuter = new THREE.Mesh(new THREE.BoxGeometry(2.22, 2.44, 0.42), burntSteelMat);
  const darkRecess = new THREE.Mesh(new THREE.BoxGeometry(1.80, 2.18, 0.44), doorwayInteriorMat);
  darkRecess.position.set(0, -0.04, 0.03);
  bunkerDoorAlcove.add(frameOuter, darkRecess);
  // 2 steel hinge knuckles left on the doorway jamb
  for (const hy of [-0.62, 0.62]) {
    const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.28, 6), burntSteelMat);
    hinge.position.set(-0.96, hy, 0.26);
    bunkerDoorAlcove.add(hinge);
  }
  setShadowFlags(bunkerDoorAlcove, true, true);
  bunker.group.add(bunkerDoorAlcove);

  // Heavy steel blast door (mounted at rest in world-synced pose, detaches cleanly on > 55 kPa!)
  const bunkerDoorGroup = new THREE.Group();
  const doorSlab = new THREE.Mesh(new THREE.BoxGeometry(1.86, 2.22, 0.24), materials.darkSteelMat);
  bunkerDoorGroup.add(doorSlab);
  for (const ry of [-0.72, 0.0, 0.72]) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.14, 0.30), burntSteelMat);
    rib.position.y = ry;
    bunkerDoorGroup.add(rib);
  }
  const doorHazard = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.28, 0.27), materials.hazardMat);
  doorHazard.position.set(0, 0.36, 0.01);
  const lockWheel = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.048, 6, 12), materials.paintedContainerMatA);
  lockWheel.position.set(0.36, -0.08, 0.17);
  bunkerDoorGroup.add(doorHazard, lockWheel);
  setShadowFlags(bunkerDoorGroup, true, true);
  landmarks.add(bunkerDoorGroup);

  // Compute exact world rest pose of the bunker blast door
  const bunkerDoorRestLocal = new THREE.Vector3(6.30, 1.06, 5.08);
  const bunkerQuat = new THREE.Quaternion().setFromAxisAngle(_axisY, bunker.yaw);
  const bunkerDoorRestPos = bunkerDoorRestLocal
    .clone()
    .applyQuaternion(bunkerQuat)
    .add(new THREE.Vector3(bunker.pos.x, bunker.pos.y, bunker.pos.z));
  bunkerDoorGroup.position.copy(bunkerDoorRestPos);
  bunkerDoorGroup.quaternion.copy(bunkerQuat);

  const bunkerDoorBody = makeBodyState(bunkerDoorGroup, 0.94, 1.12, 0.16, {
    restitution: 0.36,
    friction: 0.54,
    linearDrag: 0.13,
    angularDrag: 0.42,
    isMetal: true,
    dustScale: 1.15,
  });
  bunkerDoorBody.pos.copy(bunkerDoorRestPos);
  bunkerDoorBody.quat.copy(bunkerQuat);

  const bunkerState = {
    pos: new THREE.Vector3(bunker.pos.x, bunker.pos.y, bunker.pos.z),
    yaw: bunker.yaw,
    doorBlown: false,
    damage: 0.0,
    scorch: 0.0,
    thermalGlow: 0.0,
    doorRestPos: bunkerDoorRestPos,
    doorRestQuat: bunkerQuat.clone(),
    doorBody: bunkerDoorBody,
    obb: {
      cx: bunker.pos.x,
      cy: bunker.pos.y + 1.8,
      cz: bunker.pos.z,
      hx: 7.9,
      hy: 2.3,
      hz: 4.9,
      yaw: bunker.yaw,
      kind: 0,
      restitution: 0.42,
      center: [bunker.pos.x, bunker.pos.y + 1.8, bunker.pos.z],
      halfExtents: [7.9, 2.3, 4.9],
    },
  };

  // --------------------------------------------------------------------------
  // 4) Radar Lattice Mast (Base-Hinge Pivot, Elastic Whip & Gravity Topple)
  // --------------------------------------------------------------------------
  // Add 4 dark anchor-bolt stubs on the concrete pad so shearing the mast exposes the broken hinge!
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI * 0.5 + Math.PI * 0.25;
    const anchor = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.62, 6), burntSteelMat);
    anchor.position.set(Math.cos(a) * 1.48, 0.72, Math.sin(a) * 1.48);
    anchor.castShadow = true;
    radar.tower.add(anchor);
  }

  const radarState = {
    pos: new THREE.Vector3(radar.pos.x, radar.pos.y, radar.pos.z),
    state: 'intact', // 'intact' | 'whipping' | 'toppling' | 'toppled'
    damage: 0.0,
    whipAmp: 0.0,
    whipPhase: 0.0,
    whipDirX: 1.0,
    whipDirZ: 0.0,
    fallYaw: 0.0,
    tiltRad: 0.0,
    tiltVel: 0.0,
    maxTiltRad: Math.PI * 0.49,
    groundSlammed: false,
    dishSpin: 0.0,
    baseBeaconIntensity: radar.dishLight ? radar.dishLight.material.emissiveIntensity : 3.4,
    obb: {
      cx: radar.pos.x,
      cy: radar.pos.y + 5.0,
      cz: radar.pos.z,
      hx: 2.4,
      hy: 10.0,
      hz: 2.4,
      yaw: 0.0,
      kind: 0,
      restitution: 0.55,
      center: [radar.pos.x, radar.pos.y + 5.0, radar.pos.z],
      halfExtents: [2.4, 10.0, 2.4],
    },
  };

  // --------------------------------------------------------------------------
  // 5) Range Markers / Stanchions (20 Bollards + Fixed Ground Socket Collars)
  // --------------------------------------------------------------------------
  const socketGeo = new THREE.CylinderGeometry(0.38, 0.44, 0.30, 8);
  const socketInst = new THREE.InstancedMesh(socketGeo, burntSteelMat, Math.max(1, bollards.length));
  for (let i = 0; i < bollards.length; i++) {
    const b = bollards[i];
    _objDummy.position.set(b.x, evalTerrain(b.x, b.z) + 0.05, b.z);
    _objDummy.rotation.set(0, 0, 0);
    _objDummy.scale.set(1, 1, 1);
    _objDummy.updateMatrix();
    socketInst.setMatrixAt(i, _objDummy.matrix);
  }
  socketInst.count = bollards.length;
  socketInst.instanceMatrix.needsUpdate = true;
  landmarks.add(socketInst);

  const bollardRecords = bollards.map((b, idx) => {
    const restPos = b.mesh.position.clone();
    const restQuat = b.mesh.quaternion.clone();
    const body = makeBodyState(b.mesh, 0.30, 1.10, 0.30, {
      restitution: 0.42,
      friction: 0.46,
      linearDrag: 0.16,
      angularDrag: 0.32,
      isMetal: true,
      dustScale: 0.65,
    });
    body.pos.copy(restPos);
    body.quat.copy(restQuat);
    return {
      idx,
      mesh: b.mesh,
      restPos,
      restQuat,
      snapped: false,
      body,
    };
  });

  // --------------------------------------------------------------------------
  // 6) Instanced Volcanic Basalt Boulders (Animated directly in rockInst = 0 extra draws!)
  // --------------------------------------------------------------------------
  const boulderInstMesh = boulders ? boulders.instMesh : null;
  const boulderRecords = (boulders?.records || []).map((r) => {
    const restPos = new THREE.Vector3(r.x, r.y, r.z);
    const restQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(r.rx, r.ry, r.rz));
    const scale = new THREE.Vector3(r.sx, r.sy, r.sz);
    const radiusY = Math.max(0.45, r.sy * 0.54);
    const body = makeBodyState(null, r.sx * 0.65, radiusY, r.sz * 0.65, {
      isSphere: true,
      radiusY,
      restitution: 0.30,
      friction: 0.66,
      linearDrag: 0.12,
      angularDrag: 0.55,
      isMetal: false,
      dustScale: clamp(r.sx * 0.48, 0.65, 2.2),
    });
    body.pos.copy(restPos);
    body.quat.copy(restQuat);
    return {
      index: r.index,
      restPos,
      restQuat,
      scale,
      massProxy: Math.pow(Math.max(1.0, r.sx * r.sy * r.sz), 0.42),
      dislodged: false,
      isObbBoulder: Boolean(r.isObbBoulder),
      obb: r.obb || null,
      body,
    };
  });
  let boulderMatrixDirty = false;

  // --------------------------------------------------------------------------
  // 7) Sea DDG-51 Near-Field Superstructural Deck-Scorch Flash Overlays
  // --------------------------------------------------------------------------
  const shipScorchGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 1);
  const shipScorchSlots = [];
  const shipScorchGroup = new THREE.Group();
  shipScorchGroup.name = 'ddg51-deck-scorch';
  if (shipTarget) shipTarget.add(shipScorchGroup);

  for (let i = 0; i < SHIP_SCORCH_SLOTS; i++) {
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: SHIP_SCORCH_VS,
      fragmentShader: SHIP_SCORCH_FS,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
      uniforms: {
        uScorch: { value: 0.0 },
        uFlash: { value: 0.0 },
        uSeed: { value: 3.7 + i * 11.3 },
      },
    });
    const mesh = new THREE.Mesh(shipScorchGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 5;
    shipScorchGroup.add(mesh);
    shipScorchSlots.push({
      active: false,
      scorch: 0.0,
      flash: 0.0,
      mesh,
      mat,
    });
  }
  const shipState = {
    hits: 0,
    nextSlot: 0,
  };

  // --------------------------------------------------------------------------
  // 8) Proving Range Twin Horizontal Industrial Fuel Tank Depot (FUEL-01 + BLEVE!)
  // --------------------------------------------------------------------------
  const fuelX = 26.0;
  const fuelZ = -32.0;
  const fuelY = evalTerrain(fuelX, fuelZ);
  const fuelYaw = Math.atan2(-fuelX, -fuelZ); // Broadside facing ground zero!
  const fuelQuat = new THREE.Quaternion().setFromAxisAngle(_axisY, fuelYaw);

  // Gently relocate any randomly placed boulder that overlaps FUEL-01's 9m footprint
  if (boulderInstMesh && boulderRecords.length > 0) {
    let nudged = false;
    for (let i = 0; i < boulderRecords.length; i++) {
      const br = boulderRecords[i];
      const dxB = br.restPos.x - fuelX;
      const dzB = br.restPos.z - fuelZ;
      const dB = Math.hypot(dxB, dzB);
      if (dB < 9.5) {
        const pushAng = dB > 0.01 ? Math.atan2(dzB, dxB) : 0.4;
        const nx = fuelX + Math.cos(pushAng) * 11.2;
        const nz = fuelZ + Math.sin(pushAng) * 11.2;
        const ny = evalTerrain(nx, nz) + br.scale.y * 0.14 - 0.52;
        br.restPos.set(nx, ny, nz);
        br.body.pos.copy(br.restPos);
        _m1.compose(br.restPos, br.restQuat, br.scale);
        boulderInstMesh.setMatrixAt(br.index, _m1);
        nudged = true;
      }
    }
    if (nudged) boulderInstMesh.instanceMatrix.needsUpdate = true;
  }

  const fuelHazardTex = buildFuelHazardStripeTexture(128, 64);
  const fuelTankMat = new THREE.MeshStandardMaterial({
    color: '#c8c4b8',
    bumpMap: materials.concreteMat.bumpMap,
    bumpScale: 0.14,
    roughness: 0.46,
    metalness: 0.64,
  });
  const fuelTankBaseColor = fuelTankMat.color.clone();

  const fuelHazardStripeMat = new THREE.MeshStandardMaterial({
    color: '#e6e2da',
    map: fuelHazardTex,
    roughness: 0.52,
    metalness: 0.24,
  });
  const fuelValveRedMat = new THREE.MeshStandardMaterial({
    color: '#b8281c',
    roughness: 0.42,
    metalness: 0.56,
  });
  const fuelShellHalfMat = new THREE.MeshStandardMaterial({
    color: '#343638',
    bumpMap: materials.concreteMat.bumpMap,
    bumpScale: 0.22,
    roughness: 0.68,
    metalness: 0.72,
    side: THREE.DoubleSide,
  });

  const fuelDepotRoot = new THREE.Group();
  fuelDepotRoot.name = 'fuel-depot-FUEL-01';
  fuelDepotRoot.position.set(fuelX, fuelY, fuelZ);
  fuelDepotRoot.rotation.y = fuelYaw;

  // Shared concrete spill containment bund (stays visible both intact and after BLEVE!)
  const bundShape = new THREE.Shape();
  bundShape.moveTo(-5.8, -3.9);
  bundShape.lineTo(5.8, -3.9);
  bundShape.lineTo(5.8, 3.9);
  bundShape.lineTo(-5.8, 3.9);
  bundShape.closePath();
  const bundSlabGeo = new THREE.ExtrudeGeometry(bundShape, {
    depth: 0.48,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.08,
    bevelSegments: 2,
  });
  bundSlabGeo.rotateX(-Math.PI * 0.5);
  const fuelBundMat = materials.concreteMat.clone();
  const fuelBundBaseColor = fuelBundMat.color.clone();
  const bundSlab = new THREE.Mesh(bundSlabGeo, fuelBundMat);
  bundSlab.position.y = -0.35;
  fuelDepotRoot.add(bundSlab);

  // Containment perimeter curbs
  const curbLongGeo = new THREE.BoxGeometry(11.6, 0.42, 0.28);
  const curbShortGeo = new THREE.BoxGeometry(0.28, 0.42, 7.6);
  for (const cz of [-3.76, 3.76]) {
    const c = new THREE.Mesh(curbLongGeo, fuelBundMat);
    c.position.set(0, 0.28, cz);
    fuelDepotRoot.add(c);
  }
  for (const cx of [-5.66, 5.66]) {
    const c = new THREE.Mesh(curbShortGeo, fuelBundMat);
    c.position.set(cx, 0.28, 0);
    fuelDepotRoot.add(c);
  }

  // Intact Twin Horizontal Pressure Tanks + Cradle Piers + Pipe Manifold + Catwalk
  const fuelIntactGroup = new THREE.Group();
  const tankCylGeo = new THREE.CylinderGeometry(1.48, 1.48, 8.2, 20, 1);
  tankCylGeo.rotateZ(Math.PI * 0.5);
  const tankCapGeo = new THREE.SphereGeometry(1.48, 16, 10);
  const stripeBandGeo = new THREE.CylinderGeometry(1.505, 1.505, 0.92, 20, 1, true);
  stripeBandGeo.rotateZ(Math.PI * 0.5);
  const ribRingGeo = new THREE.TorusGeometry(1.50, 0.055, 6, 20);
  ribRingGeo.rotateY(Math.PI * 0.5);
  const saddleGeo = new THREE.BoxGeometry(0.46, 1.58, 2.25);
  const domeGeo = new THREE.CylinderGeometry(0.36, 0.42, 0.56, 12);

  for (const tz of [-1.92, 1.92]) {
    const cyl = new THREE.Mesh(tankCylGeo, fuelTankMat);
    cyl.position.set(0, 2.38, tz);
    fuelIntactGroup.add(cyl);

    for (const ex of [-4.1, 4.1]) {
      const cap = new THREE.Mesh(tankCapGeo, fuelTankMat);
      cap.scale.set(0.62, 1.0, 1.0);
      cap.position.set(ex, 2.38, tz);
      fuelIntactGroup.add(cap);
    }

    // Crisp red/white industrial hazard striping collars + steel reinforcement ribs
    for (const sx of [-2.95, 2.95]) {
      const band = new THREE.Mesh(stripeBandGeo, fuelHazardStripeMat);
      band.position.set(sx, 2.38, tz);
      fuelIntactGroup.add(band);
    }
    for (const rx of [-3.6, -1.2, 1.2, 3.6]) {
      const rib = new THREE.Mesh(ribRingGeo, materials.darkSteelMat);
      rib.position.set(rx, 2.38, tz);
      fuelIntactGroup.add(rib);
    }

    // 3 heavy steel cradle piers per tank
    for (const px of [-3.2, 0.0, 3.2]) {
      const saddle = new THREE.Mesh(saddleGeo, materials.darkSteelMat);
      saddle.position.set(px, 0.88, tz);
      fuelIntactGroup.add(saddle);
    }

    // Top pressure-relief dome + red shutoff valve wheel
    const dome = new THREE.Mesh(domeGeo, materials.darkSteelMat);
    dome.position.set(0.0, 4.02, tz);
    fuelIntactGroup.add(dome);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.04, 6, 12), fuelValveRedMat);
    wheel.rotation.x = Math.PI * 0.5;
    wheel.position.set(0.0, 4.38, tz);
    fuelIntactGroup.add(wheel);
  }

  // Interconnecting steel pipe manifold on +X end + elevated catwalk bridge
  const pipeVertGeo = new THREE.CylinderGeometry(0.14, 0.14, 2.2, 8);
  const pipeCrossGeo = new THREE.CylinderGeometry(0.16, 0.16, 4.2, 8);
  pipeCrossGeo.rotateX(Math.PI * 0.5);
  const manifoldCross = new THREE.Mesh(pipeCrossGeo, materials.darkSteelMat);
  manifoldCross.position.set(5.15, 1.65, 0.0);
  fuelIntactGroup.add(manifoldCross);
  for (const mz of [-1.92, 1.92]) {
    const pv = new THREE.Mesh(pipeVertGeo, materials.darkSteelMat);
    pv.position.set(5.15, 1.15, mz);
    fuelIntactGroup.add(pv);
    const valve = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.04, 6, 12), fuelValveRedMat);
    valve.rotation.y = Math.PI * 0.5;
    valve.position.set(5.36, 1.65, mz * 0.6);
    fuelIntactGroup.add(valve);
  }
  const catwalk = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.12, 1.15), materials.darkSteelMat);
  catwalk.position.set(0.0, 3.88, 0.0);
  fuelIntactGroup.add(catwalk);
  fuelDepotRoot.add(fuelIntactGroup);

  // Pre-allocated Ruined Base Kit (bent steel cradle piers + sheared twisted pipe stubs!)
  const fuelRuinedGroup = new THREE.Group();
  fuelRuinedGroup.visible = false;
  for (const tz of [-1.92, 1.92]) {
    for (const px of [-3.2, 0.0, 3.2]) {
      const bentSaddle = new THREE.Mesh(saddleGeo, burntSteelMat);
      bentSaddle.position.set(px, 0.64, tz);
      bentSaddle.rotation.set((tz > 0 ? 1 : -1) * 0.34, px * 0.08, (px >= 0 ? -1 : 1) * 0.28);
      fuelRuinedGroup.add(bentSaddle);
    }
  }
  for (let p = 0; p < 3; p++) {
    const stub = new THREE.Mesh(pipeVertGeo, burntSteelMat);
    stub.scale.set(1.0, 0.55, 1.0);
    stub.position.set(4.85, 0.52, (p - 1) * 1.45);
    stub.rotation.set((p - 1) * 0.35, 0, -0.45);
    fuelRuinedGroup.add(stub);
  }
  fuelDepotRoot.add(fuelRuinedGroup);

  setShadowFlags(fuelDepotRoot, true, true);
  landmarks.add(fuelDepotRoot);

  // Pre-allocated 4 Curved Flying Steel Tank Halves (launched at t + 0.45s BLEVE!)
  const fuelTankHalves = [];
  for (let i = 0; i < MAX_FUEL_HALVES; i++) {
    const halfMesh = new THREE.Mesh(
      buildCurvedTankHalfGeometry(1.48, 8.2, 6610 + i * 53),
      fuelShellHalfMat
    );
    halfMesh.visible = false;
    setShadowFlags(halfMesh, false, true);
    wreckageGroup.add(halfMesh);
    fuelTankHalves.push(
      makeBodyState(halfMesh, 4.1, 0.95, 1.45, {
        restitution: 0.34,
        friction: 0.54,
        linearDrag: 0.14,
        angularDrag: 0.42,
        isMetal: true,
        dustScale: 1.75,
      })
    );
  }

  // Pre-allocated 6 Flying Valve / Relief Cap / Pipe Fragments (launched immediately on rupture!)
  const fuelCapFragments = [];
  const capFragGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.45, 8);
  for (let i = 0; i < MAX_FUEL_CAPS; i++) {
    const frag = new THREE.Mesh(capFragGeo, i % 2 === 0 ? fuelValveRedMat : burntSteelMat);
    frag.visible = false;
    setShadowFlags(frag, false, true);
    wreckageGroup.add(frag);
    fuelCapFragments.push(
      makeBodyState(frag, 0.32, 0.32, 0.32, {
        restitution: 0.42,
        friction: 0.48,
        linearDrag: 0.16,
        angularDrag: 0.34,
        isMetal: true,
        dustScale: 0.65,
      })
    );
  }

  const fuelState = {
    code: 'FUEL-01',
    pos: new THREE.Vector3(fuelX, fuelY, fuelZ),
    yaw: fuelYaw,
    quat: fuelQuat,
    state: 'intact', // 'intact' | 'rupturing' | 'detonated'
    bleveTimer: 0.0,
    bleveTriggerTime: 0.0,
    ruptureTime: 0.0,
    scorch: 0.0,
    damage: 0.0,
    bleveFired: false,
    lastBlastDirX: 0.62,
    lastBlastDirZ: -0.78,
    obb: {
      cx: fuelX,
      cy: fuelY + 2.25,
      cz: fuelZ,
      hx: 5.5,
      hy: 2.35,
      hz: 3.7,
      yaw: fuelYaw,
      kind: 0,
      restitution: 0.50,
      center: [fuelX, fuelY + 2.25, fuelZ],
      halfExtents: [5.5, 2.35, 3.7],
    },
  };

  // --------------------------------------------------------------------------
  // 9) 2 Articulated Armored Target Vehicles (Concrete Test Apron — Turret Toss!)
  // --------------------------------------------------------------------------
  const armorDefs = [
    {
      code: 'ARMOR-01',
      kind: 'mbt',
      x: -12.5,
      z: -15.5,
      yaw: Math.atan2(12.5, 15.5) + 0.38,
      hullLen: 6.8,
      hullW: 3.4,
      hullH: 1.25,
      turretLen: 3.6,
      turretW: 2.35,
      turretH: 0.88,
      barrelLen: 4.8,
      barrelRad: 0.10,
      color: '#4f5542',
      fireSlot: 9,
    },
    {
      code: 'ARMOR-02',
      kind: 'ifv8x8',
      x: 14.5,
      z: 22.5,
      yaw: Math.atan2(-14.5, -22.5) - 0.32,
      hullLen: 6.4,
      hullW: 2.85,
      hullH: 1.48,
      turretLen: 2.25,
      turretW: 1.65,
      turretH: 0.72,
      barrelLen: 3.0,
      barrelRad: 0.065,
      color: '#5b5648',
      fireSlot: 10,
    },
  ];

  const wheelGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.38, 12);
  wheelGeo.rotateZ(Math.PI * 0.5);
  const turretWellGeo = new THREE.CylinderGeometry(0.92, 0.96, 0.18, 16);

  const armorRecords = armorDefs.map((def, idx) => {
    const gy = evalTerrain(def.x, def.z);
    const restPos = new THREE.Vector3(def.x, gy, def.z);
    const restQuat = new THREE.Quaternion().setFromAxisAngle(_axisY, def.yaw);

    const hullMat = new THREE.MeshStandardMaterial({
      color: def.color,
      bumpMap: materials.concreteMat.bumpMap,
      bumpScale: 0.18,
      roughness: 0.76,
      metalness: 0.36,
    });
    const baseColor = hullMat.color.clone();

    const hullGroup = new THREE.Group();
    hullGroup.name = `armored-hull-${def.code}`;
    hullGroup.position.copy(restPos);
    hullGroup.quaternion.copy(restQuat);

    const hullBody = new THREE.Mesh(
      buildArmoredHullGeometry(def.hullLen, def.hullW, def.hullH),
      hullMat
    );
    hullBody.position.y = def.kind === 'mbt' ? 0.52 : 0.68;
    hullGroup.add(hullBody);

    // Side track sponsons (MBT) OR 8x8 heavy armored tires (IFV)
    if (def.kind === 'mbt') {
      const trackGeo = new THREE.BoxGeometry(0.68, 0.88, def.hullLen * 0.94);
      const skirtGeo = new THREE.BoxGeometry(0.14, 0.56, def.hullLen * 0.92);
      for (const sx of [-1, 1]) {
        const track = new THREE.Mesh(trackGeo, burntSteelMat);
        track.position.set(sx * (def.hullW * 0.5 + 0.12), 0.44, 0.0);
        hullGroup.add(track);
        const skirt = new THREE.Mesh(skirtGeo, hullMat);
        skirt.position.set(sx * (def.hullW * 0.5 + 0.48), 0.72, 0.0);
        hullGroup.add(skirt);
      }
    } else {
      for (const sx of [-1, 1]) {
        for (let w = 0; w < 4; w++) {
          const wz = -2.1 + w * 1.4;
          const tire = new THREE.Mesh(wheelGeo, burntSteelMat);
          tire.position.set(sx * (def.hullW * 0.5 + 0.04), 0.48, wz);
          hullGroup.add(tire);
        }
      }
    }

    // Rear engine deck louvre grille + open charred turret ring well (revealed on turret toss!)
    const engineDeck = new THREE.Mesh(new THREE.BoxGeometry(def.hullW * 0.68, 0.12, 1.85), burntSteelMat);
    engineDeck.position.set(0, hullBody.position.y + def.hullH * 0.95, -def.hullLen * 0.24);
    hullGroup.add(engineDeck);

    const turretRingY = hullBody.position.y + def.hullH * 0.96;
    const turretRingZ = def.kind === 'mbt' ? 0.35 : 0.42;
    const turretWell = new THREE.Mesh(turretWellGeo, doorwayInteriorMat);
    turretWell.position.set(0, turretRingY - 0.02, turretRingZ);
    hullGroup.add(turretWell);

    setShadowFlags(hullGroup, true, true);
    landmarks.add(hullGroup);

    // Articulated Turret Group (mounted at rest in world-synced pose, detaches cleanly into 6-DOF turret toss!)
    const turretGroup = new THREE.Group();
    turretGroup.name = `armored-turret-${def.code}`;
    const turretBody = new THREE.Mesh(
      buildSlopedTurretGeometry(def.turretLen, def.turretW, def.turretH),
      hullMat
    );
    turretGroup.add(turretBody);

    const barrelGeo = new THREE.CylinderGeometry(def.barrelRad * 0.85, def.barrelRad * 1.15, def.barrelLen, 10);
    barrelGeo.rotateX(Math.PI * 0.5);
    const barrel = new THREE.Mesh(barrelGeo, burntSteelMat);
    barrel.position.set(0, def.turretH * 0.48, def.turretLen * 0.44 + def.barrelLen * 0.46);
    turretGroup.add(barrel);

    // Fume extractor + commander cupola
    const fume = new THREE.Mesh(
      new THREE.CylinderGeometry(def.barrelRad * 1.65, def.barrelRad * 1.65, 0.65, 10).rotateX(Math.PI * 0.5),
      hullMat
    );
    fume.position.set(0, def.turretH * 0.48, def.turretLen * 0.44 + def.barrelLen * 0.42);
    turretGroup.add(fume);

    const cupola = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.28, 10), burntSteelMat);
    cupola.position.set(-0.42, def.turretH + 0.10, -0.35);
    turretGroup.add(cupola);

    setShadowFlags(turretGroup, true, true);
    landmarks.add(turretGroup);

    const turretLocalOffset = new THREE.Vector3(0, turretRingY, turretRingZ);
    const turretRestPos = turretLocalOffset.clone().applyQuaternion(restQuat).add(restPos);
    const turretRestQuat = restQuat.clone();
    turretGroup.position.copy(turretRestPos);
    turretGroup.quaternion.copy(turretRestQuat);

    const turretBody6dof = makeBodyState(turretGroup, def.turretW * 0.52, def.turretH * 0.58, def.turretLen * 0.62, {
      restitution: 0.32,
      friction: 0.56,
      linearDrag: 0.10,
      angularDrag: 0.40,
      isMetal: true,
      dustScale: 1.45,
    });
    turretBody6dof.pos.copy(turretRestPos);
    turretBody6dof.quat.copy(turretRestQuat);

    return {
      idx,
      def,
      hullGroup,
      turretGroup,
      mat: hullMat,
      baseColor,
      restPos,
      restQuat,
      turretLocalOffset,
      turretRestPos,
      turretRestQuat,
      turretBody: turretBody6dof,
      state: 'intact', // 'intact' | 'rocking' | 'popped'
      damage: 0.0,
      scorch: 0.0,
      cookoffIntensity: 0.0,
      hullPos: restPos.clone(),
      hullTargetPos: restPos.clone(),
      hullRoll: 0.0,
      hullTargetRoll: 0.0,
      hullPitch: 0.0,
      hullTargetPitch: 0.0,
      rockAngle: 0.0,
      rockVel: 0.0,
      rockAxis: new THREE.Vector3(0, 0, 1),
    };
  });

  // --------------------------------------------------------------------------
  // 10) 4 Live Tactical Blast Pressure Sensor Posts (25m, 38m behind Baffle, 50m, 90m)
  // --------------------------------------------------------------------------
  const sensorSpecs = [
    { label: 'S-25', distM: 25, x: 22.64, z: -10.60, isBaffleSheltered: false },
    { label: 'S-38B', distM: 38, x: -35.08, z: 14.62, isBaffleSheltered: true }, // Directly behind concrete baffle (-24, 10)!
    { label: 'S-50', distM: 50, x: 17.10, z: 46.98, isBaffleSheltered: false },
    { label: 'S-90', distM: 90, x: -15.63, z: -88.63, isBaffleSheltered: false },
  ];

  const sensorIdleColor = new THREE.Color('#22d3ee');
  const sensorAmberColor = new THREE.Color('#f59e0b');
  const sensorRedColor = new THREE.Color('#ef4444');
  const sensorPadGeo = new THREE.CylinderGeometry(0.62, 0.78, 0.28, 8);
  const sensorMastGeo = new THREE.CylinderGeometry(0.08, 0.11, 2.55, 8);
  const sensorCollarGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.34, 8);
  const sensorProbeGeo = new THREE.ConeGeometry(0.075, 0.85, 8);
  sensorProbeGeo.rotateX(Math.PI * 0.5);
  const sensorDomeGeo = new THREE.SphereGeometry(0.24, 12, 10);

  const sensorRecords = sensorSpecs.map((spec) => {
    const sy = evalTerrain(spec.x, spec.z);
    const yawToOrigin = Math.atan2(-spec.x, -spec.z);
    const g = new THREE.Group();
    g.name = `pressure-sensor-${spec.label}`;
    g.position.set(spec.x, sy, spec.z);
    g.rotation.y = yawToOrigin;

    const pad = new THREE.Mesh(sensorPadGeo, materials.concreteMat);
    pad.position.y = 0.08;
    const mast = new THREE.Mesh(sensorMastGeo, materials.darkSteelMat);
    mast.position.y = 1.42;
    const collar = new THREE.Mesh(sensorCollarGeo, materials.hazardMat);
    collar.position.y = 2.05;
    const probe = new THREE.Mesh(sensorProbeGeo, materials.darkSteelMat);
    probe.position.set(0, 2.15, 0.48);

    const ledMat = new THREE.MeshStandardMaterial({
      color: '#111820',
      emissive: sensorIdleColor.clone(),
      emissiveIntensity: 2.2,
      roughness: 0.18,
      metalness: 0.15,
    });
    const ledDome = new THREE.Mesh(sensorDomeGeo, ledMat);
    ledDome.position.y = 2.82;

    g.add(pad, mast, collar, probe, ledDome);
    setShadowFlags(g, true, true);
    landmarks.add(g);

    return {
      label: spec.label,
      distM: spec.distM,
      isBaffleSheltered: spec.isBaffleSheltered,
      pos: new THREE.Vector3(spec.x, sy + 2.1, spec.z),
      group: g,
      ledMat,
      ledColor: sensorIdleColor.clone(),
      targetColor: sensorIdleColor.clone(),
      peakKpa: 0.0,
      triggered: false,
      sheltered: spec.isBaffleSheltered,
      pulsePhase: 0.0,
    };
  });

  // --------------------------------------------------------------------------
  // 11) Proving Range Night Floodlights (Bunker, Radar Mast, Fuel Depot) & DDG-51 Night Lights
  // --------------------------------------------------------------------------
  const floodAmberColor = new THREE.Color('#ffaa44');
  const fuelBeaconRedColor = new THREE.Color('#ff3b2f');
  const shipBridgeWarmColor = new THREE.Color('#ffbf66');

  const bunkerFloodMat = new THREE.MeshStandardMaterial({
    color: '#201c18',
    emissive: floodAmberColor.clone(),
    emissiveIntensity: 0.0,
    roughness: 0.22,
    metalness: 0.18,
  });
  const radarFloodMat = new THREE.MeshStandardMaterial({
    color: '#201c18',
    emissive: floodAmberColor.clone(),
    emissiveIntensity: 0.0,
    roughness: 0.22,
    metalness: 0.18,
  });
  const fuelBeaconMat = new THREE.MeshStandardMaterial({
    color: '#221414',
    emissive: fuelBeaconRedColor.clone(),
    emissiveIntensity: 0.0,
    roughness: 0.20,
    metalness: 0.15,
  });
  // Volumetric GLSL3 Fresnel + Axial-Fade Floodlight Beam Shaders (ZERO flat paper triangles!)
  const FLOOD_BEAM_VS = /* glsl */ `
precision highp float;

uniform float uConeLength;

out float vHeightFrac;
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vWorldPos;

void main() {
  // Apex at local y = 0.0 -> vHeightFrac = 0.0; base at local y = -uConeLength -> vHeightFrac = 1.0
  vHeightFrac = clamp(-position.y / max(uConeLength, 0.001), 0.0, 1.0);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vec4 mvPos = viewMatrix * wp;
  vNormalView = normalMatrix * normal;
  vViewDir = -mvPos.xyz;
  gl_Position = projectionMatrix * mvPos;
}
`;

  const FLOOD_BEAM_FS = /* glsl */ `
precision highp float;

uniform vec3 uColor;
uniform float uIntensity;
uniform float uTime;

in float vHeightFrac;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vWorldPos;
out vec4 fragColor;

float floodHash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float floodNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = floodHash31(i);
  float n100 = floodHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = floodHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = floodHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = floodHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = floodHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = floodHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = floodHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

void main() {
  if (uIntensity <= 0.001) discard;

  // 1. Smooth axial falloff from fixture apex (1.0) to ground (0.0) with soft lip entry & zero cut-line
  float axial = pow(clamp(1.0 - vHeightFrac, 0.0, 1.0), 2.2)
              * smoothstep(0.0, 0.06, vHeightFrac)
              * smoothstep(1.0, 0.74, vHeightFrac);

  // 2. Smooth Fresnel edge feathering -> side silhouette dissolves completely softly into night air
  vec3 nView = length(vNormalView) > 1e-4 ? normalize(vNormalView) : vec3(0.0, 0.0, 1.0);
  vec3 vDir = length(vViewDir) > 1e-4 ? normalize(vViewDir) : vec3(0.0, 0.0, 1.0);
  float ndotv = abs(dot(nView, vDir));
  float fresnel = pow(clamp(ndotv, 0.0, 1.0), 3.4) * smoothstep(0.16, 0.58, ndotv);

  // 3. Subtle warm drifting dust-mote atmospheric haze gradient
  vec3 driftP = vWorldPos * 0.28 + vec3(-uTime * 0.16, -uTime * 0.05, -uTime * 0.22);
  float haze = 0.74 + 0.26 * (floodNoise3(driftP) * 0.65 + floodNoise3(driftP * 2.15 + 4.3) * 0.35);

  // 4. Warm incandescent core near fixture lip -> golden sodium atmospheric haze down the beam
  vec3 hotApexCol = vec3(1.12, 0.78, 0.42);
  vec3 beamCol = mix(hotApexCol, uColor, smoothstep(0.0, 0.44, vHeightFrac)) * haze;

  float alpha = clamp(axial * fresnel * uIntensity, 0.0, 1.0);
  if (alpha <= 0.0005) discard;

  fragColor = vec4(beamCol, alpha);
}
`;

  const FLOOD_CONE_LENGTH = 10.5;
  function createVolumetricFloodConeMat() {
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FLOOD_BEAM_VS,
      fragmentShader: FLOOD_BEAM_FS,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      side: THREE.FrontSide,
      uniforms: {
        uConeLength: { value: FLOOD_CONE_LENGTH },
        uColor: { value: new THREE.Color(1.0, 0.52, 0.14) },
        uIntensity: { value: 0.0 },
        uTime: { value: 0.0 },
      },
    });
  }
  const floodConeMatBunker = createVolumetricFloodConeMat();
  const floodConeMatRadar = createVolumetricFloodConeMat();

  const floodHoodGeo = new THREE.BoxGeometry(0.76, 0.34, 0.44);
  const floodLensGeo = new THREE.PlaneGeometry(0.64, 0.24);
  const floodConeGeo = new THREE.ConeGeometry(2.85, FLOOD_CONE_LENGTH, 32, 16, true);
  floodConeGeo.translate(0, -FLOOD_CONE_LENGTH * 0.5, 0);

  const bunkerFloodFixtures = [];
  for (const fx of [-4.6, 0.0, 4.6]) {
    const fix = new THREE.Group();
    fix.position.set(fx, 2.72, 5.15);
    const hood = new THREE.Mesh(floodHoodGeo, materials.darkSteelMat);
    const lens = new THREE.Mesh(floodLensGeo, bunkerFloodMat);
    lens.position.set(0, -0.02, 0.23);
    const cone = new THREE.Mesh(floodConeGeo, floodConeMatBunker);
    cone.scale.set(0.84, 0.60, 0.84);
    cone.rotation.x = -0.68;
    cone.position.set(0, -0.05, 0.25);
    cone.renderOrder = 4;
    cone.visible = false;
    fix.add(hood, lens, cone);
    bunker.group.add(fix);
    bunkerFloodFixtures.push({ fix, cone });
  }

  // Dedicated warm bunker work PointLight (0 intensity in Day -> zero daylight wash!)
  const bunkerFloodPointLight = new THREE.PointLight('#ff9f3c', 0.0, 58.0, 1.55);
  bunkerFloodPointLight.position.set(0.0, 5.2, 9.2);
  bunker.group.add(bunkerFloodPointLight);

  // Radar Mast work floodlights mounted on radar.upperGroup (extinguish when radar topples!)
  const radarFloodFixtures = [];
  for (let i = 0; i < 2; i++) {
    const ang = i === 0 ? -0.9 : 2.25;
    const fix = new THREE.Group();
    fix.position.set(Math.cos(ang) * 1.65, 19.65, Math.sin(ang) * 1.65);
    fix.rotation.y = -ang + Math.PI * 0.5;
    const hood = new THREE.Mesh(floodHoodGeo, materials.darkSteelMat);
    const lens = new THREE.Mesh(floodLensGeo, radarFloodMat);
    lens.position.set(0, -0.02, 0.23);
    const cone = new THREE.Mesh(floodConeGeo, floodConeMatRadar);
    cone.scale.set(1.42, 1.68, 1.42);
    cone.rotation.x = -0.35;
    cone.position.set(0, -0.1, 0.25);
    cone.renderOrder = 4;
    cone.visible = false;
    fix.add(hood, lens, cone);
    radar.upperGroup.add(fix);
    radarFloodFixtures.push({ fix, cone });
  }
  const radarFloodPointLight = new THREE.PointLight('#ffaa42', 0.0, 52.0, 1.55);
  radarFloodPointLight.position.set(0.0, 18.5, 0.0);
  radar.upperGroup.add(radarFloodPointLight);

  // Fuel Depot red hazard obstruction beacons (attached to fuelIntactGroup -> gone on BLEVE!)
  for (const bx of [-4.4, 4.4]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.25, 6), materials.darkSteelMat);
    post.position.set(bx, 4.45, 0.0);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), fuelBeaconMat);
    lamp.position.set(bx, 5.12, 0.0);
    fuelIntactGroup.add(post, lamp);
  }

  // DDG-51 Illuminated Night Bridge Windows & Mast Strobe Glow (visible in Dusk/Night!)
  const shipBridgeGlowMat = new THREE.MeshStandardMaterial({
    color: '#1b1814',
    emissive: shipBridgeWarmColor.clone(),
    emissiveIntensity: 0.0,
    roughness: 0.18,
    metalness: 0.2,
  });
  const shipNightGroup = new THREE.Group();
  shipNightGroup.name = 'ddg51-night-lights';
  if (shipTarget) {
    const winFront = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.56, 0.18), shipBridgeGlowMat);
    winFront.position.set(0.0, 11.45, 13.85);
    const winPort = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.52, 4.2), shipBridgeGlowMat);
    winPort.position.set(-4.15, 11.45, 11.6);
    const winStbd = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.52, 4.2), shipBridgeGlowMat);
    winStbd.position.set(4.15, 11.45, 11.6);
    shipNightGroup.add(winFront, winPort, winStbd);
    shipNightGroup.visible = false;
    shipTarget.add(shipNightGroup);
  }

  // --------------------------------------------------------------------------
  // 12) Upgraded Sea DDG-51 Physical Battle Damage (List/Heel, Trim, Sink, Debris, Cook-Off)
  // --------------------------------------------------------------------------
  const shipDebrisBodies = [];
  const shipDebrisGroup = new THREE.Group();
  shipDebrisGroup.name = 'ddg51-sheared-antenna-debris';
  if (shipTarget) shipTarget.add(shipDebrisGroup);
  for (let i = 0; i < MAX_SHIP_DEBRIS; i++) {
    const isMastStrut = i < 4;
    const dGeo = isMastStrut
      ? new THREE.CylinderGeometry(0.06, 0.11, 2.4 + (i % 3) * 0.75, 6)
      : new THREE.BoxGeometry(0.95, 0.16, 0.65);
    const m = new THREE.Mesh(dGeo, burntSteelMat);
    m.visible = false;
    shipDebrisGroup.add(m);
    shipDebrisBodies.push({
      mesh: m,
      active: false,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
      angVel: new THREE.Vector3(),
      splashed: false,
    });
  }

  const shipDamage = {
    damaged: false,
    hitCount: 0,
    listRollRad: 0.0,
    targetListRollRad: 0.0,
    trimPitchRad: 0.0,
    targetTrimPitchRad: 0.0,
    sinkOffsetM: 0.0,
    targetSinkOffsetM: 0.0,
    fireIntensity: 0.0,
    targetFireIntensity: 0.0,
    listSign: 1.0,
    cookoffTimer: 1.8,
    fireZones: [], // active local deck/superstructure fire anchors
  };

  function applyFloodlightVisuals() {
    const dusk = duskFactor;
    const night = nightFactor;
    const moodStrength = clamp(night + dusk * 0.45, 0.0, 1.0);
    const radarLit = radarState.state !== 'toppled' && radarState.state !== 'toppling';
    const fuelLit = fuelState.state !== 'detonated';

    // Bunker warm amber sodium floodlights (soft volumetric Fresnel + axial-fade beams)
    bunkerFloodMat.emissiveIntensity = moodStrength * 5.2;
    floodConeMatBunker.uniforms.uIntensity.value = moodStrength * 0.28;
    for (let i = 0; i < bunkerFloodFixtures.length; i++) {
      bunkerFloodFixtures[i].cone.visible = moodStrength > 0.02;
    }
    bunkerFloodPointLight.intensity = night * 420.0 + dusk * 145.0;

    // Radar lattice mast work floodlights (extinguish cleanly when mast topples!)
    const radGain = radarLit ? moodStrength : 0.0;
    radarFloodMat.emissiveIntensity = radGain * 5.4;
    floodConeMatRadar.uniforms.uIntensity.value = radGain * 0.26;
    for (let i = 0; i < radarFloodFixtures.length; i++) {
      radarFloodFixtures[i].cone.visible = radGain > 0.02;
    }
    radarFloodPointLight.intensity = radarLit ? (night * 360.0 + dusk * 120.0) : 0.0;

    // Fuel Depot red obstruction beacons (extinguish on BLEVE!)
    const fuelGain = fuelLit ? (0.35 + moodStrength * 4.4) : 0.0;
    fuelBeaconMat.emissiveIntensity = fuelGain;

    // DDG-51 bridge window warm glow (dims/flickers under heavy battle damage!)
    const shipPower = shipDamage.damaged ? 0.28 : 1.0;
    shipBridgeGlowMat.emissiveIntensity = moodStrength * 4.2 * shipPower;
    shipNightGroup.visible = moodStrength > 0.02;
  }

  function setLightingMood(mood) {
    if (mood && typeof mood === 'object') {
      if (typeof mood.mood === 'string') lightingMood = mood.mood.toLowerCase();
      if (Number.isFinite(mood.duskFactor)) duskFactor = clamp(mood.duskFactor, 0.0, 1.0);
      if (Number.isFinite(mood.nightFactor)) nightFactor = clamp(mood.nightFactor, 0.0, 1.0);
    } else {
      const m = String(mood || 'day').toLowerCase();
      lightingMood = m === 'night' ? 'night' : m === 'dusk' ? 'dusk' : 'day';
      duskFactor = lightingMood === 'dusk' ? 1.0 : 0.0;
      nightFactor = lightingMood === 'night' ? 1.0 : 0.0;
    }
    applyFloodlightVisuals();
  }

  function getShipDamageState() {
    return {
      listRollRad: Number(shipDamage.listRollRad.toFixed(4)),
      trimPitchRad: Number(shipDamage.trimPitchRad.toFixed(4)),
      sinkOffsetM: Number(shipDamage.sinkOffsetM.toFixed(3)),
      fireIntensity: Number(shipDamage.fireIntensity.toFixed(3)),
      damaged: shipDamage.damaged,
      hitCount: shipDamage.hitCount,
      listDeg: Number(((shipDamage.listRollRad * 180.0) / Math.PI).toFixed(1)),
    };
  }

  function getSensorReadings() {
    return sensorRecords.map((s) => ({
      label: s.label,
      distM: s.distM,
      peakKpa: Number(s.peakKpa.toFixed(1)),
      sheltered: s.sheltered,
      triggered: s.triggered,
    }));
  }

  function getFloodlightState() {
    return [
      0.0, // bunker always lit
      radarState.state === 'toppled' || radarState.state === 'toppling' ? 1.0 : 0.0,
      fuelState.state === 'detonated' ? 1.0 : 0.0,
    ];
  }

  function setSceneDepthTexture(depthTex, viewport, near = 0.5, far = 12000.0) {
    landFireSystem.setSceneDepthTexture(depthTex, viewport, near, far);
    seaFireSystem.setSceneDepthTexture(depthTex, viewport, near, far);
  }

  // --------------------------------------------------------------------------
  // Helper: Emit Pooled Dust Puffs & Throttled Sparks
  // --------------------------------------------------------------------------
  function emitDustPuffs(cx, cy, cz, count, spreadR, minR, maxR, lifeSec, surface = SurfaceKind.Land, upBias = 0.85, bypassCooldown = false) {
    if (!emitDustCb || count <= 0) return;
    if (!bypassCooldown && globalDustCooldown > 0.0) return;
    globalDustCooldown = bypassCooldown ? 0.06 : 0.14;
    const n = Math.min(16, count);
    const cappedMaxR = Math.min(maxR, 3.8);
    const cappedMinR = Math.min(minR, cappedMaxR * 0.65);
    for (let i = 0; i < n; i++) {
      const a = simRng() * Math.PI * 2.0;
      const r = spreadR * Math.sqrt(simRng());
      const px = cx + Math.cos(a) * r;
      const pz = cz + Math.sin(a) * r;
      const py = surface === SurfaceKind.Land ? Math.max(cy, evalTerrain(px, pz) + 0.25) : Math.max(cy, 0.35);
      _dustPosBuf[i * 3] = px;
      _dustPosBuf[i * 3 + 1] = py;
      _dustPosBuf[i * 3 + 2] = pz;
      _dustMetaBuf[i * 4] = simRng() * 0.14;
      _dustMetaBuf[i * 4 + 1] = lifeSec * (0.72 + simRng() * 0.52);
      _dustMetaBuf[i * 4 + 2] = cappedMinR + simRng() * (cappedMaxR - cappedMinR);
      _dustMetaBuf[i * 4 + 3] = simRng() * 100.0;
      _dustNormBuf[i * 3] = Math.cos(a) * 0.32;
      _dustNormBuf[i * 3 + 1] = upBias;
      _dustNormBuf[i * 3 + 2] = Math.sin(a) * 0.32;
    }
    emitDustCb(_dustPosBuf, _dustMetaBuf, _dustNormBuf, n, surface, lifeSec * 1.45);
  }

  function emitSparks(x, y, z, surface, typeId, radius, dirX = 0, dirY = 1, dirZ = 0, force = false) {
    if (!emitSparksCb) return;
    // Strict cooldown prevents simultaneous Nuclear sweeps across 8 landmarks from spawning 8 CPU-traced spark bursts in one frame!
    if (globalSparkCooldown > 0.0) return;
    globalSparkCooldown = force ? 0.22 : 0.34;
    const sparkType = typeId === 'focused' ? 'focused' : 'cluster';
    emitSparksCb({
      point: new THREE.Vector3(x, y, z),
      surface,
      typeId: sparkType,
      radius: clamp(radius, 5.0, 9.5),
      incomingDir: new THREE.Vector3(dirX, dirY, dirZ).normalize(),
      seed: simRng() * 4096.0 + 13.7,
    });
  }

  function handleBodyTerrainImpact(body, wx, wy, wz, normal, speed) {
    const scale = clamp(speed / 12.0, 0.35, 1.4) * body.dustScale;
    if (globalDustCooldown <= 0.0) {
      const puffCount = clamp(Math.round(3 + scale * 2.5), 3, 7);
      emitDustPuffs(wx, wy + 0.15, wz, puffCount, 1.2 * scale, 0.9 * scale, 2.2 * scale, 2.0, SurfaceKind.Land, 0.9, false);
    }
    if (body.isMetal && speed > 5.8) {
      emitSparks(wx, wy + 0.25, wz, SurfaceKind.Land, 'cluster', clamp(4.5 + speed * 0.3, 5.0, 8.5), normal.x, normal.y, normal.z, false);
    }
  }

  function acquireConcreteChunk(heavy) {
    if (heavy) {
      for (let i = 0; i < 8; i++) {
        if (!concreteChunks[i].active) return concreteChunks[i];
      }
      return concreteChunks[0];
    }
    const idx = 8 + (spallCursor % (MAX_CONCRETE_CHUNKS - 8));
    spallCursor++;
    return concreteChunks[idx];
  }

  function launchConcreteChunk(chunk, px, py, pz, vx, vy, vz, spinMag) {
    chunk.active = true;
    chunk.sleeping = false;
    chunk.bounces = 0;
    chunk.settleTimer = 0.0;
    chunk.impactCooldown = 0.08;
    chunk.pos.set(px, py, pz);
    chunk.vel.set(vx, vy, vz);
    chunk.quat.setFromEuler(
      _e1.set(simRng() * Math.PI * 2, simRng() * Math.PI * 2, simRng() * Math.PI * 2)
    );
    chunk.angVel.set(
      (simRng() - 0.5) * 2.0 * spinMag,
      (simRng() - 0.5) * 2.0 * spinMag,
      (simRng() - 0.5) * 2.0 * spinMag
    );
    if (chunk.mesh) {
      chunk.mesh.visible = true;
      chunk.mesh.position.copy(chunk.pos);
      chunk.mesh.quaternion.copy(chunk.quat);
    }
  }

  // --------------------------------------------------------------------------
  // Shock-Arrival Handlers per Landmark Class
  // --------------------------------------------------------------------------
  function applyScorchToMaterial(mat, baseCol, baseRough, scorchAmt, thermalGlow) {
    const s = clamp(scorchAmt, 0.0, 1.0);
    _colA.copy(baseCol).lerp(scorchDarkColor, s * 0.72);
    mat.color.copy(_colA);
    mat.roughness = baseRough + (0.96 - baseRough) * s;
    // Keep thermal emissive strictly subtle & transient so scorched props read as charred soot, never glowing orange plastic
    if (thermalGlow > 0.02) {
      mat.emissive.copy(emberGlowColor);
      mat.emissiveIntensity = thermalGlow * 0.16;
    } else {
      mat.emissive.setRGB(0, 0, 0);
      mat.emissiveIntensity = 0.0;
    }
  }

  function triggerBaffleShock(blast, metrics) {
    const ps = metrics.overpressureKpa;
    const isDirectBreach =
      ps > 95.0 ||
      (blast.typeId === 'focused' && metrics.distHoriz < 13.5) ||
      (blast.typeId === 'nuclear' && metrics.distHoriz < 65.0);

    // Scorch concrete face
    baffleState.scorch = clamp(baffleState.scorch + metrics.scorchDelta * 0.85, 0.0, 1.0);
    applyScorchToMaterial(baffleScorchMat, baffleBaseColor, 0.88, baffleState.scorch, 0.0);

    // Direction away from blast center
    let dirX = baffleState.pos.x - blast.origin.x;
    let dirZ = baffleState.pos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;

    if (baffleState.breached) {
      // Already breached: emit secondary concrete dust & spall off the jagged piers
      if (ps > 20.0) {
        emitDustPuffs(baffleState.pos.x, baffleState.pos.y + 1.8, baffleState.pos.z, 10, 4.5, 1.6, 3.6, 2.8, SurfaceKind.Land, 0.75);
      }
      return;
    }

    if (ps < 15.0 && !isDirectBreach) return;

    baffleState.damage += isDirectBreach ? 1.2 : clamp((ps - 12.0) / 98.0, 0.12, 0.62);

    if (baffleState.damage >= 1.0 || isDirectBreach) {
      // CLEAN BREACH: swap to jagged pierced wall with exposed bent rebar + 8 heavy tumbling slabs!
      baffleState.breached = true;
      baffle.group.visible = false;
      baffleBreachedGroup.visible = true;
      obbsDirty = true;

      // Bend all 16 exposed rebar stubs away from ground zero in local baffle frame
      const cw = Math.cos(baffleState.yaw);
      const sw = Math.sin(baffleState.yaw);
      const localDirZ = sw * dirX + cw * dirZ;
      const bendSign = localDirZ >= 0.0 ? 1.0 : -1.0;
      for (let i = 0; i < rebarStubs.length; i++) {
        const rs = rebarStubs[i];
        if (rs.side === -1) {
          rs.pivot.rotation.set(bendSign * (0.28 + simRng() * 0.42), 0, -Math.PI * 0.5 + (simRng() - 0.5) * 0.42);
        } else if (rs.side === 1) {
          rs.pivot.rotation.set(bendSign * (0.28 + simRng() * 0.42), 0, Math.PI * 0.5 + (simRng() - 0.5) * 0.42);
        } else {
          rs.pivot.rotation.set(bendSign * (0.45 + simRng() * 0.55), 0, (simRng() - 0.5) * 0.55);
        }
      }

      // Launch 8 heavy tumbling concrete slab chunks downrange out of the center breach gap!
      const launchSpeedBase = clamp(12.0 + Math.sqrt(Math.max(ps, 95.0)) * 1.15, 16.0, 38.0);
      for (let i = 0; i < 8; i++) {
        const chunk = concreteChunks[i];
        const lx = (simRng() - 0.5) * 4.8;
        const ly = 0.8 + (i / 7.0) * 3.8;
        const lz = (simRng() - 0.5) * 1.4;
        const wx = baffleState.pos.x + cw * lx + sw * lz;
        const wz = baffleState.pos.z - sw * lx + cw * lz;
        const wy = baffleState.pos.y + ly;

        const spreadA = (simRng() - 0.5) * 0.78;
        const cs = Math.cos(spreadA);
        const sn = Math.sin(spreadA);
        const rx = dirX * cs - dirZ * sn;
        const rz = dirX * sn + dirZ * cs;
        const spd = launchSpeedBase * (0.62 + simRng() * 0.72);
        const vy = 4.5 + simRng() * 11.5;
        launchConcreteChunk(chunk, wx, wy, wz, rx * spd, vy, rz * spd, 4.8 + simRng() * 5.2);
      }

      // Dense grey concrete breach dust plume + rebar shear sparks
      emitDustPuffs(baffleState.pos.x, baffleState.pos.y + 2.4, baffleState.pos.z, 16, 4.8, 1.8, 3.8, 3.4, SurfaceKind.Land, 0.88, true);
      emitSparks(
        baffleState.pos.x,
        baffleState.pos.y + 2.6,
        baffleState.pos.z,
        SurfaceKind.Land,
        blast.typeId === 'focused' ? 'focused' : 'he',
        12.0,
        dirX,
        0.55,
        dirZ,
        true
      );
      emitDestructionAudio('concrete', baffleState.pos, 1.0);
    } else {
      // 15..95 kPa: Wall HOLDS FIRM (preserves intact OBB diffraction!) while shedding concrete spall chips & dust!
      const cw = Math.cos(baffleState.yaw);
      const sw = Math.sin(baffleState.yaw);
      const spallCount = clamp(Math.round(4 + (ps - 15.0) * 0.08), 4, 9);
      for (let i = 0; i < spallCount; i++) {
        const chunk = acquireConcreteChunk(false);
        const lx = (simRng() - 0.5) * 11.5;
        const ly = 0.7 + simRng() * 4.1;
        // Blast-face spall rebounds back slightly or sheds off rear face
        const faceSign = i % 3 === 0 ? 1.0 : -1.0;
        const lz = faceSign * 1.15;
        const wx = baffleState.pos.x + cw * lx + sw * lz;
        const wz = baffleState.pos.z - sw * lx + cw * lz;
        const wy = baffleState.pos.y + ly;
        const spd = 7.0 + simRng() * 14.0;
        launchConcreteChunk(
          chunk,
          wx,
          wy,
          wz,
          dirX * faceSign * spd + (simRng() - 0.5) * 5.0,
          3.2 + simRng() * 7.5,
          dirZ * faceSign * spd + (simRng() - 0.5) * 5.0,
          7.0 + simRng() * 7.0
        );
      }
      emitDustPuffs(baffleState.pos.x, baffleState.pos.y + 2.2, baffleState.pos.z, 14, 6.2, 1.5, 3.4, 2.7, SurfaceKind.Land, 0.85);
      emitDestructionAudio('concrete', baffleState.pos, clamp((ps - 15.0) / 80.0, 0.25, 0.60));
    }
  }

  function updateContainerObb(rec) {
    if (rec.state === 'shattered') return;
    const p = rec.body.pos;
    const groundY = evalTerrain(p.x, p.z);
    // Extract effective yaw from live quaternion (projection of local +Z onto XZ)
    _v1.set(0, 0, 1).applyQuaternion(rec.body.quat);
    const liveYaw = Math.hypot(_v1.x, _v1.z) > 0.15 ? Math.atan2(_v1.x, _v1.z) : rec.def.rot;

    // Project oriented half-extents onto yaw-aligned box bounds
    const cY = Math.cos(liveYaw);
    const sY = Math.sin(liveYaw);
    let maxLx = 0.6;
    let maxLy = 0.6;
    let maxLz = 0.6;
    for (let c = 0; c < 8; c++) {
      const s = _cornerSigns[c];
      _v2.set(s[0] * rec.body.hx, s[1] * rec.body.hy, s[2] * rec.body.hz).applyQuaternion(rec.body.quat);
      const lx = Math.abs(cY * _v2.x - sY * _v2.z);
      const lz = Math.abs(sY * _v2.x + cY * _v2.z);
      if (lx > maxLx) maxLx = lx;
      if (Math.abs(_v2.y) > maxLy) maxLy = Math.abs(_v2.y);
      if (lz > maxLz) maxLz = lz;
    }

    rec.obb.cx = p.x;
    rec.obb.cy = Math.max(groundY + maxLy * 0.85, p.y);
    rec.obb.cz = p.z;
    rec.obb.hx = clamp(maxLx, 1.1, 6.0);
    rec.obb.hy = clamp(maxLy, 1.1, 6.0);
    rec.obb.hz = clamp(maxLz, 1.1, 6.0);
    rec.obb.yaw = liveYaw;
    rec.obb.center[0] = rec.obb.cx;
    rec.obb.center[1] = rec.obb.cy;
    rec.obb.center[2] = rec.obb.cz;
    rec.obb.halfExtents[0] = rec.obb.hx;
    rec.obb.halfExtents[1] = rec.obb.hy;
    rec.obb.halfExtents[2] = rec.obb.hz;
  }

  function shatterContainer(rec, blast, ps, dirX, dirZ) {
    rec.state = 'shattered';
    rec.mesh.visible = false;
    rec.body.active = false;
    rec.body.sleeping = true;
    obbsDirty = true;

    const cPos = rec.body.pos;
    const cQuat = rec.body.quat;
    // Heavy corrugated steel panels (300-600 kg each) burst violently 8-22 m around the crater & tumble in view
    const launchBase = clamp(10.0 + Math.sqrt(Math.max(ps, 85.0)) * 0.58, 12.0, 23.5);

    for (let i = 0; i < rec.pieces.length; i++) {
      const p = rec.pieces[i];
      const b = p.body;
      _v1.copy(p.localOffset).applyQuaternion(cQuat);
      b.pos.copy(cPos).add(_v1);
      b.quat.copy(cQuat);

      // Outward burst from container interior + downstream blast momentum
      _v2.copy(_v1);
      const outLen = _v2.length() || 1.0;
      _v2.multiplyScalar(1.0 / outLen);

      const isFrame = i === rec.pieces.length - 1;
      const spd = launchBase * (isFrame ? 0.38 : 0.65 + simRng() * 0.52);
      b.vel.set(
        dirX * spd * 0.58 + _v2.x * spd * 0.56 + (simRng() - 0.5) * 4.8,
        (isFrame ? 4.8 : 7.2) + simRng() * 7.8,
        dirZ * spd * 0.58 + _v2.z * spd * 0.56 + (simRng() - 0.5) * 4.8
      );
      const spin = isFrame ? 2.2 : 3.6 + simRng() * 4.8;
      b.angVel.set((simRng() - 0.5) * spin, (simRng() - 0.5) * spin, (simRng() - 0.5) * spin);
      b.active = true;
      b.sleeping = false;
      b.bounces = 0;
      b.settleTimer = 0.0;
      b.impactCooldown = 0.14;
      b.mesh.visible = true;
      b.mesh.position.copy(b.pos);
      b.mesh.quaternion.copy(b.quat);
    }

    emitDustPuffs(cPos.x, cPos.y, cPos.z, 12, 4.4, 1.6, 3.4, 2.8, SurfaceKind.Land, 0.85, true);
    emitSparks(
      cPos.x,
      cPos.y + 1.2,
      cPos.z,
      SurfaceKind.Land,
      blast.typeId === 'focused' ? 'focused' : 'he',
      11.5,
      dirX,
      0.65,
      dirZ,
      true
    );
    emitDestructionAudio('metal', cPos, 0.95);

    // Ignite persistent burning wreckage fire & dark diesel smoke ribbon on shattered container!
    const fireSlot = 4 + (rec.idx % 4);
    rec.fireSlot = fireSlot;
    const frameBody = rec.pieces[rec.pieces.length - 1].body;
    landFireSystem.setEmitter(fireSlot, frameBody.pos.x, frameBody.pos.y + 0.35, frameBody.pos.z, 0.92, 1.55, 16.5, 0.0);
  }

  function triggerContainerShock(rec, blast, metrics) {
    const ps = metrics.overpressureKpa;
    const cPos = rec.body.pos;

    let dirX = cPos.x - blast.origin.x;
    let dirZ = cPos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;

    // Already shattered: re-kick resting panels if hit again by a strong nearby wave!
    if (rec.state === 'shattered') {
      if (ps > 20.0) {
        const kick = clamp(Math.sqrt(ps) * 0.9, 4.0, 22.0);
        for (let i = 0; i < rec.pieces.length; i++) {
          const b = rec.pieces[i].body;
          b.sleeping = false;
          b.active = true;
          b.settleTimer = 0.0;
          b.vel.x += dirX * kick * (0.6 + simRng() * 0.6);
          b.vel.y += 3.5 + simRng() * 6.5;
          b.vel.z += dirZ * kick * (0.6 + simRng() * 0.6);
          b.angVel.x += (simRng() - 0.5) * 4.5;
          b.angVel.z += (simRng() - 0.5) * 4.5;
        }
      }
      return;
    }

      // Apply blast scorch & brief subtle thermal sheen (only Incendiary/FocusedJet produce mild warm glow)
    rec.scorch = clamp(rec.scorch + metrics.scorchDelta, 0.0, 1.0);
    if (blast.typeId === 'incendiary' || blast.typeId === 'focused') {
      rec.thermalGlow = Math.max(rec.thermalGlow, clamp(metrics.scorchDelta * 0.85, 0.15, 0.9));
    }
    applyScorchToMaterial(rec.mat, rec.baseColor, rec.baseRoughness, rec.scorch, rec.thermalGlow);

    const directShatter =
      ps > 85.0 ||
      (blast.typeId === 'focused' && metrics.distHoriz < 13.0) ||
      (metrics.distHoriz < 9.5 && blast.typeId !== 'incendiary');

    if (directShatter || (ps > 32.0 && rec.damage >= 0.58)) {
      shatterContainer(rec, blast, Math.max(ps, 95.0), dirX, dirZ);
      return;
    }

    if (ps >= 25.0) {
      // 25..85 kPa: 6-DOF ballistic rigid-body launch, tumble, terrain-heightfield bounce!
      rec.state = 'launched';
      rec.damage = clamp(rec.damage + 0.52, 0.0, 1.0);
      rec.rockAngle = 0.0;
      rec.rockVel = 0.0;
      const b = rec.body;
      const massFactor = rec.def.len < 8.5 ? 1.22 : 1.0;
      const impulse = clamp((8.5 + (ps - 25.0) * 0.28) * massFactor, 9.0, 26.5);
      b.active = true;
      b.sleeping = false;
      b.bounces = 0;
      b.settleTimer = 0.0;
      b.impactCooldown = 0.18;
      b.vel.x += dirX * impulse;
      b.vel.y += clamp(5.8 + (ps - 25.0) * 0.16, 6.2, 16.5) * massFactor;
      b.vel.z += dirZ * impulse;

      // Roll & pitch tumble around axis perpendicular to blast direction!
      const rollSpin = clamp(1.8 + (ps - 25.0) * 0.048, 1.8, 5.2) * massFactor;
      b.angVel.x += dirZ * rollSpin + (simRng() - 0.5) * 1.6;
      b.angVel.y += (simRng() - 0.5) * 2.4;
      b.angVel.z += -dirX * rollSpin + (simRng() - 0.5) * 1.6;
      obbsDirty = true;

      emitDustPuffs(cPos.x, cPos.y - 0.8, cPos.z, 12, 3.8, 1.4, 3.2, 2.6, SurfaceKind.Land, 0.82);
      emitSparks(cPos.x, cPos.y, cPos.z, SurfaceKind.Land, 'cluster', 8.0, dirX, 0.5, dirZ, false);
      emitDestructionAudio('metal', cPos, 0.65);
    } else if (ps >= 8.0) {
      // 8..25 kPa: violent spring-damped corner rock + scorch + ground dust puff!
      if (rec.state === 'intact' || rec.state === 'rocking') {
        rec.state = 'rocking';
        rec.damage = clamp(rec.damage + 0.22, 0.0, 1.0);
        // Roll axis in world XZ perpendicular to blast direction
        rec.rockAxis.set(-dirZ, 0.0, dirX).normalize();
        const rockKick = clamp(1.4 + (ps - 8.0) * 0.14, 1.4, 3.8);
        rec.rockVel += rockKick;
        emitDustPuffs(cPos.x, cPos.y - 0.9, cPos.z, 8, 3.2, 1.0, 2.4, 2.1, SurfaceKind.Land, 0.78);
      }
    }
  }

  function triggerRadarShock(blast, metrics) {
    const ps = metrics.overpressureKpa;
    if (radarState.state === 'toppled' || radarState.state === 'toppling') return;
    if (ps < 15.0) return;

    let dirX = radarState.pos.x - blast.origin.x;
    let dirZ = radarState.pos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;

    radarState.damage += ps > 42.0 ? 1.2 : clamp((ps - 14.0) / 36.0, 0.28, 0.55);

    if (ps > 42.0 || radarState.damage >= 1.0) {
      // BUCKLE AT BASE HINGE & TOPPLE AWAY FROM GROUND ZERO!
      radarState.state = 'toppling';
      radarState.fallYaw = Math.atan2(dirX, dirZ);
      radarState.tiltRad = Math.max(radarState.tiltRad, 0.045);
      radarState.tiltVel = clamp(0.42 + (ps - 42.0) * 0.008, 0.42, 1.45);
      radarState.groundSlammed = false;

      // Exact terrain slope stop angle along topple direction (21.5m mast height)
      const tipX = radarState.pos.x + dirX * 21.5;
      const tipZ = radarState.pos.z + dirZ * 21.5;
      const tipGround = evalTerrain(tipX, tipZ);
      const slopeRad = Math.atan2(tipGround - (radarState.pos.y + 0.7), 21.5);
      radarState.maxTiltRad = clamp(Math.PI * 0.5 - slopeRad - 0.04, 1.22, 1.72);

      // Base shear sparks + dish electrical arc + extinguish mast floodlights on shear!
      emitSparks(radarState.pos.x, radarState.pos.y + 1.0, radarState.pos.z, SurfaceKind.Land, 'he', 8.5, dirX, 0.6, dirZ, true);
      emitSparks(radarState.pos.x, radarState.pos.y + 22.0, radarState.pos.z, SurfaceKind.Land, 'focused', 7.5, dirX, 0.4, dirZ, false);
      emitDustPuffs(radarState.pos.x, radarState.pos.y + 0.5, radarState.pos.z, 8, 2.5, 1.1, 2.4, 2.2, SurfaceKind.Land, 0.9);
      emitDestructionAudio('mast', radarState.pos, 0.68);
      applyFloodlightVisuals();
    } else {
      // 15..42 kPa: intense elastic whip + dish electrical spark burst!
      radarState.state = 'whipping';
      radarState.whipDirX = dirX;
      radarState.whipDirZ = dirZ;
      radarState.whipAmp = Math.max(radarState.whipAmp, clamp(0.055 + (ps - 15.0) * 0.0032, 0.055, 0.145));
      emitSparks(radarState.pos.x, radarState.pos.y + 22.1, radarState.pos.z, SurfaceKind.Land, 'focused', 6.5, dirX, 0.5, dirZ, true);
      emitDestructionAudio('mast', radarState.pos, 0.34);
    }
  }

  function triggerBunkerShock(blast, metrics) {
    const ps = metrics.overpressureKpa;
    bunkerState.scorch = clamp(bunkerState.scorch + metrics.scorchDelta * 0.95, 0.0, 1.0);
    if (blast.typeId === 'incendiary') {
      bunkerState.thermalGlow = Math.max(bunkerState.thermalGlow, clamp(metrics.scorchDelta * 0.65, 0.12, 0.75));
    }
    applyScorchToMaterial(bunkerScorchMat, bunkerBaseColor, 0.88, bunkerState.scorch, bunkerState.thermalGlow);

    if (ps < 18.0) return;

    let dirX = bunkerState.pos.x - blast.origin.x;
    let dirZ = bunkerState.pos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;

    // Shed concrete spall chunks off scorched bunker wall
    const spallN = clamp(Math.round(3 + ps * 0.04), 3, 7);
    for (let i = 0; i < spallN; i++) {
      const chunk = acquireConcreteChunk(false);
      const wx = bunkerDoorRestPos.x + (simRng() - 0.5) * 6.5;
      const wz = bunkerDoorRestPos.z + (simRng() - 0.5) * 4.0;
      const wy = bunkerState.pos.y + 1.0 + simRng() * 2.2;
      const spd = 8.0 + simRng() * 14.0;
      launchConcreteChunk(
        chunk,
        wx,
        wy,
        wz,
        dirX * spd + (simRng() - 0.5) * 6.0,
        4.0 + simRng() * 7.5,
        dirZ * spd + (simRng() - 0.5) * 6.0,
        6.5 + simRng() * 6.5
      );
    }

    if (bunkerState.doorBlown) return;

    bunkerState.damage += ps > 55.0 ? 1.2 : clamp((ps - 18.0) / 55.0, 0.18, 0.55);
    if (ps > 55.0 || bunkerState.damage >= 1.0) {
      // BLOW HEAVY STEEL BLAST DOOR CLEANLY OFF ITS HINGES!
      bunkerState.doorBlown = true;
      bunkerState.scorch = clamp(Math.max(bunkerState.scorch, 0.62), 0.0, 1.0);
      applyScorchToMaterial(bunkerScorchMat, bunkerBaseColor, 0.88, bunkerState.scorch, bunkerState.thermalGlow);
      const b = bunkerState.doorBody;
      b.active = true;
      b.sleeping = false;
      b.bounces = 0;
      b.settleTimer = 0.0;
      b.impactCooldown = 0.12;

      // Always launch outward CLEAR of the concrete bunker facade (never clipping backward through the vault!)
      _v1.set(0, 0, 1).applyQuaternion(bunkerState.doorRestQuat);
      const nx = _v1.x;
      const nz = _v1.z;
      const dn = dirX * nx + dirZ * nz;
      const tangX = dirX - dn * nx;
      const tangZ = dirZ - dn * nz;
      const tangLen = Math.hypot(tangX, tangZ);
      const rx = nz;
      const rz = -nx;
      const outWeight = Math.max(0.68, dn + 0.72);
      const sideX = tangLen > 0.2 ? tangX * 1.05 : rx * 0.52;
      const sideZ = tangLen > 0.2 ? tangZ * 1.05 : rz * 0.52;
      const outX = nx * outWeight + sideX;
      const outZ = nz * outWeight + sideZ;
      const outLen = Math.hypot(outX, outZ) || 1.0;
      b.pos.x += nx * 0.45;
      b.pos.z += nz * 0.45;
      const spd = clamp(12.5 + Math.sqrt(Math.max(ps - 55.0, 4.0)) * 0.72, 13.0, 22.0);
      b.vel.set((outX / outLen) * spd, 6.4 + simRng() * 4.5, (outZ / outLen) * spd);
      b.angVel.set(3.2 + simRng() * 4.5, (simRng() - 0.5) * 6.5, 2.8 + simRng() * 4.2);

      // Bend roof antenna mast AND keep red beacon rigidly attached to its bent tip (zero floating beacon!)
      if (bunker.mast && ps > 85.0) {
        bunker.mast.rotation.set(-0.22, 0.0, 0.34);
        if (bunker.beacon) {
          _v2.set(0, 3.2, 0).applyEuler(bunker.mast.rotation);
          bunker.beacon.position.set(
            bunker.mast.position.x + _v2.x,
            bunker.mast.position.y + _v2.y,
            bunker.mast.position.z + _v2.z
          );
          if (bunker.beacon.material) bunker.beacon.material.emissiveIntensity = 0.6;
        }
      }

      emitDustPuffs(bunkerDoorRestPos.x, bunkerDoorRestPos.y + 0.5, bunkerDoorRestPos.z, 16, 4.2, 1.5, 3.6, 3.0, SurfaceKind.Land, 0.85);
      emitSparks(
        bunkerDoorRestPos.x,
        bunkerDoorRestPos.y + 0.4,
        bunkerDoorRestPos.z,
        SurfaceKind.Land,
        'he',
        10.5,
        outX / outLen,
        0.55,
        outZ / outLen,
        true
      );
      emitDestructionAudio('concrete', bunkerDoorRestPos, 0.88);
      // Ignite persistent doorway smoke & flickering fire inside breached bunker alcove!
      landFireSystem.setEmitter(
        8,
        bunkerDoorRestPos.x - nx * 0.25,
        bunkerDoorRestPos.y - 0.35,
        bunkerDoorRestPos.z - nz * 0.25,
        0.85,
        1.25,
        14.5,
        0.0
      );
    }
  }

  function triggerBollardShock(rec, blast, metrics) {
    if (rec.snapped) return;
    if (metrics.overpressureKpa <= 10.0) return;

    rec.snapped = true;
    const b = rec.body;
    let dirX = b.pos.x - blast.origin.x;
    let dirZ = b.pos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;

    const spd = clamp(8.5 + Math.sqrt(metrics.overpressureKpa) * 2.15, 9.0, 36.0);
    b.active = true;
    b.sleeping = false;
    b.bounces = 0;
    b.settleTimer = 0.0;
    b.impactCooldown = 0.14;
    b.pos.y += 0.25;
    b.vel.set(dirX * spd + (simRng() - 0.5) * 3.5, 5.2 + simRng() * 9.5, dirZ * spd + (simRng() - 0.5) * 3.5);
    // High end-over-end cartwheel spin perpendicular to blast travel!
    const cartSpin = 7.5 + simRng() * 10.5;
    b.angVel.set(dirZ * cartSpin, (simRng() - 0.5) * 4.5, -dirX * cartSpin);
    emitDestructionAudio('metal', b.pos, 0.24);
  }

  function triggerBoulderShock(rec, blast, metrics) {
    const craterTriggerR = Math.max(blast.craterRadius * 2.4, 16.0);
    const inCraterBand = metrics.distHoriz <= craterTriggerR;
    const highOverpressure = metrics.overpressureKpa > 68.0 && rec.scale.x < 4.2;
    if (!inCraterBand && !highOverpressure) return;

    const b = rec.body;
    let dirX = b.pos.x - blast.origin.x;
    let dirZ = b.pos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;

    if (!rec.dislodged) {
      rec.dislodged = true;
      b.pos.y += 0.42;
      if (rec.isObbBoulder) obbsDirty = true;
    }

    const proximity = clamp(1.0 - metrics.distHoriz / Math.max(craterTriggerR * 1.15, 18.0), 0.18, 1.0);
    const baseImpulse = clamp((10.5 + proximity * 20.5 + Math.sqrt(metrics.overpressureKpa) * 0.72) / rec.massProxy, 6.5, 32.0);
    b.active = true;
    b.sleeping = false;
    b.bounces = 0;
    b.settleTimer = 0.0;
    b.impactCooldown = 0.16;
    b.vel.x += dirX * baseImpulse + (simRng() - 0.5) * 3.0;
    b.vel.y += clamp((5.5 + proximity * 12.5) / Math.pow(rec.massProxy, 0.7), 5.0, 18.5);
    b.vel.z += dirZ * baseImpulse + (simRng() - 0.5) * 3.0;
    const spin = clamp(4.8 / rec.massProxy, 1.4, 6.5);
    b.angVel.set((simRng() - 0.5) * spin * 2.0, (simRng() - 0.5) * spin * 1.5, (simRng() - 0.5) * spin * 2.0);
    boulderMatrixDirty = true;
  }

  // --------------------------------------------------------------------------
  // Shock-Arrival Handlers: FUEL-01 BLEVE, Armored Target Vehicles & Pressure Sensors
  // --------------------------------------------------------------------------
  function triggerFuelDepotShock(blast, metrics) {
    if (fuelState.state === 'detonated') return;
    const ps = metrics.overpressureKpa;
    const thermalIgnite =
      (blast.typeId === 'incendiary' && (metrics.distHoriz < 36.0 || metrics.scorchDelta > 0.22)) ||
      metrics.scorchDelta > 0.52;

    fuelState.scorch = clamp(fuelState.scorch + metrics.scorchDelta * 0.9, 0.0, 1.0);
    applyScorchToMaterial(fuelTankMat, fuelTankBaseColor, 0.46, fuelState.scorch, 0.0);
    applyScorchToMaterial(fuelBundMat, fuelBundBaseColor, 0.88, fuelState.scorch, 0.0);

    let dirX = fuelState.pos.x - blast.origin.x;
    let dirZ = fuelState.pos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;
    fuelState.lastBlastDirX = dirX;
    fuelState.lastBlastDirZ = dirZ;

    if (fuelState.state === 'rupturing') return;

    fuelState.damage += ps > 45.0 || thermalIgnite ? 1.2 : clamp((ps - 18.0) / 48.0, 0.0, 0.52);

    if (ps > 45.0 || thermalIgnite || fuelState.damage >= 1.0) {
      // STAGE 1: Immediate tank rupture + hissing pressurized flame jets + flying valve/cap fragments!
      fuelState.state = 'rupturing';
      fuelState.ruptureTime = simClock;
      fuelState.bleveTriggerTime = simClock + BLEVE_COOKOFF_DELAY_SEC;
      fuelState.bleveTimer = BLEVE_COOKOFF_DELAY_SEC;

      // Launch 6 valve / relief cap fragments radially upward & outward
      for (let i = 0; i < fuelCapFragments.length; i++) {
        const cap = fuelCapFragments[i];
        const a = (i / fuelCapFragments.length) * Math.PI * 2.0 + 0.3;
        const localOffX = (i - 2.5) * 1.4;
        const localOffZ = i % 2 === 0 ? -1.9 : 1.9;
        _v1.set(localOffX, 4.15, localOffZ).applyQuaternion(fuelState.quat).add(fuelState.pos);
        cap.active = true;
        cap.sleeping = false;
        cap.bounces = 0;
        cap.settleTimer = 0.0;
        cap.impactCooldown = 0.10;
        cap.pos.copy(_v1);
        cap.quat.setFromEuler(_e1.set(simRng() * 6.28, simRng() * 6.28, simRng() * 6.28));
        const spd = 14.0 + simRng() * 14.0;
        cap.vel.set(Math.cos(a) * spd + dirX * 6.0, 12.0 + simRng() * 11.0, Math.sin(a) * spd + dirZ * 6.0);
        cap.angVel.set((simRng() - 0.5) * 14.0, (simRng() - 0.5) * 14.0, (simRng() - 0.5) * 14.0);
        cap.mesh.visible = true;
        cap.mesh.position.copy(cap.pos);
        cap.mesh.quaternion.copy(cap.quat);
      }

      // Ignite intense high-velocity pressurized rupture flame jets from both tank relief domes!
      const cw = Math.cos(fuelState.yaw);
      const sw = Math.sin(fuelState.yaw);
      for (let t = 0; t < 2; t++) {
        const tz = t === 0 ? -1.92 : 1.92;
        const jx = fuelState.pos.x + sw * tz;
        const jz = fuelState.pos.z + cw * tz;
        landFireSystem.setEmitter(t, jx, fuelState.pos.y + 4.05, jz, 1.55, 1.45, 18.0, 1.0);
      }

      emitSparks(fuelState.pos.x, fuelState.pos.y + 3.6, fuelState.pos.z, SurfaceKind.Land, 'focused', 10.0, dirX, 0.9, dirZ, true);
      emitDustPuffs(fuelState.pos.x, fuelState.pos.y + 1.5, fuelState.pos.z, 10, 4.2, 1.4, 3.2, 2.6, SurfaceKind.Land, 0.9, true);
      emitDestructionAudio('metal', fuelState.pos, 0.78);
    }
  }

  function triggerFuelDepotBleve() {
    if (fuelState.state === 'detonated') return;
    fuelState.state = 'detonated';
    fuelState.bleveFired = true;
    fuelState.scorch = 1.0;
    applyScorchToMaterial(fuelBundMat, fuelBundBaseColor, 0.92, 1.0, 0.0);

    fuelIntactGroup.visible = false;
    fuelRuinedGroup.visible = true;
    obbsDirty = true;
    applyFloodlightVisuals();

    // Shatter twin horizontal tanks into 4 curved flying steel shell halves!
    const cw = Math.cos(fuelState.yaw);
    const sw = Math.sin(fuelState.yaw);
    const halfSpecs = [
      { lz: -1.92, ly: 3.1, outX: -0.75, outZ: -0.65, flip: 0 },
      { lz: -1.92, ly: 1.8, outX: 0.68, outZ: -0.72, flip: Math.PI },
      { lz: 1.92, ly: 3.1, outX: -0.62, outZ: 0.78, flip: 0 },
      { lz: 1.92, ly: 1.8, outX: 0.78, outZ: 0.62, flip: Math.PI },
    ];
    for (let i = 0; i < fuelTankHalves.length; i++) {
      const hs = halfSpecs[i];
      const b = fuelTankHalves[i];
      b.pos.set(
        fuelState.pos.x + sw * hs.lz,
        fuelState.pos.y + hs.ly,
        fuelState.pos.z + cw * hs.lz
      );
      b.quat.copy(fuelState.quat).multiply(_q1.setFromAxisAngle(_axisX, hs.flip));
      const spd = 16.5 + simRng() * 11.5;
      b.vel.set(
        hs.outX * spd + fuelState.lastBlastDirX * 5.5,
        13.5 + simRng() * 9.5,
        hs.outZ * spd + fuelState.lastBlastDirZ * 5.5
      );
      b.angVel.set(
        (simRng() - 0.5) * 6.8,
        (simRng() - 0.5) * 5.4,
        (simRng() - 0.5) * 6.8
      );
      b.active = true;
      b.sleeping = false;
      b.bounces = 0;
      b.settleTimer = 0.0;
      b.impactCooldown = 0.16;
      b.mesh.visible = true;
      b.mesh.position.copy(b.pos);
      b.mesh.quaternion.copy(b.quat);
    }

    // Persistent blazing diesel pool fires & towering dark black oil smoke across the ruined bund!
    const poolOffsets = [
      [-2.8, -1.6],
      [2.8, -1.6],
      [-2.5, 1.7],
      [2.6, 1.6],
    ];
    for (let i = 0; i < poolOffsets.length; i++) {
      const [lx, lz] = poolOffsets[i];
      const wx = fuelState.pos.x + cw * lx + sw * lz;
      const wz = fuelState.pos.z - sw * lx + cw * lz;
      const wy = evalTerrain(wx, wz) + 0.45;
      landFireSystem.setEmitter(i, wx, wy, wz, 1.32, 2.25, 25.0, 0.15);
    }

    const bleveOrigin = new THREE.Vector3(fuelState.pos.x, fuelState.pos.y + 2.2, fuelState.pos.z);
    emitDustPuffs(bleveOrigin.x, bleveOrigin.y, bleveOrigin.z, 16, 6.2, 2.2, 3.8, 3.6, SurfaceKind.Land, 1.0, true);
    emitSparks(bleveOrigin.x, bleveOrigin.y + 1.0, bleveOrigin.z, SurfaceKind.Land, 'he', 12.0, 0, 1, 0, true);
    emitDestructionAudio('bleve', bleveOrigin, 1.0);

    // Trigger genuine secondary BLEVE thermobaric fuel-air fireball + shockwave + crater + audio boom!
    if (onSecondaryDetonation) {
      onSecondaryDetonation({
        typeId: 'thermobaric',
        origin: bleveOrigin.clone(),
        radius: 24,
        isBleve: true,
      });
    }
  }

  function triggerArmorVehicleShock(rec, blast, metrics) {
    const ps = metrics.overpressureKpa;
    rec.scorch = clamp(rec.scorch + metrics.scorchDelta * 0.9, 0.0, 1.0);
    applyScorchToMaterial(rec.mat, rec.baseColor, 0.76, rec.scorch, 0.0);

    let dirX = rec.hullPos.x - blast.origin.x;
    let dirZ = rec.hullPos.z - blast.origin.z;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    dirX /= dLen;
    dirZ /= dLen;

    if (rec.state === 'popped') {
      // Already popped: re-kick resting turret on strong secondary blast!
      if (ps > 25.0) {
        const tb = rec.turretBody;
        tb.active = true;
        tb.sleeping = false;
        tb.settleTimer = 0.0;
        tb.vel.x += dirX * 9.0;
        tb.vel.y += 6.5;
        tb.vel.z += dirZ * 9.0;
      }
      return;
    }

    if (ps < 14.0) return;

    const directPop =
      ps > 65.0 ||
      (blast.typeId === 'focused' && metrics.distHoriz < 14.0) ||
      (metrics.distHoriz < 10.5 && blast.typeId !== 'incendiary');

    rec.damage += directPop ? 1.2 : clamp((ps - 14.0) / 72.0, 0.16, 0.56);

    if (directPop || rec.damage >= 1.0) {
      // NEAR-FIELD / DIRECT HIT (> 65 kPa): Hull tilts/flips slightly + BALLISTIC TURRET TOSS + AMMO COOK-OFF!
      rec.state = 'popped';
      rec.scorch = clamp(Math.max(rec.scorch, 0.72), 0.0, 1.0);
      applyScorchToMaterial(rec.mat, rec.baseColor, 0.76, rec.scorch, 0.0);

      // Slight hull heave/cant + blast displacement away from ground zero
      const slideDist = clamp(1.1 + (ps - 65.0) * 0.015, 1.1, 2.8);
      const nx = rec.hullPos.x + dirX * slideDist;
      const nz = rec.hullPos.z + dirZ * slideDist;
      rec.hullTargetPos.set(nx, evalTerrain(nx, nz), nz);
      // Local roll & pitch cant relative to blast direction
      const ch = Math.cos(rec.def.yaw);
      const sh = Math.sin(rec.def.yaw);
      const localRightHit = dirX * ch - dirZ * sh;
      const localFwdHit = dirX * sh + dirZ * ch;
      rec.hullTargetRoll = clamp((localRightHit >= 0 ? -1 : 1) * (0.24 + simRng() * 0.18), -0.44, 0.44);
      rec.hullTargetPitch = clamp((localFwdHit >= 0 ? 1 : -1) * (0.10 + simRng() * 0.12), -0.24, 0.24);

      // Launch turret ballistically high into the air ("turret toss"!)
      const tb = rec.turretBody;
      tb.active = true;
      tb.sleeping = false;
      tb.bounces = 0;
      tb.settleTimer = 0.0;
      tb.impactCooldown = 0.16;
      tb.pos.copy(rec.turretGroup.position);
      tb.quat.copy(rec.turretGroup.quaternion);
      const upSpeed = clamp(17.5 + Math.sqrt(Math.max(ps - 50.0, 8.0)) * 0.85, 18.0, 28.5);
      const horizSpeed = clamp(6.5 + simRng() * 7.5, 6.5, 15.0);
      tb.vel.set(
        dirX * horizSpeed + (simRng() - 0.5) * 3.5,
        upSpeed,
        dirZ * horizSpeed + (simRng() - 0.5) * 3.5
      );
      tb.angVel.set(
        (simRng() - 0.5) * 7.2 + dirZ * 4.5,
        (simRng() - 0.5) * 5.5,
        (simRng() - 0.5) * 7.2 - dirX * 4.5
      );

      // Ignite blazing bright orange ammo cook-off flame jet & dark smoke wisp out of open turret ring!
      rec.cookoffIntensity = 1.45;
      _v1.copy(rec.turretLocalOffset).applyQuaternion(rec.hullGroup.quaternion).add(rec.hullPos);
      landFireSystem.setEmitter(rec.def.fireSlot, _v1.x, _v1.y + 0.15, _v1.z, 1.45, 1.15, 20.0, 1.0);

      emitDustPuffs(rec.hullPos.x, rec.hullPos.y + 1.2, rec.hullPos.z, 14, 4.0, 1.5, 3.4, 2.8, SurfaceKind.Land, 0.95, true);
      emitSparks(_v1.x, _v1.y + 0.6, _v1.z, SurfaceKind.Land, 'focused', 11.5, dirX, 0.95, dirZ, true);
      emitDestructionAudio('cookoff', _v1, 1.0);
    } else {
      // Moderate blast (14..65 kPa): hull rocks heavily & scorches!
      rec.state = 'rocking';
      rec.rockAxis.set(-dirZ, 0.0, dirX).normalize();
      rec.rockVel += clamp(1.2 + (ps - 14.0) * 0.045, 1.2, 3.2);
      emitDustPuffs(rec.hullPos.x, rec.hullPos.y + 0.6, rec.hullPos.z, 8, 3.0, 1.0, 2.2, 2.0, SurfaceKind.Land, 0.78);
      emitDestructionAudio('metal', rec.hullPos, 0.45);
    }
  }

  function triggerPressureSensorShock(rec, peakKpa, isSheltered) {
    rec.triggered = true;
    rec.peakKpa = Math.max(rec.peakKpa, peakKpa);
    rec.sheltered = isSheltered;

    // Color ramp: idle cyan -> warm amber (10..55 kPa) -> blazing red (> 60 kPa)
    if (rec.peakKpa < 28.0) {
      const t = clamp(rec.peakKpa / 28.0, 0.0, 1.0);
      rec.targetColor.copy(sensorIdleColor).lerp(sensorAmberColor, t);
    } else {
      const t = clamp((rec.peakKpa - 28.0) / 48.0, 0.0, 1.0);
      rec.targetColor.copy(sensorAmberColor).lerp(sensorRedColor, t);
    }
  }

  function triggerSeaShipShock(blast, overpressureKpa = 90.0, directHit = false) {
    if (!shipTarget || !shipTarget.visible) return;
    const heading = shipTarget.userData.heading ?? 0.62;
    const sx = shipTarget.position.x;
    const sy = shipTarget.position.y;
    const sz = shipTarget.position.z;

    // Transform blast origin into ship local frame (+Z bow, +X starboard)
    const dx = blast.origin.x - sx;
    const dz = blast.origin.z - sz;
    const ch = Math.cos(heading);
    const sh = Math.sin(heading);
    const localAlong = dx * sh + dz * ch;
    const localAcross = dx * ch - dz * sh;
    const sideSign = localAcross >= 0.0 ? 1.0 : -1.0;

    // Place pre-allocated scorch/flash patch on blast-facing superstructure/deck zone
    const slot = shipScorchSlots[shipState.nextSlot % SHIP_SCORCH_SLOTS];
    shipState.nextSlot++;
    shipState.hits++;

    const clampedZ = clamp(localAlong, -24.0, 22.0);
    const isSuperstructureZone = clampedZ > -14.0 && clampedZ < 15.0;
    if (isSuperstructureZone) {
      slot.mesh.position.set(sideSign * 5.65, 7.8, clampedZ);
      slot.mesh.rotation.set(0, sideSign > 0 ? Math.PI * 0.5 : -Math.PI * 0.5, 0);
      slot.mesh.scale.set(16.0, 8.2, 1.0);
    } else {
      slot.mesh.position.set(sideSign * 2.2, 5.15, clampedZ);
      slot.mesh.rotation.set(-Math.PI * 0.5, 0, 0);
      slot.mesh.scale.set(12.0, 14.5, 1.0);
    }
    slot.active = true;
    slot.scorch = clamp(slot.scorch + 0.78, 0.55, 1.0);
    slot.flash = 1.0;
    slot.mat.uniforms.uScorch.value = slot.scorch;
    slot.mat.uniforms.uFlash.value = slot.flash;
    slot.mesh.visible = true;

    // World impact point on DDG-51 deck/superstructure for spray & ember bursts
    const wx = sx + sh * clampedZ + ch * (sideSign * 5.6);
    const wz = sz + ch * clampedZ - sh * (sideSign * 5.6);
    const wy = sy + (isSuperstructureZone ? 8.0 : 4.5);

    // Near-field lethal Sea blast (> 75 kPa or direct hit on ship):
    // progressive combat list (14-22 deg), flooding sink draft, billowing oil fires & sheared antennas!
    const lethalDamage = overpressureKpa > 75.0 || directHit || blast.typeId === 'nuclear';
    if (lethalDamage) {
      shipDamage.damaged = true;
      shipDamage.hitCount++;
      if (shipDamage.hitCount === 1) {
        shipDamage.listSign = sideSign;
      }

      const severeFactor = blast.typeId === 'nuclear' || overpressureKpa > 160.0 ? 1.0 : clamp((overpressureKpa - 55.0) / 110.0, 0.55, 1.0);
      // 1st lethal hit -> ~14-16 deg list; 2nd hit or Nuclear -> up to 22 deg realistic combat list!
      const degTarget = clamp(13.5 + severeFactor * 3.5 + (shipDamage.hitCount - 1) * 4.5, 14.0, 22.0);
      shipDamage.targetListRollRad = shipDamage.listSign * ((degTarget * Math.PI) / 180.0);

      // Longitudinal trim pitch toward damaged bow/stern section (3..6 deg)
      const trimDir = clampedZ >= 0.0 ? 1.0 : -1.0;
      shipDamage.targetTrimPitchRad = clamp(
        shipDamage.targetTrimPitchRad + trimDir * (0.045 + severeFactor * 0.032),
        -0.115,
        0.115
      );
      // Increased flooding draft (-0.65m to -1.65m)
      shipDamage.targetSinkOffsetM = clamp(
        shipDamage.targetSinkOffsetM - (0.62 + severeFactor * 0.48),
        -1.65,
        0.0
      );
      shipDamage.targetFireIntensity = clamp(
        Math.max(shipDamage.targetFireIntensity, 0.72 + severeFactor * 0.28),
        0.65,
        1.0
      );

      // Anchor persistent billowing superstructure oil fire & rising black smoke column on hull!
      const fireSlotIdx = (shipDamage.hitCount - 1) % MAX_SEA_FIRES;
      const fireLocalX = sideSign * (isSuperstructureZone ? 3.2 : 1.4);
      const fireLocalY = isSuperstructureZone ? 8.6 : 5.3;
      seaFireSystem.setEmitter(
        fireSlotIdx,
        fireLocalX,
        fireLocalY,
        clampedZ,
        1.25 + severeFactor * 0.35,
        2.35,
        28.0,
        0.12
      );
      // Add secondary adjacent superstructure stack fire on heavy strike for thick multi-plume oil smoke
      if (shipDamage.hitCount === 1 || severeFactor > 0.75) {
        const secondSlot = (fireSlotIdx + 1) % MAX_SEA_FIRES;
        seaFireSystem.setEmitter(
          secondSlot,
          -fireLocalX * 0.35,
          10.2,
          clamp(clampedZ - 4.5, -18.0, 12.0),
          1.05,
          2.05,
          24.0,
          0.0
        );
      }
      shipDamage.fireZones.push({ x: fireLocalX, y: fireLocalY, z: clampedZ });
      if (shipDamage.fireZones.length > MAX_SEA_FIRES) shipDamage.fireZones.shift();

      // Shear off deck antenna & mast fragments flying outward off superstructure!
      for (let i = 0; i < shipDebrisBodies.length; i++) {
        const d = shipDebrisBodies[i];
        if (d.active && !d.splashed) continue;
        d.active = true;
        d.splashed = false;
        d.pos.set(
          (simRng() - 0.5) * 3.8,
          11.5 + simRng() * 9.0,
          clampedZ * 0.45 + (simRng() - 0.5) * 10.0
        );
        d.quat.setFromEuler(_e1.set(simRng() * 6.28, simRng() * 6.28, simRng() * 6.28));
        d.vel.set(
          -sideSign * (8.5 + simRng() * 11.5) + (simRng() - 0.5) * 6.0,
          9.0 + simRng() * 10.5,
          (simRng() - 0.5) * 14.0
        );
        d.angVel.set((simRng() - 0.5) * 9.0, (simRng() - 0.5) * 9.0, (simRng() - 0.5) * 9.0);
        d.mesh.visible = true;
        d.mesh.position.copy(d.pos);
        d.mesh.quaternion.copy(d.quat);
      }

      applyFloodlightVisuals();
      emitDestructionAudio('ship', new THREE.Vector3(wx, wy, wz), clamp(0.70 + severeFactor * 0.30, 0.70, 1.0));
    } else {
      emitDestructionAudio('ship', new THREE.Vector3(wx, wy, wz), 0.42);
    }

    // Billowing deck whitewater spray plume + sharp ember/ricochet burst!
    emitDustPuffs(wx, wy, wz, 14, 6.2, 2.0, 3.8, 3.0, SurfaceKind.Sea, 1.05, true);
    emitSparks(wx, wy + 1.2, wz, SurfaceKind.Sea, blast.typeId === 'focused' ? 'focused' : 'he', 12.0, sideSign * ch, 0.72, -sideSign * sh, true);
  }

  // --------------------------------------------------------------------------
  // Public API: onDetonation, update, getLandObstacles, reset, warmUp, getState
  // --------------------------------------------------------------------------
  function onDetonation(det) {
    if (!det || !det.origin) return;
    const surface = det.surface ?? SurfaceKind.Land;
    const typeId = det.typeId || 'he';
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.he;
    const radius = det.radius ?? (typeId === 'nuclear' ? evaluateNuclearState(det.tier || 1, 0, surface).radiusM : spec.defaultRadiusM);
    const renderRadius =
      typeId === 'nuclear'
        ? evaluateNuclearState(det.tier || 1, 0, surface).radiusM * 0.48
        : radius * spec.visualScaleMultiplier * 0.65;

    const craterRadius =
      det.craterRadius ||
      clamp(
        radius *
          (typeId === 'nuclear'
            ? 0.24
            : typeId === 'thermobaric'
              ? 0.62
              : typeId === 'focused'
                ? 0.56
                : typeId === 'incendiary'
                  ? 0.58
                  : typeId === 'cluster'
                    ? 0.52
                    : 0.72),
        3.5,
        52.0
      );

    const blast = {
      id: simClock + simRng() * 0.001,
      origin: det.origin.clone(),
      surface,
      typeId,
      radius,
      renderRadius,
      craterRadius,
      tier: det.tier || 1,
      incomingDir: det.incomingDir ? det.incomingDir.clone().normalize() : new THREE.Vector3(0.45, -0.78, 0.43).normalize(),
      isSub: Boolean(det.isSub),
      spawnTime: simClock,
    };

    if (surface === SurfaceKind.Sea) {
      if (!shipTarget || !shipTarget.visible) return;
      const heading = shipTarget.userData.heading ?? 0.62;
      const dx = blast.origin.x - shipTarget.position.x;
      const dz = blast.origin.z - shipTarget.position.z;
      const ch = Math.cos(heading);
      const sh = Math.sin(heading);
      const localAlong = dx * sh + dz * ch;
      const localAcross = dx * ch - dz * sh;
      // Exact closest point on the 82m x 12.4m DDG-51 hull footprint (so bow/stern clicks register!)
      const clampAlong = clamp(localAlong, -41.0, 41.0);
      const clampAcross = clamp(localAcross, -6.2, 6.2);
      const distToHull = Math.hypot(localAlong - clampAlong, localAcross - clampAcross);
      const directHit = distToHull < 10.5;
      const nearestHullPos = new THREE.Vector3(
        shipTarget.position.x + sh * clampAlong + ch * clampAcross,
        shipTarget.position.y + 4.5,
        shipTarget.position.z + ch * clampAlong - sh * clampAcross
      );
      const distShip = Math.hypot(dx, dz);
      const lethalRange = typeId === 'nuclear' ? 280.0 * Math.cbrt(blast.tier) : Math.max(radius * 3.0, 82.0);
      if (distToHull <= lethalRange || distShip <= lethalRange) {
        const metrics = computeBlastMetrics(blast, nearestHullPos, null);
        const effKpa = directHit ? Math.max(metrics.overpressureKpa, 135.0) : metrics.overpressureKpa;
        schedulePending(simClock + Math.max(0.02, distToHull / Math.max(metrics.shockSpeed, 45.0)), () => {
          triggerSeaShipShock(blast, effKpa, directHit);
        });
      }
      return;
    }

    if (surface !== SurfaceKind.Land) return;

    const intactBaffle = !baffleState.breached ? baffleState.intactObb : null;
    const activeLandObs = getLandObstacles(8);

    // 1) Concrete Blast Baffle Wall
    {
      const m = computeBlastMetrics(blast, baffleState.pos, null);
      if (m.overpressureKpa >= 12.0 || m.scorchDelta > 0.08 || (typeId === 'focused' && m.distHoriz < 14.0)) {
        schedulePending(simClock + m.tArrive, () => triggerBaffleShock(blast, m));
      }
    }

    // 2) ISO Shipping Containers (4)
    for (let i = 0; i < containerRecords.length; i++) {
      const rec = containerRecords[i];
      const m = computeBlastMetrics(blast, rec.body.pos, intactBaffle);
      if (m.overpressureKpa >= 8.0 || m.scorchDelta > 0.08) {
        schedulePending(simClock + m.tArrive, () => triggerContainerShock(rec, blast, m));
      }
    }

    // 3) Radar Lattice Mast
    {
      const m = computeBlastMetrics(blast, radarState.pos, intactBaffle);
      if (m.overpressureKpa >= 15.0) {
        schedulePending(simClock + m.tArrive, () => triggerRadarShock(blast, m));
      }
    }

    // 4) Reinforced Concrete Bunker
    {
      const m = computeBlastMetrics(blast, bunkerState.pos, intactBaffle);
      if (m.overpressureKpa >= 18.0 || m.scorchDelta > 0.08) {
        schedulePending(simClock + m.tArrive, () => triggerBunkerShock(blast, m));
      }
    }

    // 5) Twin Horizontal Industrial Fuel Tank Depot (FUEL-01 -> BLEVE chain reaction!)
    if (fuelState.state !== 'detonated') {
      const m = computeBlastMetrics(blast, fuelState.pos, intactBaffle);
      if (m.overpressureKpa >= 18.0 || m.scorchDelta > 0.16 || (typeId === 'incendiary' && m.distHoriz < 38.0)) {
        schedulePending(simClock + m.tArrive, () => triggerFuelDepotShock(blast, m));
      }
    }

    // 6) 2 Articulated Armored Target Vehicles (concrete apron — turret toss > 65 kPa!)
    for (let i = 0; i < armorRecords.length; i++) {
      const rec = armorRecords[i];
      const m = computeBlastMetrics(blast, rec.hullPos, intactBaffle);
      if (m.overpressureKpa >= 14.0 || m.scorchDelta > 0.10) {
        schedulePending(simClock + m.tArrive, () => triggerArmorVehicleShock(rec, blast, m));
      }
    }

    // 7) 4 Live Tactical Blast Pressure Sensor Posts (real evaluateObstacleDiffraction kPa!)
    for (let i = 0; i < sensorRecords.length; i++) {
      const rec = sensorRecords[i];
      const rawMetrics = computeBlastMetrics(blast, rec.pos, null);
      const diff = evaluateObstacleDiffraction(
        rec.pos.x,
        rec.pos.y,
        rec.pos.z,
        blast.origin.x,
        blast.origin.y,
        blast.origin.z,
        rawMetrics.dist3d,
        Math.max(4.0, blast.renderRadius * 0.22),
        activeLandObs
      );
      const isOccluded = diff.shadowMask > 0.45 && diff.signedDist > 0.4;
      const effTrans = isOccluded ? clamp(diff.transmission * 0.78, 0.26, 0.68) : 1.0;
      const modKpa = rawMetrics.overpressureKpa * effTrans;
      const arrivalSec = rawMetrics.tArrive + (diff.lagMeters || 0.0) / Math.max(rawMetrics.shockSpeed, 25.0);
      const isShelteredNow = isOccluded || (rec.isBaffleSheltered && !baffleState.breached);
      if (modKpa >= 1.5) {
        schedulePending(simClock + arrivalSec, () => triggerPressureSensorShock(rec, modKpa, isShelteredNow));
      }
    }

    // 8) Range Markers / Stanchions (20)
    for (let i = 0; i < bollardRecords.length; i++) {
      const rec = bollardRecords[i];
      if (rec.snapped) continue;
      const m = computeBlastMetrics(blast, rec.body.pos, intactBaffle);
      if (m.overpressureKpa > 10.0) {
        schedulePending(simClock + m.tArrive, () => triggerBollardShock(rec, blast, m));
      }
    }

    // 9) Near-Crater Proving-Range Boulders (84)
    const maxBoulderCheckR = Math.max(craterRadius * 2.5, typeId === 'nuclear' ? 115.0 : 38.0);
    for (let i = 0; i < boulderRecords.length; i++) {
      const rec = boulderRecords[i];
      const dist = Math.hypot(rec.body.pos.x - blast.origin.x, rec.body.pos.z - blast.origin.z);
      if (dist > maxBoulderCheckR) continue;
      const m = computeBlastMetrics(blast, rec.body.pos, intactBaffle);
      if (dist <= craterRadius * 2.4 || m.overpressureKpa > 68.0) {
        schedulePending(simClock + m.tArrive, () => triggerBoulderShock(rec, blast, m));
      }
    }
  }

  function schedulePending(triggerTime, fn) {
    if (pendingBlasts.length >= MAX_PENDING_EVENTS) {
      pendingBlasts.shift();
    }
    pendingBlasts.push({ triggerTime, fn });
  }

  function update(dt, envOpts = null) {
    if (!(dt > 0.0) || !Number.isFinite(dt)) return;
    const subSteps = dt > 0.036 ? 2 : 1;
    const h = dt / subSteps;

    for (let step = 0; step < subSteps; step++) {
      simClock += h;
      if (globalSparkCooldown > 0.0) globalSparkCooldown = Math.max(0.0, globalSparkCooldown - h);
      if (globalDustCooldown > 0.0) globalDustCooldown = Math.max(0.0, globalDustCooldown - h);
      if (bollardAudioCooldown > 0.0) bollardAudioCooldown = Math.max(0.0, bollardAudioCooldown - h);

      // Fire any shock-arrival triggers whose arrival time has elapsed!
      for (let i = pendingBlasts.length - 1; i >= 0; i--) {
        if (simClock >= pendingBlasts[i].triggerTime) {
          const ev = pendingBlasts[i];
          pendingBlasts.splice(i, 1);
          ev.fn();
        }
      }

      // 1) Shipping Containers: corner rock spring, 6-DOF tumble, and shattered 7-piece kits
      for (let i = 0; i < containerRecords.length; i++) {
        const rec = containerRecords[i];
        if (rec.thermalGlow > 0.005) {
          rec.thermalGlow *= Math.exp(-h * 0.95);
          if (rec.thermalGlow < 0.005) rec.thermalGlow = 0.0;
          applyScorchToMaterial(rec.mat, rec.baseColor, rec.baseRoughness, rec.scorch, rec.thermalGlow);
        }

        if (rec.state === 'rocking') {
          const w = 9.5;
          const zeta = 0.28;
          const acc = -w * w * rec.rockAngle - 2.0 * zeta * w * rec.rockVel;
          rec.rockVel += acc * h;
          rec.rockAngle += rec.rockVel * h;
          // Ground floor clamp with crisp slam bounce!
          if (rec.rockAngle < 0.0) {
            if (Math.abs(rec.rockVel) > 0.65) {
              emitDustPuffs(rec.restPos.x, rec.restPos.y - 0.9, rec.restPos.z, 5, 2.5, 0.8, 1.8, 1.6, SurfaceKind.Land, 0.7);
            }
            rec.rockAngle = 0.0;
            rec.rockVel = -rec.rockVel * 0.36;
          }
          if (rec.rockAngle > 0.34) {
            rec.rockAngle = 0.34;
            rec.rockVel = -Math.abs(rec.rockVel) * 0.3;
          }
          _q1.setFromAxisAngle(rec.rockAxis, rec.rockAngle);
          rec.body.quat.copy(rec.restQuat).premultiply(_q1);
          // Lift center vertically as container pivots around bottom edge
          const liftY = Math.sin(rec.rockAngle) * 1.25;
          rec.body.pos.set(rec.restPos.x, rec.restPos.y + liftY, rec.restPos.z);
          rec.mesh.position.copy(rec.body.pos);
          rec.mesh.quaternion.copy(rec.body.quat);
          if (Math.abs(rec.rockAngle) < 0.002 && Math.abs(rec.rockVel) < 0.02) {
            rec.rockAngle = 0.0;
            rec.rockVel = 0.0;
            rec.state = 'intact';
            rec.body.pos.copy(rec.restPos);
            rec.body.quat.copy(rec.restQuat);
            rec.mesh.position.copy(rec.restPos);
            rec.mesh.quaternion.copy(rec.restQuat);
          }
        } else if (rec.state === 'launched') {
          if (stepRigidBody6DOF(rec.body, h, evalTerrain, handleBodyTerrainImpact)) {
            updateContainerObb(rec);
            obbsDirty = true;
          }
        } else if (rec.state === 'shattered') {
          for (let j = 0; j < rec.pieces.length; j++) {
            stepRigidBody6DOF(rec.pieces[j].body, h, evalTerrain, handleBodyTerrainImpact);
          }
          if (typeof rec.fireSlot === 'number') {
            const fb = rec.pieces[rec.pieces.length - 1].body;
            landFireSystem.updateEmitterPos(rec.fireSlot, fb.pos.x, fb.pos.y + 0.35, fb.pos.z);
          }
        }
      }

      // 2) Concrete Breach Slabs & Spall Chunks
      for (let i = 0; i < concreteChunks.length; i++) {
        stepRigidBody6DOF(concreteChunks[i], h, evalTerrain, handleBodyTerrainImpact);
      }

      // 3) Bunker Blast Door & Scorch Thermal Decay
      if (bunkerState.thermalGlow > 0.005) {
        bunkerState.thermalGlow *= Math.exp(-h * 0.85);
        if (bunkerState.thermalGlow < 0.005) bunkerState.thermalGlow = 0.0;
        applyScorchToMaterial(bunkerScorchMat, bunkerBaseColor, 0.88, bunkerState.scorch, bunkerState.thermalGlow);
      }
      if (bunkerState.doorBlown) {
        stepRigidBody6DOF(bunkerState.doorBody, h, evalTerrain, handleBodyTerrainImpact);
      }

      // 4) Radar Lattice Mast: continuous dish spin (while intact/whipping), elastic whip, or hinge topple!
      if (radarState.state === 'intact' || radarState.state === 'whipping') {
        radarState.dishSpin += h * 0.52;
        if (radar.head) radar.head.rotation.y = radarState.dishSpin;

        if (radarState.whipAmp > 0.0005) {
          radarState.whipPhase += h * 15.5;
          radarState.whipAmp *= Math.exp(-h * 1.95);
          const sway = Math.sin(radarState.whipPhase) * radarState.whipAmp;
          const cross = Math.cos(radarState.whipPhase * 0.82) * radarState.whipAmp * 0.42;
          radar.upperGroup.rotation.set(
            radarState.whipDirZ * sway + radarState.whipDirX * cross,
            0.0,
            -radarState.whipDirX * sway + radarState.whipDirZ * cross
          );
        } else {
          radarState.whipAmp = 0.0;
          radarState.state = 'intact';
          radar.upperGroup.rotation.set(0, 0, 0);
        }
      } else if (radarState.state === 'toppling') {
        // Gravity pendulum torque around base hinge (L_eff = 9.5 m)
        const gravAlpha = (GRAVITY / 9.5) * Math.sin(Math.max(radarState.tiltRad, 0.06));
        radarState.tiltVel += gravAlpha * h;
        radarState.tiltRad += radarState.tiltVel * h;

        if (radarState.tiltRad > 0.72 && !radarState.obbCleared) {
          radarState.obbCleared = true;
          obbsDirty = true;
        }

        if (radarState.tiltRad >= radarState.maxTiltRad) {
          radarState.tiltRad = radarState.maxTiltRad;
          if (!radarState.groundSlammed) {
            radarState.groundSlammed = true;
            const fx = Math.sin(radarState.fallYaw);
            const fz = Math.cos(radarState.fallYaw);
            // Linear terrain slam dust burst along fallen 22m steel tower + smashed dish sparks!
            for (let k = 1; k <= 3; k++) {
              const distAlong = k * 7.0;
              const ix = radarState.pos.x + fx * distAlong;
              const iz = radarState.pos.z + fz * distAlong;
              const iy = evalTerrain(ix, iz);
              emitDustPuffs(ix, iy + 0.35, iz, 7, 3.2, 1.6, 4.0, 3.4, SurfaceKind.Land, 0.92);
            }
            const dishX = radarState.pos.x + fx * 21.5;
            const dishZ = radarState.pos.z + fz * 21.5;
            const dishY = evalTerrain(dishX, dishZ) + 0.8;
            emitSparks(dishX, dishY, dishZ, SurfaceKind.Land, 'focused', 10.5, fx, 0.8, fz, true);
            if (radar.dishLight && radar.dishLight.material) {
              radar.dishLight.material.emissiveIntensity = 0.0;
            }
            emitDestructionAudio('mast', new THREE.Vector3(dishX, dishY, dishZ), 1.0);
            applyFloodlightVisuals();
          }
          if (Math.abs(radarState.tiltVel) > 0.35) {
            radarState.tiltVel = -radarState.tiltVel * 0.22;
          } else {
            radarState.tiltVel = 0.0;
            radarState.state = 'toppled';
          }
        }

        // Rotate radarUpper cleanly around horizontal hinge axis perpendicular to fallYaw!
        _v1.set(Math.cos(radarState.fallYaw), 0.0, -Math.sin(radarState.fallYaw));
        radar.upperGroup.quaternion.setFromAxisAngle(_v1, radarState.tiltRad);
      }

      // 5) Range Markers / Stanchions (20)
      for (let i = 0; i < bollardRecords.length; i++) {
        const rec = bollardRecords[i];
        if (rec.snapped) {
          stepRigidBody6DOF(rec.body, h, evalTerrain, handleBodyTerrainImpact);
        }
      }

      // 6) Dislodged Volcanic Basalt Boulders (direct InstancedMesh matrix write!)
      if (boulderInstMesh) {
        for (let i = 0; i < boulderRecords.length; i++) {
          const rec = boulderRecords[i];
          if (!rec.dislodged || rec.body.sleeping) continue;
          if (stepRigidBody6DOF(rec.body, h, evalTerrain, handleBodyTerrainImpact)) {
            _m1.compose(rec.body.pos, rec.body.quat, rec.scale);
            boulderInstMesh.setMatrixAt(rec.index, _m1);
            boulderMatrixDirty = true;
          }
        }
      }

      // 7) Sea DDG-51 Superstructural Deck-Scorch Flash Decay + Progressive Battle Damage & Cook-Offs
      for (let i = 0; i < shipScorchSlots.length; i++) {
        const slot = shipScorchSlots[i];
        if (!slot.active) continue;
        if (slot.flash > 0.004) {
          slot.flash *= Math.exp(-h * 2.4);
          if (slot.flash < 0.004) slot.flash = 0.0;
          slot.mat.uniforms.uFlash.value = slot.flash;
        }
      }

      if (shipDamage.damaged) {
        const dampRate = 1.0 - Math.exp(-h * 1.45);
        shipDamage.listRollRad += (shipDamage.targetListRollRad - shipDamage.listRollRad) * dampRate;
        shipDamage.trimPitchRad += (shipDamage.targetTrimPitchRad - shipDamage.trimPitchRad) * dampRate;
        shipDamage.sinkOffsetM += (shipDamage.targetSinkOffsetM - shipDamage.sinkOffsetM) * dampRate;
        shipDamage.fireIntensity += (shipDamage.targetFireIntensity - shipDamage.fireIntensity) * (1.0 - Math.exp(-h * 2.2));

        // Step sheared deck antenna fragments arcing off superstructure into the ocean
        for (let i = 0; i < shipDebrisBodies.length; i++) {
          const d = shipDebrisBodies[i];
          if (!d.active) continue;
          d.vel.y -= GRAVITY * h;
          d.pos.addScaledVector(d.vel, h);
          const wMag = d.angVel.length();
          if (wMag > 1e-4) {
            _v1.copy(d.angVel).multiplyScalar(1.0 / wMag);
            _q1.setFromAxisAngle(_v1, wMag * h);
            d.quat.premultiply(_q1).normalize();
          }
          d.mesh.position.copy(d.pos);
          d.mesh.quaternion.copy(d.quat);
          if (d.pos.y < -1.5 && !d.splashed) {
            d.splashed = true;
            d.active = false;
            d.mesh.visible = false;
            if (shipTarget) {
              _v2.copy(d.pos);
              shipTarget.localToWorld(_v2);
              emitDustPuffs(_v2.x, 0.25, _v2.z, 5, 1.8, 0.9, 2.2, 1.6, SurfaceKind.Sea, 1.0, false);
            }
          }
        }

        // Periodic deterministic secondary deck cook-off ember flashes!
        shipDamage.cookoffTimer -= h;
        if (shipDamage.cookoffTimer <= 0.0 && shipTarget && shipTarget.visible && shipDamage.fireZones.length > 0) {
          shipDamage.cookoffTimer = 1.9 + simRng() * 2.4;
          const zIdx = Math.floor(simRng() * shipDamage.fireZones.length) % shipDamage.fireZones.length;
          const zone = shipDamage.fireZones[zIdx];
          _v2.set(zone.x, zone.y + 0.8, zone.z);
          shipTarget.localToWorld(_v2);
          emitSparks(_v2.x, _v2.y, _v2.z, SurfaceKind.Sea, 'focused', 8.5, 0, 1, 0, false);
          // Brief flash flare on active scorch overlay
          const activeSlot = shipScorchSlots[zIdx % SHIP_SCORCH_SLOTS];
          if (activeSlot && activeSlot.active) {
            activeSlot.flash = Math.max(activeSlot.flash, 0.72);
            activeSlot.mat.uniforms.uFlash.value = activeSlot.flash;
          }
          emitDestructionAudio('ship', _v2, 0.44);
        }
      }

      // 8) FUEL-01 BLEVE 0.45s Cook-Off Countdown + Flying Tank Halves & Valve Fragments
      if (fuelState.state === 'rupturing') {
        fuelState.bleveTimer = Math.max(0.0, fuelState.bleveTriggerTime - simClock);
        if (simClock >= fuelState.bleveTriggerTime - 1e-6) {
          triggerFuelDepotBleve();
        }
      }
      for (let i = 0; i < fuelCapFragments.length; i++) {
        stepRigidBody6DOF(fuelCapFragments[i], h, evalTerrain, handleBodyTerrainImpact);
      }
      for (let i = 0; i < fuelTankHalves.length; i++) {
        stepRigidBody6DOF(fuelTankHalves[i], h, evalTerrain, handleBodyTerrainImpact);
      }

      // 9) Armored Target Vehicles: hull rock, post-pop hull cant, 6-DOF turret toss & cook-off jet
      for (let i = 0; i < armorRecords.length; i++) {
        const rec = armorRecords[i];
        if (rec.state === 'rocking') {
          const w = 8.4;
          const zeta = 0.34;
          const acc = -w * w * rec.rockAngle - 2.0 * zeta * w * rec.rockVel;
          rec.rockVel += acc * h;
          rec.rockAngle += rec.rockVel * h;
          if (rec.rockAngle < 0.0) {
            rec.rockAngle = 0.0;
            rec.rockVel = -rec.rockVel * 0.32;
          }
          if (rec.rockAngle > 0.24) {
            rec.rockAngle = 0.24;
            rec.rockVel = -Math.abs(rec.rockVel) * 0.25;
          }
          _q1.setFromAxisAngle(rec.rockAxis, rec.rockAngle);
          rec.hullGroup.quaternion.copy(rec.restQuat).premultiply(_q1);
          rec.hullGroup.position.set(rec.restPos.x, rec.restPos.y + Math.sin(rec.rockAngle) * 0.85, rec.restPos.z);
          _v1.copy(rec.turretLocalOffset).applyQuaternion(rec.hullGroup.quaternion).add(rec.hullGroup.position);
          rec.turretGroup.position.copy(_v1);
          rec.turretGroup.quaternion.copy(rec.hullGroup.quaternion);
          if (Math.abs(rec.rockAngle) < 0.002 && Math.abs(rec.rockVel) < 0.02) {
            rec.rockAngle = 0.0;
            rec.rockVel = 0.0;
            rec.state = 'intact';
            rec.hullGroup.position.copy(rec.restPos);
            rec.hullGroup.quaternion.copy(rec.restQuat);
            rec.turretGroup.position.copy(rec.turretRestPos);
            rec.turretGroup.quaternion.copy(rec.turretRestQuat);
          }
        } else if (rec.state === 'popped') {
          const kHull = 1.0 - Math.exp(-h * 4.8);
          rec.hullPos.lerp(rec.hullTargetPos, kHull);
          rec.hullRoll += (rec.hullTargetRoll - rec.hullRoll) * kHull;
          rec.hullPitch += (rec.hullTargetPitch - rec.hullPitch) * kHull;
          rec.hullGroup.position.set(
            rec.hullPos.x,
            rec.hullPos.y + Math.abs(Math.sin(rec.hullRoll)) * 0.42,
            rec.hullPos.z
          );
          _e1.set(rec.hullPitch, rec.def.yaw, rec.hullRoll, 'YXZ');
          rec.hullGroup.quaternion.setFromEuler(_e1);

          // Keep ammo cook-off flame jet anchored directly to the open turret ring!
          _v1.copy(rec.turretLocalOffset).applyQuaternion(rec.hullGroup.quaternion).add(rec.hullGroup.position);
          landFireSystem.updateEmitterPos(rec.def.fireSlot, _v1.x, _v1.y + 0.15, _v1.z);

          stepRigidBody6DOF(rec.turretBody, h, evalTerrain, handleBodyTerrainImpact);
        }
      }

      // 10) Live Tactical Blast Pressure Sensor Posts (LED smooth transition & high-kPa alert pulse)
      const sensorMoodBoost = 1.0 + nightFactor * 0.72 + duskFactor * 0.30;
      for (let i = 0; i < sensorRecords.length; i++) {
        const rec = sensorRecords[i];
        rec.ledColor.lerp(rec.targetColor, 1.0 - Math.exp(-h * 8.5));
        rec.ledMat.emissive.copy(rec.ledColor);
        let baseEm = 2.2;
        if (rec.triggered) {
          rec.pulsePhase += h * (rec.peakKpa > 60.0 ? 8.5 : 4.2);
          const pulse = 0.82 + 0.18 * Math.sin(rec.pulsePhase);
          baseEm = (rec.peakKpa > 60.0 ? 6.4 : rec.peakKpa > 25.0 ? 4.4 : 3.2) * pulse;
        }
        rec.ledMat.emissiveIntensity = baseEm * sensorMoodBoost;
      }
    }

    const windX = envOpts?.windXZ ? (envOpts.windXZ[0] ?? envOpts.windXZ.x ?? 5.2) : 5.2;
    const windZ = envOpts?.windXZ ? (envOpts.windXZ[1] ?? envOpts.windXZ.y ?? 8.6) : 8.6;
    landFireSystem.setTimeAndMood(simClock, duskFactor, nightFactor, windX, windZ, envOpts);
    seaFireSystem.setTimeAndMood(simClock, duskFactor, nightFactor, windX, windZ, envOpts);
    floodConeMatBunker.uniforms.uTime.value = simClock;
    floodConeMatRadar.uniforms.uTime.value = simClock;

    if (boulderMatrixDirty && boulderInstMesh) {
      boulderInstMesh.instanceMatrix.needsUpdate = true;
      boulderMatrixDirty = false;
    }

    if (obbsDirty) {
      obbsDirty = false;
      if (onObstaclesDirty) onObstaclesDirty();
    }
  }

  function getLandObstacles(capacity = 8) {
    const out = [];

    // Priority 1: Blast Baffle Wall (1 intact OBB, OR 2 split stub OBBs leaving a wide 5.4m breach gap!)
    if (!baffleState.breached) {
      out.push(baffleState.intactObb);
    } else {
      out.push(baffleState.leftStubObb);
      out.push(baffleState.rightStubObb);
    }

    // Priority 2: Twin Horizontal Industrial Fuel Tank Depot (FUEL-01 while intact/rupturing!)
    if (out.length < capacity && fuelState.state !== 'detonated') {
      out.push(fuelState.obb);
    }

    // Priority 3: Standing or resting non-shattered ISO Shipping Containers (dynamic OBBs!)
    for (let i = 0; i < containerRecords.length && out.length < capacity; i++) {
      const rec = containerRecords[i];
      if (rec.state === 'shattered') continue;
      const groundY = evalTerrain(rec.body.pos.x, rec.body.pos.z);
      // Omit briefly only while soaring high above the ground so shockwaves stream underneath
      if (rec.body.pos.y - groundY > 4.2) continue;
      out.push(rec.obb);
    }

    // Priority 3: Reinforced Concrete Bunker Vault (always solid)
    if (out.length < capacity) {
      out.push(bunkerState.obb);
    }

    // Priority 4: Radar Lattice Mast (present while standing; cleared when toppled!)
    if (out.length < capacity && radarState.state !== 'toppled' && !radarState.obbCleared) {
      out.push(radarState.obb);
    }

    // Priority 5: Largest nearby intact Basalt Boulder (if still seated & slot available)
    if (out.length < capacity) {
      for (let i = 0; i < boulderRecords.length; i++) {
        const br = boulderRecords[i];
        if (br.isObbBoulder && !br.dislodged && br.obb) {
          out.push(br.obb);
          break;
        }
      }
    }

    return out;
  }

  function reset() {
    pendingBlasts.length = 0;
    simClock = 0.0;
    globalSparkCooldown = 0.0;
    globalDustCooldown = 0.0;
    bollardAudioCooldown = 0.0;
    obbsDirty = false;
    landFireSystem.clear();
    seaFireSystem.clear();

    // 1) Restore Blast Baffle Wall
    baffleState.breached = false;
    baffleState.damage = 0.0;
    baffleState.scorch = 0.0;
    baffle.group.visible = true;
    baffleBreachedGroup.visible = false;
    applyScorchToMaterial(baffleScorchMat, baffleBaseColor, 0.88, 0.0, 0.0);

    for (let i = 0; i < concreteChunks.length; i++) {
      const ch = concreteChunks[i];
      ch.active = false;
      ch.sleeping = true;
      ch.vel.set(0, 0, 0);
      ch.angVel.set(0, 0, 0);
      if (ch.mesh) ch.mesh.visible = false;
    }

    // 2) Restore ISO Shipping Containers & hide shatter panels
    for (let i = 0; i < containerRecords.length; i++) {
      const rec = containerRecords[i];
      rec.state = 'intact';
      rec.damage = 0.0;
      rec.scorch = 0.0;
      rec.thermalGlow = 0.0;
      rec.rockAngle = 0.0;
      rec.rockVel = 0.0;
      applyScorchToMaterial(rec.mat, rec.baseColor, rec.baseRoughness, 0.0, 0.0);
      rec.body.active = false;
      rec.body.sleeping = true;
      rec.body.pos.copy(rec.restPos);
      rec.body.quat.copy(rec.restQuat);
      rec.body.vel.set(0, 0, 0);
      rec.body.angVel.set(0, 0, 0);
      rec.mesh.position.copy(rec.restPos);
      rec.mesh.quaternion.copy(rec.restQuat);
      rec.mesh.visible = true;
      rec.fireSlot = undefined;
      updateContainerObb(rec);

      for (let j = 0; j < rec.pieces.length; j++) {
        const pb = rec.pieces[j].body;
        pb.active = false;
        pb.sleeping = true;
        pb.vel.set(0, 0, 0);
        pb.angVel.set(0, 0, 0);
        pb.mesh.visible = false;
      }
    }

    // 3) Restore Bunker Blast Door, Scorch & Roof Mast
    bunkerState.doorBlown = false;
    bunkerState.damage = 0.0;
    bunkerState.scorch = 0.0;
    bunkerState.thermalGlow = 0.0;
    applyScorchToMaterial(bunkerScorchMat, bunkerBaseColor, 0.88, 0.0, 0.0);
    bunkerState.doorBody.active = false;
    bunkerState.doorBody.sleeping = true;
    bunkerState.doorBody.pos.copy(bunkerState.doorRestPos);
    bunkerState.doorBody.quat.copy(bunkerState.doorRestQuat);
    bunkerState.doorBody.vel.set(0, 0, 0);
    bunkerState.doorBody.angVel.set(0, 0, 0);
    bunkerDoorGroup.position.copy(bunkerState.doorRestPos);
    bunkerDoorGroup.quaternion.copy(bunkerState.doorRestQuat);
    if (bunker.mast) bunker.mast.rotation.set(0, 0, 0);
    if (bunker.beacon) {
      bunker.beacon.position.set(-5.2, 9.2, -2.5);
      if (bunker.beacon.material) bunker.beacon.material.emissiveIntensity = 3.4;
    }

    // 4) Restore Radar Lattice Mast
    radarState.state = 'intact';
    radarState.damage = 0.0;
    radarState.whipAmp = 0.0;
    radarState.whipPhase = 0.0;
    radarState.tiltRad = 0.0;
    radarState.tiltVel = 0.0;
    radarState.groundSlammed = false;
    radarState.obbCleared = false;
    radar.upperGroup.quaternion.identity();
    radar.upperGroup.rotation.set(0, 0, 0);
    if (radar.dishLight && radar.dishLight.material) {
      radar.dishLight.material.emissiveIntensity = radarState.baseBeaconIntensity;
    }

    // 5) Restore Range Bollards
    for (let i = 0; i < bollardRecords.length; i++) {
      const rec = bollardRecords[i];
      rec.snapped = false;
      rec.body.active = false;
      rec.body.sleeping = true;
      rec.body.pos.copy(rec.restPos);
      rec.body.quat.copy(rec.restQuat);
      rec.body.vel.set(0, 0, 0);
      rec.body.angVel.set(0, 0, 0);
      rec.mesh.position.copy(rec.restPos);
      rec.mesh.quaternion.copy(rec.restQuat);
    }

    // 6) Restore Instanced Basalt Boulders
    if (boulderInstMesh) {
      for (let i = 0; i < boulderRecords.length; i++) {
        const rec = boulderRecords[i];
        rec.dislodged = false;
        rec.body.active = false;
        rec.body.sleeping = true;
        rec.body.pos.copy(rec.restPos);
        rec.body.quat.copy(rec.restQuat);
        rec.body.vel.set(0, 0, 0);
        rec.body.angVel.set(0, 0, 0);
        _m1.compose(rec.restPos, rec.restQuat, rec.scale);
        boulderInstMesh.setMatrixAt(rec.index, _m1);
      }
      boulderInstMesh.instanceMatrix.needsUpdate = true;
      boulderMatrixDirty = false;
    }

    // 7) Restore Sea DDG-51 Deck Scorch Overlays, Battle Damage List/Fire & Sheared Debris
    shipState.hits = 0;
    shipState.nextSlot = 0;
    for (let i = 0; i < shipScorchSlots.length; i++) {
      const slot = shipScorchSlots[i];
      slot.active = false;
      slot.scorch = 0.0;
      slot.flash = 0.0;
      slot.mat.uniforms.uScorch.value = 0.0;
      slot.mat.uniforms.uFlash.value = 0.0;
      slot.mesh.visible = false;
    }
    shipDamage.damaged = false;
    shipDamage.hitCount = 0;
    shipDamage.listRollRad = 0.0;
    shipDamage.targetListRollRad = 0.0;
    shipDamage.trimPitchRad = 0.0;
    shipDamage.targetTrimPitchRad = 0.0;
    shipDamage.sinkOffsetM = 0.0;
    shipDamage.targetSinkOffsetM = 0.0;
    shipDamage.fireIntensity = 0.0;
    shipDamage.targetFireIntensity = 0.0;
    shipDamage.listSign = 1.0;
    shipDamage.cookoffTimer = 1.8;
    shipDamage.fireZones.length = 0;
    for (let i = 0; i < shipDebrisBodies.length; i++) {
      const d = shipDebrisBodies[i];
      d.active = false;
      d.splashed = false;
      d.mesh.visible = false;
    }

    // 8) Restore Twin Horizontal Industrial Fuel Tank Depot (FUEL-01)
    fuelState.state = 'intact';
    fuelState.bleveTimer = 0.0;
    fuelState.bleveTriggerTime = 0.0;
    fuelState.ruptureTime = 0.0;
    fuelState.scorch = 0.0;
    fuelState.damage = 0.0;
    fuelState.bleveFired = false;
    fuelIntactGroup.visible = true;
    fuelRuinedGroup.visible = false;
    applyScorchToMaterial(fuelTankMat, fuelTankBaseColor, 0.46, 0.0, 0.0);
    applyScorchToMaterial(fuelBundMat, fuelBundBaseColor, 0.88, 0.0, 0.0);
    for (let i = 0; i < fuelTankHalves.length; i++) {
      const b = fuelTankHalves[i];
      b.active = false;
      b.sleeping = true;
      b.vel.set(0, 0, 0);
      b.angVel.set(0, 0, 0);
      b.mesh.visible = false;
    }
    for (let i = 0; i < fuelCapFragments.length; i++) {
      const c = fuelCapFragments[i];
      c.active = false;
      c.sleeping = true;
      c.vel.set(0, 0, 0);
      c.angVel.set(0, 0, 0);
      c.mesh.visible = false;
    }

    // 9) Restore 2 Articulated Armored Target Vehicles & Re-Seat Turrets
    for (let i = 0; i < armorRecords.length; i++) {
      const rec = armorRecords[i];
      rec.state = 'intact';
      rec.damage = 0.0;
      rec.scorch = 0.0;
      rec.cookoffIntensity = 0.0;
      rec.rockAngle = 0.0;
      rec.rockVel = 0.0;
      rec.hullPos.copy(rec.restPos);
      rec.hullTargetPos.copy(rec.restPos);
      rec.hullRoll = 0.0;
      rec.hullTargetRoll = 0.0;
      rec.hullPitch = 0.0;
      rec.hullTargetPitch = 0.0;
      applyScorchToMaterial(rec.mat, rec.baseColor, 0.76, 0.0, 0.0);
      rec.hullGroup.position.copy(rec.restPos);
      rec.hullGroup.quaternion.copy(rec.restQuat);
      rec.turretBody.active = false;
      rec.turretBody.sleeping = true;
      rec.turretBody.pos.copy(rec.turretRestPos);
      rec.turretBody.quat.copy(rec.turretRestQuat);
      rec.turretBody.vel.set(0, 0, 0);
      rec.turretBody.angVel.set(0, 0, 0);
      rec.turretGroup.position.copy(rec.turretRestPos);
      rec.turretGroup.quaternion.copy(rec.turretRestQuat);
    }

    // 10) Restore 4 Live Tactical Blast Pressure Sensor Posts to Idle Cyan
    for (let i = 0; i < sensorRecords.length; i++) {
      const rec = sensorRecords[i];
      rec.peakKpa = 0.0;
      rec.triggered = false;
      rec.sheltered = rec.isBaffleSheltered;
      rec.pulsePhase = 0.0;
      rec.ledColor.copy(sensorIdleColor);
      rec.targetColor.copy(sensorIdleColor);
      rec.ledMat.emissive.copy(sensorIdleColor);
      rec.ledMat.emissiveIntensity = 2.2 * (1.0 + nightFactor * 0.72 + duskFactor * 0.30);
    }

    applyFloodlightVisuals();
    if (onObstaclesDirty) onObstaclesDirty();
  }

  /**
   * Temporarily reveals all pre-allocated fracture assemblies, panels, chunks, rebar, tank halves,
   * fire/smoke shaders, floodlights, and ship scorch shaders so boot `renderer.compile()` compiles ONCE!
   */
  function setWarmUpVisible(enabled) {
    const show = Boolean(enabled);
    baffleBreachedGroup.visible = show ? true : baffleState.breached;
    fuelRuinedGroup.visible = show ? true : fuelState.state === 'detonated';
    for (let i = 0; i < concreteChunks.length; i++) {
      if (concreteChunks[i].mesh) concreteChunks[i].mesh.visible = show ? true : concreteChunks[i].active;
    }
    for (let i = 0; i < containerRecords.length; i++) {
      const rec = containerRecords[i];
      for (let j = 0; j < rec.pieces.length; j++) {
        rec.pieces[j].body.mesh.visible = show ? true : rec.state === 'shattered';
      }
    }
    for (let i = 0; i < fuelTankHalves.length; i++) {
      fuelTankHalves[i].mesh.visible = show ? true : fuelTankHalves[i].active;
    }
    for (let i = 0; i < fuelCapFragments.length; i++) {
      fuelCapFragments[i].mesh.visible = show ? true : fuelCapFragments[i].active;
    }
    for (let i = 0; i < shipScorchSlots.length; i++) {
      shipScorchSlots[i].mesh.visible = show ? true : shipScorchSlots[i].active;
    }
    for (let i = 0; i < shipDebrisBodies.length; i++) {
      shipDebrisBodies[i].mesh.visible = show ? true : shipDebrisBodies[i].active;
    }
    landFireSystem.setWarmUpVisible(show);
    seaFireSystem.setWarmUpVisible(show);
    const warmMoodActive = (nightFactor + duskFactor * 0.45) > 0.02;
    const warmRadarLit = radarState.state !== 'toppled' && radarState.state !== 'toppling';
    for (let i = 0; i < bunkerFloodFixtures.length; i++) {
      bunkerFloodFixtures[i].cone.visible = show ? true : warmMoodActive;
    }
    for (let i = 0; i < radarFloodFixtures.length; i++) {
      radarFloodFixtures[i].cone.visible = show ? true : (warmMoodActive && warmRadarLit);
    }
    shipNightGroup.visible = show ? true : warmMoodActive;
  }

  function getState() {
    let activeBodies = 0;
    let snappedBollards = 0;
    let dislodgedBoulders = 0;
    for (let i = 0; i < concreteChunks.length; i++) {
      if (concreteChunks[i].active && !concreteChunks[i].sleeping) activeBodies++;
    }
    for (let i = 0; i < bollardRecords.length; i++) {
      if (bollardRecords[i].snapped) snappedBollards++;
      if (bollardRecords[i].body.active && !bollardRecords[i].body.sleeping) activeBodies++;
    }
    for (let i = 0; i < boulderRecords.length; i++) {
      if (boulderRecords[i].dislodged) dislodgedBoulders++;
      if (boulderRecords[i].body.active && !boulderRecords[i].body.sleeping) activeBodies++;
    }
    if (bunkerState.doorBlown && !bunkerState.doorBody.sleeping) activeBodies++;
    for (let i = 0; i < fuelTankHalves.length; i++) {
      if (fuelTankHalves[i].active && !fuelTankHalves[i].sleeping) activeBodies++;
    }
    for (let i = 0; i < fuelCapFragments.length; i++) {
      if (fuelCapFragments[i].active && !fuelCapFragments[i].sleeping) activeBodies++;
    }
    for (let i = 0; i < armorRecords.length; i++) {
      if (armorRecords[i].state === 'popped' && !armorRecords[i].turretBody.sleeping) activeBodies++;
    }
    const containerStates = containerRecords.map((rec) => {
      if (rec.state === 'launched' && !rec.body.sleeping) activeBodies++;
      if (rec.state === 'shattered') {
        for (let j = 0; j < rec.pieces.length; j++) {
          if (!rec.pieces[j].body.sleeping) activeBodies++;
        }
      }
      return {
        code: rec.code,
        state: rec.state,
        pos: [
          Number(rec.body.pos.x.toFixed(2)),
          Number(rec.body.pos.y.toFixed(2)),
          Number(rec.body.pos.z.toFixed(2)),
        ],
        displacementM: Number(rec.body.pos.distanceTo(rec.restPos).toFixed(2)),
        scorch: Number(rec.scorch.toFixed(2)),
        damage: Number(rec.damage.toFixed(2)),
      };
    });

    let maxShipScorch = 0.0;
    let activeShipFlash = 0.0;
    for (let i = 0; i < shipScorchSlots.length; i++) {
      if (shipScorchSlots[i].scorch > maxShipScorch) maxShipScorch = shipScorchSlots[i].scorch;
      if (shipScorchSlots[i].flash > activeShipFlash) activeShipFlash = shipScorchSlots[i].flash;
    }

    return {
      baffle: {
        breached: baffleState.breached,
        damage: Number(baffleState.damage.toFixed(2)),
        scorch: Number(baffleState.scorch.toFixed(2)),
        intactVisible: baffle.group.visible,
        breachedVisible: baffleBreachedGroup.visible,
        obbCount: baffleState.breached ? 2 : 1,
      },
      containers: containerStates,
      radar: {
        state: radarState.state,
        tiltRad: Number(radarState.tiltRad.toFixed(3)),
        whipAmp: Number(radarState.whipAmp.toFixed(3)),
        dishLit: radar.dishLight ? radar.dishLight.material.emissiveIntensity > 0.1 : false,
      },
      bunker: {
        doorBlown: bunkerState.doorBlown,
        doorPos: [
          Number(bunkerState.doorBody.pos.x.toFixed(2)),
          Number(bunkerState.doorBody.pos.y.toFixed(2)),
          Number(bunkerState.doorBody.pos.z.toFixed(2)),
        ],
        doorDispM: Number(bunkerState.doorBody.pos.distanceTo(bunkerState.doorRestPos).toFixed(2)),
        scorch: Number(bunkerState.scorch.toFixed(2)),
        damage: Number(bunkerState.damage.toFixed(2)),
      },
      bollards: {
        total: bollardRecords.length,
        snapped: snappedBollards,
      },
      boulders: {
        total: boulderRecords.length,
        dislodged: dislodgedBoulders,
      },
      shipDeck: {
        hits: shipState.hits,
        maxScorch: Number(maxShipScorch.toFixed(2)),
        activeFlash: Number(activeShipFlash.toFixed(2)),
      },
      shipDamage: getShipDamageState(),
      fuelDepot: {
        code: fuelState.code,
        state: fuelState.state,
        bleveFired: fuelState.bleveFired,
        bleveTimer: Number(Math.max(0.0, fuelState.bleveTimer).toFixed(3)),
        scorch: Number(fuelState.scorch.toFixed(2)),
        pos: [fuelState.pos.x, Number(fuelState.pos.y.toFixed(2)), fuelState.pos.z],
      },
      armoredVehicles: armorRecords.map((rec) => ({
        code: rec.def.code,
        kind: rec.def.kind,
        state: rec.state,
        turretDispM: Number(rec.turretBody.pos.distanceTo(rec.turretRestPos).toFixed(2)),
        scorch: Number(rec.scorch.toFixed(2)),
      })),
      sensors: getSensorReadings(),
      activeLandFires: landFireSystem.getActiveCount(),
      activeSeaFires: seaFireSystem.getActiveCount(),
      lightingMood,
      floodExtinguished: getFloodlightState(),
      pendingShockEvents: pendingBlasts.length,
      activeDynamicBodies: activeBodies,
      landObstacleCount: getLandObstacles(8).length,
    };
  }

  return {
    onDetonation,
    update,
    getLandObstacles,
    reset,
    setWarmUpVisible,
    setLightingMood,
    getShipDamageState,
    getSensorReadings,
    getFloodlightState,
    setSceneDepthTexture,
    getState,
    wreckageGroup,
    baffleBreachedGroup,
    bunkerDoorGroup,
    fuelDepotRoot,
  };
}

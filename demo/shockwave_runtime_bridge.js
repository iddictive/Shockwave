// Shockwave Cross-Repo Live Runtime Bridge (Pure Leaf Module — ZERO circular imports!)
// Exports Shockwave's real 3D volumetric plume shaders (NUCLEAR_VOLUME_PRO_FS, IMPACT_VOLUME_PRO_FS),
// dead-straight coaxial Mach-diamond plasma lance (focused_lance.js), 36 weeping WP streamers
// (incendiary_streamers.js), Cauchy B>G>R (+/-7.2%) 3D OBB refractive shockwave optics
// (shockwave_optics_shader.js), 3D OBB ricochet sparks (sparks_system.js), and blast/diffraction
// physics (explosion_math.js) for live consumption by sibling demos (e.g. iddictive/Apogee).
//
// Cycle prevention invariant: imports ONLY 'three' and Shockwave's own leaf modules.
// NEVER imports app.js or Apogee. Single THREE instance resolved via host importmap.

import * as THREE from 'three';
import {
  EXPLOSION_SPECS,
  IMPACT_WAVE_CONSTANTS,
  LAND_CRATER_CAPACITY,
  LandCraterField,
  NUCLEAR_CROWN_SPEC,
  NUCLEAR_WAVE_CONSTANTS,
  SeaImpactWaves,
  SeaNuclearWave,
  SplashCrownSystem,
  SurfaceKind,
  TANDEM_DELAY,
  TANDEM_PRECURSOR_LIFE,
  WarheadWire,
  accumulateAndClampNuclearWaves,
  clamp,
  createSeededRng,
  cubeRootBlastRadius,
  evaluateEjectaCurtainState,
  evaluateGroundMachStem,
  evaluateNuclearState,
  evaluateObstacleDiffraction,
  evaluatePressureWaterResponse,
  evaluateSeaNuclearWave,
  evaluateSeaSurfaceAt,
  evaluateSeaWaveDiffraction,
  explosionLifetimeSeconds,
  impactNeedsPressureSnapshot,
  smoothstep,
  surfacePlumePalette,
  tandemMain,
  tandemPrecursor,
} from './explosion_math.js?v=23';
import {
  IMPACT_VOLUME_PRO_FS,
  NUCLEAR_VOLUME_PRO_FS,
} from './plume_physics_shaders.js?v=23';
import {
  SHOCKWAVE_OPTICS_PRO_FS,
  computeShockwaveScissorRect,
  createShockwaveOpticsUniforms,
} from './shockwave_optics_shader.js?v=23';
import {
  computeFocusedStandoffMeters,
  createFocusedLancePool,
} from './focused_lance.js?v=23';
import {
  createIncendiarySystem,
} from './incendiary_streamers.js?v=23';
import {
  SparkSystem,
  normalizeObstacles,
} from './sparks_system.js?v=23';
import {
  createSeaSplashSystem,
} from './sea_splash_system.js?v=23';

export const SHOCKWAVE_BRIDGE_VERSION = '23.0';
export const SHOCKWAVE_BRIDGE_REPO = 'iddictive/Shockwave';

export const WarheadType = Object.freeze({
  HighExplosive: 'he',
  Cluster: 'cluster',
  Incendiary: 'incendiary',
  Thermobaric: 'thermobaric',
  FocusedJet: 'focused',
  Nuclear: 'nuclear',
});

export { SurfaceKind, WarheadWire };
export const WARHEAD_PARAMS = EXPLOSION_SPECS;

const MAX_ACTIVE_BLASTS = 8;
const MAX_OBBS = 8;
const MAX_OCEAN_WAVES = 6;
const MAX_FLASH_LIGHTS = 6;
const MAX_SHIMMER_PROXIES = 4;

const VOLUME_PROXY_VS = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Lightweight reentry wake heat-shimmer pass (used ONLY when caller supplies active
// hypersonic wake shimmer proxies in Pass 4 without an active blast shockwave).
const WAKE_SHIMMER_FS = /* glsl */ `
precision highp float;

out vec4 fragColor;

uniform sampler2D uSceneTex;
uniform sampler2D uSceneDepthTex;
uniform vec2 uViewport;
uniform mat4 uInvVP;
uniform vec3 uEye;
uniform float uCamNear;
uniform float uCamFar;
uniform float uTime;
uniform vec4 uShimmerPosR[4];
uniform vec4 uShimmerDirS[4];
uniform float uShimmerLen[4];
uniform int uShimmerCount;

float wHash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float wNoise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = wHash31(i);
  float n100 = wHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = wHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = wHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = wHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = wHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = wHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = wHash31(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  );
}

float linearizeWakeZ(float rawDepth, float nearP, float farP) {
  if (rawDepth >= 0.99999) return 1.0e7;
  float zNdc = rawDepth * 2.0 - 1.0;
  return (2.0 * nearP * farP) / max(farP + nearP - zNdc * (farP - nearP), 1e-4);
}

void main() {
  if (uShimmerCount <= 0) discard;
  vec2 safeVP = max(uViewport, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / safeVP;
  vec4 ndcFar = vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec4 wpFar = uInvVP * ndcFar;
  float sw = wpFar.w >= 0.0 ? 1.0 : -1.0;
  vec3 farPt = wpFar.xyz / (max(abs(wpFar.w), 1e-6) * sw);
  vec3 ray = normalize(farPt - uEye);

  float rawD = texture(uSceneDepthTex, uv).r;
  float sceneZ = linearizeWakeZ(rawD, uCamNear, uCamFar);

  vec2 totalOff = vec2(0.0);
  float maxEnv = 0.0;
  float minWakeZ = 1.0e7;

  for (int i = 0; i < 4; ++i) {
    if (i >= uShimmerCount) break;
    vec3 center = uShimmerPosR[i].xyz;
    float rad = max(uShimmerPosR[i].w, 1.0);
    vec3 axis = uShimmerDirS[i].xyz;
    float aLen = length(axis);
    axis = aLen > 1e-5 ? (axis / aLen) : vec3(0.0, 1.0, 0.0);
    float str = clamp(uShimmerDirS[i].w, 0.0, 1.0);
    float halfL = max(uShimmerLen[i] * 0.5, rad * 1.5);
    if (str <= 0.0005) continue;

    vec3 oc = uEye - center;
    float tHit = max(0.0, -dot(oc, ray));
    vec3 pNear = uEye + ray * tHit;
    vec3 rel = pNear - center;
    float axial = dot(rel, axis);
    float radial = length(rel - axis * axial);
    float axialEnv = 1.0 - smoothstep(halfL * 0.55, halfL * 1.15, abs(axial));
    float radEnv = exp(-(radial * radial) / max(rad * rad * 1.4, 1.0));
    float env = axialEnv * radEnv * str;
    if (env <= 0.0005) continue;

    float depthGuard = smoothstep(-1.5, 2.5, sceneZ - tHit);
    env *= depthGuard;
    if (env <= 0.0005) continue;

    vec3 nc = (rel / max(rad, 2.0)) * 1.8 - axis * (uTime * 7.5);
    float nx = wNoise3(nc) - 0.5;
    float ny = wNoise3(nc + vec3(19.1, 7.3, 31.7)) - 0.5;
    totalOff += vec2(nx, ny) * (0.0072 * env);
    maxEnv = max(maxEnv, env);
    minWakeZ = min(minWakeZ, tHit);
  }

  if (maxEnv <= 0.0005) discard;

  float lenOff = length(totalOff);
  if (lenOff > 0.0065) totalOff *= 0.0065 / lenOff;

  float disp = 0.048;
  vec2 uvB = clamp(uv + totalOff * (1.0 + disp), vec2(0.001), vec2(0.999));
  vec2 uvG = clamp(uv + totalOff, vec2(0.001), vec2(0.999));
  vec2 uvR = clamp(uv + totalOff * (1.0 - disp), vec2(0.001), vec2(0.999));

  float zG = linearizeWakeZ(texture(uSceneDepthTex, uvG).r, uCamNear, uCamFar);
  float zB = linearizeWakeZ(texture(uSceneDepthTex, uvB).r, uCamNear, uCamFar);
  float zR = linearizeWakeZ(texture(uSceneDepthTex, uvR).r, uCamNear, uCamFar);
  float visG = smoothstep(-0.8, 1.4, zG - minWakeZ);
  float visB = smoothstep(-0.8, 1.4, zB - minWakeZ);
  float visR = smoothstep(-0.8, 1.4, zR - minWakeZ);

  vec2 safeG = mix(uv, uvG, visG);
  vec2 safeB = mix(safeG, uvB, visB);
  vec2 safeR = mix(safeG, uvR, visR);

  vec3 baseBg = texture(uSceneTex, uv).rgb;
  vec3 shimmered = vec3(
    texture(uSceneTex, safeR).r,
    texture(uSceneTex, safeG).g,
    texture(uSceneTex, safeB).b
  );
  fragColor = vec4(mix(baseBg, shimmered, clamp(maxEnv * visG, 0.0, 1.0)), 1.0);
}
`;

// ============================================================================
// Warhead Mapping & Explosion Lifetime Helpers
// ============================================================================

/**
 * Maps an Apogee WarheadKind enum integer (or string alias) into Shockwave's WarheadType.
 * - Conventional (1) -> WarheadType.HighExplosive ('he')
 * - Nuclear (2)      -> WarheadType.Nuclear ('nuclear')
 * - Cluster (4)      -> WarheadType.Cluster ('cluster')
 * - Thermobaric (6)  -> WarheadType.Thermobaric ('thermobaric')
 * - Focused (7)      -> WarheadType.FocusedJet ('focused')
 * - Kinetic (8)      -> WarheadType.HighExplosive ('he', H2K / airburst tuning)
 */
export function apogeeWarheadToShockwave(apogeeWarheadKind) {
  if (typeof apogeeWarheadKind === 'string') {
    const s = apogeeWarheadKind.trim().toLowerCase();
    if (s.includes('nuc')) return WarheadType.Nuclear;
    if (s.includes('therm')) return WarheadType.Thermobaric;
    if (s.includes('focus') || s.includes('tandem') || s.includes('jet')) return WarheadType.FocusedJet;
    if (s.includes('clust')) return WarheadType.Cluster;
    if (s.includes('inc') || s.includes('wp') || s.includes('phosph')) return WarheadType.Incendiary;
    if (s.includes('kin') || s.includes('h2k') || s.includes('airburst') || s.includes('intercept')) {
      return WarheadType.HighExplosive;
    }
    return WarheadType.HighExplosive;
  }
  const n = Number(apogeeWarheadKind);
  if (n === 2 || n === WarheadWire.Nuclear) return WarheadType.Nuclear;
  if (n === 4) return WarheadType.Cluster;
  if (n === 6) return WarheadType.Thermobaric;
  if (n === 7) return WarheadType.FocusedJet;
  if (n === 8 || n === 1) return WarheadType.HighExplosive;
  return WarheadType.HighExplosive;
}

function resolveShockwaveTypeFromInput(rawKind, rawWarhead) {
  const input = rawKind !== undefined ? rawKind : rawWarhead;
  let isH2K = false;
  if (typeof input === 'string') {
    const s = input.trim().toLowerCase();
    if (s.includes('h2k') || s.includes('airburst') || s.includes('kin') || s.includes('intercept')) {
      isH2K = true;
      return { typeId: WarheadType.HighExplosive, isH2K };
    }
    return { typeId: apogeeWarheadToShockwave(s), isH2K: false };
  }
  const n = Number(input);
  if (n === 8 || n === 0) {
    return { typeId: WarheadType.HighExplosive, isH2K: true };
  }
  return { typeId: apogeeWarheadToShockwave(n), isH2K: false };
}

function typeIdToWireId(typeId) {
  const spec = EXPLOSION_SPECS[typeId];
  return spec ? spec.wireId : WarheadWire.HE;
}

export function detonationLifetime(warheadOrWireId) {
  if (typeof warheadOrWireId === 'number') {
    return explosionLifetimeSeconds(warheadOrWireId);
  }
  const typeId = apogeeWarheadToShockwave(warheadOrWireId);
  return explosionLifetimeSeconds(typeIdToWireId(typeId));
}

export const explosionMath = Object.freeze({
  SurfaceKind,
  WarheadType,
  WarheadWire,
  EXPLOSION_SPECS,
  WARHEAD_PARAMS,
  NUCLEAR_CROWN_SPEC,
  NUCLEAR_WAVE_CONSTANTS,
  IMPACT_WAVE_CONSTANTS,
  LAND_CRATER_CAPACITY,
  TANDEM_DELAY,
  TANDEM_PRECURSOR_LIFE,
  detonationLifetime,
  explosionLifetimeSeconds,
  tandemPrecursor,
  tandemMain,
  impactNeedsPressureSnapshot,
  cubeRootBlastRadius,
  evaluateNuclearState,
  evaluateObstacleDiffraction,
  evaluateSeaWaveDiffraction,
  evaluateSeaNuclearWave,
  accumulateAndClampNuclearWaves,
  evaluateSeaSurfaceAt,
  evaluatePressureWaterResponse,
  evaluateEjectaCurtainState,
  evaluateGroundMachStem,
  surfacePlumePalette,
  computeFocusedStandoffMeters,
  normalizeObstacles,
  createSeededRng,
  clamp,
  smoothstep,
  SeaNuclearWave,
  SeaImpactWaves,
  SplashCrownSystem,
  LandCraterField,
});

// ============================================================================
// Deterministic Fallbacks & Helpers (ZERO Math.random())
// ============================================================================
function hashU32(x) {
  let h = (x >>> 0) || 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function readVec3(v, fx = 0, fy = 0, fz = 0) {
  if (!v) return { x: fx, y: fy, z: fz };
  if (Array.isArray(v)) {
    return {
      x: Number.isFinite(v[0]) ? v[0] : fx,
      y: Number.isFinite(v[1]) ? v[1] : fy,
      z: Number.isFinite(v[2]) ? v[2] : fz,
    };
  }
  return {
    x: Number.isFinite(v.x) ? v.x : fx,
    y: Number.isFinite(v.y) ? v.y : fy,
    z: Number.isFinite(v.z) ? v.z : fz,
  };
}

function sampleWindXZ(windInput, alt = 60.0) {
  if (typeof windInput === 'function') {
    const w = windInput(alt);
    if (Array.isArray(w)) return [Number.isFinite(w[0]) ? w[0] : 0, Number.isFinite(w[1]) ? w[1] : 0];
    if (w) return [Number.isFinite(w.x) ? w.x : 0, Number.isFinite(w.z) ? w.z : (Number.isFinite(w.y) ? w.y : 0)];
  } else if (Array.isArray(windInput)) {
    return [Number.isFinite(windInput[0]) ? windInput[0] : 0, Number.isFinite(windInput[1]) ? windInput[1] : 0];
  } else if (windInput && typeof windInput === 'object') {
    return [
      Number.isFinite(windInput.x) ? windInput.x : 0,
      Number.isFinite(windInput.z) ? windInput.z : (Number.isFinite(windInput.y) ? windInput.y : 0),
    ];
  }
  return [4.5, 2.6];
}

function createFallbackNoise3D(size = 32) {
  const data = new Uint8Array(size * size * size * 4);
  const rng = createSeededRng(0x517cc1b7);
  const gridN = 6;
  const pts = [];
  for (let i = 0; i < gridN * gridN * gridN; i++) {
    pts.push([rng(), rng(), rng()]);
  }
  const wrapCell = (c) => ((c % gridN) + gridN) % gridN;
  const cellPt = (cx, cy, cz) => pts[(wrapCell(cz) * gridN + wrapCell(cy)) * gridN + wrapCell(cx)];

  let ptr = 0;
  for (let z = 0; z < size; z++) {
    const fz = (z / size) * gridN;
    const iz = Math.floor(fz);
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * gridN;
      const iy = Math.floor(fy);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * gridN;
        const ix = Math.floor(fx);
        let d1 = 1e9;
        let d2 = 1e9;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const p = cellPt(ix + dx, iy + dy, iz + dz);
              const px = ix + dx + p[0] - fx;
              const py = iy + dy + p[1] - fy;
              const pz = iz + dz + p[2] - fz;
              const d = Math.hypot(px, py, pz);
              if (d < d1) {
                d2 = d1;
                d1 = d;
              } else if (d < d2) {
                d2 = d;
              }
            }
          }
        }
        const worleyInv = clamp(1.0 - d1 * 1.12, 0, 1);
        const ridge = clamp((d2 - d1) * 1.65, 0, 1);
        const val = clamp(0.5 + 0.5 * Math.sin(fx * 1.047 + fy * 0.785) * Math.cos(fz * 1.047 - fx * 0.523), 0, 1);
        const detail = clamp(0.5 + 0.5 * Math.sin(fx * 3.14159 + fz * 2.094) * Math.cos(fy * 3.14159), 0, 1);
        data[ptr++] = Math.round(val * 255);
        data[ptr++] = Math.round(worleyInv * 255);
        data[ptr++] = Math.round(detail * 255);
        data[ptr++] = Math.round(ridge * 255);
      }
    }
  }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createFallbackBlueNoise64() {
  const size = 64;
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = (x * 0.7548776662466927 + y * 0.5698402909980532 + ((x ^ y) * 0.03125)) % 1.0;
      data[y * size + x] = Math.floor(clamp(v < 0 ? v + 1 : v, 0, 0.9999) * 256);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createFallbackDepthTex() {
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function createFallbackSceneTex() {
  const data = new Uint8Array([8, 12, 20, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// ============================================================================
// OBB Packing (Unified across Apogee & Shockwave OBB schemas — zero alloc!)
// ============================================================================
function packObbUniformsAndList(obsData, dstCenterYaw, dstHalfExt, dstRecords) {
  dstRecords.length = 0;
  if (!obsData) return 0;

  let count = 0;
  // Format A: pre-packed { centerYaw: Vector4[], halfExt: Vector4[], count }
  if (Array.isArray(obsData.centerYaw) && Array.isArray(obsData.halfExt)) {
    const n = Math.min(
      MAX_OBBS,
      Number.isFinite(obsData.count)
        ? obsData.count
        : (Number.isFinite(obsData.obsCount) ? obsData.obsCount : obsData.centerYaw.length)
    );
    for (let i = 0; i < n; i++) {
      const c = obsData.centerYaw[i];
      const h = obsData.halfExt[i];
      if (!c || !h) continue;
      const hx = Math.abs(h.x || 0);
      const hy = Math.abs(h.y || 0);
      const hz = Math.abs(h.z || 0);
      if (hx < 0.05 || hy < 0.05 || hz < 0.05) continue;
      const cx = c.x || 0;
      const cy = c.y || 0;
      const cz = c.z || 0;
      const yaw = c.w || 0;
      const kind = h.w || 0;
      dstCenterYaw[count].set(cx, cy, cz, yaw);
      dstHalfExt[count].set(hx, hy, hz, kind);
      dstRecords.push({
        cx, cy, cz, yaw, hx, hy, hz, kind, restitution: 0.52,
        center: [cx, cy, cz],
        halfExtents: [hx, hy, hz],
      });
      count++;
    }
    return count;
  }

  // Format B: array of OBB structs or { obbs: [...] }
  const list = Array.isArray(obsData) ? obsData : (Array.isArray(obsData.obbs) ? obsData.obbs : null);
  if (!list) return 0;
  for (let i = 0; i < list.length && count < MAX_OBBS; i++) {
    const o = list[i];
    if (!o) continue;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let hx = 0;
    let hy = 0;
    let hz = 0;
    if (o.center && o.halfExtents) {
      const c = readVec3(o.center);
      const h = readVec3(o.halfExtents);
      cx = c.x; cy = c.y; cz = c.z;
      hx = Math.abs(h.x); hy = Math.abs(h.y); hz = Math.abs(h.z);
    } else if (o.min && o.max) {
      const mn = readVec3(o.min);
      const mx = readVec3(o.max);
      cx = 0.5 * (mn.x + mx.x); cy = 0.5 * (mn.y + mx.y); cz = 0.5 * (mn.z + mx.z);
      hx = 0.5 * Math.abs(mx.x - mn.x); hy = 0.5 * Math.abs(mx.y - mn.y); hz = 0.5 * Math.abs(mx.z - mn.z);
    } else if (Number.isFinite(o.cx) && Number.isFinite(o.hx)) {
      cx = o.cx; cy = o.cy || 0; cz = o.cz || 0;
      hx = Math.abs(o.hx); hy = Math.abs(o.hy || 1); hz = Math.abs(o.hz || 1);
    } else {
      continue;
    }
    if (hx < 0.05 || hy < 0.05 || hz < 0.05) continue;
    const yaw = Number.isFinite(o.yaw) ? o.yaw : (Number.isFinite(o.rotationY) ? o.rotationY : 0);
    const kind = Number.isFinite(o.kind) ? o.kind : (Number.isFinite(o.flags) ? o.flags : 0);
    const restitution = Number.isFinite(o.restitution) ? o.restitution : 0.52;
    dstCenterYaw[count].set(cx, cy, cz, yaw);
    dstHalfExt[count].set(hx, hy, hz, kind);
    dstRecords.push({
      cx, cy, cz, yaw, hx, hy, hz, kind, restitution,
      center: [cx, cy, cz],
      halfExtents: [hx, hy, hz],
    });
    count++;
  }
  return count;
}

const _projCorner = new THREE.Vector4();
function projectWorldBoxToScissor(minX, minY, minZ, maxX, maxY, maxZ, vpMat, camPos, targetW, targetH, padPx = 12) {
  if (
    camPos &&
    camPos.x >= minX - 4 && camPos.x <= maxX + 4 &&
    camPos.y >= minY - 4 && camPos.y <= maxY + 4 &&
    camPos.z >= minZ - 4 && camPos.z <= maxZ + 4
  ) {
    return { x: 0, y: 0, w: targetW, h: targetH };
  }
  let ndcMinX = 2;
  let ndcMaxX = -2;
  let ndcMinY = 2;
  let ndcMaxY = -2;
  let anyBehind = false;
  const xs = [minX, maxX];
  const ys = [minY, maxY];
  const zs = [minZ, maxZ];
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        _projCorner.set(xs[ix], ys[iy], zs[iz], 1.0).applyMatrix4(vpMat);
        if (_projCorner.w <= 0.1) {
          anyBehind = true;
          break;
        }
        const nx = _projCorner.x / _projCorner.w;
        const ny = _projCorner.y / _projCorner.w;
        if (nx < ndcMinX) ndcMinX = nx;
        if (nx > ndcMaxX) ndcMaxX = nx;
        if (ny < ndcMinY) ndcMinY = ny;
        if (ny > ndcMaxY) ndcMaxY = ny;
      }
      if (anyBehind) break;
    }
    if (anyBehind) break;
  }
  if (anyBehind) return { x: 0, y: 0, w: targetW, h: targetH };
  if (ndcMaxX < -1 || ndcMinX > 1 || ndcMaxY < -1 || ndcMinY > 1) return null;
  const x0 = Math.max(0, Math.floor((ndcMinX * 0.5 + 0.5) * targetW) - padPx);
  const x1 = Math.min(targetW, Math.ceil((ndcMaxX * 0.5 + 0.5) * targetW) + padPx);
  const y0 = Math.max(0, Math.floor((ndcMinY * 0.5 + 0.5) * targetH) - padPx);
  const y1 = Math.min(targetH, Math.ceil((ndcMaxY * 0.5 + 0.5) * targetH) + padPx);
  const w = Math.max(0, x1 - x0);
  const h = Math.max(0, y1 - y0);
  return w > 0 && h > 0 ? { x: x0, y: y0, w, h } : null;
}

// ============================================================================
// Main Factory Export: createShockwaveImpactEngine(renderer, noise3D, opts)
// ============================================================================
export function createShockwaveImpactEngine(renderer, noise3D, opts = {}) {
  const hostRenderer = renderer || null;
  const enableSparks = opts.enableSparks !== false;
  const enableStreamers = opts.enableStreamers !== false;
  const enableFocusedLance = opts.enableFocusedLance !== false;
  const enableSeaSplash = opts.enableSeaSplash !== false;

  let ownedNoise = null;
  let ownedBlueNoise = null;
  const resolvedNoise3D = noise3D || (ownedNoise = createFallbackNoise3D(32));
  const resolvedBlueNoise = opts.blueNoiseTex || (ownedBlueNoise = createFallbackBlueNoise64());
  const fallbackDepthTex = createFallbackDepthTex();
  const fallbackSceneTex = createFallbackSceneTex();

  const group = new THREE.Group();
  group.name = 'ShockwaveLiveImpactBridgeGroup';

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadScene = new THREE.Scene();

  // Master OBB uniform arrays + dedicated per-draw culled arrays (zero aliasing, zero alloc!)
  const obsCenterYaw = Array.from({ length: MAX_OBBS }, () => new THREE.Vector4(0, 0, 0, 0));
  const obsHalfExt = Array.from({ length: MAX_OBBS }, () => new THREE.Vector4(0, 0, 0, 0));
  const drawObsCenterYaw = Array.from({ length: MAX_OBBS }, () => new THREE.Vector4(0, 0, 0, 0));
  const drawObsHalfExt = Array.from({ length: MAX_OBBS }, () => new THREE.Vector4(0, 0, 0, 0));
  const activeObsRecords = [];
  let activeObsCount = 0;

  const sharedSubBlasts = Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0));
  const shimmerPosR = Array.from({ length: MAX_SHIMMER_PROXIES }, () => new THREE.Vector4(0, 0, 0, 1));
  const shimmerDirS = Array.from({ length: MAX_SHIMMER_PROXIES }, () => new THREE.Vector4(0, 1, 0, 0));
  const shimmerLen = new Float32Array(MAX_SHIMMER_PROXIES);

  const sharedSunDir = new THREE.Vector3(0.68, 0.38, -0.62).normalize();
  const sharedSunColor = new THREE.Vector3(1.05, 0.94, 0.82);
  const sharedAmbientSky = new THREE.Vector3(0.08, 0.11, 0.16);
  const sharedWindXZ = new THREE.Vector2(4.5, 2.6);
  let humidityValue = Number.isFinite(opts.humidity) ? clamp(opts.humidity, 0.1, 1.0) : 0.78;
  let lastWindPair = [4.5, 2.6];

  // 1) Pre-compiled Real Shockwave NUCLEAR_VOLUME_PRO_FS Material
  const nuclearVolMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VOLUME_PROXY_VS,
    fragmentShader: NUCLEAR_VOLUME_PRO_FS,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uInvVP: { value: new THREE.Matrix4() },
      uEye: { value: new THREE.Vector3() },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uDepthTex: { value: fallbackDepthTex },
      uSceneTex: { value: fallbackSceneTex },
      uNoiseTex: { value: resolvedNoise3D },
      uBlueNoiseTex: { value: resolvedBlueNoise },
      uHalfDepthTex: { value: fallbackDepthTex },
      uCenter: { value: new THREE.Vector3() },
      uRadius: { value: 105.0 },
      uAge: { value: 0.0 },
      uSeed: { value: 1.0 },
      uPressureFront: { value: 0.0 },
      uSurface: { value: SurfaceKind.Sea },
      uShowShock: { value: 1.0 },
      uExposure: { value: 1.02 },
      uWindXZ: { value: sharedWindXZ },
      uCraterDepth: { value: 0.0 },
      uSunDir: { value: sharedSunDir },
      uSunColor: { value: sharedSunColor },
      uAmbientSky: { value: sharedAmbientSky },
      uHumidity: { value: humidityValue },
      uObsCenterYaw: { value: drawObsCenterYaw },
      uObsHalfExt: { value: drawObsHalfExt },
      uObsCount: { value: 0 },
    },
  });

  // 2) Pre-compiled Real Shockwave IMPACT_VOLUME_PRO_FS Material
  const impactVolMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VOLUME_PROXY_VS,
    fragmentShader: IMPACT_VOLUME_PRO_FS,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uInvVP: { value: new THREE.Matrix4() },
      uEye: { value: new THREE.Vector3() },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uDepthTex: { value: fallbackDepthTex },
      uNoiseTex: { value: resolvedNoise3D },
      uBlueNoiseTex: { value: resolvedBlueNoise },
      uHalfDepthTex: { value: fallbackDepthTex },
      uCenter: { value: new THREE.Vector3() },
      uRadius: { value: 30.0 },
      uAge: { value: 0.0 },
      uSeed: { value: 1.0 },
      uLife: { value: 12.0 },
      uWarhead: { value: WarheadWire.HE },
      uSurface: { value: SurfaceKind.Sea },
      uIncoming: { value: new THREE.Vector3(0.45, -0.78, 0.43).normalize() },
      uShowShock: { value: 1.0 },
      uExposure: { value: 1.02 },
      uWindXZ: { value: sharedWindXZ },
      uCraterDepth: { value: 0.0 },
      uSubBlasts: { value: sharedSubBlasts },
      uSubCount: { value: 0 },
      uSunDir: { value: sharedSunDir },
      uSunColor: { value: sharedSunColor },
      uAmbientSky: { value: sharedAmbientSky },
      uHumidity: { value: humidityValue },
      uObsCenterYaw: { value: drawObsCenterYaw },
      uObsHalfExt: { value: drawObsHalfExt },
      uObsCount: { value: 0 },
    },
  });

  // 3) Pre-compiled Real Shockwave SHOCKWAVE_OPTICS_PRO_FS Material (Cauchy B>G>R +/-7.2%, 3D OBB)
  const shockUniforms = createShockwaveOpticsUniforms({
    uSceneTex: fallbackSceneTex,
    uSceneDepthTex: fallbackDepthTex,
    uBlueNoiseTex: resolvedBlueNoise,
  });
  shockUniforms.uObsCenterYaw.value = drawObsCenterYaw;
  shockUniforms.uObsHalfExt.value = drawObsHalfExt;
  shockUniforms.uWindXZ.value = sharedWindXZ;
  shockUniforms.uSunDir.value = sharedSunDir;
  shockUniforms.uSunColor.value = sharedSunColor;
  shockUniforms.uAmbientSky.value = sharedAmbientSky;

  const shockOpticsMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VOLUME_PROXY_VS,
    fragmentShader: SHOCKWAVE_OPTICS_PRO_FS,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    uniforms: shockUniforms,
  });

  // 4) Lightweight Reentry Wake Shimmer Material (Pass 4 helper for hypersonic proxies)
  const wakeShimmerMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VOLUME_PROXY_VS,
    fragmentShader: WAKE_SHIMMER_FS,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uSceneTex: { value: fallbackSceneTex },
      uSceneDepthTex: { value: fallbackDepthTex },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uInvVP: { value: new THREE.Matrix4() },
      uEye: { value: new THREE.Vector3() },
      uCamNear: { value: 1.0 },
      uCamFar: { value: 120000.0 },
      uTime: { value: 0.0 },
      uShimmerPosR: { value: shimmerPosR },
      uShimmerDirS: { value: shimmerDirS },
      uShimmerLen: { value: shimmerLen },
      uShimmerCount: { value: 0 },
    },
  });

  const quadMesh = new THREE.Mesh(quadGeo, impactVolMat);
  quadMesh.frustumCulled = false;
  quadScene.add(quadMesh);

  // 5) Real Shockwave Pass 3c Full-Res Subsystems (dead-straight FocusedJet lance, 36 WP streamers, Sparks, Baker Sea Water Columns)
  const focusedLancePool = enableFocusedLance ? createFocusedLancePool(opts.maxFocusedLances ?? 4) : null;
  const incendiarySystem = enableStreamers ? createIncendiarySystem(opts.maxIncendiaryBursts ?? 4) : null;
  const sparkScene = new THREE.Scene();
  const sparkSystem = enableSparks ? new SparkSystem(sparkScene, null, () => lastWindPair) : null;
  const seaSplashScene = new THREE.Scene();
  const seaSplashSystem = enableSeaSplash ? createSeaSplashSystem(resolvedNoise3D, opts.maxSeaSplashes ?? 6) : null;
  if (seaSplashSystem) {
    seaSplashScene.add(seaSplashSystem.group);
  }
  const _seaSplashBlastLight = {
    pos: new THREE.Vector3(),
    color: new THREE.Color(1.0, 0.48, 0.10),
    intensity: 0.0,
  };

  // ============================================================================
  // Pooled Simulation State (Zero Runtime Heap Churn)
  // ============================================================================
  const blasts = Array.from({ length: MAX_ACTIVE_BLASTS }, () => ({
    active: false,
    typeId: WarheadType.HighExplosive,
    wireId: WarheadWire.HE,
    isH2K: false,
    surface: SurfaceKind.Sea,
    center: new THREE.Vector3(),
    incoming: new THREE.Vector3(0.45, -0.78, 0.43).normalize(),
    radius: 18.0,
    renderRadius: 30.0,
    tier: 1,
    age: 0.0,
    life: 12.0,
    seed: 1.0,
    craterDepth: 0.0,
    subCount: 0,
    subBlasts: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)),
    flashBase: 0.0,
    flashIntensity: 0.0,
    flashDecay: 5.0,
    flashColor: new THREE.Color(0xffb357),
    shockActive: false,
    shockAge: 0.0,
    shockLife: 1.0,
    shockRadiusM: 0.0,
    shockWidthM: 6.0,
    shockStrength: 0.0,
    heatStrength: 0.0,
  }));

  const oceanWaves = Array.from({ length: MAX_OCEAN_WAVES }, () => ({
    active: false,
    x: 0,
    z: 0,
    age: 0,
    life: 6.0,
    amp: 0,
    amplitude: 0,
    radius: 0,
    front: 0,
    sampleWidth: 16.0,
    speed: 24.0,
    isNuclear: false,
    strength: 0,
    nuclearWave: null,
  }));

  const activeFlashPool = Array.from({ length: MAX_FLASH_LIGHTS }, () => ({
    position: new THREE.Vector3(),
    pos: new THREE.Vector3(),
    color: new THREE.Color(),
    col: new THREE.Vector3(),
    intensity: 0,
    radius: 0,
    age: 0,
  }));

  const seaImpactWaves = new SeaImpactWaves();
  const activeOceanWaveOut = [];
  const activeFlashOut = [];

  let simTime = 0.0;
  let blastSeq = 1;
  let waveCursor = 0;
  let pendingRecoil = null;
  let latestBlast = null;
  let warmedUp = false;

  const _vpMat = new THREE.Matrix4();
  const _invVPMat = new THREE.Matrix4();
  const _camFwd = new THREE.Vector3();
  const _prevScissor = new THREE.Vector4();
  const _shockScissorOut = { x: 0, y: 0, width: 0, height: 0, visible: false };
  const _sortBuf = [];
  const _viewportVec = new THREE.Vector2();

  function allocBlastSlot() {
    let oldestIdx = 0;
    let maxFrac = -1;
    for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
      if (!blasts[i].active) return blasts[i];
      const frac = blasts[i].age / Math.max(blasts[i].life, 0.1);
      if (frac > maxFrac) {
        maxFrac = frac;
        oldestIdx = i;
      }
    }
    return blasts[oldestIdx];
  }

  function pushOceanWave(x, z, amplitude, speed, life, isNuclear, lengthScale = 1.0) {
    let slot = null;
    for (let i = 0; i < MAX_OCEAN_WAVES; i++) {
      if (!oceanWaves[i].active) {
        slot = oceanWaves[i];
        break;
      }
    }
    if (!slot) {
      slot = oceanWaves[waveCursor % MAX_OCEAN_WAVES];
      waveCursor = (waveCursor + 1) % MAX_OCEAN_WAVES;
    }
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.age = 0.01;
    slot.life = life;
    slot.amplitude = amplitude;
    slot.amp = amplitude;
    slot.radius = 4.0;
    slot.front = 4.0;
    slot.sampleWidth = isNuclear ? NUCLEAR_WAVE_CONSTANTS.width * lengthScale : IMPACT_WAVE_CONSTANTS.width * lengthScale;
    slot.speed = speed;
    slot.isNuclear = isNuclear;
    slot.strength = 1.0;
    slot.nuclearWave = isNuclear ? new SeaNuclearWave(x, z, lengthScale) : null;
  }

  function updateBlastShockKinematics(b) {
    const spec = EXPLOSION_SPECS[b.typeId] || EXPLOSION_SPECS.he;
    const heat = clamp(
      (1.0 - smoothstep(spec.flameEndSec * 0.35, spec.flameEndSec * 2.4, b.age)) *
        (b.typeId === WarheadType.Nuclear
          ? 1.0
          : b.typeId === WarheadType.Thermobaric
            ? 0.92
            : b.typeId === WarheadType.Incendiary
              ? 0.85
              : b.isH2K
                ? 0.45
                : 0.55),
      0.0,
      1.0
    );
    b.heatStrength = heat;
    b.shockActive = false;
    b.shockRadiusM = 0.0;
    b.shockWidthM = Math.max(2.0, b.renderRadius * 0.12);
    b.shockStrength = 0.0;

    if (b.typeId === WarheadType.Nuclear) {
      const ns = evaluateNuclearState(b.tier, b.age, b.surface);
      const frontM = ns.pressureFrontM * 0.42;
      const widthM = ns.bandWidthM || 8.0 + Math.min(b.age, 8.0) * 2.5;
      const opticsLife = ns.opticsLifeSec || (b.surface === SurfaceKind.Land ? 5.5 : 8.0);
      const activeCutSec = b.surface === SurfaceKind.Land ? 5.2 : 4.8;
      b.shockRadiusM = frontM;
      b.shockWidthM = widthM;
      b.shockAge = b.age;
      b.shockLife = Math.min(opticsLife, activeCutSec);
      if (b.age > 0.001 && b.age < activeCutSec) {
        const hazeFloor = 0.38 * (1.0 - smoothstep(1.8, activeCutSec, b.age));
        b.shockStrength = Math.max(ns.refractionWeight, hazeFloor);
        b.shockActive = true;
      } else if (heat > 0.04) {
        b.shockRadiusM = 0.0;
        b.shockLife = 0.0;
        b.shockStrength = 0.0;
        b.shockActive = true;
      }
      return;
    }

    if (b.typeId === WarheadType.FocusedJet) {
      const main = tandemMain(b.age);
      if (main.visible) {
        const pLife = 0.78;
        const refractLife = 0.58;
        if (main.age > 0.001 && main.age < pLife) {
          const frontNorm = 0.24 + main.age * 2.65;
          b.shockAge = main.age;
          b.shockLife = pLife;
          b.shockRadiusM = frontNorm * b.renderRadius;
          b.shockWidthM = (0.08 + 0.04 * frontNorm) * b.renderRadius;
          b.shockStrength = main.age < refractLife
            ? clamp((refractLife - main.age) / (refractLife * 0.45), 0, 1)
            : 0.24;
          b.shockActive = true;
        }
      }
      return;
    }

    const isThermo = b.typeId === WarheadType.Thermobaric;
    const isCluster = b.typeId === WarheadType.Cluster;
    const pLife = isThermo ? 1.35 : b.isH2K ? 1.15 : isCluster ? 0.75 : 0.95;
    const refractLife = isThermo ? 1.05 : b.isH2K ? 0.90 : 0.68;
    const speed = isThermo ? 2.75 : b.isH2K ? 2.95 : 2.25;
    const frontNorm = 0.26 + b.age * speed;
    b.shockAge = b.age;
    b.shockLife = pLife;
    b.shockRadiusM = frontNorm * b.renderRadius;
    b.shockWidthM = ((isThermo ? 0.11 : 0.085) + 0.04 * frontNorm) * b.renderRadius;

    if (b.age > 0.001 && b.age < pLife) {
      b.shockStrength = b.age < refractLife
        ? clamp((refractLife - b.age) / (refractLife * 0.45), 0, 1)
        : 0.26;
      b.shockActive = true;
    } else if (heat > 0.05) {
      b.shockRadiusM = 0.0;
      b.shockLife = 0.0;
      b.shockStrength = 0.0;
      b.shockActive = true;
    }
  }

  function spawnBlast(blastOpts = {}) {
    const pos = readVec3(blastOpts.pos || blastOpts.position || blastOpts.center, 0, 0, 0);
    const dirRaw = readVec3(blastOpts.incomingDir || blastOpts.dir || blastOpts.velocity, 0.45, -0.78, 0.43);
    const dLen = Math.hypot(dirRaw.x, dirRaw.y, dirRaw.z) || 1;
    const { typeId, isH2K } = resolveShockwaveTypeFromInput(blastOpts.kind, blastOpts.warhead);
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.he;
    const tier = clamp(Math.round(Number.isFinite(blastOpts.tier) ? blastOpts.tier : 1), 1, 10);
    const scaleBoost = Number.isFinite(blastOpts.scale) ? clamp(blastOpts.scale, 0.25, 4.0) : 1.0;

    let surface = SurfaceKind.Sea;
    if (Number.isFinite(blastOpts.surface)) {
      surface = clamp(Math.round(blastOpts.surface), 0, 2);
    } else if (isH2K || pos.y > 16.0 || blastOpts.isAir) {
      surface = SurfaceKind.Air;
    } else if (blastOpts.onLand || pos.y > 2.5) {
      surface = SurfaceKind.Land;
    }

    const isNuc = typeId === WarheadType.Nuclear;
    const isThermo = typeId === WarheadType.Thermobaric;
    const isFocused = typeId === WarheadType.FocusedJet;
    const isCluster = typeId === WarheadType.Cluster;
    const isIncendiary = typeId === WarheadType.Incendiary;

    const baseRadius = Number.isFinite(blastOpts.radius)
      ? Math.max(4.0, blastOpts.radius)
      : (isNuc ? evaluateNuclearState(tier, 0, surface).radiusM : spec.defaultRadiusM * scaleBoost);

    const renderRadius = isNuc
      ? Math.min(255.0, evaluateNuclearState(tier, 0, surface).radiusM * 0.48) * scaleBoost
      : isH2K
        ? 30.0 * scaleBoost
        : baseRadius * spec.visualScaleMultiplier * 0.65;

    const life = Number.isFinite(blastOpts.life)
      ? Math.max(1.0, blastOpts.life)
      : (isH2K ? 4.8 : spec.lifetimeSec);

    const rawSeedInt = Number.isFinite(blastOpts.seed)
      ? Math.floor(blastOpts.seed)
      : (blastSeq * 173 + Math.round(pos.x * 13) + Math.round(pos.z * 17));
    const seedHash = hashU32(rawSeedInt ^ Math.imul(blastSeq++, 0x9e3779b9));
    const seed = 1.0 + (seedHash % 997) + ((hashU32(seedHash + 31) & 1023) / 1024.0);

    const b = allocBlastSlot();
    b.active = true;
    b.typeId = typeId;
    b.wireId = spec.wireId;
    b.isH2K = isH2K;
    b.surface = surface;
    b.center.set(pos.x, pos.y, pos.z);
    b.incoming.set(dirRaw.x / dLen, dirRaw.y / dLen, dirRaw.z / dLen);
    b.radius = baseRadius;
    b.renderRadius = renderRadius;
    b.tier = tier;
    b.age = 0.001;
    b.life = life;
    b.seed = seed;
    b.craterDepth = surface === SurfaceKind.Land
      ? (isNuc ? 5.5 * Math.cbrt(tier) : isFocused ? 4.2 : isThermo ? 2.4 : 2.8) * scaleBoost
      : 0.0;

    // Optional Cluster sub-blast packing (supports unified single-pass multi-plume Cluster salvo)
    b.subCount = 0;
    if (isCluster && Array.isArray(blastOpts.subBlasts) && blastOpts.subBlasts.length > 0) {
      const cap = Math.min(8, blastOpts.subBlasts.length);
      for (let k = 0; k < cap; k++) {
        const sb = blastOpts.subBlasts[k];
        if (!sb) continue;
        b.subBlasts[k].set(
          Number.isFinite(sb.dx) ? sb.dx : (sb.x ?? sb[0] ?? 0),
          Number.isFinite(sb.dy) ? sb.dy : (sb.y ?? sb[1] ?? 0),
          Number.isFinite(sb.dz) ? sb.dz : (sb.z ?? sb[2] ?? 0),
          Number.isFinite(sb.delay) ? sb.delay : (sb.w ?? sb[3] ?? 0)
        );
        b.subCount++;
      }
    } else if (isCluster && blastOpts.autoSubmunitions) {
      const rng = createSeededRng(seedHash || 1);
      const count = clamp(Math.round(blastOpts.subCount ?? 6), 2, 8);
      for (let k = 0; k < count; k++) {
        const ang = (k / count) * Math.PI * 2 + (rng() - 0.5) * 0.45;
        const dist = baseRadius * (0.65 + rng() * 1.25);
        const dy = surface === SurfaceKind.Air ? (rng() - 0.5) * baseRadius * 0.9 : 0.0;
        b.subBlasts[k].set(Math.cos(ang) * dist, dy, Math.sin(ang) * dist, 0.06 + rng() * 0.42);
        b.subCount++;
      }
    }

    b.flashBase = isNuc
      ? 14500 * Math.cbrt(tier)
      : isH2K
        ? 6800 * scaleBoost
        : isThermo
          ? 9400 * scaleBoost
          : isFocused
            ? 5600 * scaleBoost
            : isIncendiary
              ? 6400 * scaleBoost
              : 6200 * scaleBoost;
    b.flashIntensity = b.flashBase;
    b.flashDecay = isNuc ? 1.85 : isH2K ? 9.5 : isFocused ? 6.8 : isIncendiary ? 3.2 : 4.8;
    b.flashColor.setHex(
      isFocused ? 0x67e8f9 : isH2K ? 0xdbeafe : isNuc ? 0xffe4a8 : isIncendiary ? 0xfff0c2 : 0xffb357
    );

    updateBlastShockKinematics(b);
    latestBlast = b;

    // 1) FocusedJet: spawn Shockwave's REAL dead-straight Mach-diamond plasma lance!
    if (isFocused && focusedLancePool) {
      const standoffM = computeFocusedStandoffMeters(renderRadius, surface);
      focusedLancePool.spawn(b.center, b.incoming, renderRadius, surface, {
        delay: TANDEM_DELAY,
        standoffM,
        seed,
      });
    }

    // 2) Incendiary: spawn Shockwave's REAL 36 weeping white-phosphorus streamers!
    if (isIncendiary && incendiarySystem) {
      incendiarySystem.spawn(b.center, baseRadius, surface, seed, activeObsRecords);
    }

    // 3) Shockwave GPU-instanced HDR 3D OBB ricochet sparks (opt-outable via spawnSparks: false)
    if (sparkSystem && blastOpts.spawnSparks !== false) {
      sparkSystem.spawnBurst({
        typeId,
        point: b.center,
        incomingDir: b.incoming,
        radius: baseRadius,
        surface,
        seed: seedHash,
        obstacles: activeObsRecords,
      });
    }

    // 4) Ocean wave train, Baker-shot towering water column & ring-wave coupling on Sea impacts
    if (surface === SurfaceKind.Sea) {
      if (seaSplashSystem && blastOpts.spawnSeaSplash !== false) {
        seaSplashSystem.spawn(b.center, baseRadius, typeId, seed);
      }
      if (isNuc) {
        const lengthScale = clamp(Math.cbrt(tier), 0.75, 2.5);
        pushOceanWave(
          pos.x, pos.z,
          4.8 * Math.cbrt(tier),
          NUCLEAR_WAVE_CONSTANTS.speed * Math.sqrt(lengthScale),
          Math.min(12.0, 9.5 * Math.sqrt(lengthScale)),
          true,
          lengthScale
        );
      } else {
        seaImpactWaves.start(pos.x, pos.z, baseRadius, isThermo ? 1.45 : isCluster ? 0.75 : scaleBoost);
        const waveAmp = isThermo ? 2.4 : isCluster ? 1.15 : 1.85 * scaleBoost;
        pushOceanWave(pos.x, pos.z, waveAmp, 26.0, 5.8, false, Math.sqrt(baseRadius / 18.0));
      }
    }

    // 5) Record causal camera recoil impulse
    const recoilMag = isNuc
      ? 1.0 + 0.16 * tier
      : isH2K
        ? 0.72
        : isThermo
          ? 0.88
          : isCluster
            ? 0.35
            : 0.58 * scaleBoost;
    if (!pendingRecoil || recoilMag > pendingRecoil.strength) {
      pendingRecoil = {
        strength: recoilMag,
        origin: new THREE.Vector3(pos.x, pos.y, pos.z),
        delaySec: isH2K ? 0.05 : 0.065,
        isNuclear: isNuc,
        isAirburst: isH2K,
      };
    }

    return b;
  }

  function spawnWaterSplash(pos, _dir, scale = 1.0) {
    const p = readVec3(pos, 0, 0, 0);
    const s = clamp(Number.isFinite(scale) ? scale : 1.0, 0.2, 4.5);
    seaImpactWaves.start(p.x, p.z, 16.0 * s, s);
    pushOceanWave(p.x, p.z, 1.35 * s, 22.0 + 4.0 * Math.min(s, 2.0), 4.6 + 1.2 * Math.min(s, 2.0), false, s);
    if (seaSplashSystem) {
      seaSplashSystem.spawn(p, 16.0 * s, 'he', (blastSeq++) * 31.7 + Math.abs(p.x) * 0.13);
    }
  }

  function update(dt, t, windFn, obsData) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (Number.isFinite(t)) {
      if (t + 0.05 < simTime) {
        clear();
      }
      simTime = t;
    } else {
      simTime += safeDt;
    }

    const [wx, wz] = sampleWindXZ(windFn, 120.0);
    lastWindPair[0] = wx;
    lastWindPair[1] = wz;
    sharedWindXZ.set(wx, wz);

    if (obsData !== undefined) {
      activeObsCount = packObbUniformsAndList(obsData, obsCenterYaw, obsHalfExt, activeObsRecords);
    }

    let newestActive = null;
    for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
      const b = blasts[i];
      if (!b.active) continue;
      b.age += safeDt;
      if (b.age >= b.life) {
        b.active = false;
        b.shockActive = false;
        b.flashIntensity = 0.0;
        continue;
      }
      b.flashIntensity = b.flashBase * Math.exp(-b.age * b.flashDecay);
      updateBlastShockKinematics(b);
      if (!newestActive || b.age < newestActive.age) {
        newestActive = b;
      }
    }
    latestBlast = newestActive;

    // Advance Shockwave Pass 3c subsystems
    if (focusedLancePool) focusedLancePool.update(safeDt, simTime);
    if (incendiarySystem) {
      incendiarySystem.update(safeDt, simTime, lastWindPair, sharedSunDir, sharedSunColor, sharedAmbientSky);
    }
    if (sparkSystem) sparkSystem.advance(safeDt);
    if (seaSplashSystem) {
      let peakInt = 0.0;
      let peakBlast = null;
      for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
        if (blasts[i].active && blasts[i].flashIntensity > peakInt) {
          peakInt = blasts[i].flashIntensity;
          peakBlast = blasts[i];
        }
      }
      if (peakBlast && peakInt > 10.0) {
        _seaSplashBlastLight.pos.copy(peakBlast.center);
        _seaSplashBlastLight.color.copy(peakBlast.flashColor);
        _seaSplashBlastLight.intensity = clamp(peakInt / 4200.0, 0.0, 3.0);
      } else {
        _seaSplashBlastLight.intensity = 0.0;
      }
      seaSplashSystem.update(
        safeDt,
        simTime,
        lastWindPair,
        sharedSunDir,
        sharedSunColor,
        sharedAmbientSky,
        _seaSplashBlastLight,
        null,
        null
      );
    }

    // Advance Ocean Waves (both SeaNuclearWave & ring wave descriptors)
    seaImpactWaves.advance(safeDt);
    for (let i = 0; i < MAX_OCEAN_WAVES; i++) {
      const w = oceanWaves[i];
      if (!w.active) continue;
      w.age += safeDt;
      if (w.nuclearWave) {
        w.nuclearWave.advance(safeDt);
        w.front = w.nuclearWave.front;
        w.radius = w.nuclearWave.front;
        w.sampleWidth = w.nuclearWave.sampleWidth;
        w.strength = w.nuclearWave.normalizedAmplitude;
        w.amp = w.nuclearWave.amplitude;
        if (!w.nuclearWave.active || w.age >= w.life) {
          w.active = false;
          w.strength = 0;
          w.amp = 0;
        }
      } else {
        if (w.age >= w.life) {
          w.active = false;
          w.strength = 0;
          w.amp = 0;
          continue;
        }
        w.radius += w.speed * safeDt;
        w.front = w.radius;
        w.strength = Math.pow(Math.max(0, 1.0 - w.age / w.life), 1.35);
        w.amp = w.amplitude * w.strength;
      }
    }
  }

  function hasActiveVols() {
    for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
      if (blasts[i].active) return true;
    }
    return false;
  }

  function hasActiveShocks(shimmerProxies) {
    for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
      if (blasts[i].active && blasts[i].shockActive) return true;
    }
    if (Array.isArray(shimmerProxies)) {
      for (let i = 0; i < shimmerProxies.length; i++) {
        const sp = shimmerProxies[i];
        if (sp && ((sp.strength || sp.heat || 0) > 0.0002)) return true;
      }
    }
    return false;
  }

  function renderVolPass(passRenderer, camera, halfDepthTex, volRT, sceneDepthTex = null) {
    const rdr = passRenderer || hostRenderer;
    if (!rdr || !camera || !volRT) return false;

    _sortBuf.length = 0;
    for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
      if (blasts[i].active) _sortBuf.push(blasts[i]);
    }
    if (_sortBuf.length === 0) return false;

    camera.updateMatrixWorld();
    _vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _invVPMat.copy(_vpMat).invert();

    // Sort farthest-to-nearest for clean premultiplied back-to-front compositing
    _sortBuf.sort((a, b) => camera.position.distanceToSquared(b.center) - camera.position.distanceToSquared(a.center));

    const targetW = volRT.width;
    const targetH = volRT.height;
    const prevRT = rdr.getRenderTarget();
    const prevAutoClear = rdr.autoClear;
    const prevScissorTest = volRT.scissorTest;
    _prevScissor.copy(volRT.scissor);
    rdr.autoClear = false;

    const boundHalfDepth = halfDepthTex || fallbackDepthTex;
    const boundFullDepth = sceneDepthTex || fallbackDepthTex;
    const wx = lastWindPair[0];
    const wz = lastWindPair[1];

    let drewAny = false;
    for (let i = 0; i < _sortBuf.length; i++) {
      const b = _sortBuf[i];
      const isNuc = b.typeId === WarheadType.Nuclear;
      const isFocused = b.typeId === WarheadType.FocusedJet;
      const isThermo = b.typeId === WarheadType.Thermobaric;
      const isCluster = b.typeId === WarheadType.Cluster;
      const r = Math.max(b.renderRadius, 1.0);
      const safeAge = Math.max(b.age, 0.01);
      const isAir = b.surface === SurfaceKind.Air;
      const isLand = b.surface === SurfaceKind.Land;

      // Exact Shockwave world AABB projection (matches plume_physics_shaders.js bounds -> zero clipping!)
      let minX, maxX, minY, maxY, minZ, maxZ;
      if (isNuc) {
        const g = 1.0 - Math.exp(-safeAge * 1.5);
        const h = (0.24 + (1.02 * Math.pow(safeAge, 0.62)) / (1.0 + 0.12 * safeAge)) * r;
        const disp = 1.0 + 0.44 * smoothstep(3.6, 8.9, safeAge);
        const sp = (0.20 + g * 1.12 + 0.20 * Math.pow(safeAge, 0.86)) * r * disp;
        const surge = (isLand
          ? 1.25 + g * 1.55 + 0.48 * Math.pow(safeAge, 0.84)
          : 0.95 + g * 0.90 + 0.26 * Math.pow(safeAge, 0.82)) * r;
        const pad = Math.max(sp * 1.65 + r * 1.1, surge + r * 0.95);
        const lateShear = 1.0 + 0.52 * smoothstep(3.4, 8.8, safeAge);
        const windX = wx * 0.42 * lateShear * Math.pow(safeAge, 1.08);
        const windZ = wz * 0.42 * lateShear * Math.pow(safeAge, 1.08);
        minX = b.center.x + Math.min(0, windX) - pad;
        maxX = b.center.x + Math.max(0, windX) + pad;
        minZ = b.center.z + Math.min(0, windZ) - pad;
        maxZ = b.center.z + Math.max(0, windZ) + pad;
        minY = b.center.y - (isAir ? r * 1.9 : Math.max(r * 0.4, b.craterDepth + 4.0));
        maxY = b.center.y + h + sp * 1.38 + r * 1.25;
      } else if (isFocused) {
        const standoffM = computeFocusedStandoffMeters(r, b.surface);
        const noseX = b.center.x - b.incoming.x * standoffM;
        const noseY = b.center.y - b.incoming.y * standoffM;
        const noseZ = b.center.z - b.incoming.z * standoffM;
        const disp = 1.0 + 0.56 * smoothstep(3.0, 8.6, safeAge);
        const h = (0.05 + (1.12 * Math.pow(safeAge, 0.74)) / (1.0 + 0.15 * safeAge)) * r;
        const sp = (0.48 + 0.24 * Math.pow(safeAge, 0.58)) * r * disp;
        const pad = Math.max(r * 2.2, sp * 2.6 + 28.0);
        const lateShear = 1.0 + 0.48 * smoothstep(2.4, 9.5, safeAge);
        const windX = wx * 0.34 * lateShear * Math.pow(safeAge, 1.08);
        const windZ = wz * 0.34 * lateShear * Math.pow(safeAge, 1.08);
        const airFwdX = isAir ? b.center.x + b.incoming.x * (r * 2.6) : b.center.x;
        const airFwdY = isAir ? b.center.y + b.incoming.y * (r * 2.6) : b.center.y;
        const airFwdZ = isAir ? b.center.z + b.incoming.z * (r * 2.6) : b.center.z;
        minX = Math.min(b.center.x, noseX, airFwdX) + Math.min(0, windX) - pad;
        maxX = Math.max(b.center.x, noseX, airFwdX) + Math.max(0, windX) + pad;
        minZ = Math.min(b.center.z, noseZ, airFwdZ) + Math.min(0, windZ) - pad;
        maxZ = Math.max(b.center.z, noseZ, airFwdZ) + Math.max(0, windZ) + pad;
        minY = isAir
          ? Math.min(b.center.y, airFwdY) - Math.max(r * 1.8, 32.0)
          : b.center.y - Math.max(r * 0.5, b.craterDepth + 5.0);
        maxY = Math.max(
          b.center.y + h + sp * 1.7 + 22.0,
          noseY + 30.0 + 0.18 * Math.pow(safeAge, 0.68) * r
        );
      } else {
        const climb = (0.25 + ((isThermo ? 0.56 : 0.48) * Math.pow(safeAge, 0.74)) / (1.0 + 0.06 * safeAge)) * r;
        const disp = 1.0 + 0.62 * smoothstep(3.0, b.life, safeAge);
        const sp = (0.65 + (isThermo ? 0.34 : 0.26) * Math.pow(safeAge, 0.62)) * r * disp;
        const clusterSpan = isCluster && b.subCount > 0 ? b.radius * 2.55 : 0;
        const pad = Math.max(sp * 2.3 + r * 1.0, clusterSpan + sp * 1.9 + r * 0.9);
        const lateShear = 1.0 + 0.48 * smoothstep(2.4, 9.5, safeAge);
        const windX = wx * 0.36 * lateShear * Math.pow(safeAge, 1.08);
        const windZ = wz * 0.36 * lateShear * Math.pow(safeAge, 1.08);
        minX = b.center.x + Math.min(0, windX) - pad;
        maxX = b.center.x + Math.max(0, windX) + pad;
        minZ = b.center.z + Math.min(0, windZ) - pad;
        maxZ = b.center.z + Math.max(0, windZ) + pad;
        minY = b.center.y - (isAir ? sp * 1.6 + clusterSpan * 0.6 + r * 0.7 : Math.max(r * 0.45, b.craterDepth + 4.0));
        maxY = b.center.y + climb + sp * 1.75 + clusterSpan * 0.5 + r * 0.9;
      }

      const sc = projectWorldBoxToScissor(minX, minY, minZ, maxX, maxY, maxZ, _vpMat, camera.position, targetW, targetH, 12);
      if (!sc) continue;

      // Per-blast CPU OBB culling into dedicated drawObs arrays (never mutates master OBBs!)
      let localObsCount = 0;
      if (activeObsCount > 0) {
        const halfX = 0.5 * (maxX - minX);
        const halfY = 0.5 * (maxY - minY);
        const halfZ = 0.5 * (maxZ - minZ);
        const midX = 0.5 * (minX + maxX);
        const midY = 0.5 * (minY + maxY);
        const midZ = 0.5 * (minZ + maxZ);
        const blastBoundR = Math.hypot(halfX, halfY, halfZ);
        for (let k = 0; k < activeObsCount; k++) {
          const oc = obsCenterYaw[k];
          const oh = obsHalfExt[k];
          const obbR = Math.hypot(oh.x, oh.y, oh.z);
          const dx = midX - oc.x;
          const dy = midY - oc.y;
          const dz = midZ - oc.z;
          const maxD = blastBoundR + obbR + 18.0;
          if (dx * dx + dy * dy + dz * dz <= maxD * maxD) {
            drawObsCenterYaw[localObsCount].copy(oc);
            drawObsHalfExt[localObsCount].copy(oh);
            localObsCount++;
          }
        }
      }

      const mat = isNuc ? nuclearVolMat : impactVolMat;
      const u = mat.uniforms;
      u.uInvVP.value.copy(_invVPMat);
      u.uEye.value.copy(camera.position);
      u.uViewport.value.set(targetW, targetH);
      u.uDepthTex.value = boundFullDepth;
      u.uHalfDepthTex.value = boundHalfDepth;
      u.uCenter.value.copy(b.center);
      u.uRadius.value = r;
      u.uAge.value = b.age;
      u.uSeed.value = b.seed;
      u.uSurface.value = b.surface;
      u.uCraterDepth.value = b.craterDepth;
      u.uHumidity.value = humidityValue;
      u.uObsCount.value = localObsCount;

      if (isNuc) {
        u.uPressureFront.value = b.shockRadiusM;
      } else {
        u.uLife.value = b.life;
        u.uWarhead.value = b.wireId;
        u.uIncoming.value.copy(b.incoming);
        u.uSubCount.value = b.subCount;
        for (let k = 0; k < b.subCount; k++) {
          sharedSubBlasts[k].copy(b.subBlasts[k]);
        }
      }

      quadMesh.material = mat;
      volRT.scissor.set(sc.x, sc.y, sc.w, sc.h);
      volRT.scissorTest = true;
      rdr.setRenderTarget(volRT);
      rdr.render(quadScene, orthoCam);
      drewAny = true;
    }

    volRT.scissor.copy(_prevScissor);
    volRT.scissorTest = prevScissorTest;
    rdr.setRenderTarget(prevRT);
    rdr.autoClear = prevAutoClear;
    return drewAny;
  }

  function renderPass3c(passRenderer, camera, sceneDepthTex, viewport) {
    const rdr = passRenderer || hostRenderer;
    if (!rdr || !camera) return false;

    const prevAutoClear = rdr.autoClear;
    rdr.autoClear = false;
    let drewAny = false;

    if (viewport) {
      const vw = viewport.x ?? viewport.width ?? viewport[0] ?? 1280;
      const vh = viewport.y ?? viewport.height ?? viewport[1] ?? 720;
      _viewportVec.set(Math.max(1, vw), Math.max(1, vh));
    } else {
      const curRT = rdr.getRenderTarget();
      if (curRT) {
        _viewportVec.set(Math.max(1, curRT.width), Math.max(1, curRT.height));
      } else {
        rdr.getDrawingBufferSize(_viewportVec);
      }
    }

    try {
      if (seaSplashSystem && seaSplashSystem.hasActive()) {
        seaSplashSystem.update(
          0.0,
          simTime,
          lastWindPair,
          sharedSunDir,
          sharedSunColor,
          sharedAmbientSky,
          _seaSplashBlastLight,
          sceneDepthTex || null,
          _viewportVec
        );
        rdr.render(seaSplashScene, camera);
        drewAny = true;
      }
      if (focusedLancePool) {
        focusedLancePool.renderPass3c(rdr, camera, sceneDepthTex || fallbackDepthTex, _viewportVec);
        drewAny = true;
      }
      if (incendiarySystem && incendiarySystem.activeCount() > 0) {
        incendiarySystem.renderPass3c(rdr, camera, sceneDepthTex || fallbackDepthTex, _viewportVec);
        drewAny = true;
      }
      if (sparkSystem && sparkSystem.activeCount() > 0) {
        sparkSystem.setSceneDepthTexture(sceneDepthTex || null);
        rdr.render(sparkScene, camera);
        drewAny = true;
      }
    } finally {
      rdr.autoClear = prevAutoClear;
    }
    return drewAny;
  }

  function renderShockPass(passRenderer, camera, sceneCopyTex, sceneDepthTex, viewport, obsData, shimmerProxies) {
    const rdr = passRenderer || hostRenderer;
    if (!rdr || !camera || !sceneCopyTex) return false;

    if (obsData !== undefined) {
      activeObsCount = packObbUniformsAndList(obsData, obsCenterYaw, obsHalfExt, activeObsRecords);
    }

    let shimCount = 0;
    if (Array.isArray(shimmerProxies)) {
      for (let i = 0; i < shimmerProxies.length && shimCount < MAX_SHIMMER_PROXIES; i++) {
        const sp = shimmerProxies[i];
        if (!sp) continue;
        const rawStr = Number.isFinite(sp.strength) ? sp.strength : (Number.isFinite(sp.heat) ? sp.heat : 0);
        if (rawStr <= 0.0002) continue;
        const normStr = rawStr <= 0.05 ? clamp(rawStr / 0.008, 0, 1) : clamp(rawStr, 0, 1);
        const p = readVec3(sp.pos || sp.position || sp.center);
        const d = readVec3(sp.axis || sp.dir || sp.wakeDir, 0, 1, 0);
        const rad = Number.isFinite(sp.radius) ? sp.radius : 12.0;
        const len = Number.isFinite(sp.length) ? sp.length : rad * 4.5;
        shimmerPosR[shimCount].set(p.x, p.y, p.z, rad);
        shimmerDirS[shimCount].set(d.x, d.y, d.z, normStr);
        shimmerLen[shimCount] = len;
        shimCount++;
      }
    }

    _sortBuf.length = 0;
    for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
      if (blasts[i].active && blasts[i].shockActive) {
        _sortBuf.push(blasts[i]);
      }
    }
    if (_sortBuf.length === 0 && shimCount === 0) return false;

    camera.updateMatrixWorld();
    _vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _invVPMat.copy(_vpMat).invert();

    const curRT = rdr.getRenderTarget();
    const vpW = curRT ? curRT.width : (viewport ? (viewport.x || viewport.width || 1) : 1);
    const vpH = curRT ? curRT.height : (viewport ? (viewport.y || viewport.height || 1) : 1);

    const prevAutoClear = rdr.autoClear;
    const prevScissorTest = curRT ? curRT.scissorTest : false;
    if (curRT) _prevScissor.copy(curRT.scissor);
    rdr.autoClear = false;

    let drewAny = false;

    // 1) Real Shockwave SHOCKWAVE_OPTICS_PRO_FS (Cauchy B>G>R +/-7.2%, 3D OBB Mach reflection & wrap)
    if (_sortBuf.length > 0) {
      const su = shockOpticsMat.uniforms;
      su.uSceneTex.value = sceneCopyTex;
      su.uSceneDepthTex.value = sceneDepthTex || fallbackDepthTex;
      su.uBlueNoiseTex.value = resolvedBlueNoise;
      su.uViewport.value.set(vpW, vpH);
      su.uCamPos.value.copy(camera.position);
      su.uInvProj.value.copy(camera.projectionMatrixInverse);
      su.uInvView.value.copy(camera.matrixWorld);
      su.uCamNear.value = camera.near;
      su.uCamFar.value = camera.far;
      su.uVP.value.copy(_vpMat);

      _sortBuf.sort((a, b) => camera.position.distanceToSquared(b.center) - camera.position.distanceToSquared(a.center));
      const fullArea = Math.max(1, vpW * vpH);
      let shockAreaAcc = 0;
      const maxDraw = Math.min(_sortBuf.length, 2);
      quadMesh.material = shockOpticsMat;

      for (let i = 0; i < maxDraw; i++) {
        const b = _sortBuf[i];
        const sc = computeShockwaveScissorRect(
          b.center,
          b.shockRadiusM,
          b.shockWidthM,
          b.renderRadius,
          b.surface,
          camera,
          vpW,
          vpH,
          b.heatStrength,
          _shockScissorOut
        );
        if (!sc.visible) continue;
        const scFrac = (sc.width * sc.height) / fullArea;
        if (i >= 1 && shockAreaAcc + scFrac > 1.05) continue;
        shockAreaAcc += scFrac;

        let localObs = 0;
        const rPad = Math.max(b.shockRadiusM + b.shockWidthM * 2.5, b.renderRadius * 2.0);
        if (activeObsCount > 0) {
          for (let k = 0; k < activeObsCount; k++) {
            const oc = obsCenterYaw[k];
            const oh = obsHalfExt[k];
            const obbR = Math.hypot(oh.x, oh.y, oh.z);
            const dx = b.center.x - oc.x;
            const dy = b.center.y - oc.y;
            const dz = b.center.z - oc.z;
            const maxD = rPad + obbR + 24.0;
            if (dx * dx + dy * dy + dz * dz <= maxD * maxD) {
              drawObsCenterYaw[localObs].copy(oc);
              drawObsHalfExt[localObs].copy(oh);
              localObs++;
            }
          }
        }

        su.uBlastOrigin.value.copy(b.center);
        su.uBlastRadius.value = b.renderRadius;
        su.uShockRadius.value = b.shockRadiusM;
        su.uShockWidth.value = b.shockWidthM;
        su.uShockStrength.value = b.shockStrength;
        su.uSurface.value = b.surface;
        su.uHeatStrength.value = b.heatStrength;
        su.uObsCount.value = localObs;
        su.uTerrainHeightScale.value = b.surface === SurfaceKind.Land && opts.useShockwaveTerrainHeight ? 1.0 : 0.0;
        su.uAge.value = b.shockAge;
        su.uPressureLife.value = b.shockLife;
        su.uSeed.value = b.seed;
        su.uWarhead.value = b.wireId;

        if (curRT) {
          curRT.scissor.set(sc.x, sc.y, sc.width, sc.height);
          curRT.scissorTest = true;
          rdr.setRenderTarget(curRT);
        }
        rdr.render(quadScene, orthoCam);
        drewAny = true;
      }
    }

    // 2) Optional Hypersonic Reentry Wake Shimmer Proxies (separate tightly-scissored pass)
    if (shimCount > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < shimCount; i++) {
        const pr = shimmerPosR[i];
        const dr = shimmerDirS[i];
        const halfL = Math.max(shimmerLen[i] * 0.5, pr.w * 2.2) + pr.w * 1.4;
        const pad = pr.w * 1.8;
        minX = Math.min(minX, pr.x - Math.abs(dr.x) * halfL - pad);
        minY = Math.min(minY, pr.y - Math.abs(dr.y) * halfL - pad);
        minZ = Math.min(minZ, pr.z - Math.abs(dr.z) * halfL - pad);
        maxX = Math.max(maxX, pr.x + Math.abs(dr.x) * halfL + pad);
        maxY = Math.max(maxY, pr.y + Math.abs(dr.y) * halfL + pad);
        maxZ = Math.max(maxZ, pr.z + Math.abs(dr.z) * halfL + pad);
      }
      const sc = projectWorldBoxToScissor(minX, minY, minZ, maxX, maxY, maxZ, _vpMat, camera.position, vpW, vpH, 12);
      if (sc) {
        const wu = wakeShimmerMat.uniforms;
        wu.uSceneTex.value = sceneCopyTex;
        wu.uSceneDepthTex.value = sceneDepthTex || fallbackDepthTex;
        wu.uViewport.value.set(vpW, vpH);
        wu.uInvVP.value.copy(_invVPMat);
        wu.uEye.value.copy(camera.position);
        wu.uCamNear.value = camera.near;
        wu.uCamFar.value = camera.far;
        wu.uTime.value = simTime;
        wu.uShimmerCount.value = shimCount;

        quadMesh.material = wakeShimmerMat;
        if (curRT) {
          curRT.scissor.set(sc.x, sc.y, sc.w, sc.h);
          curRT.scissorTest = true;
          rdr.setRenderTarget(curRT);
        }
        rdr.render(quadScene, orthoCam);
        drewAny = true;
      }
    }

    if (curRT) {
      curRT.scissor.copy(_prevScissor);
      curRT.scissorTest = prevScissorTest;
      rdr.setRenderTarget(curRT);
    }
    rdr.autoClear = prevAutoClear;
    return drewAny;
  }

  function getActiveFlashLights() {
    activeFlashOut.length = 0;
    let n = 0;
    for (let i = 0; i < MAX_ACTIVE_BLASTS && n < MAX_FLASH_LIGHTS; i++) {
      const b = blasts[i];
      if (!b.active || b.flashIntensity <= 2.0) continue;
      const dst = activeFlashPool[n++];
      dst.position.copy(b.center);
      dst.pos.copy(b.center);
      dst.color.copy(b.flashColor);
      const hdrGain = clamp(b.flashIntensity / 1200.0, 0.25, 14.0);
      dst.col.set(b.flashColor.r * hdrGain, b.flashColor.g * hdrGain, b.flashColor.b * hdrGain);
      dst.intensity = b.flashIntensity;
      dst.radius = b.renderRadius * 12.0;
      dst.age = b.age;
      activeFlashOut.push(dst);
    }
    return activeFlashOut;
  }

  function getActiveOceanWaves() {
    activeOceanWaveOut.length = 0;
    for (let i = 0; i < MAX_OCEAN_WAVES; i++) {
      const w = oceanWaves[i];
      if (w.active && w.strength > 0.005) {
        activeOceanWaveOut.push(w);
      }
    }
    return activeOceanWaveOut;
  }

  function getDiffractionProbe(probePos, originOverride = null, probeOpts = {}) {
    const p = readVec3(probePos, 0, 1, 0);
    const blast = latestBlast;
    const o = originOverride
      ? readVec3(originOverride, 0, 0, 0)
      : (blast ? { x: blast.center.x, y: blast.center.y, z: blast.center.z } : { x: 0, y: 0, z: 0 });
    const frontR = Number.isFinite(probeOpts.frontRadiusM)
      ? probeOpts.frontRadiusM
      : (blast ? Math.max(blast.shockRadiusM, Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z)) : Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z));
    const frontW = Number.isFinite(probeOpts.frontWidthM)
      ? probeOpts.frontWidthM
      : (blast ? Math.max(blast.shockWidthM, 4.0) : 8.0);
    const obbs = Array.isArray(probeOpts.obbs) ? probeOpts.obbs : activeObsRecords;

    const air = evaluateObstacleDiffraction(p.x, p.y, p.z, o.x, o.y, o.z, frontR, frontW, obbs);
    const sea = evaluateSeaWaveDiffraction(p.x, p.z, o.x, o.z, frontR, Math.max(frontW, 12.0), obbs);
    return {
      air,
      sea,
      origin: o,
      frontRadiusM: frontR,
      frontWidthM: frontW,
      obstacleCount: obbs.length,
    };
  }

  function consumeCameraRecoil() {
    const r = pendingRecoil;
    pendingRecoil = null;
    return r;
  }

  function setSunLighting(sunDir, sunColor, ambientSky) {
    if (sunDir) sharedSunDir.set(sunDir.x ?? sunDir[0] ?? 0.68, sunDir.y ?? sunDir[1] ?? 0.38, sunDir.z ?? sunDir[2] ?? -0.62).normalize();
    if (sunColor) sharedSunColor.set(sunColor.x ?? sunColor.r ?? sunColor[0] ?? 1.0, sunColor.y ?? sunColor.g ?? sunColor[1] ?? 0.94, sunColor.z ?? sunColor.b ?? sunColor[2] ?? 0.82);
    if (ambientSky) sharedAmbientSky.set(ambientSky.x ?? ambientSky.r ?? ambientSky[0] ?? 0.08, ambientSky.y ?? ambientSky.g ?? ambientSky[1] ?? 0.11, ambientSky.z ?? ambientSky.b ?? ambientSky[2] ?? 0.16);
  }

  function setHumidity(h) {
    if (Number.isFinite(h)) {
      humidityValue = clamp(h, 0.1, 1.0);
      nuclearVolMat.uniforms.uHumidity.value = humidityValue;
      impactVolMat.uniforms.uHumidity.value = humidityValue;
    }
  }

  function clear() {
    for (let i = 0; i < MAX_ACTIVE_BLASTS; i++) {
      blasts[i].active = false;
      blasts[i].shockActive = false;
      blasts[i].flashIntensity = 0.0;
    }
    for (let i = 0; i < MAX_OCEAN_WAVES; i++) {
      oceanWaves[i].active = false;
      oceanWaves[i].strength = 0.0;
      oceanWaves[i].amp = 0.0;
      oceanWaves[i].nuclearWave = null;
    }
    seaImpactWaves.clear();
    if (focusedLancePool) focusedLancePool.clear();
    if (incendiarySystem) incendiarySystem.clear();
    if (sparkSystem) sparkSystem.clear();
    if (seaSplashSystem) seaSplashSystem.clear();
    latestBlast = null;
    pendingRecoil = null;
  }

  function warmUp(passRenderer, camera) {
    const rdr = passRenderer || hostRenderer;
    if (warmedUp || !rdr || !camera || typeof rdr.render !== 'function') return;

    const dummyRT = new THREE.WebGLRenderTarget(8, 8, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const prevRT = rdr.getRenderTarget();
    const prevAutoClear = rdr.autoClear;
    rdr.autoClear = false;

    camera.updateMatrixWorld();
    _vpMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _invVPMat.copy(_vpMat).invert();
    camera.getWorldDirection(_camFwd);
    const dummyCenter = _camFwd.clone().multiplyScalar(80.0).add(camera.position);

    const nu = nuclearVolMat.uniforms;
    nu.uInvVP.value.copy(_invVPMat);
    nu.uEye.value.copy(camera.position);
    nu.uViewport.value.set(8, 8);
    nu.uCenter.value.copy(dummyCenter);
    nu.uRadius.value = 50.0;
    nu.uAge.value = 1.2;

    const iu = impactVolMat.uniforms;
    iu.uInvVP.value.copy(_invVPMat);
    iu.uEye.value.copy(camera.position);
    iu.uViewport.value.set(8, 8);
    iu.uCenter.value.copy(dummyCenter);
    iu.uRadius.value = 28.0;
    iu.uAge.value = 0.45;
    iu.uLife.value = 6.0;
    iu.uWarhead.value = WarheadWire.HE;

    const su = shockOpticsMat.uniforms;
    su.uVP.value.copy(_vpMat);
    su.uInvProj.value.copy(camera.projectionMatrixInverse);
    su.uInvView.value.copy(camera.matrixWorld);
    su.uCamPos.value.copy(camera.position);
    su.uCamNear.value = camera.near;
    su.uCamFar.value = camera.far;
    su.uViewport.value.set(8, 8);
    su.uBlastOrigin.value.copy(dummyCenter);
    su.uBlastRadius.value = 32.0;
    su.uShockRadius.value = 42.0;
    su.uShockWidth.value = 8.0;
    su.uShockStrength.value = 0.85;
    su.uAge.value = 0.35;
    su.uPressureLife.value = 1.5;

    const wu = wakeShimmerMat.uniforms;
    wu.uInvVP.value.copy(_invVPMat);
    wu.uEye.value.copy(camera.position);
    wu.uViewport.value.set(8, 8);
    wu.uCamNear.value = camera.near;
    wu.uCamFar.value = camera.far;
    wu.uShimmerCount.value = 1;
    shimmerPosR[0].set(dummyCenter.x, dummyCenter.y, dummyCenter.z, 10.0);
    shimmerDirS[0].set(0, 1, 0, 0.5);
    shimmerLen[0] = 40.0;

    try {
      rdr.setRenderTarget(dummyRT);
      quadMesh.material = nuclearVolMat;
      rdr.render(quadScene, orthoCam);
      quadMesh.material = impactVolMat;
      rdr.render(quadScene, orthoCam);
      quadMesh.material = shockOpticsMat;
      rdr.render(quadScene, orthoCam);
      quadMesh.material = wakeShimmerMat;
      rdr.render(quadScene, orthoCam);

      if (focusedLancePool) focusedLancePool.warmUp(rdr, camera);
      if (incendiarySystem) incendiarySystem.warmUp(rdr, camera);
      if (sparkSystem) sparkSystem.warmUp(rdr, camera);
      if (seaSplashSystem) seaSplashSystem.warmUp(rdr, camera);
    } finally {
      nu.uAge.value = 0.0;
      iu.uAge.value = 0.0;
      su.uAge.value = 0.0;
      su.uShockStrength.value = 0.0;
      wu.uShimmerCount.value = 0;

      rdr.setRenderTarget(prevRT);
      rdr.autoClear = prevAutoClear;
      dummyRT.dispose();
      warmedUp = true;
    }
  }

  function dispose() {
    clear();
    quadGeo.dispose();
    nuclearVolMat.dispose();
    impactVolMat.dispose();
    shockOpticsMat.dispose();
    wakeShimmerMat.dispose();
    if (focusedLancePool) focusedLancePool.dispose();
    if (incendiarySystem) incendiarySystem.dispose();
    if (sparkSystem) sparkSystem.dispose();
    if (seaSplashSystem) seaSplashSystem.dispose();
    fallbackDepthTex.dispose();
    fallbackSceneTex.dispose();
    if (ownedNoise) ownedNoise.dispose();
    if (ownedBlueNoise) ownedBlueNoise.dispose();
  }

  return {
    bridgeVersion: SHOCKWAVE_BRIDGE_VERSION,
    bridgeRepo: SHOCKWAVE_BRIDGE_REPO,
    group,
    warmUp,
    spawnBlast,
    spawnWaterSplash,
    update,
    renderVolPass,
    renderPass3c,
    renderShockPass,
    renderRefractionPass: renderShockPass,
    getActiveFlashLights,
    getActiveOceanWaves,
    getDiffractionProbe,
    hasActiveShocks,
    hasActiveRefraction: hasActiveShocks,
    hasActiveVols,
    hasActiveSeaSplash: () => Boolean(seaSplashSystem && seaSplashSystem.hasActive()),
    seaSplashSystem,
    consumeCameraRecoil,
    setSunLighting,
    setHumidity,
    clear,
    dispose,
  };
}

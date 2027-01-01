import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  EXPLOSION_SPECS,
  IMPACT_WAVE_CONSTANTS,
  LAND_CRATER_CAPACITY,
  LandCraterField,
  NUCLEAR_WAVE_CONSTANTS,
  RAIN_LIMIT,
  RainField,
  SeaImpactWaves,
  SeaNuclearWave,
  SplashCrownSystem,
  SurfaceKind,
  WarheadWire,
  WeatherEngine,
  clamp,
  createSeededRng,
  evaluateEjectaCurtainState,
  evaluateGroundMachStem,
  evaluateNuclearState,
  evaluateSeaNuclearWave,
  evaluateSeaSurfaceAt,
  evaluateTerrainBaseHeight,
  evaluateTerrainBaseNormal,
  sampleCraterCrossSection,
  sampleWaveCrossSection,
  smoothstep,
  surfacePlumePalette,
  tandemMain,
  tandemPrecursor,
} from './explosion_math.js?v=19';
import {
  CLIFF_SURF_FS,
  CLIFF_SURF_VS,
  FULLSCREEN_BLIT_FS,
  FULLSCREEN_BLIT_VS,
  HDR_COPY_FS,
  KELVIN_WAKE_FS,
  KELVIN_WAKE_VS,
  OCEAN_FS,
  OCEAN_VS,
  RAIN_FIELD_FS,
  RAIN_FIELD_VS,
  SHIP_WAKE_FS,
  SHIP_WAKE_VS,
  SKY_FS,
  SKY_VS,
  SPLASH_CROWN_FS,
  SPLASH_CROWN_VS,
  VOLUME_PROXY_VS,
} from './shaders.js?v=19';
import {
  IMPACT_VOLUME_PRO_FS,
  NUCLEAR_VOLUME_PRO_FS,
} from './plume_physics_shaders.js?v=19';
import { SHOCKWAVE_OPTICS_PRO_FS } from './shockwave_optics_shader.js?v=19';
import { SparkSystem } from './sparks_system.js?v=19';
import {
  DEBRIS_PRO_FS,
  DEBRIS_PRO_VS,
  EJECTA_CURTAIN_PRO_FS,
  EJECTA_CURTAIN_PRO_VS,
  TERRAIN_PRO_FS,
  TERRAIN_PRO_VS,
} from './terrain_ejecta_shaders.js?v=19';

// ============================================================================
// State & Presets
// ============================================================================
const ORDER = ['thermobaric', 'he', 'cluster', 'incendiary', 'focused', 'nuclear'];
const WEATHER_PRESETS = {
  clear: { rain: 0, mist: 20, storm: 0.0, windSpeed: 12 },
  squall: { rain: 50, mist: 45, storm: 0.35, windSpeed: 20 },
  storm: { rain: 95, mist: 75, storm: 0.85, windSpeed: 28 },
};

const DEFAULT_PARAMS = {
  typeId: 'thermobaric',
  surface: SurfaceKind.Sea,
  tier: 1,
  waveScale: 1.0,
  radius: 27,
  subCount: 8,
  pitchDeg: 52,
  windSpeed: 12,
  weatherPreset: 'clear',
  rainPct: 0,
  fogPct: 20,
  speed: 1.0,
  showWaves: true,
  showApproach: true,
  showRain: true,
  showWire: false,
  showShock: true,
  showCliff: true,
  autoLoop: true,
  camMode: 'overview',
  manualTrigger: false,
  paused: false,
};

const state = { ...DEFAULT_PARAMS };
let shiftHeld = false;
const urlParams = new URLSearchParams(window.location.search);
if (urlParams.get('capture') === '1') {
  document.body.classList.add('capture-mode');
}

const dom = {
  viewport: document.getElementById('viewport'),
  pickerBtn: document.getElementById('type-picker-btn'),
  pickerDot: document.getElementById('type-picker-dot'),
  pickerName: document.getElementById('type-picker-name'),
  typePortalMenu: document.getElementById('type-portal-menu'),
  linksMenuBtn: document.getElementById('links-menu-btn'),
  linksPortalMenu: document.getElementById('links-portal-menu'),
  surfBtns: [...document.querySelectorAll('.surf-btn:not(.weather-btn)')],
  weatherBtns: [...document.querySelectorAll('.weather-btn')],
  camBtns: [...document.querySelectorAll('[data-cam]')],
  btnReplay: document.getElementById('btn-replay'),
  btnPause: document.getElementById('btn-pause'),
  btnClear: document.getElementById('btn-clear'),
  btnMobileAim: document.getElementById('btn-mobile-aim'),
  btnParams: document.getElementById('btn-params'),
  btnCpp: document.getElementById('btn-cpp'),
  btnReset: document.getElementById('btn-reset'),
  btnCollapse: document.getElementById('btn-collapse'),
  btnManual: document.getElementById('btn-manual'),
  btnAutoLoop: document.getElementById('btn-autoloop'),
  fireLabel: document.getElementById('fire-label'),
  aimReadout: document.getElementById('aim-readout'),
  inspector: document.getElementById('inspector'),
  toast: document.getElementById('copy-toast'),
  ctrlSpeed: document.getElementById('ctrl-speed'),
  valSpeed: document.getElementById('val-speed'),
  ctrlMobSpeed: document.getElementById('ctrl-mobile-speed'),
  valMobSpeed: document.getElementById('val-mobile-speed'),
  ctrlTier: document.getElementById('ctrl-tier'),
  valTier: document.getElementById('val-tier'),
  rowTier: document.getElementById('row-tier'),
  ctrlWscale: document.getElementById('ctrl-wscale'),
  valWscale: document.getElementById('val-wscale'),
  rowWscale: document.getElementById('row-wscale'),
  ctrlRadius: document.getElementById('ctrl-radius'),
  valRadius: document.getElementById('val-radius'),
  rowRadius: document.getElementById('row-radius'),
  ctrlCount: document.getElementById('ctrl-count'),
  valCount: document.getElementById('val-count'),
  rowCount: document.getElementById('row-count'),
  ctrlAngle: document.getElementById('ctrl-angle'),
  valAngle: document.getElementById('val-angle'),
  rowAngle: document.getElementById('row-angle'),
  ctrlWind: document.getElementById('ctrl-wind'),
  valWind: document.getElementById('val-wind'),
  ctrlRain: document.getElementById('ctrl-rain'),
  valRain: document.getElementById('val-rain'),
  ctrlFog: document.getElementById('ctrl-fog'),
  valFog: document.getElementById('val-fog'),
  ctrlWaves: document.getElementById('ctrl-waves'),
  ctrlApproach: document.getElementById('ctrl-approach'),
  ctrlRainLayer: document.getElementById('ctrl-rain-layer'),
  ctrlWire: document.getElementById('ctrl-wire'),
  ctrlShock: document.getElementById('ctrl-shock'),
  ctrlCliff: document.getElementById('ctrl-cliff'),
  ctrlAutoLoop: document.getElementById('ctrl-autoloop'),
  specLife: document.getElementById('spec-life'),
  specTnt: document.getElementById('spec-tnt'),
  specFlame: document.getElementById('spec-flame'),
  specWspeed: document.getElementById('spec-wspeed'),
  hudPhase: document.getElementById('hud-phase'),
  hudTime: document.getElementById('hud-time'),
  hudWfrontLabel: document.getElementById('hud-wfront-label'),
  hudWfront: document.getElementById('hud-wfront'),
  hudHeightLabel: document.getElementById('hud-height-label'),
  hudHeight: document.getElementById('hud-height'),
  hudShock: document.getElementById('hud-shock'),
  mobileLiveHud: document.getElementById('mobile-live-hud'),
  mobHudPhase: document.getElementById('mob-hud-phase'),
  mobHudMetrics: document.getElementById('mob-hud-metrics'),
  chartWave: document.getElementById('chart-wave'),
  chartWaveTitle: document.getElementById('chart-wave-title'),
  chartEnv: document.getElementById('chart-env'),
  chartWaveMax: document.getElementById('chart-wave-max'),
  chartEnvMax: document.getElementById('chart-env-max'),
  cppBackdrop: document.getElementById('cpp-modal-backdrop'),
  cppTitle: document.getElementById('cpp-modal-title'),
  cppCode: document.getElementById('cpp-modal-code'),
  btnCppCopy: document.getElementById('btn-cpp-copy'),
  btnCppClose: document.getElementById('btn-cpp-close'),
};

// ============================================================================
// WebGL2 Renderer + Linear HDR RenderTargets + Smooth 3D Cauliflower Noise
// ============================================================================
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
renderer.setPixelRatio(dpr);
renderer.setSize(dom.viewport.clientWidth, dom.viewport.clientHeight);
renderer.autoClear = false;
dom.viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(46, dom.viewport.clientWidth / dom.viewport.clientHeight, 0.5, 9500);
camera.position.set(110, 56, 145);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxPolarAngle = Math.PI * 0.488;
controls.minDistance = 12;
controls.maxDistance = 950;
controls.target.set(0, 14, 0);

let userInteracting = false;
let camGoalPos = null;
let camGoalTarget = null;
controls.addEventListener('start', () => {
  userInteracting = true;
  camGoalPos = null;
  camGoalTarget = null;
});

function createRenderTarget(withDepth) {
  const sz = new THREE.Vector2();
  renderer.getDrawingBufferSize(sz);
  const pw = Math.max(2, Math.floor(sz.x));
  const ph = Math.max(2, Math.floor(sz.y));
  const canHalfFloat = renderer.capabilities.isWebGL2 &&
    (renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float'));
  const rt = new THREE.WebGLRenderTarget(pw, ph, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: canHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    samples: 0,
    depthBuffer: withDepth,
  });
  if (withDepth) {
    const depthTex = new THREE.DepthTexture(pw, ph, THREE.UnsignedIntType);
    depthTex.format = THREE.DepthFormat;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    rt.depthTexture = depthTex;
  }
  return rt;
}

function createVolRenderTarget() {
  // Dedicated sub-Retina volumetric render target (~0.62x CSS px = 10x fewer raymarch pixels on 2x Retina!)
  // Terrain, ocean, destroyer, shockwaves, sparks & HUD remain at full native resolution.
  const cssW = Math.max(2, dom.viewport.clientWidth || 1280);
  const cssH = Math.max(2, dom.viewport.clientHeight || 720);
  const vw = Math.max(2, Math.round(cssW * 0.62));
  const vh = Math.max(2, Math.round(cssH * 0.62));
  const canHalfFloat = renderer.capabilities.isWebGL2 &&
    (renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float'));
  return new THREE.WebGLRenderTarget(vw, vh, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: canHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    samples: 0,
    depthBuffer: false,
  });
}

let sceneRT = createRenderTarget(true);
let hdrRT = createRenderTarget(false);
let sceneCopyRT = createRenderTarget(false);
let volRT = createVolRenderTarget();

// Smooth periodic 4-channel 3D volume noise (64^3 RGBA):
// R = smooth periodic value noise (domain warping / vapor wisps)
// G = periodic inverted-Worley cauliflower billow noise (crisp rounded smoke knuckles!)
// B = higher-frequency periodic value noise (fine turbulent tears)
// A = periodic Worley edge ridge noise
function build3DNoiseTexture() {
  const side = 64;
  const data = new Uint8Array(side * side * side * 4);

  function hash3(ix, iy, iz, seed) {
    let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647) + Math.imul(seed, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function tileValue3(u, v, w, freq, seed) {
    const px = u * freq, py = v * freq, pz = w * freq;
    const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
    let fx = px - ix, fy = py - iy, fz = pz - iz;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    fz = fz * fz * (3 - 2 * fz);
    const x0 = ((ix % freq) + freq) % freq, x1 = (x0 + 1) % freq;
    const y0 = ((iy % freq) + freq) % freq, y1 = (y0 + 1) % freq;
    const z0 = ((iz % freq) + freq) % freq, z1 = (z0 + 1) % freq;
    const c000 = hash3(x0, y0, z0, seed), c100 = hash3(x1, y0, z0, seed);
    const c010 = hash3(x0, y1, z0, seed), c110 = hash3(x1, y1, z0, seed);
    const c001 = hash3(x0, y0, z1, seed), c101 = hash3(x1, y0, z1, seed);
    const c011 = hash3(x0, y1, z1, seed), c111 = hash3(x1, y1, z1, seed);
    const x00 = c000 + (c100 - c000) * fx, x10 = c010 + (c110 - c010) * fx;
    const x01 = c001 + (c101 - c001) * fx, x11 = c011 + (c111 - c011) * fx;
    return (x00 + (x10 - x00) * fy) * (1 - fz) + (x01 + (x11 - x01) * fy) * fz;
  }

  function makeWorley3Sites(freq, seed) {
    const total = freq * freq * freq;
    const sx = new Float32Array(total);
    const sy = new Float32Array(total);
    const sz = new Float32Array(total);
    for (let z = 0; z < freq; z++) {
      for (let y = 0; y < freq; y++) {
        for (let x = 0; x < freq; x++) {
          const i = (z * freq + y) * freq + x;
          sx[i] = 0.12 + 0.76 * hash3(x, y, z, seed);
          sy[i] = 0.12 + 0.76 * hash3(x, y, z, seed + 17);
          sz[i] = 0.12 + 0.76 * hash3(x, y, z, seed + 37);
        }
      }
    }
    return { freq, sx, sy, sz };
  }

  function sampleWorley3(u, v, w, sites) {
    const f = sites.freq;
    const px = u * f, py = v * f, pz = w * f;
    const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
    let d1 = 99.0;
    let d2 = 99.0;
    for (let oz = -1; oz <= 1; oz++) {
      const cz = ((iz + oz) % f + f) % f;
      for (let oy = -1; oy <= 1; oy++) {
        const cy = ((iy + oy) % f + f) % f;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = ((ix + ox) % f + f) % f;
          const idx = (cz * f + cy) * f + cx;
          const dx = (ix + ox + sites.sx[idx]) - px;
          const dy = (iy + oy + sites.sy[idx]) - py;
          const dz = (iz + oz + sites.sz[idx]) - pz;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) {
            d2 = d;
          }
        }
      }
    }
    return { billow: clamp(1.0 - d1 * 0.92, 0, 1), ridge: clamp((d2 - d1) * 1.45, 0, 1) };
  }

  const wSites1 = makeWorley3Sites(4, 101);
  const wSites2 = makeWorley3Sites(8, 211);

  let p = 0;
  for (let z = 0; z < side; z++) {
    const w = z / side;
    for (let y = 0; y < side; y++) {
      const v = y / side;
      for (let x = 0; x < side; x++) {
        const u = x / side;
        const rVal = clamp(
          tileValue3(u, v, w, 4, 11) * 0.56 +
          tileValue3(u, v, w, 8, 23) * 0.30 +
          tileValue3(u, v, w, 16, 41) * 0.14,
          0, 1
        );
        const w1 = sampleWorley3(u, v, w, wSites1);
        const w2 = sampleWorley3(u, v, w, wSites2);
        // Rounded puffy cauliflower billows blended with subtle high-freq bumps
        const gVal = clamp(w1.billow * 0.62 + w2.billow * 0.38, 0, 1);
        const bVal = clamp(
          tileValue3(u, v, w, 10, 53) * 0.58 +
          tileValue3(u, v, w, 20, 79) * 0.42,
          0, 1
        );
        const aVal = clamp(w1.ridge * 0.65 + w2.ridge * 0.35, 0, 1);
        data[p++] = Math.round(rVal * 255);
        data[p++] = Math.round(gVal * 255);
        data[p++] = Math.round(bVal * 255);
        data[p++] = Math.round(aVal * 255);
      }
    }
  }

  const tex = new THREE.Data3DTexture(data, side, side, side);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
const noise3DTex = build3DNoiseTexture();

// Procedural seamless cellular/lacy ocean foam texture (periodic toroidal Worley web + FBM)
function buildSeamlessFoamTexture() {
  const size = 256;
  const data = new Uint8Array(size * size * 4);

  function hash2(ix, iy, seed) {
    let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function makeSites(freq, seed) {
    const sx = new Float32Array(freq * freq);
    const sy = new Float32Array(freq * freq);
    for (let y = 0; y < freq; y++) {
      for (let x = 0; x < freq; x++) {
        const idx = y * freq + x;
        sx[idx] = x + 0.15 + 0.70 * hash2(x, y, seed);
        sy[idx] = y + 0.15 + 0.70 * hash2(x, y, seed + 17);
      }
    }
    return { freq, sx, sy };
  }

  function worleyWeb(u, v, sites) {
    const f = sites.freq;
    const px = u * f, py = v * f;
    const ix = Math.floor(px), iy = Math.floor(py);
    let d1 = 999, d2 = 999;
    for (let oy = -1; oy <= 1; oy++) {
      const cy = ((iy + oy) % f + f) % f;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ((ix + ox) % f + f) % f;
        const idx = cy * f + cx;
        const rx = (sites.sx[idx] - cx) + (ix + ox) - px;
        const ry = (sites.sy[idx] - cy) + (iy + oy) - py;
        const d = Math.hypot(rx, ry);
        if (d < d1) { d2 = d1; d1 = d; }
        else if (d < d2) { d2 = d; }
      }
    }
    const edge = d2 - d1;
    return Math.exp(-edge * edge * 36.0);
  }

  function tileValueNoise(u, v, freq, seed) {
    const px = u * freq, py = v * freq;
    const ix = Math.floor(px), iy = Math.floor(py);
    let fx = px - ix, fy = py - iy;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const x0 = ((ix % freq) + freq) % freq, x1 = (x0 + 1) % freq;
    const y0 = ((iy % freq) + freq) % freq, y1 = (y0 + 1) % freq;
    const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed);
    const c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }

  const s1 = makeSites(7, 101);
  const s2 = makeSites(13, 211);
  const s3 = makeSites(23, 307);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const wx = u + (tileValueNoise(u, v, 5, 401) - 0.5) * 0.08 + (tileValueNoise(u, v, 10, 419) - 0.5) * 0.035;
      const wy = v + (tileValueNoise(u, v, 5, 431) - 0.5) * 0.08 + (tileValueNoise(u, v, 10, 449) - 0.5) * 0.035;
      const wu = ((wx % 1) + 1) % 1;
      const wv = ((wy % 1) + 1) % 1;
      const w1 = worleyWeb(wu, wv, s1);
      const w2 = worleyWeb(wu, wv, s2);
      const w3 = worleyWeb(wu, wv, s3);
      const clumping = tileValueNoise(u, v, 4, 503) * 0.55 + tileValueNoise(u, v, 8, 521) * 0.30 + tileValueNoise(u, v, 16, 541) * 0.15;
      const lace = w1 * 0.48 + w2 * 0.34 + w3 * 0.24;
      const foam = clamp((lace * (0.40 + 0.72 * clumping) + Math.max(0, clumping - 0.62) * 0.42) * 0.98, 0, 1);
      const val = Math.round(foam * 255);
      const p = (y * size + x) * 4;
      data[p] = val; data[p + 1] = val; data[p + 2] = val; data[p + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}
const foamTex = buildSeamlessFoamTexture();

// Procedural weathered naval steel PBR textures (albedo/panel seams/grime + bump)
function buildNavalSteelTextures() {
  const size = 256;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size; colCanvas.height = size;
  const ctx = colCanvas.getContext('2d');
  ctx.fillStyle = '#b4c2d0';
  ctx.fillRect(0, 0, size, size);

  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = size; bmpCanvas.height = size;
  const bCtx = bmpCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Subtle welded armor plate grid (low-contrast naval steel, never blocky camo!)
  for (let y = 0; y < size; y += 32) {
    for (let x = 0; x < size; x += 64) {
      const shade = Math.round(192 + Math.sin(x * 0.13 + y * 0.27) * 5 + Math.cos(x * 0.05 - y * 0.17) * 4);
      ctx.fillStyle = `rgb(${shade - 4}, ${shade}, ${shade + 5})`;
      ctx.fillRect(x, y, 64, 32);
      ctx.strokeStyle = 'rgba(72, 84, 98, 0.22)';
      ctx.lineWidth = 1.0;
      ctx.strokeRect(x + 0.5, y + 0.5, 63, 31);

      bCtx.strokeStyle = '#686868';
      bCtx.lineWidth = 1.0;
      bCtx.strokeRect(x + 0.5, y + 0.5, 63, 31);
    }
  }
  // Vertical salt/rust weathering streaks
  for (let i = 0; i < 65; i++) {
    const sx = ((i * 73) % size);
    const sy = ((i * 41) % size);
    const h = 18 + (i % 5) * 14;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(130, 82, 54, 0.24)' : 'rgba(235, 244, 255, 0.14)';
    ctx.fillRect(sx, sy, 2, h);
  }

  const map = new THREE.CanvasTexture(colCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 1);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bmpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 1);
  return { map, bumpMap };
}

function buildHelideckTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#252d36';
  ctx.fillRect(0, 0, size, size);

  // Non-skid subtle speckles
  for (let i = 0; i < 600; i++) {
    const x = (i * 97) % size;
    const y = (i * 53 + Math.floor(i / 4) * 11) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Yellow outer deck border lines
  ctx.strokeStyle = 'rgba(234, 179, 8, 0.85)';
  ctx.lineWidth = 6;
  ctx.strokeRect(18, 18, size - 36, size - 36);

  // White landing circle
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.9)';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 76, 0, Math.PI * 2);
  ctx.stroke();

  // Crisp H stencil
  ctx.fillStyle = 'rgba(241, 245, 249, 0.92)';
  ctx.fillRect(92, 78, 16, 100);
  ctx.fillRect(148, 78, 16, 100);
  ctx.fillRect(92, 120, 72, 16);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildVlsDeckTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#33404e';
  ctx.fillRect(0, 0, size, size);
  const cols = 8, rows = 4;
  const pad = 12;
  const cw = (size - pad * 2) / cols;
  const ch = (size - pad * 2) / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#42505f' : '#3d4a58';
      ctx.fillRect(pad + c * cw + 2, pad + r * ch + 2, cw - 4, ch - 4);
      ctx.strokeStyle = '#182028';
      ctx.lineWidth = 2;
      ctx.strokeRect(pad + c * cw + 2, pad + r * ch + 2, cw - 4, ch - 4);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildBasaltTexture() {
  const size = 256;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size; cCanvas.height = size;
  const ctx = cCanvas.getContext('2d');
  ctx.fillStyle = '#1e2329';
  ctx.fillRect(0, 0, size, size);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = size; bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Organic dark volcanic rock strata (subtle mottled horizontal bedding, zero plaid grid!)
  for (let y = 0; y < size; y += 2) {
    const t = Math.sin(y * 0.11) * 0.5 + Math.cos(y * 0.29) * 0.35 + Math.sin(y * 0.63) * 0.15;
    const v = Math.round(178 + t * 28);
    ctx.fillStyle = `rgba(${v - 4}, ${v}, ${v + 6}, 0.85)`;
    ctx.fillRect(0, y, size, 2);
    const bv = Math.round(128 + t * 44);
    bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bCtx.fillRect(0, y, size, 2);
  }
  // Irregular weathered vertical fissures with mineral grain speckles
  for (let i = 0; i < 24; i++) {
    const bx = ((i * 53 + (i % 3) * 17) % size);
    ctx.strokeStyle = `rgba(38, 44, 52, ${(0.18 + (i % 4) * 0.06).toFixed(2)})`;
    ctx.lineWidth = 0.8 + (i % 3) * 0.5;
    ctx.beginPath();
    ctx.moveTo(bx, 0);
    for (let y = 32; y <= size; y += 32) {
      ctx.lineTo(bx + Math.sin(y * 0.05 + i * 2.1) * 7.5, y);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 900; i++) {
    const sx = (i * 97) % size;
    const sy = (i * 61 + Math.floor(i / 5) * 13) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(20, 24, 30, 0.18)' : 'rgba(220, 228, 236, 0.10)';
    ctx.fillRect(sx, sy, 2, 2);
  }

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 3);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(3, 3);
  return { map, bumpMap };
}

// Post-blit + Linear HDR copy + Volumetric fullscreen scene
const volumeScene = new THREE.Scene();
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);

const hdrCopyMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: FULLSCREEN_BLIT_VS,
  fragmentShader: HDR_COPY_FS,
  uniforms: { uSceneTex: { value: sceneRT.texture } },
  depthTest: false,
  depthWrite: false,
});
const hdrCopyMesh = new THREE.Mesh(quadGeo, hdrCopyMat);
hdrCopyMesh.frustumCulled = false;

const volCompositeMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: FULLSCREEN_BLIT_VS,
  fragmentShader: HDR_COPY_FS,
  uniforms: { uSceneTex: { value: volRT.texture } },
  transparent: true,
  premultipliedAlpha: true,
  blending: THREE.NormalBlending,
  depthTest: false,
  depthWrite: false,
});
const volCompositeMesh = new THREE.Mesh(quadGeo, volCompositeMat);
volCompositeMesh.frustumCulled = false;

const blitMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: FULLSCREEN_BLIT_VS,
  fragmentShader: FULLSCREEN_BLIT_FS,
  uniforms: {
    uSceneTex: { value: hdrRT.texture },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uExposure: { value: 1.05 },
  },
  depthTest: false,
  depthWrite: false,
});
const blitMesh = new THREE.Mesh(quadGeo, blitMat);
blitMesh.frustumCulled = false;

// ============================================================================
// Lighting & Brooding Storm-Cloud Sky Dome
// ============================================================================
const STORM_SUN_DIR = new THREE.Vector3(0.68, 0.38, -0.62).normalize();
const STORM_FOG_DENSITY = 0.00112;

const hemiLight = new THREE.HemisphereLight('#bfd6ec', '#1a2d40', 1.65);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight('#e6f0fc', 2.45);
sunLight.position.copy(STORM_SUN_DIR).multiplyScalar(380);
scene.add(sunLight);

const fillLight = new THREE.DirectionalLight('#7ea2c4', 1.35);
fillLight.position.set(-180, 110, 220);
scene.add(fillLight);

// Procedural storm-sky PMREM environment map so naval steel & wet basalt cliffs catch silver storm reflections
function buildStormEnvMap() {
  const envScene = new THREE.Scene();
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0.0, '#1a2838');
  grad.addColorStop(0.32, '#4a6278');
  grad.addColorStop(0.50, '#8ba8c4');
  grad.addColorStop(0.58, '#284258');
  grad.addColorStop(1.0, '#0a1420');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 128);
  // Bright storm break patch for metallic glints
  const rg = ctx.createRadialGradient(180, 48, 4, 180, 48, 48);
  rg.addColorStop(0, 'rgba(220,238,255,0.95)');
  rg.addColorStop(1, 'rgba(130,170,210,0.0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, 256, 128);
  const equirect = new THREE.CanvasTexture(c);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();
  return envRT.texture;
}
scene.environment = buildStormEnvMap();
scene.environmentIntensity = 0.85;

const blastPointLight = new THREE.PointLight('#ff962e', 0, 1450, 1.2);
blastPointLight.position.set(0, 28, 0);
scene.add(blastPointLight);

const sharedSkyBlastUniforms = {
  uTime: { value: 0 },
  uEye: { value: new THREE.Vector3() },
  uSunDir: { value: STORM_SUN_DIR },
  uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
  uBlastColor: { value: new THREE.Color(1.0, 0.46, 0.08) },
  uBlastIntensity: { value: 0 },
};

const skyGeo = new THREE.SphereGeometry(3200, 48, 28);
const skyMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  side: THREE.BackSide,
  depthWrite: false,
  uniforms: {
    uTime: sharedSkyBlastUniforms.uTime,
    uEye: sharedSkyBlastUniforms.uEye,
    uSunDir: sharedSkyBlastUniforms.uSunDir,
    uBlastPos: sharedSkyBlastUniforms.uBlastPos,
    uBlastColor: sharedSkyBlastUniforms.uBlastColor,
    uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
  },
  vertexShader: SKY_VS,
  fragmentShader: SKY_FS,
});
const skyDome = new THREE.Mesh(skyGeo, skyMat);
scene.add(skyDome);

// ============================================================================
// Displaced 3D Gerstner Storm Ocean Mesh (horizontal x,z + vertical y + steepness)
// ============================================================================
const SEA_SEG = 240;
const seaGeo = new THREE.PlaneGeometry(2, 2, SEA_SEG, SEA_SEG);
seaGeo.rotateX(-Math.PI / 2);

const seaPos = seaGeo.attributes.position;
const seaRestX = new Float32Array(seaPos.count);
const seaRestZ = new Float32Array(seaPos.count);
const seaFoam = new Float32Array(seaPos.count);
const seaWaveLoad = new Float32Array(seaPos.count);
const seaSteepness = new Float32Array(seaPos.count);

function warpSeaCoord(u) {
  const s = u < 0 ? -1 : 1;
  const a = Math.abs(u);
  return s * (380 * a + 2170 * a * a * a * a * a);
}
for (let i = 0; i < seaPos.count; i++) {
  const wx = warpSeaCoord(seaPos.getX(i));
  const wz = warpSeaCoord(seaPos.getZ(i));
  seaRestX[i] = wx;
  seaRestZ[i] = wz;
  seaPos.setXYZ(i, wx, 0, wz);
}
const seaFoamAttr = new THREE.BufferAttribute(seaFoam, 1);
const seaLoadAttr = new THREE.BufferAttribute(seaWaveLoad, 1);
const seaSteepAttr = new THREE.BufferAttribute(seaSteepness, 1);
seaGeo.setAttribute('aFoam', seaFoamAttr);
seaGeo.setAttribute('aWaveLoad', seaLoadAttr);
seaGeo.setAttribute('aSteepness', seaSteepAttr);

const seaMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: OCEAN_VS,
  fragmentShader: OCEAN_FS,
  uniforms: {
    uTime: sharedSkyBlastUniforms.uTime,
    uEye: sharedSkyBlastUniforms.uEye,
    uSunDir: sharedSkyBlastUniforms.uSunDir,
    uBlastPos: sharedSkyBlastUniforms.uBlastPos,
    uBlastColor: sharedSkyBlastUniforms.uBlastColor,
    uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
    uBlastRadius: { value: 60.0 },
    uWindSpeed: { value: state.windSpeed },
    uFoamTex: { value: foamTex },
    uFogDensity: { value: STORM_FOG_DENSITY },
    uRainIntensity: { value: 0.0 },
    uRainPhase: { value: 0.0 },
    uMarineAerosol: { value: 30e-6 },
  },
});
const seaMesh = new THREE.Mesh(seaGeo, seaMat);
scene.add(seaMesh);

const seaWireMat = new THREE.MeshBasicMaterial({
  color: '#38bdf8',
  wireframe: true,
  transparent: true,
  opacity: 0.20,
  depthWrite: false,
});
const seaWireMesh = new THREE.Mesh(seaGeo, seaWireMat);
seaWireMesh.position.y = 0.16;
seaWireMesh.visible = false;
seaWireMesh.renderOrder = 1;
scene.add(seaWireMesh);

// ============================================================================
// Rugged Faceted Dark Volcanic Basalt Sea-Stack Cliffs + Breaking Whitewater Surf Ring
// ============================================================================
function buildSurfRing(innerR, outerR, segs = 48, irregFn = null) {
  const geo = new THREE.BufferGeometry();
  const verts = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const ang = u * Math.PI * 2;
    const scale = irregFn ? irregFn(ang) : 1.0;
    const r0 = innerR * scale;
    const r1 = outerR * scale;
    verts.push(Math.cos(ang) * r0, 0, Math.sin(ang) * r0);
    uvs.push(u, 0);
    verts.push(Math.cos(ang) * r1, 0, Math.sin(ang) * r1);
    uvs.push(u, 1);
    if (i < segs) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const surfMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: CLIFF_SURF_VS,
  fragmentShader: CLIFF_SURF_FS,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  uniforms: {
    uTime: sharedSkyBlastUniforms.uTime,
    uFoamTex: { value: foamTex },
    uBlastColor: sharedSkyBlastUniforms.uBlastColor,
    uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
    uBlastPos: sharedSkyBlastUniforms.uBlastPos,
  },
});

function buildBasaltPeak(radius, height, seed, strataTex) {
  const geo = new THREE.CylinderGeometry(radius * 0.14, radius, height, 18, 12, false);
  const pos = geo.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const hNorm = clamp((y + height * 0.5) / height, 0, 1);
    const ang = Math.atan2(z, x);

    // Sharp faceted columnar basalt crag shaping + stepped strata ledges
    const facet = 0.72 + 0.28 * (1.0 - Math.abs(Math.sin(ang * 4.0 + seed))) + 0.18 * Math.cos(ang * 7.0 - seed * 1.3);
    const ledge = 1.0 - 0.12 * Math.pow(Math.sin(hNorm * 14.0 + seed), 4.0);
    const shear = Math.sin(hNorm * 3.1 + seed) * radius * 0.12 * hNorm;
    const taper = Math.pow(1.0 - hNorm * 0.86, 0.78);
    const rScale = facet * ledge * (hNorm > 0.92 ? 0.55 : 1.0);
    x = x * rScale + shear;
    z = z * rScale - shear * 0.45;
    if (hNorm > 0.02) {
      y += (Math.sin(ang * 5.0 + seed) * 1.8 + Math.cos(ang * 3.0 - seed) * 2.2) * hNorm * 1.35 * (0.3 + 0.7 * taper);
    } else {
      y = -height * 0.5 - 12.0; // anchor deep under deep blast troughs
    }
    pos.setXYZ(i, x, y, z);

    // Dark glistening wet basalt waterline -> weathered slate-charcoal cliff faces
    if (hNorm < 0.22) {
      c.setRGB(0.08, 0.098, 0.118);
    } else if (hNorm < 0.78) {
      const band = 0.048 * Math.sin(hNorm * 22.0 + seed);
      c.setRGB(0.17 + band, 0.185 + band, 0.21 + band);
    } else {
      c.setRGB(0.24, 0.26, 0.27);
    }
    cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const nonIndexed = geo.toNonIndexed();
  nonIndexed.computeVertexNormals();
  geo.dispose();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: strataTex.map,
    bumpMap: strataTex.bumpMap,
    bumpScale: 0.65,
    roughness: 0.82,
    metalness: 0.12,
    flatShading: true,
  });
  return new THREE.Mesh(nonIndexed, mat);
}

function buildCliffIsland() {
  const group = new THREE.Group();
  const basaltTex = buildBasaltTexture();

  // Main jagged volcanic basalt headland built from sculpted faceted ridge terrain
  const size = 148;
  const segs = 56;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x * 0.88, z * 1.15);
    const ang = Math.atan2(z, x);

    const r1 = 1.0 - Math.abs(Math.sin(x * 0.068 + z * 0.041 + 0.5));
    const r2 = 1.0 - Math.abs(Math.cos(x * 0.135 - z * 0.098 - 0.8));
    const r3 = 1.0 - Math.abs(Math.sin(x * 0.24 + z * 0.21 + 1.4));
    const crag = Math.pow(r1, 2.1) * 14.5 + Math.pow(r2, 2.2) * 8.4 + Math.pow(r3, 1.8) * 3.2;

    const asym = 1.0 + 0.22 * Math.sin(ang * 3.0 + 0.4) + 0.16 * Math.cos(ang * 5.0 - 0.9);
    const mask = clamp(1.0 - smoothstep(10, 56 * asym, r), 0, 1);
    const plateauSteep = Math.pow(mask, 0.72); // sheer dark volcanic cliff walls!
    const strataStep = Math.floor(crag / 3.8) * 0.65;
    const skirtDrop = smoothstep(46, 68, r) * 26.0;
    const y = -8.0 - skirtDrop + (24.0 + crag + strataStep) * plateauSteep;
    pos.setY(i, y);

    if (y < 3.0) {
      c.setRGB(0.08, 0.10, 0.12); // wet dark basalt waterline apron
    } else if (y < 16.0) {
      const band = 0.05 * Math.sin(y * 1.65);
      c.setRGB(0.20 + band, 0.22 + band, 0.25 + band);
    } else {
      const t = clamp((y - 16.0) / 18.0, 0, 1);
      c.setRGB(0.26 + 0.08 * t, 0.28 + 0.08 * t, 0.30 + 0.06 * t);
    }
    cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  const facetedGeo = geo.toNonIndexed();
  facetedGeo.computeVertexNormals();
  geo.dispose();

  const cliffMesh = new THREE.Mesh(
    facetedGeo,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: basaltTex.map,
      bumpMap: basaltTex.bumpMap,
      bumpScale: 0.78,
      roughness: 0.78,
      metalness: 0.10,
      flatShading: true,
    })
  );
  group.add(cliffMesh);

  // Two dramatic detached sharp basalt sea-stack spires rising straight from the surf
  const stack1 = buildBasaltPeak(13.5, 34, 1.7, basaltTex);
  stack1.position.set(44, 9.0, 18);
  group.add(stack1);

  const stack2 = buildBasaltPeak(9.5, 25, 4.3, basaltTex);
  stack2.position.set(56, 5.5, -14);
  group.add(stack2);

  // Animated breaking whitewater surf rings hugging headland and sea-stack bases
  const mainSurf = new THREE.Mesh(
    buildSurfRing(28, 56, 64, (a) => 1.0 + 0.18 * Math.sin(a * 3.0 + 0.4) + 0.12 * Math.cos(a * 5.0 - 0.9)),
    surfMat
  );
  mainSurf.position.y = 0.45;
  group.add(mainSurf);

  const stackSurf1 = new THREE.Mesh(buildSurfRing(9.5, 21, 32), surfMat);
  stackSurf1.position.set(44, 0.45, 18);
  group.add(stackSurf1);

  const stackSurf2 = new THREE.Mesh(buildSurfRing(6.8, 16, 28), surfMat);
  stackSurf2.position.set(56, 0.45, -14);
  group.add(stackSurf2);

  // Target landing ring (hidden unless Land surface mode is active!)
  const deckMesh = new THREE.Mesh(
    new THREE.RingGeometry(5.2, 6.8, 36).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#fb923c', transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })
  );
  deckMesh.position.y = 26.5;
  deckMesh.visible = false;
  group.add(deckMesh);

  group.position.set(-116, 0, -58);
  return { group, cliffMesh, deckMesh, mainSurf, stackSurf1, stackSurf2 };
}
const cliff = buildCliffIsland();
scene.add(cliff.group);

// ============================================================================
// Proving-Range Land Scene (GPU 16-Crater Displacement, Scorch/Embers, Landmarks)
// Single declarative heightfield: evaluateTerrainBaseHeight(x, z)
// ============================================================================
const landCraters = new LandCraterField();
const craterPosRadArr = Array.from({ length: LAND_CRATER_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
const craterShapeArr = Array.from({ length: LAND_CRATER_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
const craterEmberArr = Array.from({ length: LAND_CRATER_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));

function buildConcreteTexture() {
  const size = 256;
  const rng = createSeededRng(4411);
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size; cCanvas.height = size;
  const ctx = cCanvas.getContext('2d');
  ctx.fillStyle = '#5c5a55';
  ctx.fillRect(0, 0, size, size);
  const bCanvas = document.createElement('canvas');
  bCanvas.width = size; bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  for (let i = 0; i < 1600; i++) {
    const x = Math.floor(rng() * size);
    const y = Math.floor(rng() * size);
    const s = 1 + Math.floor(rng() * 3);
    const shade = 78 + Math.floor(rng() * 36);
    ctx.fillStyle = `rgba(${shade}, ${shade - 2}, ${shade - 6}, 0.25)`;
    ctx.fillRect(x, y, s, s);
    const b = 104 + Math.floor(rng() * 48);
    bCtx.fillStyle = `rgb(${b},${b},${b})`;
    bCtx.fillRect(x, y, s, s);
  }
  ctx.strokeStyle = 'rgba(32, 30, 28, 0.35)';
  ctx.lineWidth = 2;
  for (let y = 0; y < size; y += 64) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(size, y); ctx.stroke();
    bCtx.strokeStyle = '#585858';
    bCtx.beginPath(); bCtx.moveTo(0, y); bCtx.lineTo(size, y); bCtx.stroke();
  }
  for (let x = 0; x < size; x += 128) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, size); ctx.stroke();
    bCtx.beginPath(); bCtx.moveTo(x, 0); bCtx.lineTo(x, size); bCtx.stroke();
  }
  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 2);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 2);
  return { map, bumpMap };
}

function warpTerrainCoord(u) {
  const s = u < 0 ? -1 : 1;
  const a = Math.abs(u);
  return s * (165 * a + 365 * a * a * a);
}

const OBSTACLE_CAPACITY = 8;
const landObstacleVec4s = Array.from({ length: OBSTACLE_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
let landObstacleCount = 0;
const landObstacleBoxes = []; // OBB list shared with SparkSystem ricochet physics
const seaObstacleVec4s = Array.from({ length: OBSTACLE_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));

function registerLandObstacle(x, y, z, halfX, halfY, halfZ, yaw, radius, restitution = 0.42) {
  if (landObstacleVec4s.length > landObstacleCount) {
    landObstacleVec4s[landObstacleCount].set(x, y, z, radius);
    landObstacleCount++;
  }
  landObstacleBoxes.push({
    center: [x, y, z],
    halfExtents: [halfX, halfY, halfZ],
    yaw,
    restitution,
  });
}

function buildContainerTexture(baseHex, rustHex, codeLabel) {
  const w = 256, h = 128;
  const rng = createSeededRng(codeLabel.charCodeAt(0) * 131 + codeLabel.charCodeAt(codeLabel.length - 1) * 97);
  const cCanvas = document.createElement('canvas');
  cCanvas.width = w; cCanvas.height = h;
  const ctx = cCanvas.getContext('2d');
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = w; bCanvas.height = h;
  const bCtx = bCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, w, h);

  // Corrugated steel vertical ribs (classic ISO shipping container relief)
  for (let x = 6; x < w - 6; x += 8) {
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(x, 12, 3, h - 24);
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    ctx.fillRect(x + 3, 12, 2, h - 24);
    bCtx.fillStyle = '#383838';
    bCtx.fillRect(x, 12, 3, h - 24);
    bCtx.fillStyle = '#d4d4d4';
    bCtx.fillRect(x + 3, 12, 3, h - 24);
  }
  // Top & bottom structural rail beams + corner castings
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.fillRect(0, 0, w, 12);
  ctx.fillRect(0, h - 12, w, 12);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(0, 12, w, 2);
  // Dirt splash band at ground contact & corner rust patches
  const dirt = ctx.createLinearGradient(0, h - 34, 0, h);
  dirt.addColorStop(0, 'rgba(38,30,22,0)');
  dirt.addColorStop(1, 'rgba(32,24,18,0.62)');
  ctx.fillStyle = dirt;
  ctx.fillRect(0, h - 34, w, 34);
  for (let i = 0; i < 42; i++) {
    const px = rng() * w;
    const py = rng() > 0.35 ? h - 28 + rng() * 26 : rng() * 22;
    ctx.fillStyle = rustHex;
    ctx.globalAlpha = 0.16 + rng() * 0.24;
    ctx.fillRect(px, py, 3 + rng() * 9, 2 + rng() * 8);
  }
  ctx.globalAlpha = 1.0;
  // Crisp stenciled range target ID
  ctx.fillStyle = 'rgba(235, 232, 224, 0.72)';
  ctx.font = 'bold 16px monospace';
  ctx.fillText(codeLabel, 24, 38);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bCanvas);
  return { map, bumpMap };
}

function buildConcreteWallTexture() {
  const size = 256;
  const rng = createSeededRng(8821);
  const cCanvas = document.createElement('canvas');
  cCanvas.width = size; cCanvas.height = size;
  const ctx = cCanvas.getContext('2d');
  ctx.fillStyle = '#5f5c56';
  ctx.fillRect(0, 0, size, size);
  const bCanvas = document.createElement('canvas');
  bCanvas.width = size; bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  // Precast panel seams + formwork tie holes
  for (let y = 0; y < size; y += 64) {
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, y, size, 2);
    bCtx.fillStyle = '#404040';
    bCtx.fillRect(0, y, size, 3);
  }
  for (let x = 0; x < size; x += 64) {
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(x, 0, 2, size);
    bCtx.fillStyle = '#484848';
    bCtx.fillRect(x, 0, 2, size);
    for (let y = 32; y < size; y += 64) {
      ctx.fillStyle = 'rgba(20,18,16,0.55)';
      ctx.beginPath(); ctx.arc(x + 14, y, 2.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x + 50, y, 2.2, 0, Math.PI * 2); ctx.fill();
    }
  }
  // Rain streaks & blast dust darkening along base
  for (let i = 0; i < 90; i++) {
    const sx = rng() * size;
    const len = 18 + rng() * 68;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(26,24,20,0.18)' : 'rgba(130,122,110,0.12)';
    ctx.fillRect(sx, 0, 2 + rng() * 4, len);
  }
  const baseGrad = ctx.createLinearGradient(0, size * 0.55, 0, size);
  baseGrad.addColorStop(0, 'rgba(34,26,18,0)');
  baseGrad.addColorStop(1, 'rgba(24,18,14,0.58)');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, size * 0.55, size, size * 0.45);
  for (let i = 0; i < 1600; i++) {
    const shade = 72 + Math.floor(rng() * 44);
    ctx.fillStyle = `rgba(${shade},${shade - 2},${shade - 5},0.16)`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }
  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 1);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 1);
  return { map, bumpMap };
}

function buildProvingRangeTerrain() {
  const group = new THREE.Group();
  const segs = 136;
  const geo = new THREE.PlaneGeometry(2, 2, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const wx = warpTerrainCoord(pos.getX(i));
    const wz = warpTerrainCoord(pos.getZ(i));
    const wy = evaluateTerrainBaseHeight(wx, wz);
    const n = evaluateTerrainBaseNormal(wx, wz);
    pos.setXYZ(i, wx, wy, wz);
    norm.setXYZ(i, n.x, n.y, n.z);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: TERRAIN_PRO_VS,
    fragmentShader: TERRAIN_PRO_FS,
    uniforms: {
      uTime: sharedSkyBlastUniforms.uTime,
      uEye: sharedSkyBlastUniforms.uEye,
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uBlastPos: sharedSkyBlastUniforms.uBlastPos,
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uBlastRadius: { value: 60.0 },
      uFogDensity: { value: STORM_FOG_DENSITY },
      uRainIntensity: { value: 0.0 },
      uMarineAerosol: { value: 30e-6 },
      uCraterPosRad: { value: craterPosRadArr },
      uCraterShape: { value: craterShapeArr },
      uCraterEmber: { value: craterEmberArr },
      uCraterCount: { value: 0 },
      uMachOrigin: { value: new THREE.Vector3(0, 0, 0) },
      uMachFront: { value: new THREE.Vector2(0, 1) },
      uObstacles: { value: landObstacleVec4s },
      uObstacleCount: { value: 0 },
    },
  });

  const terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.receiveShadow = false;
  group.add(terrainMesh);

  // Landmarks group (toggleable via Landmarks switch for clean silhouettes & scale truth)
  const landmarks = new THREE.Group();
  const concreteTex = buildConcreteWallTexture();
  const basaltTex = buildBasaltTexture();
  const containerTexA = buildContainerTexture('#465259', '#6e3f27', 'RNG-02');
  const containerTexB = buildContainerTexture('#644636', '#3d251a', 'TGT-04');
  const concreteMat = new THREE.MeshStandardMaterial({
    color: '#88837b',
    map: concreteTex.map,
    bumpMap: concreteTex.bumpMap,
    bumpScale: 0.36,
    roughness: 0.88,
    metalness: 0.05,
  });
  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: '#2d333b',
    bumpMap: concreteTex.bumpMap,
    bumpScale: 0.12,
    roughness: 0.42,
    metalness: 0.76,
  });
  const paintedContainerMatA = new THREE.MeshStandardMaterial({
    color: '#b8c0c4',
    map: containerTexA.map,
    bumpMap: containerTexA.bumpMap,
    bumpScale: 0.42,
    roughness: 0.64,
    metalness: 0.44,
  });
  const paintedContainerMatB = new THREE.MeshStandardMaterial({
    color: '#c2b6ae',
    map: containerTexB.map,
    bumpMap: containerTexB.bumpMap,
    bumpScale: 0.42,
    roughness: 0.68,
    metalness: 0.38,
  });
  const hazardMat = new THREE.MeshStandardMaterial({
    color: '#c27a2c',
    roughness: 0.56,
    metalness: 0.18,
  });

  // 0) Near-field reinforced-concrete blast baffle wall at (-24, h, 10) facing ground zero
  //    Provides immediate visible shockwave diffraction, shadow cone, Mach curl & spark ricochet!
  const wx = -24, wz = 10;
  const wy = evaluateTerrainBaseHeight(wx, wz);
  const wYaw = Math.atan2(-wx, -wz);
  const baffle = new THREE.Group();
  const wallShape = new THREE.Shape();
  wallShape.moveTo(-7.2, -0.85);
  wallShape.lineTo(7.2, -0.85);
  wallShape.lineTo(7.2, 0.85);
  wallShape.lineTo(-7.2, 0.85);
  wallShape.closePath();
  const wallGeo = new THREE.ExtrudeGeometry(wallShape, {
    depth: 5.4, bevelEnabled: true, bevelThickness: 0.24, bevelSize: 0.22, bevelSegments: 2,
  });
  wallGeo.rotateX(-Math.PI / 2);
  const wallBody = new THREE.Mesh(wallGeo, concreteMat);
  wallBody.position.y = -0.3;
  baffle.add(wallBody);
  // Slanted rear concrete buttresses (3x)
  const buttGeo = new THREE.BoxGeometry(0.95, 4.6, 2.5);
  for (const ox of [-5.2, 0.0, 5.2]) {
    const butt = new THREE.Mesh(buttGeo, concreteMat);
    butt.position.set(ox, 1.9, -1.65);
    butt.rotation.x = 0.32;
    baffle.add(butt);
  }
  // Steel hazard coping bar along crest
  const cope = new THREE.Mesh(new THREE.BoxGeometry(14.6, 0.28, 1.95), darkSteelMat);
  cope.position.y = 5.3;
  baffle.add(cope);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(14.2, 0.42, 0.08), hazardMat);
  stripe.position.set(0, 4.6, 1.07);
  baffle.add(stripe);
  baffle.position.set(wx, wy, wz);
  baffle.rotation.y = wYaw;
  landmarks.add(baffle);
  registerLandObstacle(wx, wy + 2.6, wz, 7.4, 2.9, 1.25, wYaw, 6.4, 0.48);

  // 1) Low beveled reinforced-concrete observation bunker at (-68, h, -42)
  const bx = -68, bz = -42;
  const by = evaluateTerrainBaseHeight(bx, bz);
  const bYaw = Math.atan2(-bx, -bz);
  const bunker = new THREE.Group();
  const bunkBodyShape = new THREE.Shape();
  bunkBodyShape.moveTo(-7.5, -4.5);
  bunkBodyShape.lineTo(7.5, -4.5);
  bunkBodyShape.lineTo(7.5, 4.5);
  bunkBodyShape.lineTo(-7.5, 4.5);
  bunkBodyShape.closePath();
  const bunkGeo = new THREE.ExtrudeGeometry(bunkBodyShape, {
    depth: 3.4, bevelEnabled: true, bevelThickness: 0.38, bevelSize: 0.35, bevelSegments: 2,
  });
  bunkGeo.rotateX(-Math.PI / 2);
  const bunkBody = new THREE.Mesh(bunkGeo, concreteMat);
  bunkBody.position.y = -0.8;
  const roofLipGeo = new THREE.ExtrudeGeometry(bunkBodyShape, {
    depth: 0.55, bevelEnabled: true, bevelThickness: 0.16, bevelSize: 0.18, bevelSegments: 2,
  });
  roofLipGeo.rotateX(-Math.PI / 2);
  const roofLip = new THREE.Mesh(roofLipGeo, concreteMat);
  roofLip.scale.set(1.06, 1.0, 1.08);
  roofLip.position.y = 2.75;
  const slitGlass = new THREE.Mesh(
    new THREE.BoxGeometry(10.6, 0.72, 0.25),
    new THREE.MeshStandardMaterial({ color: '#0b1117', roughness: 0.14, metalness: 0.88 })
  );
  slitGlass.position.set(0, 1.95, 4.78);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.26, 1.05), darkSteelMat);
  visor.position.set(0, 2.45, 5.05);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 6.2, 8), darkSteelMat);
  mast.position.set(-5.2, 6.0, -2.5);
  const beacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.24, 10, 8),
    new THREE.MeshBasicMaterial({ color: '#ff5722' })
  );
  beacon.position.set(-5.2, 9.2, -2.5);
  bunker.add(bunkBody, roofLip, slitGlass, visor, mast, beacon);
  bunker.position.set(bx, by, bz);
  bunker.rotation.y = bYaw;
  landmarks.add(bunker);
  registerLandObstacle(bx, by + 1.8, bz, 7.9, 2.3, 4.9, bYaw, 8.2, 0.42);

  // 2) Steel lattice radar mast & rotating dish at (74, h, -36)
  const rx = 74, rz = -36;
  const ry = evaluateTerrainBaseHeight(rx, rz);
  const radarTower = new THREE.Group();
  const basePad = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.8, 1.6, 8), concreteMat);
  basePad.position.y = -0.1;
  radarTower.add(basePad);
  const legGeo = new THREE.CylinderGeometry(0.16, 0.24, 21.0, 6);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI * 0.5 + Math.PI * 0.25;
    const leg = new THREE.Mesh(legGeo, darkSteelMat);
    leg.position.set(Math.cos(a) * 1.35, 10.6, Math.sin(a) * 1.35);
    leg.rotation.z = Math.cos(a) * 0.065;
    leg.rotation.x = -Math.sin(a) * 0.065;
    radarTower.add(leg);
  }
  for (let tier = 0; tier < 4; tier++) {
    const h = 3.6 + tier * 4.5;
    const s = 2.6 - tier * 0.36;
    const brace = new THREE.Mesh(new THREE.BoxGeometry(s, 0.18, s), darkSteelMat);
    brace.position.y = h;
    radarTower.add(brace);
  }
  const deck = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 0.35, 10), darkSteelMat);
  deck.position.y = 20.9;
  radarTower.add(deck);
  const radarHead = new THREE.Group();
  radarHead.position.y = 22.1;
  const dishPedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.65, 1.6, 10), darkSteelMat);
  const dishBar = new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.15, 0.42), paintedContainerMatA);
  dishBar.position.y = 1.05;
  const dishLight = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), new THREE.MeshBasicMaterial({ color: '#ff7043' }));
  dishLight.position.set(0, 1.95, 0);
  radarHead.add(dishPedestal, dishBar, dishLight);
  radarTower.add(radarHead);
  radarTower.position.set(rx, ry, rz);
  landmarks.add(radarTower);
  registerLandObstacle(rx, ry + 5.0, rz, 2.4, 10.0, 2.4, 0.0, 4.0, 0.55);

  // 3) Target steel ISO containers & near-field blast shield container (real 12m/6m scale cues)
  const containerDefs = [
    { x: 26, z: 12, rot: -0.44, len: 11.2, mat: paintedContainerMatB, r: 5.5 },
    { x: -36, z: 26, rot: 0.42, len: 11.2, mat: paintedContainerMatA, r: 5.4 },
    { x: 44, z: -12, rot: -0.78, len: 11.2, mat: paintedContainerMatA, r: 5.4 },
    { x: 26, z: -48, rot: 1.08, len: 6.2, mat: paintedContainerMatB, r: 3.4 },
  ];
  for (const cd of containerDefs) {
    const ch = evaluateTerrainBaseHeight(cd.x, cd.z);
    const box = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.7, cd.len), cd.mat);
    box.position.set(cd.x, ch + 1.05, cd.z);
    box.rotation.y = cd.rot;
    landmarks.add(box);
    registerLandObstacle(cd.x, ch + 1.35, cd.z, 1.35, 1.4, cd.len * 0.5, cd.rot, cd.r, 0.52);
  }
  mat.uniforms.uObstacleCount.value = landObstacleCount;

  // Range bollards marking 32m pad edge and 60m corridor
  const bollardGeo = new THREE.CylinderGeometry(0.26, 0.32, 2.2, 8);
  const bollardRng = createSeededRng(707);
  for (const rad of [33.5, 62.0]) {
    const count = rad < 40 ? 8 : 12;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + 0.18;
      const px = Math.cos(a) * rad;
      const pz = Math.sin(a) * rad;
      const py = evaluateTerrainBaseHeight(px, pz);
      const b = new THREE.Mesh(bollardGeo, i % 2 === 0 ? hazardMat : darkSteelMat);
      b.position.set(px, py + 0.85 + (bollardRng() - 0.5) * 0.08, pz);
      landmarks.add(b);
    }
  }

  // 4) Instanced faceted volcanic basalt boulders seated on terrain (1 draw call)
  const rockRng = createSeededRng(99173);
  const rockGeo = new THREE.IcosahedronGeometry(1.0, 1);
  const rp = rockGeo.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const vx = rp.getX(i), vy = rp.getY(i), vz = rp.getZ(i);
    const n = 0.78 + 0.34 * Math.abs(Math.sin(vx * 3.1 + vy * 2.4 - vz * 2.7));
    rp.setXYZ(i, vx * n * 1.15, vy * n * 0.72, vz * n);
  }
  const rockNonIdx = rockGeo.toNonIndexed();
  rockNonIdx.computeVertexNormals();
  rockGeo.dispose();
  const rockMat = new THREE.MeshStandardMaterial({
    color: '#4c4640',
    map: basaltTex.map,
    bumpMap: basaltTex.bumpMap,
    bumpScale: 0.6,
    roughness: 0.88,
    metalness: 0.06,
    flatShading: true,
  });
  const ROCK_COUNT = 84;
  const rockInst = new THREE.InstancedMesh(rockNonIdx, rockMat, ROCK_COUNT);
  const dummy = new THREE.Object3D();
  let placed = 0;
  let attempts = 0;
  while (placed < ROCK_COUNT && attempts < 400) {
    attempts++;
    const ang = rockRng() * Math.PI * 2;
    const dist = 39 + Math.pow(rockRng(), 0.78) * 195;
    const px = Math.cos(ang) * dist;
    const pz = Math.sin(ang) * dist;
    // Keep clear of bunker, radar tower, and gravel access track
    if (Math.hypot(px - bx, pz - bz) < 16 || Math.hypot(px - rx, pz - rz) < 12 || Math.hypot(px - wx, pz - wz) < 14) continue;
    if (px < -12 && px > -150 && Math.abs(pz + 0.62 * px) < 9.5) continue;
    const py = evaluateTerrainBaseHeight(px, pz);
    const sx = 1.1 + Math.pow(rockRng(), 1.6) * 5.2;
    const sy = sx * (0.55 + rockRng() * 0.55);
    const sz = sx * (0.75 + rockRng() * 0.50);
    dummy.position.set(px, py + sy * 0.22 - 0.35, pz);
    dummy.rotation.set(rockRng() * 0.45, rockRng() * Math.PI * 2, rockRng() * 0.45);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    rockInst.setMatrixAt(placed, dummy.matrix);
    placed++;
  }
  rockInst.count = placed;
  rockInst.instanceMatrix.needsUpdate = true;
  landmarks.add(rockInst);

  group.add(landmarks);
  group.visible = false;
  return { group, terrainMesh, terrainMat: mat, landmarks, radarHead };
}
const landRange = buildProvingRangeTerrain();
scene.add(landRange.group);

function syncCraterUniforms(primaryMachOrigin, primaryMachFront) {
  const tu = landRange.terrainMat.uniforms;
  let activeN = 0;
  for (let i = 0; i < LAND_CRATER_CAPACITY; i++) {
    const c = landCraters.craters[i];
    if (!c.active) {
      craterPosRadArr[i].set(0, 0, 0, 0);
      craterShapeArr[i].set(0, 0, 0, 0);
      craterEmberArr[i].set(0, 0, 0, 0);
      continue;
    }
    const exc = smoothstep(0.0, 0.11, c.age);
    const cool = Math.exp(-c.age / Math.max(0.5, c.emberDecaySec));
    const ember = clamp(c.emberStrength * cool * smoothstep(0.01, 0.08, c.age), 0, 1.5);
    const scorch = clamp(c.scorchStrength * smoothstep(0.02, 0.18, c.age), 0, 1.5);
    craterPosRadArr[i].set(c.x, c.z, c.apparentRadius, c.depth);
    craterShapeArr[i].set(c.rimHeight, c.scorchRadius, exc, c.seed);
    craterEmberArr[i].set(scorch, ember, c.warheadWireId, 1.0);
    activeN++;
  }
  tu.uCraterCount.value = activeN;
  if (primaryMachOrigin) {
    tu.uMachOrigin.value.copy(primaryMachOrigin);
    tu.uMachFront.value.copy(primaryMachFront);
  } else {
    tu.uMachOrigin.value.set(0, 0, 0);
  }
}

// ============================================================================
// Ballistic Ejecta Curtain & GPU-Instanced Rock / Soil / Slag Debris
// ============================================================================
const activeEjecta = [];
const ejectaCurtainGeo = new THREE.CylinderGeometry(1.58, 0.72, 1.0, 48, 3, true);
ejectaCurtainGeo.translate(0, 0.5, 0);

const sharedDebrisGeo = (() => {
  const g = new THREE.IcosahedronGeometry(0.55, 0);
  const p = g.attributes.position;
  const rng = createSeededRng(31415);
  for (let i = 0; i < p.count; i++) {
    const s = 0.72 + rng() * 0.52;
    p.setXYZ(i, p.getX(i) * s, p.getY(i) * s * 0.78, p.getZ(i) * s);
  }
  const nonIdx = g.toNonIndexed();
  nonIdx.computeVertexNormals();
  g.dispose();
  return nonIdx;
})();

function spawnLandEjectaAndDebris(point, typeId, radius, surface, incomingDir, seedValue) {
  const pal = surfacePlumePalette(typeId, surface);
  if (surface === SurfaceKind.Land) {
    const isNuc = typeId === 'nuclear';
    const isJet = typeId === 'focused';
    const isInc = typeId === 'incendiary';
    const isThermo = typeId === 'thermobaric';
    const life = isNuc ? 4.2 : isJet ? 2.1 : isThermo ? 2.8 : isInc ? 1.8 : 2.5;
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: EJECTA_CURTAIN_PRO_VS,
      fragmentShader: EJECTA_CURTAIN_PRO_FS,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: sharedSkyBlastUniforms.uTime,
        uLifeFrac: { value: 0.0 },
        uStrength: { value: pal.debrisGain },
        uDustColor: { value: new THREE.Color(...pal.baseSurgeDust) },
        uEmberColor: { value: new THREE.Color(...pal.emberTint) },
        uHeat: { value: pal.debrisHeat },
        uFoamTex: { value: foamTex },
        uBlastColor: sharedSkyBlastUniforms.uBlastColor,
        uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
        uSeed: { value: seedValue },
      },
    });
    const mesh = new THREE.Mesh(ejectaCurtainGeo, mat);
    mesh.position.set(point.x, point.y - 0.5, point.z);
    mesh.renderOrder = 3;
    scene.add(mesh);
    activeEjecta.push({ kind: 'curtain', typeId, radius, age: 0, life, mesh, mat });
  }

  // GPU-instanced ballistic debris clods / basalt boulders / hot slag shards
  const airMode = surface === SurfaceKind.Air;
  const isSmallSub = !airMode && radius < 14.0 && typeId === 'he';
  const count = airMode ? 48 : isSmallSub ? 42 : typeId === 'nuclear' ? 160 : typeId === 'focused' ? 110 : typeId === 'he' ? 110 : typeId === 'incendiary' ? 80 : 96;
  const rng = createSeededRng(Math.floor(seedValue * 997) + 17);
  const origins = new Float32Array(count * 3);
  const vels = new Float32Array(count * 3);
  const metas = new Float32Array(count * 4);
  const spins = new Float32Array(count * 4);
  const ejState = evaluateEjectaCurtainState(typeId, 0.2, radius);
  const incNorm = incomingDir ? incomingDir.clone().normalize() : new THREE.Vector3(0.45, -0.78, 0.43).normalize();
  const surfNorm = surface === SurfaceKind.Land
    ? (() => {
        const n = evaluateTerrainBaseNormal(point.x, point.z);
        return new THREE.Vector3(n.x, n.y, n.z).normalize();
      })()
    : new THREE.Vector3(0, 1, 0);
  // Reflected ricochet axis for Land FocusedJet (forward along surface, never shooting back up sky!)
  const reflAxis = incNorm.clone().reflect(surfNorm);
  reflAxis.y = Math.max(0.38, reflAxis.y);
  reflAxis.normalize();
  const isJet = typeId === 'focused';
  const isNuc = typeId === 'nuclear';

  for (let i = 0; i < count; i++) {
    const a = rng() * Math.PI * 2;
    const spreadR = airMode ? 1.5 : (isNuc ? 16.0 : radius * 0.28) * Math.sqrt(rng());
    origins[i * 3] = point.x + Math.cos(a) * spreadR;
    origins[i * 3 + 1] = point.y + (airMode ? (rng() - 0.5) * 3.0 : 0.8 + rng() * 1.4);
    origins[i * 3 + 2] = point.z + Math.sin(a) * spreadR;

    const speed = ejState.debrisSpeedMps * (0.48 + 0.96 * rng());
    let dx, dy, dz;
    if (airMode && isJet) {
      if (rng() < 0.72) {
        const cone = 0.08 + 0.24 * rng();
        const tmp = incNorm.clone().add(new THREE.Vector3(Math.cos(a) * cone, (rng() - 0.5) * cone, Math.sin(a) * cone)).normalize();
        dx = tmp.x; dy = tmp.y; dz = tmp.z;
      } else {
        const elev = (rng() - 0.5) * 0.45;
        dx = Math.cos(a) * Math.cos(elev); dy = Math.sin(elev); dz = Math.sin(a) * Math.cos(elev);
      }
    } else if (airMode) {
      const u = rng() * 2 - 1;
      const h = Math.sqrt(Math.max(0, 1 - u * u));
      dx = Math.cos(a) * h; dy = u; dz = Math.sin(a) * h;
    } else if (isJet) {
      const cone = 0.24 + 0.52 * rng();
      const tmp = new THREE.Vector3(Math.cos(a) * cone, 0.34 + rng() * 0.42, Math.sin(a) * cone).addScaledVector(reflAxis, 0.78).normalize();
      dx = tmp.x; dy = tmp.y; dz = tmp.z;
    } else {
      const elev = (0.58 + 0.58 * rng());
      const horiz = Math.cos(elev);
      dx = Math.cos(a) * horiz; dy = Math.sin(elev); dz = Math.sin(a) * horiz;
    }
    vels[i * 3] = dx * speed;
    vels[i * 3 + 1] = dy * speed;
    vels[i * 3 + 2] = dz * speed;

    const hotPick = rng() < pal.debrisHeat ? (0.62 + 0.38 * rng()) : (rng() * 0.14);
    const scaleBase = airMode ? 0.35 : isNuc ? 1.55 : isJet ? 0.72 : 0.85;
    metas[i * 4] = rng() * 0.08;
    metas[i * 4 + 1] = (isNuc ? 3.8 : 2.2) + rng() * 2.2;
    metas[i * 4 + 2] = scaleBase * (0.48 + Math.pow(rng(), 1.8) * 1.45);
    metas[i * 4 + 3] = hotPick;

    const ax = rng() * 2 - 1, ay = rng() * 2 - 1, az = rng() * 2 - 1;
    const al = Math.hypot(ax, ay, az) || 1;
    spins[i * 4] = ax / al; spins[i * 4 + 1] = ay / al; spins[i * 4 + 2] = az / al;
    spins[i * 4 + 3] = 2.5 + rng() * 9.5;
  }

  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = sharedDebrisGeo.index;
  instGeo.attributes.position = sharedDebrisGeo.attributes.position;
  instGeo.attributes.normal = sharedDebrisGeo.attributes.normal;
  instGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 3));
  instGeo.setAttribute('aVel', new THREE.InstancedBufferAttribute(vels, 3));
  instGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(metas, 4));
  instGeo.setAttribute('aSpin', new THREE.InstancedBufferAttribute(spins, 4));
  instGeo.instanceCount = count;

  const debMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: DEBRIS_PRO_VS,
    fragmentShader: DEBRIS_PRO_FS,
    uniforms: {
      uAge: { value: 0.0 },
      uGravity: { value: 26.0 },
      uDrag: { value: airMode ? 0.55 : 0.34 },
      uFloorY: { value: point.y },
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uBaseColor: { value: new THREE.Color(...(airMode ? [0.18, 0.20, 0.23] : [0.22, 0.17, 0.13])) },
      uEmberColor: { value: new THREE.Color(...pal.emberTint) },
      uBlastPos: sharedSkyBlastUniforms.uBlastPos,
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uAirMode: { value: airMode ? 1.0 : 0.0 },
    },
  });
  const debMesh = new THREE.Mesh(instGeo, debMat);
  debMesh.frustumCulled = false;
  scene.add(debMesh);
  activeEjecta.push({ kind: 'debris', age: 0, life: isNuc ? 6.5 : 4.8, mesh: debMesh, geo: instGeo, mat: debMat });

  while (activeEjecta.length > 18) {
    const old = activeEjecta.shift();
    scene.remove(old.mesh);
    if (old.geo) old.geo.dispose();
    old.mat.dispose();
  }
}

// ============================================================================
// Real Military Warship: US Navy DDG-51 USS Arleigh Burke (.glb, CC-BY 4.0)
// Normalized 1:1 metric scale (153.77m LOA, bow +Z, waterline Y=0), scaled to
// 86.1m (0.56×) for dramatic framing beside the 220m nuclear blast wave train.
// Procedural fallback renders only if GLB fetch is unavailable (e.g. file://).
// ============================================================================
const SHIP_GLB_URL = './assets/models/warship-destroyer.glb';
const SHIP_GLB_SCALE = 0.56;
const SHIP_HALF_LEN = 42.0;
const SHIP_HALF_BEAM = 6.4;

function buildFallbackVesselHull() {
  const g = new THREE.Group();
  const steelTex = buildNavalSteelTextures();
  const heliTex = buildHelideckTexture();
  const vlsTex = buildVlsDeckTexture();

  const hullMat = new THREE.MeshStandardMaterial({
    color: '#4e5f72',
    map: steelTex.map,
    bumpMap: steelTex.bumpMap,
    bumpScale: 0.14,
    roughness: 0.58,
    metalness: 0.24,
  });
  const superMat = new THREE.MeshStandardMaterial({
    color: '#5f7185',
    map: steelTex.map,
    bumpMap: steelTex.bumpMap,
    bumpScale: 0.10,
    roughness: 0.54,
    metalness: 0.22,
  });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: '#2b3542',
    roughness: 0.45,
    metalness: 0.45,
  });
  const deckMat = new THREE.MeshStandardMaterial({
    color: '#3c4856',
    roughness: 0.80,
    metalness: 0.14,
  });
  const bootMat = new THREE.MeshStandardMaterial({
    color: '#5c2320',
    roughness: 0.65,
    metalness: 0.15,
  });
  const radarMat = new THREE.MeshStandardMaterial({
    color: '#7e8fa3',
    roughness: 0.42,
    metalness: 0.46,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#0c141d',
    emissive: '#ffb86c',
    emissiveIntensity: 0.45,
    roughness: 0.12,
    metalness: 0.85,
  });

  const hullShape = new THREE.Shape();
  hullShape.moveTo(0, 34.5);
  hullShape.lineTo(3.4, 24.5);
  hullShape.lineTo(5.6, 13.5);
  hullShape.lineTo(6.3, 1.0);
  hullShape.lineTo(6.1, -18.0);
  hullShape.lineTo(5.2, -29.5);
  hullShape.lineTo(4.4, -31.5);
  hullShape.lineTo(-4.4, -31.5);
  hullShape.lineTo(-5.2, -29.5);
  hullShape.lineTo(-6.1, -18.0);
  hullShape.lineTo(-6.3, 1.0);
  hullShape.lineTo(-5.6, 13.5);
  hullShape.lineTo(-3.4, 24.5);
  hullShape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 5.0, bevelEnabled: true, bevelThickness: 0.55, bevelSize: 0.35, bevelSegments: 2,
  });
  hullGeo.rotateX(-Math.PI / 2);
  const hp = hullGeo.attributes.position;
  for (let i = 0; i < hp.count; i++) {
    const x = hp.getX(i), y = hp.getY(i), z = hp.getZ(i);
    const bowT = clamp((z - 6.0) / 28.0, 0, 1);
    const heightT = clamp(y / 5.0, 0, 1);
    hp.setXYZ(i, x * (1.0 + bowT * heightT * 0.24), y + bowT * bowT * heightT * 1.95 - 1.2, z + bowT * heightT * 3.8);
  }
  hullGeo.computeVertexNormals();
  g.add(new THREE.Mesh(hullGeo, hullMat));

  const bootGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 1.5, bevelEnabled: false });
  bootGeo.rotateX(-Math.PI / 2);
  const boot = new THREE.Mesh(bootGeo, bootMat);
  boot.position.y = -1.65;
  boot.scale.set(1.015, 1.0, 1.005);
  g.add(boot);

  const deckGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.16, bevelEnabled: false });
  deckGeo.rotateX(-Math.PI / 2);
  const dp = deckGeo.attributes.position;
  for (let i = 0; i < dp.count; i++) {
    const x = dp.getX(i), y = dp.getY(i), z = dp.getZ(i);
    const bowT = clamp((z - 6.0) / 28.0, 0, 1);
    dp.setXYZ(i, x * (0.94 + bowT * 0.16), y + bowT * bowT * 1.95 + 3.92, z + bowT * 3.6);
  }
  deckGeo.computeVertexNormals();
  g.add(new THREE.Mesh(deckGeo, deckMat));

  const lowerHouse = new THREE.Mesh(new THREE.BoxGeometry(8.6, 3.4, 21.0), superMat);
  lowerHouse.position.set(0, 5.65, -1.5);
  const midHouse = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.8, 12.2), superMat);
  midHouse.position.set(0, 8.6, 3.2);
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.3, 5.6), superMat);
  bridge.position.set(0, 11.05, 5.2);
  const bridgeWindows = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.65, 0.22), glassMat);
  bridgeWindows.position.set(0, 11.25, 8.05);
  const mainMast = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 1.35, 9.6, 4), superMat);
  mainMast.rotation.set(-0.14, Math.PI * 0.25, 0);
  mainMast.position.set(0, 16.0, 2.2);
  const vls = new THREE.Mesh(
    new THREE.BoxGeometry(5.6, 0.48, 6.2),
    new THREE.MeshStandardMaterial({ map: vlsTex, roughness: 0.65, metalness: 0.32 })
  );
  vls.position.set(0, 4.45, 14.5);
  const heliPad = new THREE.Mesh(
    new THREE.PlaneGeometry(8.6, 10.6).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: heliTex, roughness: 0.78, metalness: 0.14 })
  );
  heliPad.position.set(0, 4.18, -22.2);
  const ciws = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.72, 1.8, 10), radarMat);
  ciws.position.set(0, 8.2, -11.2);
  const turret = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 2.0, 1.7, 6), superMat);
  turret.position.set(0, 5.15, 21.8);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, 5.2, 8), darkMetal);
  barrel.rotation.x = Math.PI * 0.44;
  barrel.position.set(0, 6.0, 25.0);
  g.add(lowerHouse, midHouse, bridge, bridgeWindows, mainMast, vls, heliPad, ciws, turret, barrel);
  g.scale.setScalar(1.22);
  return g;
}

let shipModelLoaded = false;
let resolveShipReady = () => {};
const shipReadyPromise = new Promise((resolve) => {
  resolveShipReady = resolve;
});

function buildReferenceVessel() {
  const g = new THREE.Group();
  const hullSlot = new THREE.Group();
  g.add(hullSlot);

  // Temporary lightweight procedural fallback until real DDG-51 GLB resolves
  const fallback = buildFallbackVesselHull();
  hullSlot.add(fallback);

  // Subtle warm nav / masthead lights seated directly on scaled DDG-51 bridge wings, masthead & transom
  const navGroup = new THREE.Group();
  const portLight = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), new THREE.MeshBasicMaterial({ color: '#ef4444' }));
  portLight.position.set(-5.2, 10.55, 12.1);
  const stbdLight = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), new THREE.MeshBasicMaterial({ color: '#22c55e' }));
  stbdLight.position.set(5.2, 10.55, 12.1);
  const mastLight = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), new THREE.MeshBasicMaterial({ color: '#fef08a' }));
  mastLight.position.set(0, 24.62, 6.96);
  const aftLight = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), new THREE.MeshBasicMaterial({ color: '#fde68a' }));
  aftLight.position.set(0, 4.9, -42.5);
  navGroup.add(portLight, stbdLight, mastLight, aftLight);
  g.add(navGroup);

  // Continuous Waterline Foam Collar hugging the scaled 86.1m × 11.4m DDG-51 hull contour
  const collarMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SHIP_WAKE_VS,
    fragmentShader: SHIP_WAKE_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedSkyBlastUniforms.uTime,
      uFoamTex: { value: foamTex },
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uBlastPos: sharedSkyBlastUniforms.uBlastPos,
    },
  });
  const collarGeo = buildSurfRing(1.0, 1.0, 48);
  const cp = collarGeo.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const isOuter = i % 2 === 1;
    const u = (i / 2) / 48;
    const ang = u * Math.PI * 2;
    const bx = Math.sin(ang) * (isOuter ? 11.8 : 5.6);
    const bz = Math.cos(ang) * (isOuter ? 50.5 : 41.2);
    const bowTaper = bz > 10 ? 1.0 - smoothstep(10, 50, bz) * (isOuter ? 0.58 : 0.88) : 1.0;
    cp.setXYZ(i, bx * bowTaper, 0.32, bz);
  }
  collarGeo.computeVertexNormals();
  const collarMesh = new THREE.Mesh(collarGeo, collarMat);
  g.add(collarMesh);

  // Load real USS Arleigh Burke DDG-51 GLB and swap cleanly into hullSlot
  const gltfLoader = new GLTFLoader();
  gltfLoader.load(
    SHIP_GLB_URL,
    (gltf) => {
      const model = gltf.scene;
      model.scale.setScalar(SHIP_GLB_SCALE);
      model.traverse((obj) => {
        if (!obj.isMesh) return;
        obj.frustumCulled = true;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat) continue;
          mat.envMapIntensity = 0.95;
          mat.depthWrite = true;
          if (mat.alphaTest > 0) mat.transparent = false;
          mat.needsUpdate = true;
        }
      });
      hullSlot.remove(fallback);
      fallback.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
      });
      hullSlot.add(model);
      shipModelLoaded = true;
      resolveShipReady(true);
    },
    undefined,
    (err) => {
      console.warn('Shockwave: DDG-51 GLB load fallback active:', err);
      resolveShipReady(false);
    }
  );

  g.position.set(82, 0, -28);
  g.rotation.y = 0.62;
  return g;
}
const shipTarget = buildReferenceVessel();
scene.add(shipTarget);

// Trailing Kelvin V-wake fan behind the destroyer stern (world-space height-conformed)
const WAKE_SEG_X = 18;
const WAKE_SEG_Z = 20;
const wakeGeo = new THREE.PlaneGeometry(1, 1, WAKE_SEG_X, WAKE_SEG_Z);
const wakePos = wakeGeo.attributes.position;
const wakeUv = wakeGeo.attributes.uv;
for (let i = 0; i < wakePos.count; i++) {
  const u = wakeUv.getX(i); // 0..1 across V
  const v = 1.0 - wakeUv.getY(i); // 0 = stern, 1 = far tail
  wakeUv.setXY(i, u, v);
}
const wakeMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: KELVIN_WAKE_VS,
  fragmentShader: KELVIN_WAKE_FS,
  transparent: true,
  depthWrite: false,
  side: THREE.DoubleSide,
  uniforms: {
    uTime: sharedSkyBlastUniforms.uTime,
    uFoamTex: { value: foamTex },
    uBlastColor: sharedSkyBlastUniforms.uBlastColor,
    uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
    uBlastPos: sharedSkyBlastUniforms.uBlastPos,
  },
});
const kelvinWakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
kelvinWakeMesh.frustumCulled = false;
kelvinWakeMesh.renderOrder = 2;
scene.add(kelvinWakeMesh);

// 8-lane coprime GPU storm rain streaks (port of rain_field.hpp)
const weatherEngine = new WeatherEngine();
weatherEngine.snap({ rain: 0, mist: 0.2, storm: 0, speed: state.windSpeed });
const rainField = new RainField();
const rainLaneShifts = Array.from({ length: 8 }, () => new THREE.Vector4());
const rainLaneVels = Array.from({ length: 8 }, () => new THREE.Vector4());
const rainGeo = new THREE.InstancedBufferGeometry();
rainGeo.copy(new THREE.PlaneGeometry(2, 2));
rainGeo.instanceCount = RAIN_LIMIT;
const rainMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: RAIN_FIELD_VS,
  fragmentShader: RAIN_FIELD_FS,
  transparent: true,
  depthWrite: false,
  depthTest: true,
  side: THREE.DoubleSide,
  uniforms: {
    uLaneShift: { value: rainLaneShifts },
    uLaneVel: { value: rainLaneVels },
    uEye: sharedSkyBlastUniforms.uEye,
    uViewport: { value: new THREE.Vector2(1280, 720) },
    uViewMat: { value: new THREE.Matrix4() },
    uProjMat: { value: new THREE.Matrix4() },
    uDropCount: { value: RAIN_LIMIT },
    uRainAlpha: { value: 0.0 },
    uSkyTint: { value: new THREE.Color(0.55, 0.68, 0.84) },
    uBlastPos: sharedSkyBlastUniforms.uBlastPos,
    uBlastColor: sharedSkyBlastUniforms.uBlastColor,
    uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
  },
});
const rainMesh = new THREE.Mesh(rainGeo, rainMat);
rainMesh.frustumCulled = false;
rainMesh.renderOrder = 5;
rainMesh.visible = false;
scene.add(rainMesh);

// Dynamic 3D water-entry splash crowns
const splashSystem = new SplashCrownSystem();
const activeSplashMeshes = [];
const splashCrownGeo = new THREE.CylinderGeometry(1.42, 0.72, 1.0, 40, 1, true);
splashCrownGeo.translate(0, 0.5, 0);

function spawnSplashCrownMesh(x, z, radius, strength = 1.0) {
  const r = clamp(radius * 0.72, 6.0, 42.0);
  const life = clamp(1.5 + r * 0.045, 1.7, 3.8);
  const peakH = clamp(Math.sqrt(radius) * 2.15 * strength, 4.5, 28.0);
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SPLASH_CROWN_VS,
    fragmentShader: SPLASH_CROWN_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedSkyBlastUniforms.uTime,
      uLifeFrac: { value: 0.0 },
      uStrength: { value: strength },
      uFoamTex: { value: foamTex },
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
    },
  });
  const mesh = new THREE.Mesh(splashCrownGeo, mat);
  mesh.position.set(x, -0.4, z);
  mesh.renderOrder = 3;
  scene.add(mesh);
  activeSplashMeshes.push({ x, z, radius: r, peakH, life, age: 0, mesh, mat });
  if (activeSplashMeshes.length > 10) {
    const oldest = activeSplashMeshes.shift();
    scene.remove(oldest.mesh);
    oldest.mat.dispose();
  }
}

function getShipWakeSource() {
  return {
    x: shipTarget.position.x,
    z: shipTarget.position.z,
    headingRad: shipTarget.userData.heading ?? 0.62,
    halfLength: SHIP_HALF_LEN,
    halfBeam: SHIP_HALF_BEAM,
    speedMps: 9.5,
  };
}

function getActivePressureFront() {
  if (!primaryBlast || primaryBlast.typeId !== 'nuclear' || !state.showShock || primaryBlast.age > 5.0) return null;
  const ns = evaluateNuclearState(primaryBlast.tier, primaryBlast.age, primaryBlast.surface);
  const fade = smoothstep(0.0, 0.14, primaryBlast.age) * (1.0 - smoothstep(2.0, 5.0, primaryBlast.age));
  if (fade <= 0.01) return null;
  return {
    x: primaryBlast.center.x,
    z: primaryBlast.center.z,
    frontRadius: ns.pressureFrontM * 0.42,
    width: Math.max(14.0, ns.radiusM * 0.08),
    strength: fade * 0.95,
  };
}

// Tactical Target Aim Reticle + Approach Preview Line
function buildAimReticle() {
  const g = new THREE.Group();
  const outer = new THREE.Mesh(
    new THREE.RingGeometry(0.88, 1.0, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide })
  );
  const inner = new THREE.Mesh(
    new THREE.RingGeometry(0.18, 0.25, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#fb923c', transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide })
  );
  const crossPts = [
    new THREE.Vector3(-1.25, 0, 0), new THREE.Vector3(-0.35, 0, 0),
    new THREE.Vector3(0.35, 0, 0), new THREE.Vector3(1.25, 0, 0),
    new THREE.Vector3(0, 0, -1.25), new THREE.Vector3(0, 0, -0.35),
    new THREE.Vector3(0, 0, 0.35), new THREE.Vector3(0, 0, 1.25),
  ];
  const cross = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(crossPts),
    new THREE.LineBasicMaterial({ color: '#f8fafc', transparent: true, opacity: 0.75, depthWrite: false })
  );
  g.add(outer, inner, cross);
  g.visible = false;
  return g;
}
const aimReticle = buildAimReticle();
scene.add(aimReticle);

const aimLineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 100, 0)]);
const aimPreviewLine = new THREE.Line(
  aimLineGeo,
  new THREE.LineBasicMaterial({ color: '#fb923c', transparent: true, opacity: 0.52, depthWrite: false })
);
aimPreviewLine.visible = false;
scene.add(aimPreviewLine);

// Vertical altitude reference drop-line & sea-level marker for Midair targeting
const aimAltGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 96, 0)]);
const aimAltLine = new THREE.Line(
  aimAltGeo,
  new THREE.LineBasicMaterial({ color: '#e2e8f0', transparent: true, opacity: 0.34, depthWrite: false })
);
aimAltLine.visible = false;
scene.add(aimAltLine);

const aimGroundZeroRing = (() => {
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
  }
  const ring = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color: '#94a3b8', transparent: true, opacity: 0.32, depthWrite: false })
  );
  ring.visible = false;
  return ring;
})();
scene.add(aimGroundZeroRing);

// ============================================================================
// Incoming Warheads + Volumetric Blasts + Crisp Ballistic Sparks (Pass 3c)
// ============================================================================
const MAX_ACTIVE_BLASTS = 4;
const MAX_INBOUND_WARHEADS = 6;
const AUTO_LOOP_DELAY_SEC = 2.6;
const nuclearWaves = [];
const impactWaves = new SeaImpactWaves();
const activeBlasts = [];
const inboundWarheads = [];
let primaryBlast = null;
let simClock = 0;
let sceneClearedIdle = false;
let autoLoopCooldown = AUTO_LOOP_DELAY_SEC;

const blastRng = createSeededRng(20260417);
const sparkScene = new THREE.Scene();
const sparkSystem = new SparkSystem(sparkScene, sharedSkyBlastUniforms, () => weatherEngine.windXZ());
sparkSystem.setSceneDepthTexture(sceneRT.depthTexture);

function buildSeaSparkObstacles() {
  if (!shipTarget.visible) return null;
  const hd = shipTarget.userData.heading ?? 0.62;
  const fx = Math.sin(hd);
  const fz = Math.cos(hd);
  const halfX = Math.abs(fx) * 38 + Math.abs(fz) * 7.5;
  const halfZ = Math.abs(fz) * 38 + Math.abs(fx) * 7.5;
  return [
    {
      minX: shipTarget.position.x - halfX,
      maxX: shipTarget.position.x + halfX,
      minY: shipTarget.position.y - 2.0,
      maxY: shipTarget.position.y + 15.0,
      minZ: shipTarget.position.z - halfZ,
      maxZ: shipTarget.position.z + halfZ,
    },
  ];
}

function fillShockObstacles(surface, targetArr) {
  if (surface === SurfaceKind.Land && state.showCliff) {
    for (let i = 0; i < OBSTACLE_CAPACITY; i++) targetArr[i].copy(landObstacleVec4s[i]);
    return landObstacleCount;
  }
  if (surface === SurfaceKind.Sea) {
    let n = 0;
    const sx = shipTarget.position.x, sz = shipTarget.position.z, sy = shipTarget.position.y;
    const hd = shipTarget.userData.heading ?? 0.62;
    const fx = Math.sin(hd), fz = Math.cos(hd);
    // DDG-51 represented by 3 overlapping hull/superstructure diffraction spheres
    targetArr[n++].set(sx, sy + 7.5, sz, 11.5);
    targetArr[n++].set(sx + fx * 24.0, sy + 4.5, sz + fz * 24.0, 7.5);
    targetArr[n++].set(sx - fx * 24.0, sy + 4.5, sz - fz * 24.0, 7.5);
    if (state.showCliff) {
      targetArr[n++].set(cliff.group.position.x, 11.0, cliff.group.position.z, 34.0);
      targetArr[n++].set(cliff.group.position.x + 44.0, 12.0, cliff.group.position.z + 18.0, 12.0);
    }
    for (let i = n; i < OBSTACLE_CAPACITY; i++) targetArr[i].set(0, 0, 0, 0);
    return n;
  }
  for (let i = 0; i < OBSTACLE_CAPACITY; i++) targetArr[i].set(0, 0, 0, 0);
  return 0;
}

function seedRand(seed) {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

class VolumetricBlast {
  constructor(opts) {
    this.typeId = opts.typeId;
    this.spec = EXPLOSION_SPECS[opts.typeId];
    this.surface = opts.surface;
    this.center = opts.center.clone();
    this.radius = opts.radius;
    this.tier = opts.tier;
    this.waveScale = opts.waveScale;
    this.subCount = opts.subCount;
    this.incomingDir = opts.incomingDir.clone().normalize();
    this.seed = opts.seed;
    this.craterDepth = opts.craterDepth || 0.0;
    this.age = 0;
    this.life = this.spec.lifetimeSec;
    this.expired = false;

    const isNuc = this.typeId === 'nuclear';
    this.renderRadius = isNuc
      ? evaluateNuclearState(this.tier, 0, this.surface).radiusM * 0.48
      : this.radius * this.spec.visualScaleMultiplier * 0.65;

    this.subQueue = [];
    const subBlastVec4s = Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0));
    let packedSubCount = 0;
    if (this.typeId === 'cluster') {
      const nSubs = Math.min(8, Math.max(1, this.subCount | 0));
      for (let i = 0; i < nSubs; i++) {
        const g = i * 2.39996 + this.seed;
        const distFrac = 0.28 + 0.72 * Math.sqrt((i + 0.5) / nSubs);
        const r = this.radius * 2.1 * distFrac;
        const ox = Math.cos(g) * r;
        const oz = Math.sin(g) * r;
        let oy = 0;
        if (this.surface === SurfaceKind.Land) {
          oy = evaluateTerrainBaseHeight(this.center.x + ox, this.center.z + oz) - this.center.y;
        } else if (this.surface === SurfaceKind.Air) {
          // Deterministic 3D spherical scatter in Midair (never a flat pancake!)
          oy = (seedRand(this.seed + (i + 1) * 19.37) - 0.5) * this.radius * 1.1;
        }
        const delay = 0.08 + i * 0.06;
        const offset = new THREE.Vector3(ox, oy, oz);
        this.subQueue.push({ delay, offset, triggered: false });
        subBlastVec4s[i].set(ox, oy, oz, delay);
      }
      packedSubCount = nSubs;
    }

    const [initWx, initWz] = weatherEngine.windXZ();

    this.shaderMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VOLUME_PROXY_VS,
      fragmentShader: isNuc ? NUCLEAR_VOLUME_PRO_FS : IMPACT_VOLUME_PRO_FS,
      transparent: true,
      premultipliedAlpha: true,
      blending: THREE.NormalBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: isNuc
        ? {
            uInvVP: { value: new THREE.Matrix4() },
            uEye: { value: new THREE.Vector3() },
            uViewport: { value: new THREE.Vector2() },
            uDepthTex: { value: sceneRT.depthTexture },
            uSceneTex: { value: sceneRT.texture },
            uNoiseTex: { value: noise3DTex },
            uCenter: { value: this.center },
            uRadius: { value: this.renderRadius },
            uAge: { value: 0 },
            uSeed: { value: this.seed },
            uPressureFront: { value: 0 },
            uSurface: { value: this.surface },
            uShowShock: { value: 1 },
            uExposure: { value: 1.05 },
            uWindXZ: { value: new THREE.Vector2(initWx, initWz) },
            uCraterDepth: { value: this.craterDepth },
          }
        : {
            uInvVP: { value: new THREE.Matrix4() },
            uEye: { value: new THREE.Vector3() },
            uViewport: { value: new THREE.Vector2() },
            uDepthTex: { value: sceneRT.depthTexture },
            uNoiseTex: { value: noise3DTex },
            uCenter: { value: this.center },
            uRadius: { value: this.renderRadius },
            uAge: { value: 0 },
            uSeed: { value: this.seed },
            uLife: { value: this.life },
            uWarhead: { value: this.spec.wireId },
            uSurface: { value: this.surface },
            uIncoming: { value: this.incomingDir },
            uShowShock: { value: 1 },
            uExposure: { value: 1.05 },
            uWindXZ: { value: new THREE.Vector2(initWx, initWz) },
            uCraterDepth: { value: this.craterDepth },
            uSubBlasts: { value: subBlastVec4s },
            uSubCount: { value: packedSubCount },
          },
    });
    this.volumeMesh = new THREE.Mesh(quadGeo, this.shaderMat);
    this.volumeMesh.frustumCulled = false;

    // Dedicated optical shockwave refraction + obstacle diffraction + RGB dispersion + heat shimmer pass
    this.shockObstacles = Array.from({ length: OBSTACLE_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
    this.shockMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VOLUME_PROXY_VS,
      fragmentShader: SHOCKWAVE_OPTICS_PRO_FS,
      transparent: false,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uVP: { value: new THREE.Matrix4() },
        uInvVP: { value: new THREE.Matrix4() },
        uEye: { value: new THREE.Vector3() },
        uViewport: { value: new THREE.Vector2() },
        uDepthTex: { value: sceneRT.depthTexture },
        uSceneTex: { value: sceneCopyRT.texture },
        uNoiseTex: { value: noise3DTex },
        uCenter: { value: this.center },
        uRadius: { value: this.renderRadius },
        uAge: { value: 0 },
        uSeed: { value: this.seed },
        uPressureFront: { value: 0 },
        uBandWidth: { value: 0.08 },
        uPressureLife: { value: isNuc ? 5.5 : (this.typeId === 'thermobaric' ? 1.15 : 0.72) },
        uRefractWeight: { value: 0 },
        uSurface: { value: this.surface },
        uSunDir: { value: STORM_SUN_DIR },
        uWarhead: { value: this.spec.wireId },
        uBlastHeat: { value: 0 },
        uObstacles: { value: this.shockObstacles },
        uObstacleCount: { value: 0 },
      },
    });
    this.shockMesh = new THREE.Mesh(quadGeo, this.shockMat);
    this.shockMesh.frustumCulled = false;
    this.shockActive = false;
  }

  triggerClusterSubmunitions() {
    if (this.typeId !== 'cluster') return;
    for (const s of this.subQueue) {
      if (!s.triggered && this.age >= s.delay) {
        s.triggered = true;
        const pt = this.center.clone().add(s.offset);
        if (this.surface === SurfaceKind.Land) {
          pt.y = evaluateTerrainBaseHeight(pt.x, pt.z);
          landCraters.add(pt.x, pt.y, pt.z, 'he', this.radius * 0.52, this.seed + s.delay * 37.0, 0.72);
          spawnLandEjectaAndDebris(pt, 'he', this.radius * 0.45, SurfaceKind.Land, this.incomingDir, this.seed + s.delay * 19.0);
        } else if (this.surface === SurfaceKind.Sea && state.showWaves) {
          impactWaves.start(pt.x, pt.z, this.radius, 1.0);
          splashSystem.trigger(pt.x, pt.z, this.radius * 0.72, 1.0);
          spawnSplashCrownMesh(pt.x, pt.z, this.radius * 0.68, 0.95);
        }
        // Single-pass unified Cluster raymarching handles ALL submunition volumetric plumes!
        // Spawn only surface/ballistic sparks at each submunition strike point.
        sparkSystem.spawnBurst({
          point: pt,
          surface: this.surface,
          typeId: 'cluster',
          radius: this.radius * 0.55,
          incomingDir: this.incomingDir,
          seed: this.seed + s.delay * 53.0,
          craterField: this.surface === SurfaceKind.Land ? landCraters : null,
          obstacles: this.surface === SurfaceKind.Land && state.showCliff
            ? landObstacleBoxes
            : (this.surface === SurfaceKind.Sea ? buildSeaSparkObstacles() : null),
        });
      }
    }
  }

  update(dt, vp, invVP, volViewportVec, fullViewportVec) {
    this.age += dt;
    if (this.age >= this.life) {
      this.expired = true;
      this.dispose();
      return;
    }

    this.triggerClusterSubmunitions();

    const [wx, wz] = weatherEngine.windXZ();
    const u = this.shaderMat.uniforms;
    u.uInvVP.value.copy(invVP);
    u.uEye.value.copy(camera.position);
    u.uViewport.value.copy(volViewportVec);
    u.uDepthTex.value = sceneRT.depthTexture;
    u.uShowShock.value = state.showShock ? 1.0 : 0.0;
    u.uWindXZ.value.set(wx, wz);
    u.uCraterDepth.value = this.craterDepth;

    // Update optical shockwave refraction + obstacle diffraction + RGB dispersion + heat shimmer uniforms (full-res hdrRT!)
    const su = this.shockMat.uniforms;
    su.uVP.value.copy(vp);
    su.uInvVP.value.copy(invVP);
    su.uEye.value.copy(camera.position);
    su.uViewport.value.copy(fullViewportVec);
    su.uDepthTex.value = sceneRT.depthTexture;
    su.uSceneTex.value = sceneCopyRT.texture;
    su.uObstacleCount.value = fillShockObstacles(this.surface, this.shockObstacles);
    su.uBlastHeat.value = clamp(
      (1.0 - smoothstep(this.spec.flameEndSec * 0.35, this.spec.flameEndSec * 2.4, this.age)) *
      (this.typeId === 'nuclear' ? 1.0 : this.typeId === 'thermobaric' ? 0.92 : this.typeId === 'incendiary' ? 0.85 : 0.55),
      0.0, 1.0
    );
    this.shockActive = false;

    if (this.typeId === 'nuclear') {
      const ns = evaluateNuclearState(this.tier, this.age, this.surface);
      u.uAge.value = this.age;
      u.uPressureFront.value = ns.pressureFrontM * 0.42;
      u.uSceneTex.value = sceneRT.texture;

      const opticsLife = this.surface === SurfaceKind.Land ? 5.5 : 8.0;
      if (state.showShock && this.age > 0.001 && this.age < opticsLife) {
        su.uAge.value = this.age;
        su.uRadius.value = this.renderRadius;
        su.uPressureFront.value = ns.pressureFrontM * 0.42;
        su.uBandWidth.value = (8.0 + Math.min(this.age, 8.0) * 2.5) / Math.max(this.renderRadius, 1.0);
        su.uPressureLife.value = opticsLife;
        // Exact refractLife = 1.80s smooth linear ramp to 0.0 (zero pop!)
        su.uRefractWeight.value = ns.refractionWeight;
        this.shockActive = true;
      }
    } else if (this.typeId === 'focused') {
      const pre = tandemPrecursor(this.age);
      const main = tandemMain(this.age);
      if (pre.visible) {
        u.uWarhead.value = WarheadWire.HE;
        u.uAge.value = pre.age;
        u.uRadius.value = this.renderRadius * pre.radiusScale;
      } else if (main.visible) {
        u.uWarhead.value = WarheadWire.TandemJet;
        u.uAge.value = main.age;
        u.uRadius.value = this.renderRadius;
        const pLife = 0.65;
        const refractLife = 0.52;
        if (state.showShock && main.age > 0.001 && main.age < pLife) {
          const frontNorm = 0.24 + main.age * 2.65;
          su.uAge.value = main.age;
          su.uRadius.value = this.renderRadius;
          su.uPressureFront.value = frontNorm * this.renderRadius;
          su.uBandWidth.value = 0.08 + 0.04 * frontNorm;
          su.uPressureLife.value = pLife;
          su.uRefractWeight.value = main.age < refractLife ? clamp((refractLife - main.age) / (refractLife * 0.45), 0, 1) : 0;
          this.shockActive = true;
        }
      } else {
        u.uWarhead.value = WarheadWire.TandemJet;
        u.uAge.value = 0.05;
        u.uRadius.value = this.renderRadius;
      }
    } else {
      u.uAge.value = this.age;
      const isThermo = this.typeId === 'thermobaric';
      const pLife = isThermo ? 1.15 : 0.72;
      const refractLife = isThermo ? 0.95 : 0.58;
      if (state.showShock && this.age > 0.001 && this.age < pLife) {
        const speed = isThermo ? 2.75 : 2.15;
        const frontNorm = 0.28 + this.age * speed;
        su.uAge.value = this.age;
        su.uRadius.value = this.renderRadius;
        su.uPressureFront.value = frontNorm * this.renderRadius;
        su.uBandWidth.value = (isThermo ? 0.11 : 0.085) + 0.04 * frontNorm;
        su.uPressureLife.value = pLife;
        su.uRefractWeight.value = this.age < refractLife ? clamp((refractLife - this.age) / (refractLife * 0.45), 0, 1) : 0;
        this.shockActive = true;
      }
    }
  }

  plumeFocusPoint() {
    const [wx, wz] = weatherEngine.windXZ();
    const safeAge = Math.max(this.age, 0.001);
    const r = Math.max(this.renderRadius, 1.0);
    if (this.typeId === 'nuclear') {
      const climb = (0.24 + 1.08 * Math.pow(safeAge, 0.72)) * r * 0.72;
      const drift = 0.24 * Math.pow(safeAge, 1.08) * 0.45;
      return new THREE.Vector3(this.center.x + wx * drift, this.center.y + climb, this.center.z + wz * drift);
    }
    const isThermo = this.typeId === 'thermobaric';
    const isInc = this.typeId === 'incendiary';
    const isCluster = this.typeId === 'cluster';
    const climbRate = isThermo ? 0.52 : isInc ? 0.42 : isCluster ? 0.36 : 0.46;
    const baseH = this.surface === SurfaceKind.Air ? 0.0 : (isThermo ? 0.22 : isInc ? 0.16 : 0.18);
    const climb = (baseH + climbRate * Math.pow(safeAge, 0.74)) * r;
    const drift = 0.14 * Math.pow(safeAge, 1.05) * (this.surface === SurfaceKind.Air ? 0.85 : 0.65);
    return new THREE.Vector3(this.center.x + wx * drift, this.center.y + climb, this.center.z + wz * drift);
  }

  projectScissorRect(vp, targetW, targetH) {
    // Conservative world-space AABB matching shader bounds + generous safety margin so nothing EVER clips!
    const safeAge = Math.max(this.age, 0.01);
    const r = Math.max(this.renderRadius, 1.0);
    const [wx, wz] = weatherEngine.windXZ();
    const isAir = this.surface === SurfaceKind.Air;
    const isLand = this.surface === SurfaceKind.Land;
    let minX, maxX, minY, maxY, minZ, maxZ;

    if (this.typeId === 'nuclear') {
      const g = 1.0 - Math.exp(-safeAge * 1.5);
      const h = (0.24 + 1.24 * Math.pow(safeAge, 0.72)) * r;
      const sp = (0.20 + g * 1.12 + 0.20 * Math.pow(safeAge, 0.86)) * r;
      const surge = (isLand ? (1.25 + g * 1.55 + 0.48 * Math.pow(safeAge, 0.84)) : (0.95 + g * 0.90 + 0.26 * Math.pow(safeAge, 0.82))) * r;
      const pad = Math.max(sp * 1.55 + r, surge + r * 0.8);
      const windX = wx * 0.28 * Math.pow(safeAge, 1.08);
      const windZ = wz * 0.28 * Math.pow(safeAge, 1.08);
      minX = this.center.x + Math.min(0, windX) - pad;
      maxX = this.center.x + Math.max(0, windX) + pad;
      minZ = this.center.z + Math.min(0, windZ) - pad;
      maxZ = this.center.z + Math.max(0, windZ) + pad;
      minY = this.center.y - (isAir ? r * 1.6 : Math.max(r * 0.4, this.craterDepth + 4.0));
      maxY = this.center.y + h + sp * 1.3 + r * 1.1;
    } else if (this.typeId === 'focused') {
      const h = (0.9 + 0.95 * Math.pow(safeAge, 0.74)) * r;
      const pad = Math.max(r * 3.0, (0.4 + 0.42 * Math.pow(safeAge, 0.62)) * r * 2.5);
      const windX = wx * 0.22 * Math.pow(safeAge, 1.05);
      const windZ = wz * 0.22 * Math.pow(safeAge, 1.05);
      minX = this.center.x + Math.min(0, windX) - pad;
      maxX = this.center.x + Math.max(0, windX) + pad;
      minZ = this.center.z + Math.min(0, windZ) - pad;
      maxZ = this.center.z + Math.max(0, windZ) + pad;
      minY = this.center.y - (isAir ? r * 2.8 : Math.max(r * 0.5, this.craterDepth + 4.0));
      maxY = this.center.y + Math.max(r * 4.2, h + r * 1.8);
    } else {
      const isThermo = this.typeId === 'thermobaric';
      const isCluster = this.typeId === 'cluster';
      const climb = (0.25 + (isThermo ? 0.56 : 0.48) * Math.pow(safeAge, 0.74)) * r;
      const sp = (0.65 + (isThermo ? 0.34 : 0.26) * Math.pow(safeAge, 0.62)) * r;
      const clusterSpan = isCluster ? this.radius * 2.45 : 0;
      const pad = Math.max(sp * 2.2 + r * 0.9, clusterSpan + sp * 1.8 + r * 0.8);
      const windX = wx * 0.22 * Math.pow(safeAge, 1.05);
      const windZ = wz * 0.22 * Math.pow(safeAge, 1.05);
      minX = this.center.x + Math.min(0, windX) - pad;
      maxX = this.center.x + Math.max(0, windX) + pad;
      minZ = this.center.z + Math.min(0, windZ) - pad;
      maxZ = this.center.z + Math.max(0, windZ) + pad;
      minY = this.center.y - (isAir ? sp * 1.5 + clusterSpan * 0.6 + r * 0.6 : Math.max(r * 0.45, this.craterDepth + 4.0));
      maxY = this.center.y + climb + sp * 1.65 + clusterSpan * 0.5 + r * 0.8;
    }

    // If camera is inside (or very near) the bounding box, cover full target cleanly
    const ex = camera.position.x, ey = camera.position.y, ez = camera.position.z;
    if (ex >= minX - 4 && ex <= maxX + 4 && ey >= minY - 4 && ey <= maxY + 4 && ez >= minZ - 4 && ez <= maxZ + 4) {
      return { x: 0, y: 0, w: targetW, h: targetH };
    }

    let ndcMinX = 2, ndcMaxX = -2, ndcMinY = 2, ndcMaxY = -2;
    let anyBehind = false;
    const xs = [minX, maxX], ys = [minY, maxY], zs = [minZ, maxZ];
    const tmpP = _scissorCorner;
    for (let ix = 0; ix < 2; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        for (let iz = 0; iz < 2; iz++) {
          tmpP.set(xs[ix], ys[iy], zs[iz], 1.0).applyMatrix4(vp);
          if (tmpP.w <= 0.1) {
            anyBehind = true;
            break;
          }
          const nx = tmpP.x / tmpP.w;
          const ny = tmpP.y / tmpP.w;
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

    const padPx = 10;
    const x0 = Math.max(0, Math.floor((ndcMinX * 0.5 + 0.5) * targetW) - padPx);
    const x1 = Math.min(targetW, Math.ceil((ndcMaxX * 0.5 + 0.5) * targetW) + padPx);
    const y0 = Math.max(0, Math.floor((ndcMinY * 0.5 + 0.5) * targetH) - padPx);
    const y1 = Math.min(targetH, Math.ceil((ndcMaxY * 0.5 + 0.5) * targetH) + padPx);
    if (x1 <= x0 || y1 <= y0) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  dispose() {
    this.shaderMat.dispose();
    this.shockMat.dispose();
  }
}

function midairAltitudeForType(typeId = state.typeId) {
  return typeId === 'nuclear' ? 210 : 96;
}

function targetCenterForSurface(surface) {
  if (surface === SurfaceKind.Land) {
    return new THREE.Vector3(0, evaluateTerrainBaseHeight(0, 0), 0);
  }
  if (surface === SurfaceKind.Air) return new THREE.Vector3(0, midairAltitudeForType(state.typeId), 0);
  return new THREE.Vector3(0, 0, 0);
}

function makeIncomingDir() {
  const pitchRad = (state.pitchDeg * Math.PI) / 180;
  return new THREE.Vector3(
    Math.cos(pitchRad) * 0.72,
    -Math.sin(pitchRad),
    Math.cos(pitchRad) * 0.69
  ).normalize();
}

function spawnDetonationImmediate(point, surface, typeIdOverride = null, radiusOverride = null, setPrimary = true) {
  sceneClearedIdle = false;
  const typeId = typeIdOverride || state.typeId;
  const radius = radiusOverride !== null
    ? radiusOverride
    : (typeId === 'nuclear' ? evaluateNuclearState(state.tier, 0, surface).radiusM : state.radius);

  const seedVal = blastRng() * 4096;
  let craterDepth = 0.0;
  if (surface === SurfaceKind.Land && (setPrimary || typeId !== 'cluster')) {
    const idx = landCraters.add(point.x, point.y, point.z, typeId, radius, seedVal, state.waveScale);
    if (idx >= 0 && landCraters.craters[idx]) {
      craterDepth = landCraters.craters[idx].depth;
    }
  }

  // Cap active blasts cleanly when spam-clicking (gracefully accelerate oldest, hard evict beyond 8)
  while (activeBlasts.length >= MAX_ACTIVE_BLASTS + 2) {
    const evictIdx = activeBlasts.findIndex((b) => b !== primaryBlast);
    const dead = activeBlasts.splice(evictIdx >= 0 ? evictIdx : 0, 1)[0];
    if (dead) dead.dispose();
  }
  if (activeBlasts.length >= MAX_ACTIVE_BLASTS) {
    const oldest = activeBlasts.find((b) => b !== primaryBlast) || activeBlasts[0];
    if (oldest) oldest.age = Math.max(oldest.age, oldest.life - 0.55);
  }

  const inst = new VolumetricBlast({
    typeId,
    surface,
    center: point,
    radius,
    tier: state.tier,
    waveScale: state.waveScale,
    subCount: state.subCount,
    incomingDir: makeIncomingDir(),
    seed: seedVal,
    craterDepth,
  });

  activeBlasts.push(inst);
  if (setPrimary) primaryBlast = inst;

  if (surface === SurfaceKind.Land) {
    if (typeId !== 'cluster') {
      spawnLandEjectaAndDebris(point, typeId, radius, SurfaceKind.Land, inst.incomingDir, seedVal);
    }
  } else if (surface === SurfaceKind.Air && setPrimary) {
    spawnLandEjectaAndDebris(point, typeId, radius, SurfaceKind.Air, inst.incomingDir, seedVal);
  }

  // Spawn HDR GPU-instanced velocity-aligned sparks with real ricochet off terrain & obstacles
  if (setPrimary || typeId !== 'he') {
    sparkSystem.spawnBurst({
      point,
      surface,
      typeId,
      radius,
      incomingDir: inst.incomingDir,
      seed: seedVal,
      craterField: surface === SurfaceKind.Land ? landCraters : null,
      obstacles: surface === SurfaceKind.Land && state.showCliff
        ? landObstacleBoxes
        : (surface === SurfaceKind.Sea ? buildSeaSparkObstacles() : null),
    });
  }

  if (surface === SurfaceKind.Sea && state.showWaves) {
    if (typeId === 'nuclear') {
      const liveCount = nuclearWaves.filter((w) => !w.retiring).length;
      if (liveCount >= NUCLEAR_WAVE_CONSTANTS.maxActiveWaves) {
        const oldest = nuclearWaves.find((w) => !w.retiring);
        if (oldest) {
          oldest.retiring = true;
          oldest.retirementRemaining = NUCLEAR_WAVE_CONSTANTS.retirementTime;
        }
      }
      nuclearWaves.push(new SeaNuclearWave(point.x, point.z, state.waveScale));
      splashSystem.trigger(point.x, point.z, radius * 0.42, 1.25);
    } else if (typeId !== 'cluster') {
      const strength = typeId === 'focused' ? 2.15 : typeId === 'thermobaric' ? 1.55 : 1.0;
      impactWaves.start(point.x, point.z, radius, strength);
      splashSystem.trigger(point.x, point.z, radius, strength);
      spawnSplashCrownMesh(point.x, point.z, radius, typeId === 'focused' ? 1.35 : 1.05);
    }
  }
}

function disposeInboundWarhead(w) {
  if (!w) return;
  scene.remove(w.line);
  scene.remove(w.head);
  w.line.geometry.dispose();
  w.line.material.dispose();
  w.head.geometry.dispose();
  w.head.material.dispose();
}

function launchInboundStrike(point, surface, clearPrevious = false) {
  sceneClearedIdle = false;
  if (clearPrevious) {
    for (const b of activeBlasts) b.dispose();
    activeBlasts.length = 0;
    for (const w of inboundWarheads) disposeInboundWarhead(w);
    inboundWarheads.length = 0;
    nuclearWaves.length = 0;
    impactWaves.clear();
    primaryBlast = null;
  }

  if (!state.showApproach) {
    spawnDetonationImmediate(point, surface, null, null, true);
    return;
  }

  // Cap concurrent inbound projectiles when spam-clicking so none stall or pile up
  while (inboundWarheads.length >= MAX_INBOUND_WARHEADS) {
    const oldest = inboundWarheads.shift();
    disposeInboundWarhead(oldest);
    spawnDetonationImmediate(oldest.end, oldest.surface, null, null, true);
  }

  const dir = makeIncomingDir();
  const distStart = state.typeId === 'nuclear' ? 320 : 185;
  const spec = EXPLOSION_SPECS[state.typeId];
  // FocusedJet detonates at standoff height above Land/Sea and fires its forward lance down into point
  const standoffDist = (state.typeId === 'focused' && surface !== SurfaceKind.Air)
    ? state.radius * spec.visualScaleMultiplier * 0.65 * 1.55
    : 0;
  const visualEnd = standoffDist > 0
    ? point.clone().sub(dir.clone().multiplyScalar(standoffDist))
    : point.clone();
  const start = visualEnd.clone().sub(dir.clone().multiplyScalar(distStart));
  const duration = state.typeId === 'nuclear' ? 0.42 : 0.34;

  const lineGeo = new THREE.BufferGeometry().setFromPoints([start, start]);
  const lineMat = new THREE.LineBasicMaterial({ color: '#fde68a', transparent: true, opacity: 0.92, depthWrite: false });
  const line = new THREE.Line(lineGeo, lineMat);
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(state.typeId === 'nuclear' ? 2.4 : 1.4, 12, 8),
    new THREE.MeshBasicMaterial({ color: '#fff7ed' })
  );
  head.position.copy(start);
  scene.add(line, head);

  inboundWarheads.push({ start, visualEnd, end: point.clone(), surface, elapsed: 0, duration, line, head });
}

function resetPrimaryBlast() {
  state.paused = false;
  userInteracting = false;
  updatePauseBtn();
  const pt = targetCenterForSurface(state.surface);
  launchInboundStrike(pt, state.surface, true);
  frameCamera(true);
}

// ============================================================================
// Smart Auto-Camera
// ============================================================================
function computeOverviewGoal() {
  const origin = primaryBlast ? primaryBlast.center : targetCenterForSurface(state.surface);
  const spec = EXPLOSION_SPECS[state.typeId];
  const isNuc = state.typeId === 'nuclear';
  const estRenderR = primaryBlast
    ? primaryBlast.renderRadius
    : (isNuc ? evaluateNuclearState(state.tier, 0, state.surface).radiusM * 0.48 : state.radius * spec.visualScaleMultiplier * 0.65);
  const box = new THREE.Box3();
  const spanR = isNuc ? estRenderR * 1.65 : Math.max(54, estRenderR * 1.45);
  const topH = isNuc ? estRenderR * 3.15 : Math.max(66, estRenderR * 2.15);

  box.expandByPoint(new THREE.Vector3(origin.x - spanR, Math.max(0, origin.y), origin.z - spanR));
  box.expandByPoint(new THREE.Vector3(origin.x + spanR, origin.y + topH, origin.z + spanR));
  if (state.surface === SurfaceKind.Land && state.showCliff) {
    box.expandByPoint(new THREE.Vector3(-68, 8, -42));
    box.expandByPoint(new THREE.Vector3(74, 24, -36));
  }

  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  const fovRad = (camera.fov * Math.PI) / 180;
  const fitDist = Math.max(
    (size.y * (isNuc ? 0.58 : 0.66)) / Math.tan(fovRad * 0.5),
    (Math.hypot(size.x, size.z) * 0.48) / (Math.tan(fovRad * 0.5) * Math.max(0.35, camera.aspect))
  );

  const isAir = state.surface === SurfaceKind.Air;
  if (isAir) {
    // Low deck-level upward framing: destroyer + sea horizon clearly below, wide open sky beneath airburst!
    const airDist = isNuc ? Math.max(540, estRenderR * 5.8) : Math.max(195, estRenderR * 5.4);
    const goalT = new THREE.Vector3(origin.x, origin.y * (isNuc ? 0.94 : 0.86) + topH * (isNuc ? 0.22 : 0.12), origin.z);
    const goalP = new THREE.Vector3(
      origin.x + airDist * 0.42,
      isNuc ? 38 : 18,
      origin.z + airDist * 0.96
    );
    return { goalP, goalT };
  }

  const goalT = new THREE.Vector3(center.x * 0.25 + origin.x * 0.75, origin.y + topH * (isNuc ? 0.42 : 0.38), center.z * 0.25 + origin.z * 0.75);
  const goalP = new THREE.Vector3(
    goalT.x + fitDist * (isNuc ? 0.38 : 0.48),
    Math.max(20, origin.y + fitDist * (isNuc ? 0.20 : 0.26)),
    goalT.z + fitDist * 1.15
  );
  return { goalP, goalT };
}

function frameCamera(snap = false) {
  userInteracting = false;
  const origin = primaryBlast ? primaryBlast.center : targetCenterForSurface(state.surface);
  const isNuc = state.typeId === 'nuclear';
  const isAir = state.surface === SurfaceKind.Air;
  let desiredPos, desiredLook;

  const aspectPad = 1 / Math.max(0.45, Math.min(1.0, camera.aspect));
  if (state.camMode === 'overview') {
    const g = computeOverviewGoal();
    desiredPos = g.goalP;
    desiredLook = g.goalT;
  } else if (state.camMode === 'follow') {
    const focus = primaryBlast ? primaryBlast.plumeFocusPoint() : origin.clone().add(new THREE.Vector3(0, isNuc ? 90 : 25, 0));
    const span = (isNuc ? 240 + state.tier * 18 : Math.max(58, state.radius * 3.4)) * aspectPad;
    desiredLook = focus;
    desiredPos = focus.clone().add(new THREE.Vector3(span * 0.78, isAir ? -span * 0.26 : span * 0.12, span * 1.05));
    desiredPos.y = Math.max(14, desiredPos.y);
  } else {
    const span = (isNuc ? 210 : Math.max(54, state.radius * 3.0)) * aspectPad;
    if (isAir) {
      desiredLook = origin.clone().add(new THREE.Vector3(0, isNuc ? -24 : -10, 0));
      desiredPos = new THREE.Vector3(origin.x + span * 1.18, isNuc ? 38 : 20, origin.z + span * 1.38);
    } else {
      desiredLook = origin.clone().add(new THREE.Vector3(0, isNuc ? 18 : 6, 0));
      desiredPos = origin.clone().add(new THREE.Vector3(span * 1.05, isNuc ? 18 : 9, span * 1.25));
    }
  }

  if (snap) {
    camera.position.copy(desiredPos);
    controls.target.copy(desiredLook);
    controls.update();
  // Keep camera above surface & keep sky dome camera-centered so horizon never far-clips!
  const floorH = state.surface === SurfaceKind.Land
    ? evaluateTerrainBaseHeight(camera.position.x, camera.position.z)
    : 0.0;
  if (camera.position.y < floorH + 3.0) camera.position.y = floorH + 3.0;
  if (controls.target.y < 0.0) controls.target.y = 0.0;
  skyDome.position.copy(camera.position);
    camGoalPos = null;
    camGoalTarget = null;
  } else {
    camGoalPos = desiredPos;
    camGoalTarget = desiredLook;
  }
}

// ============================================================================
// Sea Vertex Displacement (Gerstner + Breaking Blast Surge) & Ship Buoyancy
// ============================================================================
function updateSeaMesh(timeSec) {
  sharedSkyBlastUniforms.uTime.value = timeSec;
  sharedSkyBlastUniforms.uEye.value.copy(camera.position);

  // Skip heavy CPU ocean vertex displacement when Land proving-range fills the viewport
  if (state.surface === SurfaceKind.Land) {
    landRange.radarHead.rotation.y = timeSec * 0.52;
    const tu = landRange.terrainMat.uniforms;
    tu.uRainIntensity.value = state.showRain ? weatherEngine.rain : 0.0;
    tu.uMarineAerosol.value = weatherEngine.aerosol();
    let machOrigin = null;
    let machFront = null;
    if (primaryBlast && state.showShock && primaryBlast.surface === SurfaceKind.Land) {
      const isNuc = primaryBlast.typeId === 'nuclear';
      const ns = isNuc ? evaluateNuclearState(primaryBlast.tier, primaryBlast.age, SurfaceKind.Land) : null;
      const frontR = isNuc
        ? ns.pressureFrontM * 0.42
        : (0.28 + primaryBlast.age * (primaryBlast.typeId === 'thermobaric' ? 2.75 : 2.15)) * primaryBlast.renderRadius;
      const w = isNuc ? Math.max(14.0, ns.radiusM * 0.12) : primaryBlast.renderRadius * 0.24;
      const maxLife = isNuc ? 5.5 : (primaryBlast.typeId === 'thermobaric' ? 1.15 : 0.72);
      if (primaryBlast.age < maxLife) {
        const s = smoothstep(0.0, 0.08, primaryBlast.age) * (1.0 - smoothstep(maxLife * 0.45, maxLife, primaryBlast.age));
        machOrigin = new THREE.Vector3(primaryBlast.center.x, primaryBlast.center.z, s);
        machFront = new THREE.Vector2(frontR, w);
      }
    }
    syncCraterUniforms(machOrigin, machFront);
    return;
  }

  const useWaves = state.showWaves;
  const wind = weatherEngine.gustSpeed();
  const hullWake = getShipWakeSource();
  const pressureFront = getActivePressureFront();

  for (let i = 0; i < seaPos.count; i++) {
    const rx = seaRestX[i], rz = seaRestZ[i];
    const s = evaluateSeaSurfaceAt(rx, rz, timeSec, wind, nuclearWaves, impactWaves, useWaves, hullWake, splashSystem, pressureFront);
    seaPos.setXYZ(i, rx + s.dx, s.dy, rz + s.dz);
    seaFoam[i] = s.foam;
    seaWaveLoad[i] = s.load;
    seaSteepness[i] = s.steepness;
  }

  seaPos.needsUpdate = true;
  seaFoamAttr.needsUpdate = true;
  seaLoadAttr.needsUpdate = true;
  seaSteepAttr.needsUpdate = true;
  seaGeo.computeVertexNormals();
  seaWireMesh.visible = state.showWire;

  seaMat.uniforms.uWindSpeed.value = wind;
  seaMat.uniforms.uRainIntensity.value = state.showRain ? weatherEngine.rain : 0.0;
  seaMat.uniforms.uRainPhase.value = (timeSec * 1.15) % 1.0;
  seaMat.uniforms.uMarineAerosol.value = weatherEngine.aerosol();

  // 5-point physical buoyancy sampling (center, bow, stern, port, starboard) so DDG-51 rides crests deeply without lifting keel clear
  const sx = shipTarget.position.x, sz = shipTarget.position.z;
  const heading = shipTarget.userData.heading ?? 0.62;
  const fx = Math.sin(heading), fz = Math.cos(heading);
  const rx = Math.cos(heading), rz = -Math.sin(heading);

  const midPt = evaluateSeaSurfaceAt(sx, sz, timeSec, wind, nuclearWaves, impactWaves, useWaves, null, splashSystem, pressureFront);
  const bowPt = evaluateSeaSurfaceAt(sx + fx * 30, sz + fz * 30, timeSec, wind, nuclearWaves, impactWaves, useWaves, null, splashSystem, pressureFront);
  const sternPt = evaluateSeaSurfaceAt(sx - fx * 30, sz - fz * 30, timeSec, wind, nuclearWaves, impactWaves, useWaves, null, splashSystem, pressureFront);
  const portPt = evaluateSeaSurfaceAt(sx - rx * 6.0, sz - rz * 6.0, timeSec, wind, nuclearWaves, impactWaves, useWaves, null, splashSystem, pressureFront);
  const stbdPt = evaluateSeaSurfaceAt(sx + rx * 6.0, sz + rz * 6.0, timeSec, wind, nuclearWaves, impactWaves, useWaves, null, splashSystem, pressureFront);

  const avgH = (midPt.dy * 2.0 + bowPt.dy + sternPt.dy + portPt.dy + stbdPt.dy) / 6.0;
  const pitch = clamp(-Math.atan2(bowPt.dy - sternPt.dy, 60.0) * 0.88, -0.30, 0.30);
  const roll = clamp(Math.atan2(portPt.dy - stbdPt.dy, 12.0) * 0.64, -0.28, 0.28);

  shipTarget.position.y = avgH - 0.55;
  shipTarget.rotation.order = 'YXZ';
  shipTarget.rotation.set(pitch, heading, roll);

  // Conform trailing Kelvin V-wake ribbon to live wave surface behind stern
  const sternX = sx - fx * 39.5;
  const sternZ = sz - fz * 39.5;
  const wakeLen = 195.0;
  const kelvinTan = 0.35355339;
  for (let i = 0; i < wakePos.count; i++) {
    const u = wakeUv.getX(i) * 2.0 - 1.0;
    const t = wakeUv.getY(i);
    const aft = t * wakeLen;
    const halfW = 6.6 + aft * kelvinTan * 1.18;
    const wx = sternX - fx * aft + rx * (u * halfW);
    const wz = sternZ - fz * aft + rz * (u * halfW);
    const wy = evaluateSeaSurfaceAt(wx, wz, timeSec, wind, nuclearWaves, impactWaves, useWaves, null, null, pressureFront).dy + 0.36;
    wakePos.setXYZ(i, wx, wy, wz);
  }
  wakePos.needsUpdate = true;
}

// ============================================================================
// Telemetry & Real-Time Canvas Charts
// ============================================================================
function drawCharts() {
  const origin = primaryBlast ? primaryBlast.center : new THREE.Vector3(0, 0, 0);
  const age = primaryBlast ? primaryBlast.age : 0;
  const isNuc = state.typeId === 'nuclear';

  {
    const c = dom.chartWave, ctx = c.getContext('2d'), W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    if (state.surface === SurfaceKind.Land) {
      if (dom.chartWaveTitle) dom.chartWaveTitle.textContent = 'Crater profile y(r)';
      const maxR = isNuc ? 90 : 48;
      const pts = sampleCraterCrossSection(landCraters, origin.x, origin.z, maxR, 88);
      let maxAbs = 2.0;
      for (const p of pts) if (Math.abs(p.height) > maxAbs) maxAbs = Math.abs(p.height);
      const midY = H * 0.42, scaleY = (H * 0.42) / maxAbs;
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, midY); ctx.lineTo(W, midY); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(0, midY);
      for (let i = 0; i < pts.length; i++) ctx.lineTo((i / (pts.length - 1)) * W, midY - pts[i].height * scaleY);
      ctx.lineTo(W, midY); ctx.closePath();
      ctx.fillStyle = 'rgba(249,115,22,0.18)'; ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = (i / (pts.length - 1)) * W, y = midY - pts[i].height * scaleY;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 1.6; ctx.stroke();
      dom.chartWaveMax.textContent = `-${maxAbs.toFixed(1)} m`;
    } else if (state.surface === SurfaceKind.Air) {
      if (dom.chartWaveTitle) dom.chartWaveTitle.textContent = 'Overpressure Δp(r)';
      const spec = EXPLOSION_SPECS[state.typeId];
      const frontR = isNuc
        ? evaluateNuclearState(state.tier, age, SurfaceKind.Air).pressureFrontM * 0.42
        : Math.max(0.5, (0.28 + age * spec.shockSpeedRatio) * (primaryBlast ? primaryBlast.renderRadius : state.radius));
      const maxR = Math.max(frontR * 1.4, isNuc ? 260 : 120);
      ctx.beginPath();
      for (let i = 0; i <= 80; i++) {
        const r = (i / 80) * maxR;
        const q = (r - frontR) / Math.max(6, maxR * 0.08);
        const p = r <= frontR ? Math.exp(-Math.pow((r - frontR) / (maxR * 0.16), 2)) * 0.9 : Math.exp(-q * q * 6.0);
        const x = (i / 80) * W, y = H - 8 - p * (H - 18);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1.6; ctx.stroke();
      dom.chartWaveMax.textContent = `${Math.round(frontR)} m`;
    } else {
      if (dom.chartWaveTitle) dom.chartWaveTitle.textContent = 'Radial wave h(r)';
      const maxR = isNuc ? 260 : 120;
      const pts = sampleWaveCrossSection(nuclearWaves, impactWaves, origin.x, origin.z, maxR, 88);
      let maxAbs = 2.0;
      for (const p of pts) if (Math.abs(p.height) > maxAbs) maxAbs = Math.abs(p.height);
      const midY = H * 0.56, scaleY = (H * 0.40) / maxAbs;
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, midY); ctx.lineTo(W, midY); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(0, midY);
      for (let i = 0; i < pts.length; i++) ctx.lineTo((i / (pts.length - 1)) * W, midY - pts[i].height * scaleY);
      ctx.lineTo(W, midY); ctx.closePath();
      ctx.fillStyle = 'rgba(147,197,253,0.18)'; ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = (i / (pts.length - 1)) * W, y = midY - pts[i].height * scaleY;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#93c5fd'; ctx.lineWidth = 1.6; ctx.stroke();
      dom.chartWaveMax.textContent = `±${maxAbs.toFixed(1)} m`;
    }
  }

  {
    const c = dom.chartEnv, ctx = c.getContext('2d'), W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    const spec = EXPLOSION_SPECS[state.typeId], T = spec.lifetimeSec, N = 64;

    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * T;
      const fl = smoothstep(0.01, 0.08, t) * (1 - smoothstep(spec.flameEndSec * 0.35, spec.flameEndSec, t));
      const x = (i / N) * W, y = H - 7 - fl * (H - 16);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#ea6d35'; ctx.lineWidth = 1.6; ctx.stroke();

    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * T;
      const sProg = clamp(t / Math.max(0.1, spec.shockMaxSec), 0, 1);
      const env = t <= spec.shockMaxSec ? Math.pow(1 - sProg, 0.7) * smoothstep(0.005, 0.04, t) : 0;
      const x = (i / N) * W, y = H - 7 - env * (H - 16);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#d4d4d4'; ctx.lineWidth = 1.3; ctx.stroke();

    const cx = clamp(age / T, 0, 1) * W;
    ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.moveTo(cx, 4); ctx.lineTo(cx, H - 4); ctx.stroke();
    dom.chartEnvMax.textContent = isNuc
      ? `Shock ${Math.round(evaluateNuclearState(state.tier, age, state.surface).visibleShockRadiusM)} m`
      : `${spec.flameEndSec.toFixed(2)} s burn`;
  }
}

let lastMobHudMetrics = '0.0s Wave 0m 0.00 m';

function updateTelemetry() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const age = primaryBlast ? primaryBlast.age : 0;

  let phase = inboundWarheads.length ? 'Inbound' : 'Idle';
  if (primaryBlast && !primaryBlast.expired) {
    if (age < 0.22) phase = state.typeId === 'focused' ? 'Precursor' : 'Flash & cavity';
    else if (age < spec.flameEndSec) phase = state.typeId === 'focused' ? 'Mach lance' : 'Fireball & shock';
    else if (age < spec.smokeFadeStartSec) phase = 'Buoyant ascent';
    else phase = 'Dissipating';
  }
  dom.hudPhase.textContent = phase;
  dom.hudTime.textContent = `${age.toFixed(2)} / ${spec.lifetimeSec.toFixed(2)} s`;

  let maxFront = 0;
  let metricLabel = 'Wave front';
  let heightLabel = 'Peak / cavity';
  if (state.surface === SurfaceKind.Land) {
    metricLabel = 'Crater radius';
    heightLabel = 'Depth / craters';
    const samplePt = primaryBlast ? primaryBlast.center : new THREE.Vector3(0, 0, 0);
    const newest = landCraters.craters.reduce((best, c) => (c.active && (!best || c.age < best.age) ? c : best), null);
    const craterSample = newest ? landCraters.evaluate(newest.x, newest.z) : landCraters.evaluate(samplePt.x, samplePt.z);
    const maxCr = landCraters.craters.reduce((acc, c) => (c.active ? Math.max(acc, c.apparentRadius) : acc), 0);
    dom.hudWfront.textContent = `${maxCr.toFixed(1)} m`;
    dom.hudHeight.textContent = `${craterSample.dy.toFixed(1)} m / ${landCraters.activeCount()}`;
    maxFront = maxCr || (newest ? newest.apparentRadius : 0);
  } else if (state.surface === SurfaceKind.Air) {
    metricLabel = 'Altitude';
    heightLabel = 'Burst radius';
    const alt = primaryBlast ? primaryBlast.center.y : midairAltitudeForType(state.typeId);
    const br = primaryBlast ? primaryBlast.renderRadius : state.radius;
    dom.hudWfront.textContent = `${alt.toFixed(0)} m`;
    dom.hudHeight.textContent = `${br.toFixed(1)} m`;
    maxFront = alt;
  } else {
    for (const w of nuclearWaves) if (w.front > maxFront) maxFront = w.front;
    for (const w of impactWaves.waves) {
      const f = IMPACT_WAVE_CONSTANTS.speed * w.spatialScale * w.age;
      if (f > maxFront) maxFront = f;
    }
    dom.hudWfront.textContent = `${maxFront.toFixed(1)} m`;
    if (state.typeId === 'nuclear') {
      const centerSample = nuclearWaves[0]
        ? evaluateSeaNuclearWave(nuclearWaves[0], nuclearWaves[0].x, nuclearWaves[0].z).height
        : 0;
      dom.hudHeight.textContent = `${(Math.abs(centerSample) > 0.2 ? centerSample : (nuclearWaves[0]?.amplitude || 0)).toFixed(2)} m`;
    } else {
      const activeH = impactWaves.waves[0]
        ? impactWaves.evaluate(
            impactWaves.waves[0].x + IMPACT_WAVE_CONSTANTS.speed * impactWaves.waves[0].spatialScale * impactWaves.waves[0].age,
            impactWaves.waves[0].z
          ).height
        : 0;
      dom.hudHeight.textContent = `${activeH.toFixed(2)} m`;
    }
  }
  if (dom.hudWfrontLabel) dom.hudWfrontLabel.textContent = metricLabel;
  if (dom.hudHeightLabel) dom.hudHeightLabel.textContent = heightLabel;

  if (state.typeId === 'nuclear') {
    const ns = evaluateNuclearState(state.tier, age, state.surface);
    dom.hudShock.textContent = `${Math.round(ns.pressureFrontM)} m`;
  } else {
    const shockR = age < spec.shockMaxSec
      ? spec.visualScaleMultiplier * state.radius * 0.65 * (0.22 + age * spec.shockSpeedRatio)
      : 0;
    dom.hudShock.textContent = shockR > 0 ? `${shockR.toFixed(0)} m` : '0 m';
  }
  dom.mobHudPhase.textContent = phase;
  const mobUnit = state.surface === SurfaceKind.Land ? 'Crater' : state.surface === SurfaceKind.Air ? 'Alt' : 'Wave';
  lastMobHudMetrics = `${age.toFixed(1)}s  ${mobUnit} ${maxFront.toFixed(0)}m  ${dom.hudHeight.textContent}`;
  dom.mobHudMetrics.textContent = state.manualTrigger
    ? `Tap to strike  ${age.toFixed(1)}s`
    : lastMobHudMetrics;
  drawCharts();
}

// ============================================================================
// UI Initialization & Event Bindings
// ============================================================================
const SHORT_ROLES = {
  thermobaric: '750 kg fuel-air pressure wave',
  he: '450 kg unitary HE, 5-lobe core',
  cluster: 'Cascading submunition salvo',
  incendiary: '280 kg slow thermal burn',
  focused: 'Tandem precursor + Mach lance',
  nuclear: '15 kt mushroom + 14 m sea wave',
};

const isMobileViewport = () => window.matchMedia('(max-width: 900px)').matches;

function setInspectorOpen(open) {
  dom.inspector.hidden = !open;
  dom.inspector.classList.toggle('mobile-open', open && isMobileViewport());
  document.body.classList.toggle('mobile-sheet-open', open && isMobileViewport());
  dom.btnParams.classList.toggle('active', open);
  dom.btnParams.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open && !isMobileViewport()) {
    const topRight = document.querySelector('.floating-top-right');
    const bottom = topRight ? Math.round(topRight.getBoundingClientRect().bottom) : 56;
    dom.inspector.style.top = `${bottom + 10}px`;
    dom.inspector.style.maxHeight = `calc(100svh - ${bottom + 88}px)`;
  } else {
    dom.inspector.style.top = '';
    dom.inspector.style.maxHeight = '';
  }
}

function setMobileParamsOpen(open) {
  setInspectorOpen(open);
}

function syncCollapseLabel() {
  dom.btnCollapse.textContent = isMobileViewport() ? 'Done' : 'Close';
  dom.btnCollapse.title = 'Close parameters';
}

function positionTypeMenu() {
  const rect = dom.pickerBtn.getBoundingClientRect();
  const pad = 12;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const menuW = Math.min(340, vw - pad * 2);
  dom.typePortalMenu.style.width = `${menuW}px`;
  const left = Math.max(pad, Math.min(rect.left, vw - menuW - pad));
  const top = Math.round(rect.bottom + 8);
  dom.typePortalMenu.style.top = `${top}px`;
  dom.typePortalMenu.style.left = `${Math.round(left)}px`;
  dom.typePortalMenu.style.maxHeight = `${Math.max(160, vh - top - pad)}px`;
}

function closeTypeMenu() {
  dom.typePortalMenu.hidden = true;
  dom.pickerBtn.setAttribute('aria-expanded', 'false');
}

function positionLinksMenu() {
  if (!dom.linksMenuBtn || !dom.linksPortalMenu) return;
  const rect = dom.linksMenuBtn.getBoundingClientRect();
  const pad = 12;
  const vw = window.innerWidth;
  const menuW = Math.min(214, vw - pad * 2);
  dom.linksPortalMenu.style.width = `${menuW}px`;
  const left = Math.max(pad, Math.min(rect.right - menuW, vw - menuW - pad));
  const top = Math.round(rect.bottom + 8);
  dom.linksPortalMenu.style.top = `${top}px`;
  dom.linksPortalMenu.style.left = `${Math.round(left)}px`;
}

function closeLinksMenu() {
  if (!dom.linksPortalMenu || !dom.linksMenuBtn) return;
  dom.linksPortalMenu.hidden = true;
  dom.linksMenuBtn.setAttribute('aria-expanded', 'false');
}

function renderTypeButtons() {
  const groups = { Conventional: [], Strategic: [] };
  for (const id of ORDER) groups[EXPLOSION_SPECS[id].group].push(EXPLOSION_SPECS[id]);
  dom.typePortalMenu.innerHTML = '';
  for (const [groupName, items] of Object.entries(groups)) {
    const grp = document.createElement('div');
    grp.className = 'portal-menu-group';
    const label = document.createElement('div');
    label.className = 'portal-menu-label';
    label.textContent = groupName;
    grp.appendChild(label);

    for (const spec of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
      btn.ariaSelected = spec.id === state.typeId ? 'true' : 'false';
      btn.className = 'portal-menu-item' + (spec.id === state.typeId ? ' active' : '');
      btn.dataset.type = spec.id;
      btn.innerHTML = `<span class="portal-item-main"><span class="dot" style="background:${spec.color}"></span>${spec.name}</span><span class="portal-item-role">${SHORT_ROLES[spec.id] || ''}</span>`;
      btn.addEventListener('click', () => {
        state.typeId = spec.id;
        state.radius = Math.round(spec.defaultRadiusM);
        closeTypeMenu();
        syncUI();
        if (state.autoLoop) {
          resetPrimaryBlast();
        } else {
          clearSceneToIdle();
          frameCamera(true);
        }
      });
      grp.appendChild(btn);
    }
    dom.typePortalMenu.appendChild(grp);
  }
}

dom.pickerBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const willOpen = dom.typePortalMenu.hidden;
  if (willOpen) {
    closeLinksMenu();
    setMobileParamsOpen(false);
    positionTypeMenu();
    dom.typePortalMenu.hidden = false;
    dom.pickerBtn.setAttribute('aria-expanded', 'true');
  } else {
    closeTypeMenu();
  }
});
if (dom.linksMenuBtn && dom.linksPortalMenu) {
  dom.linksMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = dom.linksPortalMenu.hidden;
    if (willOpen) {
      closeTypeMenu();
      setMobileParamsOpen(false);
      positionLinksMenu();
      dom.linksPortalMenu.hidden = false;
      dom.linksMenuBtn.setAttribute('aria-expanded', 'true');
    } else {
      closeLinksMenu();
    }
  });
  for (const link of dom.linksPortalMenu.querySelectorAll('a')) {
    link.addEventListener('click', () => {
      window.setTimeout(closeLinksMenu, 0);
    });
  }
}
document.addEventListener('pointerdown', (e) => {
  if (!dom.typePortalMenu.hidden && !dom.typePortalMenu.contains(e.target) && !dom.pickerBtn.contains(e.target)) {
    closeTypeMenu();
  }
  if (dom.linksPortalMenu && !dom.linksPortalMenu.hidden && !dom.linksPortalMenu.contains(e.target) && !dom.linksMenuBtn.contains(e.target)) {
    closeLinksMenu();
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!dom.typePortalMenu.hidden) closeTypeMenu();
    if (dom.linksPortalMenu && !dom.linksPortalMenu.hidden) closeLinksMenu();
  }
});
window.addEventListener('resize', () => {
  if (dom.linksPortalMenu && !dom.linksPortalMenu.hidden) positionLinksMenu();
});

const PAUSE_ICON_SVG = '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5.75 3.75V12.25M10.25 3.75V12.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const PLAY_ICON_SVG = '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5.25 3.75L12.25 8L5.25 12.25V3.75Z" fill="currentColor"/></svg>';

function updatePauseBtn() {
  dom.btnPause.innerHTML = state.paused ? PLAY_ICON_SVG : PAUSE_ICON_SVG;
  dom.btnPause.setAttribute('aria-label', state.paused ? 'Resume simulation' : 'Pause simulation');
  dom.btnPause.classList.toggle('active', state.paused);
}

function updateAimCursorState() {
  const aiming = state.manualTrigger || shiftHeld;
  dom.viewport.classList.toggle('aiming', aiming);
  dom.btnManual.classList.toggle('active', state.manualTrigger);
  dom.btnMobileAim.classList.toggle('active', state.manualTrigger);
  dom.fireLabel.textContent = state.manualTrigger ? 'Aiming' : 'Aim';
  dom.mobHudMetrics.textContent = state.manualTrigger ? 'Tap to detonate' : lastMobHudMetrics;
  if (!aiming) {
    aimReticle.visible = false;
    aimPreviewLine.visible = false;
    aimAltLine.visible = false;
    aimGroundZeroRing.visible = false;
    dom.aimReadout.textContent = 'Shift+Click';
  } else if (!aimReticle.visible) {
    dom.aimReadout.textContent = state.surface === SurfaceKind.Land ? 'Land' : state.surface === SurfaceKind.Air ? `Midair ${midairAltitudeForType()} m` : 'Sea';
  }
}

function syncUI() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const isNuc = state.typeId === 'nuclear';
  const isCluster = state.typeId === 'cluster';
  const isFocused = state.typeId === 'focused';

  dom.pickerDot.style.background = spec.color;
  dom.pickerName.textContent = spec.name;
  for (const b of dom.typePortalMenu.querySelectorAll('.portal-menu-item')) {
    const active = b.dataset.type === state.typeId;
    b.classList.toggle('active', active);
    b.ariaSelected = active ? 'true' : 'false';
  }

  for (const b of dom.surfBtns) b.classList.toggle('active', Number(b.dataset.surf) === state.surface);
  for (const b of dom.weatherBtns) b.classList.toggle('active', b.dataset.weather === state.weatherPreset);
  for (const b of dom.camBtns) b.classList.toggle('active', b.dataset.cam === state.camMode);

  dom.rowTier.hidden = !isNuc;
  dom.rowWscale.hidden = !isNuc;
  dom.rowRadius.hidden = isNuc;
  dom.rowCount.hidden = !isCluster;
  dom.rowAngle.hidden = !isFocused;

  dom.ctrlTier.value = String(state.tier);
  dom.valTier.textContent = `${state.tier}×`;
  dom.ctrlWscale.value = state.waveScale.toFixed(1);
  dom.valWscale.textContent = `${state.waveScale.toFixed(1)}×`;
  dom.ctrlRadius.value = String(state.radius);
  dom.valRadius.textContent = `${state.radius} m`;
  dom.ctrlCount.value = String(state.subCount);
  dom.valCount.textContent = `${state.subCount}`;
  dom.ctrlAngle.value = String(state.pitchDeg);
  dom.valAngle.textContent = `${state.pitchDeg}°`;
  dom.ctrlWind.value = String(state.windSpeed);
  dom.valWind.textContent = `${state.windSpeed} m/s`;
  dom.ctrlRain.value = String(state.rainPct);
  dom.valRain.textContent = `${state.rainPct}%`;
  dom.ctrlFog.value = String(state.fogPct);
  dom.valFog.textContent = `${state.fogPct}%`;
  dom.ctrlSpeed.value = state.speed.toFixed(1);
  dom.valSpeed.textContent = `${state.speed.toFixed(1)}×`;
  dom.ctrlMobSpeed.value = state.speed.toFixed(1);
  dom.valMobSpeed.textContent = `${state.speed.toFixed(1)}×`;

  dom.ctrlWaves.checked = state.showWaves;
  dom.ctrlApproach.checked = state.showApproach;
  dom.ctrlRainLayer.checked = state.showRain;
  dom.ctrlWire.checked = state.showWire;
  dom.ctrlShock.checked = state.showShock;
  dom.ctrlCliff.checked = state.showCliff;
  if (dom.ctrlAutoLoop) dom.ctrlAutoLoop.checked = state.autoLoop;
  if (dom.btnAutoLoop) {
    dom.btnAutoLoop.classList.toggle('active', state.autoLoop);
    dom.btnAutoLoop.setAttribute('aria-pressed', state.autoLoop ? 'true' : 'false');
    dom.btnAutoLoop.title = state.autoLoop ? 'Auto-loop: On (click to disable)' : 'Auto-loop: Off (click to enable)';
  }

  const wp = WEATHER_PRESETS[state.weatherPreset];
  weatherEngine.setTargets({
    rain: state.rainPct / 100,
    mist: state.fogPct / 100,
    storm: wp ? wp.storm : Math.max(0, (state.rainPct - 40) / 60),
    speed: state.windSpeed,
  });
  const isLand = state.surface === SurfaceKind.Land;
  landRange.group.visible = isLand;
  landRange.landmarks.visible = isLand && state.showCliff;
  seaMesh.visible = !isLand;
  seaWireMesh.visible = !isLand && state.showWire;
  cliff.group.visible = !isLand && state.showCliff;
  cliff.deckMesh.visible = false;
  shipTarget.visible = !isLand;
  kelvinWakeMesh.visible = !isLand;
  if (isLand) {
    landRange.terrainMat.wireframe = state.showWire;
  }

  dom.specLife.textContent = `${spec.lifetimeSec.toFixed(1)} s`;
  if (isNuc) {
    dom.specTnt.textContent = `${state.tier * 15} kt`;
    dom.specFlame.textContent = `${spec.flameEndSec.toFixed(2)} s`;
    dom.specWspeed.textContent = `${(NUCLEAR_WAVE_CONSTANTS.speed * Math.sqrt(state.waveScale)).toFixed(1)} m/s`;
  } else {
    dom.specTnt.textContent = `${spec.tntEquivalentKg} kg`;
    dom.specFlame.textContent = `${spec.flameEndSec.toFixed(2)} s`;
    dom.specWspeed.textContent = `${(IMPACT_WAVE_CONSTANTS.speed * Math.sqrt(Math.sqrt(state.radius / 18))).toFixed(1)} m/s`;
  }
  updateAimCursorState();
}

function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => { dom.toast.hidden = true; }, 2200);
}

async function copyTextReliable(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}

function openCppModal() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const surfLabel = ['Sea', 'Land', 'Midair'][state.surface] || 'Sea';
  dom.cppTitle.textContent = `C++20 Integration ${spec.name} (${surfLabel})`;
  dom.cppCode.textContent = buildCppSnippet();
  dom.cppBackdrop.hidden = false;
}

function closeCppModal() {
  dom.cppBackdrop.hidden = true;
}

function buildCppSnippet() {
  const surfNames = ['SurfaceKind::Sea', 'SurfaceKind::Land', 'SurfaceKind::Air'];
  const sName = surfNames[state.surface] || 'SurfaceKind::Sea';
  const enumMap = {
    he: 'ExplosionKind::HighExplosive',
    cluster: 'ExplosionKind::Cluster',
    incendiary: 'ExplosionKind::Incendiary',
    thermobaric: 'ExplosionKind::Thermobaric',
    focused: 'ExplosionKind::FocusedJet',
    nuclear: 'ExplosionKind::Nuclear',
  };
  if (state.surface === SurfaceKind.Land) {
    return `#include <shockwave/shockwave.hpp>

shockwave::land::LandCraterField craters;
craters.add(hitX, shockwave::land::evaluateTerrainBaseHeight(hitX, hitZ), hitZ,
            shockwave::${enumMap[state.typeId]}, /*blastRadiusM=*/${state.radius.toFixed(1)}f);
craters.advance(dt);

const auto c = craters.evaluate(queryX, queryZ);
const auto ej = shockwave::land::evaluateEjectaCurtainState(
    shockwave::${enumMap[state.typeId]}, age, ${state.radius.toFixed(1)}f);
const auto mach = shockwave::land::evaluateGroundMachStem(
    hitX, hitZ, frontRadius, /*width=*/18.0f, /*strength=*/1.0f, queryX, queryZ);`;
  }
  if (state.typeId === 'nuclear') {
    return `#include <shockwave/shockwave.hpp>

const auto nuc = shockwave::evaluateNuclearState(
    ${state.tier}, /*ageSeconds=*/1.0f, shockwave::${sName});

SeaNuclearWave wave{};
wave.x = 0.0f;
wave.z = 0.0f;
wave.active = true;
wave.lengthScale = ${state.waveScale.toFixed(1)}f;
wave.Advance(dt);

const auto sample = EvaluateSeaNuclearWave(wave, queryX, queryZ);`;
  }
  return `#include <shockwave/shockwave.hpp>

constexpr auto spec =
    shockwave::explosionSpec(shockwave::${enumMap[state.typeId]});

SeaImpactWaves impacts;
impacts.Start(hitX, hitZ, /*blastRadius=*/${state.radius.toFixed(1)}f);
impacts.Advance(dt);

const auto ripple = impacts.Evaluate(queryX, queryZ);`;
}

function clearEjecta() {
  for (const ej of activeEjecta) {
    scene.remove(ej.mesh);
    if (ej.geo) ej.geo.dispose();
    ej.mat.dispose();
  }
  activeEjecta.length = 0;
  sparkSystem.clear();
}

function clearSceneToIdle() {
  for (const b of activeBlasts) b.dispose();
  activeBlasts.length = 0;
  for (const w of inboundWarheads) disposeInboundWarhead(w);
  inboundWarheads.length = 0;
  nuclearWaves.length = 0;
  impactWaves.clear();
  landCraters.clear();
  syncCraterUniforms(null, null);
  splashSystem.clear();
  clearEjecta();
  for (const sm of activeSplashMeshes) {
    scene.remove(sm.mesh);
    sm.mat.dispose();
  }
  activeSplashMeshes.length = 0;
  primaryBlast = null;
  sceneClearedIdle = true;
  blastPointLight.intensity = 0;
  sharedSkyBlastUniforms.uBlastIntensity.value = 0;
  if (state.paused) stepAndRender(0.016, 0);
}

// Event Listeners
for (const b of dom.surfBtns) {
  b.addEventListener('click', () => {
    const nextSurf = Number(b.dataset.surf);
    if (nextSurf !== state.surface) {
      clearSceneToIdle();
    }
    state.surface = nextSurf;
    syncUI();
    if (state.autoLoop) {
      sceneClearedIdle = false;
      resetPrimaryBlast();
    } else {
      frameCamera(true);
    }
  });
}
for (const b of dom.weatherBtns) {
  b.addEventListener('click', () => {
    const key = b.dataset.weather;
    const preset = WEATHER_PRESETS[key];
    if (!preset) return;
    state.weatherPreset = key;
    state.rainPct = preset.rain;
    state.fogPct = preset.mist;
    state.windSpeed = preset.windSpeed;
    syncUI();
  });
}
for (const b of dom.camBtns) {
  b.addEventListener('click', () => { state.camMode = b.dataset.cam; syncUI(); frameCamera(false); });
}
dom.btnReplay.addEventListener('click', resetPrimaryBlast);
dom.btnPause.addEventListener('click', () => { state.paused = !state.paused; updatePauseBtn(); });
if (dom.btnClear) {
  dom.btnClear.addEventListener('click', clearSceneToIdle);
}
dom.btnParams.addEventListener('click', (e) => {
  e.stopPropagation();
  closeTypeMenu();
  setInspectorOpen(dom.inspector.hidden);
});
dom.btnCollapse.addEventListener('click', () => {
  setInspectorOpen(false);
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dom.inspector.hidden && dom.cppBackdrop.hidden && dom.typePortalMenu.hidden) {
    setInspectorOpen(false);
  }
});
syncCollapseLabel();
dom.btnReset.addEventListener('click', () => {
  landCraters.clear();
  syncCraterUniforms(null, null);
  clearEjecta();
  Object.assign(state, DEFAULT_PARAMS);
  syncUI();
  resetPrimaryBlast();
});
dom.btnCpp.addEventListener('click', () => {
  closeTypeMenu();
  setMobileParamsOpen(false);
  openCppModal();
});
dom.btnCppClose.addEventListener('click', closeCppModal);
dom.cppBackdrop.addEventListener('click', (e) => {
  if (e.target === dom.cppBackdrop) closeCppModal();
});
dom.btnCppCopy.addEventListener('click', async () => {
  const ok = await copyTextReliable(dom.cppCode.textContent || '');
  showToast(ok ? 'Copied C++20 snippet' : 'Select code to copy');
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dom.cppBackdrop.hidden) closeCppModal();
});
dom.btnManual.addEventListener('click', () => {
  state.manualTrigger = !state.manualTrigger;
  updateAimCursorState();
});
if (dom.btnAutoLoop) {
  dom.btnAutoLoop.addEventListener('click', () => {
    state.autoLoop = !state.autoLoop;
    autoLoopCooldown = AUTO_LOOP_DELAY_SEC;
    syncUI();
  });
}
if (dom.ctrlAutoLoop) {
  dom.ctrlAutoLoop.addEventListener('change', () => {
    state.autoLoop = dom.ctrlAutoLoop.checked;
    autoLoopCooldown = AUTO_LOOP_DELAY_SEC;
    syncUI();
  });
}
// Prevent stale dt jumps or instant surprise blasts when returning from another browser tab
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    lastTs = performance.now();
    autoLoopCooldown = Math.max(autoLoopCooldown, 3.0);
  }
});
window.addEventListener('focus', () => {
  lastTs = performance.now();
  autoLoopCooldown = Math.max(autoLoopCooldown, 2.5);
});
dom.btnMobileAim.addEventListener('click', () => {
  state.manualTrigger = !state.manualTrigger;
  setMobileParamsOpen(false);
  updateAimCursorState();
});
dom.ctrlSpeed.addEventListener('input', () => { state.speed = Number(dom.ctrlSpeed.value); syncUI(); });
dom.ctrlMobSpeed.addEventListener('input', () => { state.speed = Number(dom.ctrlMobSpeed.value); syncUI(); });
dom.ctrlTier.addEventListener('input', () => { state.tier = Number(dom.ctrlTier.value); syncUI(); });
dom.ctrlWscale.addEventListener('input', () => { state.waveScale = Number(dom.ctrlWscale.value); syncUI(); });
dom.ctrlRadius.addEventListener('input', () => { state.radius = Number(dom.ctrlRadius.value); syncUI(); });
dom.ctrlCount.addEventListener('input', () => { state.subCount = Number(dom.ctrlCount.value); syncUI(); });
dom.ctrlAngle.addEventListener('input', () => { state.pitchDeg = Number(dom.ctrlAngle.value); syncUI(); });
dom.ctrlWind.addEventListener('input', () => { state.windSpeed = Number(dom.ctrlWind.value); state.weatherPreset = 'custom'; syncUI(); });
dom.ctrlRain.addEventListener('input', () => { state.rainPct = Number(dom.ctrlRain.value); state.weatherPreset = 'custom'; syncUI(); });
dom.ctrlFog.addEventListener('input', () => { state.fogPct = Number(dom.ctrlFog.value); state.weatherPreset = 'custom'; syncUI(); });
dom.ctrlWaves.addEventListener('change', () => { state.showWaves = dom.ctrlWaves.checked; syncUI(); });
dom.ctrlApproach.addEventListener('change', () => { state.showApproach = dom.ctrlApproach.checked; syncUI(); });
dom.ctrlRainLayer.addEventListener('change', () => { state.showRain = dom.ctrlRainLayer.checked; syncUI(); });
dom.ctrlWire.addEventListener('change', () => { state.showWire = dom.ctrlWire.checked; syncUI(); });
dom.ctrlShock.addEventListener('change', () => { state.showShock = dom.ctrlShock.checked; syncUI(); });
dom.ctrlCliff.addEventListener('change', () => { state.showCliff = dom.ctrlCliff.checked; syncUI(); });

// Raycast Hover Reticle + Click-to-Detonate
const raycaster = new THREE.Raycaster();
const ndcPointer = new THREE.Vector2();
let downPos = { x: 0, y: 0 };

function pickAimSurface(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  ndcPointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  ndcPointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndcPointer, camera);

  if (state.surface === SurfaceKind.Land && landRange.group.visible) {
    const landHits = raycaster.intersectObject(landRange.terrainMesh, false);
    if (landHits.length > 0) {
      const pt = landHits[0].point.clone();
      pt.y = evaluateTerrainBaseHeight(pt.x, pt.z);
      return { point: pt, surface: SurfaceKind.Land };
    }
  }
  if (state.surface === SurfaceKind.Air) {
    const burstAlt = midairAltitudeForType(state.typeId);
    const isNuc = state.typeId === 'nuclear';
    const airPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -burstAlt);
    const hitPt = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(airPlane, hitPt)) {
      const camDist = camera.position.distanceTo(hitPt);
      if (camDist >= 24 && camDist <= 460 && hitPt.length() < 650) {
        return { point: hitPt, surface: SurfaceKind.Air };
      }
    }
    // Aiming into open sky above the horizon: place airburst directly along the crosshair ray!
    const targetDist = clamp(camera.position.distanceTo(controls.target) * 0.96, isNuc ? 260 : 135, isNuc ? 520 : 310);
    const skyPt = raycaster.ray.origin.clone().addScaledVector(raycaster.ray.direction, targetDist);
    skyPt.y = clamp(skyPt.y, burstAlt * 0.60, isNuc ? 380 : 220);
    return { point: skyPt, surface: SurfaceKind.Air };
  }
  if (cliff.group.visible) {
    const cliffHits = raycaster.intersectObjects([cliff.cliffMesh], false);
    if (cliffHits.length > 0 && cliffHits[0].point.y > 1.2) {
      return { point: cliffHits[0].point.clone(), surface: SurfaceKind.Land };
    }
  }
  if (seaMesh.visible) {
    const seaHits = raycaster.intersectObject(seaMesh, false);
    if (seaHits.length > 0) {
      const pt = seaHits[0].point.clone();
      pt.y = 0;
      return { point: pt, surface: SurfaceKind.Sea };
    }
  }
  return null;
}

renderer.domElement.addEventListener('pointermove', (e) => {
  shiftHeld = e.shiftKey;
  if (!state.manualTrigger && !shiftHeld) {
    updateAimCursorState();
    return;
  }
  updateAimCursorState();
  const hit = pickAimSurface(e.clientX, e.clientY);
  if (!hit) {
    aimReticle.visible = false;
    aimPreviewLine.visible = false;
    aimAltLine.visible = false;
    aimGroundZeroRing.visible = false;
    dom.aimReadout.textContent = 'Out of range';
    return;
  }
  const isNuc = state.typeId === 'nuclear';
  const ringR = isNuc ? evaluateNuclearState(state.tier, 0, hit.surface).radiusM * 0.45 : state.radius;
  aimReticle.position.set(hit.point.x, hit.point.y + 0.45, hit.point.z);
  aimReticle.scale.setScalar(ringR);
  aimReticle.visible = true;

  const incDir = makeIncomingDir();
  const start = hit.point.clone().sub(incDir.multiplyScalar(isNuc ? 260 : 150));
  aimLineGeo.setFromPoints([start, hit.point]);
  aimPreviewLine.visible = true;

  if (hit.surface === SurfaceKind.Air) {
    aimAltGeo.setFromPoints([new THREE.Vector3(hit.point.x, 0.25, hit.point.z), hit.point]);
    aimAltLine.visible = true;
    aimGroundZeroRing.position.set(hit.point.x, 0.35, hit.point.z);
    aimGroundZeroRing.scale.setScalar(ringR * 0.55);
    aimGroundZeroRing.visible = true;
    dom.aimReadout.textContent = `Alt ${Math.round(hit.point.y)} m`;
  } else {
    aimAltLine.visible = false;
    aimGroundZeroRing.visible = false;
    dom.aimReadout.textContent = hit.surface === SurfaceKind.Land ? 'Land' : 'Sea';
  }
});

window.addEventListener('keydown', (e) => { if (e.key === 'Shift') { shiftHeld = true; updateAimCursorState(); } });
window.addEventListener('keyup', (e) => { if (e.key === 'Shift') { shiftHeld = false; updateAimCursorState(); } });
window.addEventListener('blur', () => { shiftHeld = false; updateAimCursorState(); });

renderer.domElement.addEventListener('pointerdown', (e) => { downPos = { x: e.clientX, y: e.clientY }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  const move = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  if (move > 10 || (!state.manualTrigger && !e.shiftKey)) return;
  const hit = pickAimSurface(e.clientX, e.clientY);
  if (!hit) return;
  launchInboundStrike(hit.point, hit.surface, false);
  dom.aimReadout.textContent = 'Inbound';
});

window.addEventListener('resize', () => {
  if (!dom.inspector.hidden) {
    dom.inspector.classList.toggle('mobile-open', isMobileViewport());
    document.body.classList.toggle('mobile-sheet-open', isMobileViewport());
  } else {
    document.body.classList.remove('mobile-sheet-open');
  }
  syncCollapseLabel();
  if (!dom.typePortalMenu.hidden) positionTypeMenu();
  const w = dom.viewport.clientWidth, h = dom.viewport.clientHeight;
  if (w > 0 && h > 0) {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    sceneRT.dispose();
    hdrRT.dispose();
    sceneCopyRT.dispose();
    volRT.dispose();
    sceneRT = createRenderTarget(true);
    hdrRT = createRenderTarget(false);
    sceneCopyRT = createRenderTarget(false);
    volRT = createVolRenderTarget();
    sparkSystem.setSceneDepthTexture(sceneRT.depthTexture);
    hdrCopyMat.uniforms.uSceneTex.value = sceneRT.texture;
    volCompositeMat.uniforms.uSceneTex.value = volRT.texture;
    blitMat.uniforms.uSceneTex.value = hdrRT.texture;
    stepAndRender(0.016, 0);
  }
});

// ============================================================================
// Main Frame Loop (4-Pass True Linear HDR + Bloom + Single ACES Filmic)
// ============================================================================
let lastTs = performance.now();
const tmpVP = new THREE.Matrix4();
const tmpInvVP = new THREE.Matrix4();
const tmpViewport = new THREE.Vector2();
const tmpVolViewport = new THREE.Vector2();
const _scissorCorner = new THREE.Vector4();
let externalCaptureMode = false;

function stepAndRender(rawDt, dt) {
  simClock += dt;

  if (!userInteracting) {
    if (state.camMode === 'follow' && primaryBlast && !primaryBlast.expired) {
      const focus = primaryBlast.plumeFocusPoint();
      const span = primaryBlast.typeId === 'nuclear' ? 240 + state.tier * 18 : Math.max(58, primaryBlast.radius * 3.4);
      const goalP = focus.clone().add(new THREE.Vector3(span * 0.78, span * 0.12, span * 1.05));
      goalP.y = Math.max(14, goalP.y);
      controls.target.lerp(focus, 1 - Math.exp(-8 * rawDt));
      camera.position.lerp(goalP, 1 - Math.exp(-5 * rawDt));
    } else if (camGoalPos && camGoalTarget) {
      camera.position.lerp(camGoalPos, 1 - Math.exp(-7 * rawDt));
      controls.target.lerp(camGoalTarget, 1 - Math.exp(-7 * rawDt));
      if (camera.position.distanceTo(camGoalPos) < 1.2) {
        camGoalPos = null;
        camGoalTarget = null;
      }
    }
  }
  controls.update();
  // Keep camera above surface & keep sky dome camera-centered so horizon never far-clips!
  const floorH = state.surface === SurfaceKind.Land
    ? evaluateTerrainBaseHeight(camera.position.x, camera.position.z)
    : 0.0;
  if (camera.position.y < floorH + 3.0) camera.position.y = floorH + 3.0;
  if (controls.target.y < 0.0) controls.target.y = 0.0;
  skyDome.position.copy(camera.position);

  if (dt > 0) {
    for (let i = inboundWarheads.length - 1; i >= 0; i--) {
      const w = inboundWarheads[i];
      w.elapsed += dt;
      const u = clamp(w.elapsed / w.duration, 0, 1);
      const targetVis = w.visualEnd || w.end;
      const pos = w.start.clone().lerp(targetVis, u);
      const tail = w.start.clone().lerp(targetVis, Math.max(0, u - 0.35));
      w.line.geometry.setFromPoints([tail, pos]);
      w.head.position.copy(pos);
      if (u >= 1) {
        disposeInboundWarhead(w);
        inboundWarheads.splice(i, 1);
        spawnDetonationImmediate(w.end, w.surface, null, null, true);
      }
    }

    for (let i = nuclearWaves.length - 1; i >= 0; i--) {
      nuclearWaves[i].advance(dt);
      if (!nuclearWaves[i].active) nuclearWaves.splice(i, 1);
    }
    impactWaves.advance(dt);
    landCraters.advance(dt);
    sparkSystem.advance(dt);
    splashSystem.advance(dt);
    weatherEngine.advance(dt);
    const [wx, wz] = weatherEngine.windXZ();
    rainField.advance(dt, wx, wz);

    for (let i = activeEjecta.length - 1; i >= 0; i--) {
      const ej = activeEjecta[i];
      ej.age += dt;
      if (ej.age >= ej.life) {
        scene.remove(ej.mesh);
        if (ej.geo) ej.geo.dispose();
        ej.mat.dispose();
        activeEjecta.splice(i, 1);
        continue;
      }
      if (ej.kind === 'curtain') {
        const st = evaluateEjectaCurtainState(ej.typeId, ej.age, ej.radius);
        ej.mesh.scale.set(Math.max(1.0, st.sheetRadius), Math.max(0.5, st.sheetHeight), Math.max(1.0, st.sheetRadius));
        ej.mat.uniforms.uLifeFrac.value = ej.age / ej.life;
      } else {
        ej.mat.uniforms.uAge.value = ej.age;
      }
    }

    for (let i = activeSplashMeshes.length - 1; i >= 0; i--) {
      const sm = activeSplashMeshes[i];
      sm.age += dt;
      if (sm.age >= sm.life) {
        scene.remove(sm.mesh);
        sm.mat.dispose();
        activeSplashMeshes.splice(i, 1);
        continue;
      }
      const u = sm.age / sm.life;
      const rad = sm.radius * (0.35 + 0.92 * Math.sqrt(u));
      const h = sm.peakH * Math.sin(Math.min(1, u * 1.45) * Math.PI * 0.5) * Math.pow(1 - u, 0.72);
      sm.mesh.scale.set(rad, Math.max(0.5, h), rad);
      sm.mat.uniforms.uLifeFrac.value = u;
    }
  }

  camera.updateMatrixWorld();
  tmpVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  tmpInvVP.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
  renderer.getDrawingBufferSize(tmpViewport);
  tmpVolViewport.set(volRT.width, volRT.height);

  // Update 8-lane coprime GPU rain streaks
  const [rwx, rwz] = weatherEngine.windXZ();
  const rainActive = state.showRain && weatherEngine.rain > 0.01;
  rainMesh.visible = rainActive;
  if (rainActive) {
    rainField.packUniforms(
      camera.position.x,
      camera.position.y,
      camera.position.z,
      rwx,
      rwz,
      rainLaneShifts,
      rainLaneVels
    );
    rainMat.uniforms.uViewport.value.copy(tmpViewport);
    rainMat.uniforms.uViewMat.value.copy(camera.matrixWorldInverse);
    rainMat.uniforms.uProjMat.value.copy(camera.projectionMatrix);
    rainMat.uniforms.uRainAlpha.value = clamp(weatherEngine.rain * 1.05, 0, 1);
    rainMat.uniforms.uDropCount.value = Math.round(RAIN_LIMIT * (0.25 + 0.75 * weatherEngine.rain));
  }

  let brightLight = 0;
  let oceanBlastIntensity = 0;
  let oceanBlastRadius = 60.0;
  for (let i = activeBlasts.length - 1; i >= 0; i--) {
    const b = activeBlasts[i];
    b.update(dt, tmpVP, tmpInvVP, tmpVolViewport, tmpViewport);
    if (b.expired) {
      if (primaryBlast === b) primaryBlast = activeBlasts[i - 1] || null;
      activeBlasts.splice(i, 1);
    } else if (b === primaryBlast) {
      const fadeIn = smoothstep(0.0, 0.06, b.age);
      const fadeOut = 1 - smoothstep(b.spec.flameEndSec * 0.25, b.spec.flameEndSec * 1.25, b.age);
      const fade = fadeIn * fadeOut;
      const isNuc = b.typeId === 'nuclear';
      const isFocused = b.typeId === 'focused';
      brightLight = Math.max(brightLight, fade * (isNuc ? 13.5 : isFocused ? 10.5 : 8.5));
      oceanBlastRadius = b.renderRadius;
      sharedSkyBlastUniforms.uBlastPos.value.copy(b.center);
      if (isFocused) {
        sharedSkyBlastUniforms.uBlastColor.value.setRGB(0.35, 0.78, 1.0);
        blastPointLight.color.set('#7dd3fc');
        oceanBlastIntensity = Math.max(oceanBlastIntensity, fade * 2.45);
      } else {
        sharedSkyBlastUniforms.uBlastColor.value.setRGB(1.0, 0.44, 0.06);
        blastPointLight.color.set('#ff8f22');
        oceanBlastIntensity = Math.max(oceanBlastIntensity, fade * (isNuc ? 2.55 : 2.05));
      }
      blastPointLight.position.copy(b.center).add(new THREE.Vector3(0, b.renderRadius * 0.48, 0));
    }
  }
  blastPointLight.intensity = brightLight;
  sharedSkyBlastUniforms.uBlastIntensity.value = oceanBlastIntensity;
  seaMat.uniforms.uBlastRadius.value = oceanBlastRadius;
  landRange.terrainMat.uniforms.uBlastRadius.value = oceanBlastRadius;

  if (activeBlasts.length > 0 || inboundWarheads.length > 0) {
    autoLoopCooldown = AUTO_LOOP_DELAY_SEC;
  } else if (state.autoLoop && !state.paused && !state.manualTrigger && !externalCaptureMode && !sceneClearedIdle) {
    autoLoopCooldown = Math.max(0, autoLoopCooldown - rawDt);
    if (autoLoopCooldown <= 0) {
      autoLoopCooldown = AUTO_LOOP_DELAY_SEC;
      launchInboundStrike(targetCenterForSurface(state.surface), state.surface, true);
    }
  }

  updateSeaMesh(simClock);
  updateTelemetry();

  // Pass 1: Opaque sky/ocean/terrain/cliffs/surf/destroyer/wake -> sceneRT (Linear HDR + Depth)
  renderer.setRenderTarget(sceneRT);
  renderer.clear();
  renderer.render(scene, camera);

  // Pass 2: Copy Linear HDR scene -> hdrRT (no tonemapping yet!)
  hdrCopyMat.uniforms.uSceneTex.value = sceneRT.texture;
  renderer.setRenderTarget(hdrRT);
  renderer.clear();
  volumeScene.children.length = 0;
  volumeScene.add(hdrCopyMesh);
  renderer.render(volumeScene, orthoCam);

  // Pass 3: Render volumetric blasts into sub-Retina half-res volRT with per-blast hardware scissor culling,
  // then bilinearly composite premultiplied Linear HDR volRT onto full-res hdrRT (~10-40x faster on Retina!)
  let sortedBlasts = null;
  if (activeBlasts.length > 0) {
    sortedBlasts = [...activeBlasts].sort(
      (a, b) => camera.position.distanceToSquared(b.plumeFocusPoint()) - camera.position.distanceToSquared(a.plumeFocusPoint())
    );

    volRT.scissorTest = false;
    renderer.setRenderTarget(volRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.setClearColor(0x000000, 1);

    let drewAnyVol = false;
    for (const b of sortedBlasts) {
      const sc = b.projectScissorRect(tmpVP, volRT.width, volRT.height);
      if (!sc) continue;
      volRT.scissor.set(sc.x, sc.y, sc.w, sc.h);
      volRT.scissorTest = true;
      renderer.setRenderTarget(volRT);
      volumeScene.children.length = 0;
      volumeScene.add(b.volumeMesh);
      renderer.render(volumeScene, orthoCam);
      drewAnyVol = true;
    }
    volRT.scissorTest = false;

    if (drewAnyVol) {
      volCompositeMat.uniforms.uSceneTex.value = volRT.texture;
      renderer.setRenderTarget(hdrRT);
      volumeScene.children.length = 0;
      volumeScene.add(volCompositeMesh);
      renderer.render(volumeScene, orthoCam);
    }

    // Pass 3b: Real optical screen-space refraction displacement + per-channel RGB chromatic dispersion
    // + obstacle diffraction (1 active shock copy per frame keeps multi-bomb salvos locked at 60 FPS!)
    let shocksDrawn = 0;
    for (let i = sortedBlasts.length - 1; i >= 0 && shocksDrawn < 1; i--) {
      const b = sortedBlasts[i];
      if (!b.shockActive) continue;
      shocksDrawn++;
      hdrCopyMat.uniforms.uSceneTex.value = hdrRT.texture;
      renderer.setRenderTarget(sceneCopyRT);
      renderer.clear();
      volumeScene.children.length = 0;
      volumeScene.add(hdrCopyMesh);
      renderer.render(volumeScene, orthoCam);

      renderer.setRenderTarget(hdrRT);
      volumeScene.children.length = 0;
      volumeScene.add(b.shockMesh);
      renderer.render(volumeScene, orthoCam);
    }
  }

  // Pass 3c: Additive HDR velocity-aligned sparks & ricochet embers into hdrRT AFTER volumetric smoke,
  // using sceneRT.depthTexture for exact hardware-depth occlusion behind terrain/walls/destroyer!
  if (sparkSystem.activeCount() > 0) {
    renderer.setRenderTarget(hdrRT);
    renderer.render(sparkScene, camera);
  }

  // Pass 4: Selective bright-core bloom + SINGLE ACES Filmic + subtle vignette + sRGB -> screen
  blitMat.uniforms.uTexelSize.value.set(1 / Math.max(1, tmpViewport.x), 1 / Math.max(1, tmpViewport.y));
  renderer.setRenderTarget(null);
  renderer.clear();
  volumeScene.children.length = 0;
  volumeScene.add(blitMesh);
  renderer.render(volumeScene, orthoCam);
}

function animate(now) {
  requestAnimationFrame(animate);
  if (externalCaptureMode) return;
  const rawDt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
  lastTs = now;
  const dt = state.paused ? 0 : rawDt * state.speed;
  stepAndRender(rawDt, dt);
}

// Deterministic capture helper for frame-exact screenshots
window.__shockwave = {
  setCaptureMode(enabled) {
    externalCaptureMode = !!enabled;
  },
  configure(opts = {}) {
    if (opts.weatherPreset && WEATHER_PRESETS[opts.weatherPreset]) {
      const p = WEATHER_PRESETS[opts.weatherPreset];
      state.weatherPreset = opts.weatherPreset;
      state.rainPct = p.rain;
      state.fogPct = p.mist;
      state.windSpeed = p.windSpeed;
    }
    if (opts.clearAll !== false && typeof opts.surface === 'number' && opts.surface !== state.surface) {
      landCraters.clear();
      syncCraterUniforms(null, null);
      clearEjecta();
    }
    Object.assign(state, opts);
    syncUI();
    if (opts.snapWeather) {
      const wp = WEATHER_PRESETS[state.weatherPreset];
      weatherEngine.snap({
        rain: state.rainPct / 100,
        mist: state.fogPct / 100,
        storm: wp ? wp.storm : Math.max(0, (state.rainPct - 40) / 60),
        speed: state.windSpeed,
      });
    }
  },
  clearAll() {
    for (const b of activeBlasts) b.dispose();
    activeBlasts.length = 0;
    for (const w of inboundWarheads) {
      scene.remove(w.line); scene.remove(w.head);
      w.line.geometry.dispose(); w.line.material.dispose();
      w.head.geometry.dispose(); w.head.material.dispose();
    }
    inboundWarheads.length = 0;
    nuclearWaves.length = 0;
    impactWaves.clear();
    landCraters.clear();
    syncCraterUniforms(null, null);
    splashSystem.clear();
    for (const ej of activeEjecta) {
      scene.remove(ej.mesh);
      if (ej.geo) ej.geo.dispose();
      ej.mat.dispose();
    }
    activeEjecta.length = 0;
    sparkSystem.clear();
    for (const sm of activeSplashMeshes) {
      scene.remove(sm.mesh);
      sm.mat.dispose();
    }
    activeSplashMeshes.length = 0;
    primaryBlast = null;
    simClock = 0;
  },
  detonate(opts = {}) {
    const x = opts.x ?? 0;
    const y = opts.y ?? 0;
    const z = opts.z ?? 0;
    const surface = opts.surface ?? state.surface;
    const typeId = opts.typeId ?? state.typeId;
    const radius = opts.radius ?? null;
    if (opts.clear !== false) this.clearAll();
    spawnDetonationImmediate(new THREE.Vector3(x, y, z), surface, typeId, radius, true);
  },
  setShipPose(x, z, heading) {
    shipTarget.position.x = x;
    shipTarget.position.z = z;
    if (typeof heading === 'number') shipTarget.userData.heading = heading;
  },
  setCamera(pos, target) {
    userInteracting = true;
    camGoalPos = null;
    camGoalTarget = null;
    camera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(target[0], target[1], target[2]);
    controls.update();
  // Keep camera above surface & keep sky dome camera-centered so horizon never far-clips!
  const floorH = state.surface === SurfaceKind.Land
    ? evaluateTerrainBaseHeight(camera.position.x, camera.position.z)
    : 0.0;
  if (camera.position.y < floorH + 3.0) camera.position.y = floorH + 3.0;
  if (controls.target.y < 0.0) controls.target.y = 0.0;
  skyDome.position.copy(camera.position);
  },
  step(dt) {
    const steps = Math.max(1, Math.ceil(Math.abs(dt) / 0.05));
    if (dt <= 0) {
      stepAndRender(0.016, 0);
      return;
    }
    const sub = dt / steps;
    for (let i = 0; i < steps - 1; i++) {
      simClock += sub;
      for (let j = inboundWarheads.length - 1; j >= 0; j--) {
        const w = inboundWarheads[j];
        w.elapsed += sub;
        if (w.elapsed >= w.duration) {
          disposeInboundWarhead(w);
          inboundWarheads.splice(j, 1);
          spawnDetonationImmediate(w.end, w.surface, null, null, true);
        }
      }
      for (let j = nuclearWaves.length - 1; j >= 0; j--) {
        nuclearWaves[j].advance(sub);
        if (!nuclearWaves[j].active) nuclearWaves.splice(j, 1);
      }
      impactWaves.advance(sub);
      landCraters.advance(sub);
      sparkSystem.advance(sub);
      splashSystem.advance(sub);
      weatherEngine.advance(sub);
      const [swx, swz] = weatherEngine.windXZ();
      rainField.advance(sub, swx, swz);
      for (let j = activeEjecta.length - 1; j >= 0; j--) {
        const ej = activeEjecta[j];
        ej.age += sub;
        if (ej.age >= ej.life) {
          scene.remove(ej.mesh);
          if (ej.geo) ej.geo.dispose();
          ej.mat.dispose();
          activeEjecta.splice(j, 1);
          continue;
        }
        if (ej.kind === 'curtain') {
          const st = evaluateEjectaCurtainState(ej.typeId, ej.age, ej.radius);
          ej.mesh.scale.set(Math.max(1.0, st.sheetRadius), Math.max(0.5, st.sheetHeight), Math.max(1.0, st.sheetRadius));
          ej.mat.uniforms.uLifeFrac.value = ej.age / ej.life;
        } else {
          ej.mat.uniforms.uAge.value = ej.age;
        }
      }
      for (let j = activeSplashMeshes.length - 1; j >= 0; j--) {
        const sm = activeSplashMeshes[j];
        sm.age += sub;
        if (sm.age >= sm.life) {
          scene.remove(sm.mesh);
          sm.mat.dispose();
          activeSplashMeshes.splice(j, 1);
          continue;
        }
        const u = sm.age / sm.life;
        const rad = sm.radius * (0.35 + 0.92 * Math.sqrt(u));
        const h = sm.peakH * Math.sin(Math.min(1, u * 1.45) * Math.PI * 0.5) * Math.pow(1 - u, 0.72);
        sm.mesh.scale.set(rad, Math.max(0.5, h), rad);
        sm.mat.uniforms.uLifeFrac.value = u;
      }
      for (let j = activeBlasts.length - 1; j >= 0; j--) {
        const b = activeBlasts[j];
        b.age += sub;
        if (b.age >= b.life) {
          b.expired = true;
          b.dispose();
          if (primaryBlast === b) primaryBlast = activeBlasts[j - 1] || null;
          activeBlasts.splice(j, 1);
        } else {
          b.triggerClusterSubmunitions();
        }
      }
    }
    stepAndRender(sub, sub);
  },
  whenShipReady() {
    return shipReadyPromise;
  },
  getState() {
    return {
      simClock,
      age: primaryBlast ? primaryBlast.age : 0,
      typeId: state.typeId,
      surface: state.surface,
      activeBlasts: activeBlasts.length,
      inboundWarheads: inboundWarheads.length,
      sceneClearedIdle,
      waves: nuclearWaves.length,
      impacts: impactWaves.waves.length,
      craters: landCraters.activeCount(),
      ejectaActive: activeEjecta.length,
      sparkBursts: sparkSystem.activeCount(),
      sparksTotal: sparkSystem.totalSparkCount(),
      shipY: shipTarget.position.y,
      shipModelLoaded,
    };
  },
};

renderTypeButtons();
syncUI();
// Pre-compile scene, sparks & volume shaders to avoid first-detonation stalls
try {
  sparkSystem.warmUp(renderer, camera);
  renderer.compile(scene, camera);
  renderer.compile(volumeScene, orthoCam);
} catch {}
resetPrimaryBlast();
requestAnimationFrame(animate);

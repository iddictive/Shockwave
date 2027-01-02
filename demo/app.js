import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  EXPLOSION_SPECS,
  IMPACT_WAVE_CONSTANTS,
  LAND_CRATER_CAPACITY,
  LandCraterField,
  NUCLEAR_CROWN_SPEC,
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
  evaluateNuclearState,
  evaluateObstacleDiffraction,
  evaluateSeaNuclearWave,
  evaluateSeaSurfaceAt,
  evaluateSeaWaveDiffraction,
  evaluateTerrainBaseHeight,
  evaluateTerrainBaseNormal,
  evaluateTerrainWithCraters,
  sampleCraterCrossSection,
  sampleHullBuoyancy,
  sampleWaveCrossSection,
  smoothstep,
  stepSpringDampedBuoyancy,
  surfacePlumePalette,
  tandemMain,
  tandemPrecursor,
} from './explosion_math.js?v=23';
import {
  FULLSCREEN_BLIT_VS,
  HDR_COPY_FS,
  KELVIN_WAKE_FS,
  KELVIN_WAKE_VS,
  RAIN_FIELD_FS,
  RAIN_FIELD_VS,
  SPLASH_CROWN_FS,
  SPLASH_CROWN_VS,
  VOLUME_PROXY_VS,
} from './shaders.js?v=23';
import {
  buildBlueNoise64Texture,
  createHalfDepthPass,
  createPostBloomPipeline,
  createVolBilateralCompositeMaterial,
} from './vfx_post.js?v=23';
import {
  IMPACT_VOLUME_PRO_FS,
  NUCLEAR_VOLUME_PRO_FS,
} from './plume_physics_shaders.js?v=23';
import { computeFocusedStandoffMeters, createFocusedLancePool } from './focused_lance.js?v=23';
import {
  SHOCKWAVE_OPTICS_PRO_FS,
  computeShockwaveScissorRect,
  createShockwaveOpticsUniforms,
} from './shockwave_optics_shader.js?v=23';
import {
  SparkSystem,
  buildShipHullObbs,
} from './sparks_system.js?v=23';
import { createIncendiarySystem } from './incendiary_streamers.js?v=23';
import {
  BOULDER_PRO_FS,
  BOULDER_PRO_VS,
  DEBRIS_PRO_FS,
  DEBRIS_PRO_VS,
  DUST_PUFF_FS,
  DUST_PUFF_VS,
  EJECTA_CURTAIN_PRO_FS,
  EJECTA_CURTAIN_PRO_VS,
  TERRAIN_PRO_FS,
  TERRAIN_PRO_VS,
  createCleavedDebrisGeometry,
  traceDebrisBounces,
} from './terrain_ejecta_shaders.js?v=23';
import {
  createGpuOceanSystem,
  createProceduralFoamTexture,
} from './ocean_gpu.js?v=23';
import { createBasaltCliffEnvironment } from './sea_environment.js?v=23';
import { createInboundWarheadPool } from './inbound_warhead.js?v=23';
import { loadApogeeBridge } from './cross_repo_loader.js?v=23';
import { createDestructiblesSystem } from './destructibles.js?v=23';
import { createCameraDirector } from './camera_director.js?v=23';
import { createShockwaveAudioEngine } from './audio_engine.js?v=23';
import { createSeaSplashSystem } from './sea_splash_system.js?v=23';
import { createDynamicSkySystem } from './sky_clouds_lightning.js?v=23';
import {
  computeShockRadiusM,
  createShockwaveHud,
} from './hud.js?v=23';

// ============================================================================
// State, Presets & Deterministic Capture Mode (?capture=1)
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
  lightingMood: 'day',
  opticsMode: 'optical',
  salvoCount: 1,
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
const urlCaptureMode = urlParams.get('capture') === '1';
if (urlCaptureMode) {
  document.body.classList.add('capture-mode');
}

const viewportEl = document.getElementById('viewport');

// ============================================================================
// WebGL2 Renderer + Linear HDR RenderTargets + Blue Noise + AgX Post Pipeline
// ============================================================================
const renderer = new THREE.WebGLRenderer({
  antialias: false,
  powerPreference: 'high-performance',
});
const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
renderer.setPixelRatio(dpr);
renderer.setSize(
  Math.max(2, viewportEl.clientWidth || window.innerWidth),
  Math.max(2, viewportEl.clientHeight || window.innerHeight)
);
renderer.autoClear = false;
// Pass 1..3c stay strictly linear HDR; Pass 4 (vfx_post.js) applies Rec.2020 agxTone Filmic + TPDF dither.
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
viewportEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const softTransparentScene = new THREE.Scene();
const rainScene = new THREE.Scene();
const sparkScene = new THREE.Scene();
const volumeScene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(
  46,
  Math.max(1, viewportEl.clientWidth) / Math.max(1, viewportEl.clientHeight),
  0.5,
  9500
);
camera.position.set(110, 56, 145);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minPolarAngle = 0.06;
controls.maxPolarAngle = Math.PI * 0.88;
controls.minDistance = 12;
controls.maxDistance = 1450;
controls.target.set(0, 14, 0);

let cameraDirector = null;
controls.addEventListener('start', () => {
  if (cameraDirector) cameraDirector.notifyUserInput('orbit');
});
renderer.domElement.addEventListener(
  'wheel',
  () => {
    if (cameraDirector) cameraDirector.notifyUserInput('wheel');
  },
  { passive: true }
);

function getDrawingDims() {
  const sz = new THREE.Vector2();
  renderer.getDrawingBufferSize(sz);
  return {
    pw: Math.max(2, Math.floor(sz.x)),
    ph: Math.max(2, Math.floor(sz.y)),
  };
}

function getVolDims(pw, ph) {
  // Match halfDepthRT & volRT pixel dimensions identically for exact cross-bilateral sampling.
  // Cross-bilateral depth upsampler reconstructs razor-sharp full-res silhouettes at ~0.44x CSS!
  const cssW = Math.max(2, viewportEl.clientWidth || Math.round(pw / dpr));
  const cssH = Math.max(2, viewportEl.clientHeight || Math.round(ph / dpr));
  const vw = Math.max(2, Math.min(Math.round(pw * 0.5), Math.round(cssW * 0.44)));
  const vh = Math.max(2, Math.min(Math.round(ph * 0.5), Math.round(cssH * 0.44)));
  return { vw, vh };
}

function supportsHalfFloatRT() {
  return (
    renderer.capabilities.isWebGL2 &&
    (renderer.extensions.has('EXT_color_buffer_half_float') ||
      renderer.extensions.has('EXT_color_buffer_float'))
  );
}

function createRenderTarget(pw, ph, withDepth) {
  const rt = new THREE.WebGLRenderTarget(pw, ph, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: supportsHalfFloatRT() ? THREE.HalfFloatType : THREE.UnsignedByteType,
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

function createVolRenderTarget(vw, vh) {
  return new THREE.WebGLRenderTarget(vw, vh, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: supportsHalfFloatRT() ? THREE.HalfFloatType : THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    samples: 0,
    depthBuffer: false,
  });
}

const initDims = getDrawingDims();
const initVolDims = getVolDims(initDims.pw, initDims.ph);

let sceneRT = createRenderTarget(initDims.pw, initDims.ph, true);
let hdrRT = createRenderTarget(initDims.pw, initDims.ph, false);
let sceneCopyRT = createRenderTarget(initDims.pw, initDims.ph, false);
let volRT = createVolRenderTarget(initVolDims.vw, initVolDims.vh);

const blueNoiseTex = buildBlueNoise64Texture();
const halfDepthPass = createHalfDepthPass(initVolDims.vw, initVolDims.vh);
const volBilateralMat = createVolBilateralCompositeMaterial(
  volRT.texture,
  sceneRT.depthTexture,
  halfDepthPass.halfDepthRT.texture
);
volBilateralMat.uniforms.uCameraNear.value = camera.near;
volBilateralMat.uniforms.uCameraFar.value = camera.far;

const postBloomPipeline = createPostBloomPipeline(initDims.pw, initDims.ph, {
  threshold: 1.65,
  knee: 0.75,
  intensity: 0.26,
  exposure: 1.02,
  vignette: 0.18,
  blueNoiseTex,
});

// 1x1 dummy depth fallback so samplers are always valid even during boot warm-up
const fallbackDepthTex = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
})();

// Smooth periodic 4-channel 3D volume noise (64^3 RGBA):
// R = smooth periodic value noise, G = periodic Worley cauliflower billow,
// B = higher-freq value noise, A = Worley ridge edge
function build3DNoiseTexture() {
  const side = 64;
  const data = new Uint8Array(side * side * side * 4);

  function hash3(ix, iy, iz, seed) {
    let h =
      (Math.imul(ix, 374761393) +
        Math.imul(iy, 668265263) +
        Math.imul(iz, 2147483647) +
        Math.imul(seed, 1442695041)) |
      0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function tileValue3(u, v, w, freq, seed) {
    const px = u * freq;
    const py = v * freq;
    const pz = w * freq;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const iz = Math.floor(pz);
    let fx = px - ix;
    let fy = py - iy;
    let fz = pz - iz;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    fz = fz * fz * (3 - 2 * fz);
    const x0 = ((ix % freq) + freq) % freq;
    const x1 = (x0 + 1) % freq;
    const y0 = ((iy % freq) + freq) % freq;
    const y1 = (y0 + 1) % freq;
    const z0 = ((iz % freq) + freq) % freq;
    const z1 = (z0 + 1) % freq;
    const c000 = hash3(x0, y0, z0, seed);
    const c100 = hash3(x1, y0, z0, seed);
    const c010 = hash3(x0, y1, z0, seed);
    const c110 = hash3(x1, y1, z0, seed);
    const c001 = hash3(x0, y0, z1, seed);
    const c101 = hash3(x1, y0, z1, seed);
    const c011 = hash3(x0, y1, z1, seed);
    const c111 = hash3(x1, y1, z1, seed);
    const x00 = c000 + (c100 - c000) * fx;
    const x10 = c010 + (c110 - c010) * fx;
    const x01 = c001 + (c101 - c001) * fx;
    const x11 = c011 + (c111 - c011) * fx;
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
    const px = u * f;
    const py = v * f;
    const pz = w * f;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const iz = Math.floor(pz);
    let d1 = 99.0;
    let d2 = 99.0;
    for (let oz = -1; oz <= 1; oz++) {
      const cz = (((iz + oz) % f) + f) % f;
      for (let oy = -1; oy <= 1; oy++) {
        const cy = (((iy + oy) % f) + f) % f;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = (((ix + ox) % f) + f) % f;
          const idx = (cz * f + cy) * f + cx;
          const dx = ix + ox + sites.sx[idx] - px;
          const dy = iy + oy + sites.sy[idx] - py;
          const dz = iz + oz + sites.sz[idx] - pz;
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
          0,
          1
        );
        const w1 = sampleWorley3(u, v, w, wSites1);
        const w2 = sampleWorley3(u, v, w, wSites2);
        const gVal = clamp(w1.billow * 0.62 + w2.billow * 0.38, 0, 1);
        const bVal = clamp(
          tileValue3(u, v, w, 10, 53) * 0.58 + tileValue3(u, v, w, 20, 79) * 0.42,
          0,
          1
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
const foamTex = createProceduralFoamTexture(256);
foamTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

// Fullscreen copy & bilateral composite helpers
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);

const hdrCopyMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: FULLSCREEN_BLIT_VS,
  fragmentShader: HDR_COPY_FS,
  uniforms: { uSceneTex: { value: sceneRT.texture } },
  depthTest: false,
  depthWrite: false,
  blending: THREE.NoBlending,
});
const hdrCopyMesh = new THREE.Mesh(quadGeo, hdrCopyMat);
hdrCopyMesh.frustumCulled = false;

const volCompositeMesh = new THREE.Mesh(quadGeo, volBilateralMat);
volCompositeMesh.frustumCulled = false;

// ============================================================================
// Unified Weather & Lighting SSOT + Storm Sky Dome
// ============================================================================
const STORM_SUN_DIR = new THREE.Vector3(0.68, 0.38, -0.62).normalize();
const STORM_FOG_DENSITY = 0.00112;

const weatherEngine = new WeatherEngine();
weatherEngine.snap({ rain: 0, mist: 0.2, storm: 0, speed: state.windSpeed });

const hemiLight = new THREE.HemisphereLight('#bfd6ec', '#1a2d40', 1.65);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight('#e6f0fc', 2.45);
sunLight.position.copy(STORM_SUN_DIR).multiplyScalar(380);
scene.add(sunLight);

const fillLight = new THREE.DirectionalLight('#7ea2c4', 1.35);
fillLight.position.set(-180, 110, 220);
scene.add(fillLight);

// Physical blast point light (7,200..18,500 cd, decay=1.35) + Land shadow map + cloud-underside bounce
const blastPointLight = new THREE.PointLight('#ff962e', 0, 1450, 1.35);
blastPointLight.position.set(0, 28, 0);
blastPointLight.castShadow = false;
blastPointLight.shadow.mapSize.set(512, 512);
blastPointLight.shadow.bias = -0.0018;
blastPointLight.shadow.camera.near = 2.0;
blastPointLight.shadow.camera.far = 360.0;
scene.add(blastPointLight);

const blastSkyBounceLight = new THREE.DirectionalLight('#ff9436', 0);
blastSkyBounceLight.position.set(0, 220, 0);
scene.add(blastSkyBounceLight);

function buildStormEnvMap() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0.0, '#1a2838');
  grad.addColorStop(0.32, '#4a6278');
  grad.addColorStop(0.50, '#8ba8c4');
  grad.addColorStop(0.58, '#284258');
  grad.addColorStop(1.0, '#0a1420');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 128);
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

const stormEnvMap = buildStormEnvMap();
scene.environment = stormEnvMap;
scene.environmentIntensity = 0.85;

// Single Source of Truth shared uniforms across Sky, Ocean, Cliff, Terrain, Boulders, Plumes, Optics, Rain
const sharedSkyBlastUniforms = {
  uTime: { value: 0 },
  uEye: { value: new THREE.Vector3() },
  uSunDir: { value: STORM_SUN_DIR.clone() },
  uSunColor: { value: new THREE.Color(0.92, 0.96, 1.0) },
  uAmbientSky: { value: new THREE.Color(0.32, 0.40, 0.50) },
  uSkyHorizon: { value: new THREE.Color(0.072, 0.104, 0.146) },
  uHorizonCol: { value: new THREE.Color(0.072, 0.104, 0.146) },
  uSkyZenith: { value: new THREE.Color(0.011, 0.018, 0.030) },
  uNightFactor: { value: 0.0 },
  uDuskFactor: { value: 0.0 },
  uCloudCover: { value: 0.55 },
  uStormFactor: { value: 0.0 },
  uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
  uLightningFlash: { value: 0.0 },
  uHumidity: { value: 0.72 },
  uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
  uBlastColor: { value: new THREE.Color(1.0, 0.46, 0.08) },
  uBlastIntensity: { value: 0 },
  uBlastRadius: { value: 60.0 },
  uFogDensity: { value: STORM_FOG_DENSITY },
  uRainIntensity: { value: 0.0 },
  uMarineAerosol: { value: 30e-6 },
};

// Procedural Speed-of-Sound Spatial Physics Audio Engine (defaults OFF; zero AudioContext until user opt-in!)
const audioEngine = createShockwaveAudioEngine();
const _audioCamRight = new THREE.Vector3(1, 0, 0);
const _audioCamFwd = new THREE.Vector3(0, 0, -1);

function syncAudioListenerPose() {
  camera.updateMatrixWorld();
  const me = camera.matrixWorld.elements;
  _audioCamRight.set(me[0], me[1], me[2]).normalize();
  _audioCamFwd.set(-me[8], -me[9], -me[10]).normalize();
  audioEngine.setListener({
    cameraPos: camera.position,
    cameraRight: _audioCamRight,
    cameraForward: _audioCamFwd,
    cameraTarget: controls.target,
  });
}

// Volumetric Raymarched Stratocumulus Cloud Deck + Day/Dusk/Night + Nuclear Punch-Hole + 3D Forked Lightning
const skySystem = createDynamicSkySystem(noise3DTex);
scene.add(skySystem.group);
skySystem.setOnLightningStrike((ev) => {
  if (!ev) return;
  syncAudioListenerPose();
  audioEngine.triggerThunderBolt({
    pos: ev.pos,
    distM: ev.distM,
    delaySec: ev.delaySec,
    intensity: ev.intensity ?? 1.0,
    seed: ev.seed ?? 1,
    cameraPos: camera.position,
    cameraRight: _audioCamRight,
  });
});

// Baker-Shot Towering Liquid Sea Water Columns & Cascading Spray Curtains (Pass 1b soft-depth)
const seaSplash = createSeaSplashSystem(noise3DTex, 6);
softTransparentScene.add(seaSplash.group);
const _seaSplashBlastLight = {
  pos: new THREE.Vector3(),
  color: new THREE.Color(1.0, 0.46, 0.08),
  intensity: 0.0,
};

const atmoSunColorVec = new THREE.Vector3(0.92, 0.96, 1.0);
const atmoAmbientSkyVec = new THREE.Vector3(0.32, 0.40, 0.50);
const _punchCenterXZ = new THREE.Vector2(0, 0);
let currentDuskFactor = 0.0;
let currentNightFactor = 0.0;

function updateAtmosphereLighting(timeSec, dt = 0.0) {
  const [wx, wz] = weatherEngine.windXZ();
  const storm = clamp(weatherEngine.storm, 0.0, 1.0);
  const rainVal = weatherEngine.rain;
  const mistVal = weatherEngine.mist;
  const cov = clamp(weatherEngine.coverage, 0.2, 1.0);
  const weatherFlash = weatherEngine.lightningFlash();
  const isSea = state.surface === SurfaceKind.Sea;
  const humidity = clamp(0.46 + mistVal * 0.34 + rainVal * 0.30 + (isSea ? 0.16 : 0.0), 0.35, 0.98);
  const fogDensity = Math.max(
    STORM_FOG_DENSITY * (0.72 + mistVal * 0.85 + rainVal * 0.50),
    weatherEngine.fogDensity() * 22.0
  );
  const aerosol = weatherEngine.aerosol();

  // Compute Nuclear cloud punch-hole dynamically as mushroom cap & shockwave climb through stratocumulus deck
  let punchRadiusM = 0.0;
  let punchGlow = 0.0;
  let punchBlast = null;
  if (primaryBlast && !primaryBlast.expired && primaryBlast.typeId === 'nuclear') {
    punchBlast = primaryBlast;
  } else {
    for (let i = activeBlasts.length - 1; i >= 0; i--) {
      if (!activeBlasts[i].expired && activeBlasts[i].typeId === 'nuclear') {
        punchBlast = activeBlasts[i];
        break;
      }
    }
  }
  if (punchBlast) {
    const openEnv =
      smoothstep(0.32, 2.1, punchBlast.age) *
      (1.0 - smoothstep(punchBlast.life * 0.72, punchBlast.life, punchBlast.age));
    if (openEnv > 0.005) {
      const growth = 0.55 + 0.52 * Math.min(punchBlast.age, 5.5);
      punchRadiusM = openEnv * Math.max(190.0, punchBlast.renderRadius * 2.4 * growth);
      punchGlow = openEnv * clamp(0.70 + sharedSkyBlastUniforms.uBlastIntensity.value * 0.42, 0.0, 1.45);
      _punchCenterXZ.set(punchBlast.center.x, punchBlast.center.z);
    }
  }

  skySystem.update(dt, timeSec, camera, {
    lightingMood: state.lightingMood,
    snapMood: externalCaptureMode || urlCaptureMode,
    cloudCover: cov,
    stormFactor: storm,
    windXZ: [wx, wz],
    lightningFlash: weatherFlash,
    blastPos: sharedSkyBlastUniforms.uBlastPos.value,
    blastColor: sharedSkyBlastUniforms.uBlastColor.value,
    blastIntensity: sharedSkyBlastUniforms.uBlastIntensity.value,
    punchCenterXZ: _punchCenterXZ,
    punchRadiusM,
    punchGlow,
    autoLightning: storm > 0.45 && !state.paused && !externalCaptureMode,
  });

  const pal = skySystem.getMoodPalette(storm);
  const boltLight = skySystem.getLightningLight();
  const flash = Math.max(weatherFlash, boltLight.intensity);

  // Smooth exponential mood factors for world shaders (instant in capture mode)
  const targetDusk = state.lightingMood === 'dusk' ? 1.0 : 0.0;
  const targetNight = state.lightingMood === 'night' ? 1.0 : 0.0;
  const moodLerp = (externalCaptureMode || urlCaptureMode || dt <= 0) ? 1.0 : (1.0 - Math.exp(-dt * 6.5));
  currentDuskFactor += (targetDusk - currentDuskFactor) * moodLerp;
  currentNightFactor += (targetNight - currentNightFactor) * moodLerp;

  sharedSkyBlastUniforms.uTime.value = timeSec;
  sharedSkyBlastUniforms.uEye.value.copy(camera.position);
  sharedSkyBlastUniforms.uWindXZ.value.set(wx, wz);
  sharedSkyBlastUniforms.uCloudCover.value = cov;
  sharedSkyBlastUniforms.uStormFactor.value = storm;
  sharedSkyBlastUniforms.uLightningFlash.value = clamp(flash, 0.0, 1.25);
  sharedSkyBlastUniforms.uHumidity.value = humidity;
  sharedSkyBlastUniforms.uFogDensity.value = fogDensity;
  sharedSkyBlastUniforms.uRainIntensity.value = state.showRain ? rainVal : 0.0;
  sharedSkyBlastUniforms.uMarineAerosol.value = aerosol;
  sharedSkyBlastUniforms.uNightFactor.value = currentNightFactor;
  sharedSkyBlastUniforms.uDuskFactor.value = currentDuskFactor;

  sharedSkyBlastUniforms.uSunDir.value.copy(pal.sunDir);
  sharedSkyBlastUniforms.uSunColor.value.copy(pal.sunColor);
  atmoSunColorVec.set(pal.sunColor.r, pal.sunColor.g, pal.sunColor.b);

  sharedSkyBlastUniforms.uAmbientSky.value.copy(pal.ambientSky);
  atmoAmbientSkyVec.set(pal.ambientSky.r, pal.ambientSky.g, pal.ambientSky.b);

  sharedSkyBlastUniforms.uSkyHorizon.value.copy(pal.skyHorizon);
  sharedSkyBlastUniforms.uHorizonCol.value.copy(pal.skyHorizon);
  sharedSkyBlastUniforms.uSkyZenith.value.copy(pal.skyZenith);

  // Sync Three.js PBR lights cleanly with dynamic sky palette & 3D lightning flashes
  sunLight.position.copy(pal.sunDir).multiplyScalar(380);
  hemiLight.intensity = pal.hemiIntensity;
  sunLight.intensity = pal.sunIntensity;
  sunLight.color.setRGB(
    clamp(pal.sunColor.r, 0.22, 1.0),
    clamp(pal.sunColor.g, 0.24, 1.0),
    clamp(pal.sunColor.b, 0.28, 1.0)
  );
  fillLight.intensity = pal.fillIntensity;
  scene.environmentIntensity = pal.envIntensity;
}

// ============================================================================
// 100% GPU Polar Disc Storm Ocean + Wet Triplanar Basalt Cliff Environment
// ============================================================================
const oceanSystem = createGpuOceanSystem({
  foamTex,
  windSpeed: state.windSpeed,
  fogDensity: STORM_FOG_DENSITY,
});
scene.add(oceanSystem.mesh);
scene.add(oceanSystem.wireMesh);

const cliffEnv = createBasaltCliffEnvironment({
  foamTex,
  fogDensity: STORM_FOG_DENSITY,
});
scene.add(cliffEnv.group);

// ============================================================================
// Unified 3D OBB Obstacles SSOT (packActiveObstacles -> ALL 5 Consumers!)
// ============================================================================
const OBSTACLE_CAPACITY = 8;
const activeObsCenterYaw = Array.from({ length: OBSTACLE_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
const activeObsHalfExt = Array.from({ length: OBSTACLE_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
let activeObsCount = 0;
let activeObsList = [];

const landObstacleDefs = [];

function registerLandObstacle(x, y, z, halfX, halfY, halfZ, yaw, kind = 0, restitution = 0.48) {
  landObstacleDefs.push({
    cx: x,
    cy: y,
    cz: z,
    hx: halfX,
    hy: halfY,
    hz: halfZ,
    yaw,
    kind,
    restitution,
    center: [x, y, z],
    halfExtents: [halfX, halfY, halfZ],
  });
}

let destructiblesSystem = null;

function packActiveObstacles(surface) {
  activeObsList = [];
  if (surface === SurfaceKind.Land) {
    if (state.showCliff) {
      const src = destructiblesSystem
        ? destructiblesSystem.getLandObstacles(OBSTACLE_CAPACITY)
        : landObstacleDefs;
      const cap = Math.min(OBSTACLE_CAPACITY, src.length);
      for (let i = 0; i < cap; i++) {
        activeObsList.push(src[i]);
      }
    }
  } else {
    // Sea & Air share the marine theater: exact 2-OBB DDG-51 hull+superstructure + 3 basalt cliff OBBs
    if (shipTarget.visible) {
      const shipObbs = buildShipHullObbs(shipTarget.position, shipTarget.userData.heading ?? 0.62);
      for (let i = 0; i < shipObbs.length; i++) {
        const s = shipObbs[i];
        activeObsList.push({
          cx: s.center[0],
          cy: s.center[1],
          cz: s.center[2],
          hx: s.halfExtents[0],
          hy: s.halfExtents[1],
          hz: s.halfExtents[2],
          yaw: s.yaw,
          kind: 2,
          restitution: s.restitution,
          center: s.center,
          halfExtents: s.halfExtents,
        });
      }
    }
    if (state.showCliff && cliffEnv.cliffObbs) {
      for (let i = 0; i < cliffEnv.cliffObbs.length; i++) {
        if (activeObsList.length >= OBSTACLE_CAPACITY) break;
        activeObsList.push(cliffEnv.cliffObbs[i]);
      }
    }
  }

  activeObsCount = Math.min(OBSTACLE_CAPACITY, activeObsList.length);
  for (let i = 0; i < activeObsCount; i++) {
    const ob = activeObsList[i];
    activeObsCenterYaw[i].set(ob.cx, ob.cy, ob.cz, ob.yaw);
    activeObsHalfExt[i].set(ob.hx, ob.hy, ob.hz, ob.kind ?? 0);
  }
  for (let i = activeObsCount; i < OBSTACLE_CAPACITY; i++) {
    activeObsCenterYaw[i].set(0, 0, 0, 0);
    activeObsHalfExt[i].set(0, 0, 0, 0);
  }

  if (landRange && landRange.terrainMat) {
    landRange.terrainMat.uniforms.uObsCount.value = surface === SurfaceKind.Land ? activeObsCount : 0;
    landRange.boulderMat.uniforms.uObsCount.value = surface === SurfaceKind.Land ? activeObsCount : 0;
  }
  return activeObsCount;
}

// ============================================================================
// Proving-Range Land Scene (184x184 C-inf Terrain, 16 Craters, Landmarks,
// Grounded Triplanar Boulders & Persistent Incendiary Burn Pools)
// ============================================================================
const landCraters = new LandCraterField();
function evalLandTerrainHeight(x, z) {
  return evaluateTerrainWithCraters(x, z, landCraters).height;
}
const craterPosRadArr = Array.from({ length: LAND_CRATER_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
const craterShapeArr = Array.from({ length: LAND_CRATER_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
const craterEmberArr = Array.from({ length: LAND_CRATER_CAPACITY }, () => new THREE.Vector4(0, 0, 0, 0));
const burnPoolVec4s = Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, 0));
let currentBurnPoolCount = 0;

function warpTerrainCoord(u) {
  const s = u < 0 ? -1 : 1;
  const a = Math.abs(u);
  return s * (165 * a + 365 * a * a * a);
}

function buildContainerTexture(baseHex, rustHex, codeLabel) {
  const w = 256;
  const h = 128;
  const rng = createSeededRng(codeLabel.charCodeAt(0) * 131 + codeLabel.charCodeAt(codeLabel.length - 1) * 97);
  const cCanvas = document.createElement('canvas');
  cCanvas.width = w;
  cCanvas.height = h;
  const ctx = cCanvas.getContext('2d');
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = w;
  bCanvas.height = h;
  const bCtx = bCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, w, h);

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
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.fillRect(0, 0, w, 12);
  ctx.fillRect(0, h - 12, w, 12);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(0, 12, w, 2);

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
  ctx.fillStyle = 'rgba(235, 232, 224, 0.78)';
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
  cCanvas.width = size;
  cCanvas.height = size;
  const ctx = cCanvas.getContext('2d');
  ctx.fillStyle = '#5f5c56';
  ctx.fillRect(0, 0, size, size);
  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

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
      ctx.beginPath();
      ctx.arc(x + 14, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x + 50, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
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

function setShadowFlags(obj, cast = true, receive = true) {
  obj.traverse((child) => {
    if (child.isMesh) {
      child.castShadow = cast;
      child.receiveShadow = receive;
    }
  });
}

let radarVibAmp = 0.0;
let radarVibPhase = 0.0;

function buildProvingRangeTerrain() {
  const group = new THREE.Group();
  const segs = 184;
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
      uSunColor: sharedSkyBlastUniforms.uSunColor,
      uAmbientSky: sharedSkyBlastUniforms.uAmbientSky,
      uSkyHorizon: sharedSkyBlastUniforms.uSkyHorizon,
      uHorizonCol: sharedSkyBlastUniforms.uHorizonCol,
      uSkyZenith: sharedSkyBlastUniforms.uSkyZenith,
      uNightFactor: sharedSkyBlastUniforms.uNightFactor,
      uDuskFactor: sharedSkyBlastUniforms.uDuskFactor,
      uCloudCover: sharedSkyBlastUniforms.uCloudCover,
      uStormFactor: sharedSkyBlastUniforms.uStormFactor,
      uWindXZ: sharedSkyBlastUniforms.uWindXZ,
      uLightningFlash: sharedSkyBlastUniforms.uLightningFlash,
      uBlastPos: sharedSkyBlastUniforms.uBlastPos,
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uBlastRadius: sharedSkyBlastUniforms.uBlastRadius,
      uFogDensity: sharedSkyBlastUniforms.uFogDensity,
      uRainIntensity: sharedSkyBlastUniforms.uRainIntensity,
      uMarineAerosol: sharedSkyBlastUniforms.uMarineAerosol,
      uCraterPosRad: { value: craterPosRadArr },
      uCraterShape: { value: craterShapeArr },
      uCraterEmber: { value: craterEmberArr },
      uCraterCount: { value: 0 },
      uUseGpuBaseHeight: { value: 0.0 },
      uMachOrigin: { value: new THREE.Vector3(0, 0, 0) },
      uMachFront: { value: new THREE.Vector2(0, 1) },
      uShockFrontM: { value: 0.0 },
      uShockStrength: { value: 0.0 },
      uFloodExtinguished: { value: new THREE.Vector3(0, 0, 0) },
      uObsCenterYaw: { value: activeObsCenterYaw },
      uObsHalfExt: { value: activeObsHalfExt },
      uObsCount: { value: 0 },
      uBurnPools: { value: burnPoolVec4s },
      uBurnPoolCount: { value: 0 },
    },
  });

  const terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.receiveShadow = false;
  group.add(terrainMesh);

  const landmarks = new THREE.Group();
  const concreteTex = buildConcreteWallTexture();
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

  // 0) Reinforced-concrete blast baffle wall at (-24, h, 10) facing ground zero
  const wx = -24;
  const wz = 10;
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
    depth: 5.4,
    bevelEnabled: true,
    bevelThickness: 0.24,
    bevelSize: 0.22,
    bevelSegments: 2,
  });
  wallGeo.rotateX(-Math.PI / 2);
  const wallBody = new THREE.Mesh(wallGeo, concreteMat);
  wallBody.position.y = -0.3;
  baffle.add(wallBody);
  const buttGeo = new THREE.BoxGeometry(0.95, 4.6, 2.5);
  for (const ox of [-5.2, 0.0, 5.2]) {
    const butt = new THREE.Mesh(buttGeo, concreteMat);
    butt.position.set(ox, 1.9, -1.65);
    butt.rotation.x = 0.32;
    baffle.add(butt);
  }
  const cope = new THREE.Mesh(new THREE.BoxGeometry(14.6, 0.28, 1.95), darkSteelMat);
  cope.position.y = 5.3;
  baffle.add(cope);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(14.2, 0.42, 0.08), hazardMat);
  stripe.position.set(0, 4.6, 1.07);
  baffle.add(stripe);
  baffle.position.set(wx, wy, wz);
  baffle.rotation.y = wYaw;
  setShadowFlags(baffle, true, true);
  landmarks.add(baffle);
  registerLandObstacle(wx, wy + 2.6, wz, 7.4, 2.9, 1.25, wYaw, 0, 0.48);

  // 1) Low beveled reinforced-concrete observation bunker at (-68, h, -42)
  const bx = -68;
  const bz = -42;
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
    depth: 3.4,
    bevelEnabled: true,
    bevelThickness: 0.38,
    bevelSize: 0.35,
    bevelSegments: 2,
  });
  bunkGeo.rotateX(-Math.PI / 2);
  const bunkBody = new THREE.Mesh(bunkGeo, concreteMat);
  bunkBody.position.y = -0.8;
  const roofLipGeo = new THREE.ExtrudeGeometry(bunkBodyShape, {
    depth: 0.55,
    bevelEnabled: true,
    bevelThickness: 0.16,
    bevelSize: 0.18,
    bevelSegments: 2,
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
    new THREE.MeshStandardMaterial({
      color: '#181818',
      emissive: '#ff5722',
      emissiveIntensity: 3.4,
      roughness: 0.28,
      metalness: 0.1,
    })
  );
  beacon.position.set(-5.2, 9.2, -2.5);
  bunker.add(bunkBody, roofLip, slitGlass, visor, mast, beacon);
  bunker.position.set(bx, by, bz);
  bunker.rotation.y = bYaw;
  setShadowFlags(bunker, true, true);
  landmarks.add(bunker);

  // 2) Target ISO shipping containers (TGT-04 / RNG-02)
  const containerDefs = [
    { x: 26, z: 12, rot: -0.44, len: 11.2, mat: paintedContainerMatB, variant: 'B', code: 'TGT-04' },
    { x: -36, z: 26, rot: 0.42, len: 11.2, mat: paintedContainerMatA, variant: 'A', code: 'RNG-02' },
    { x: 44, z: -12, rot: -0.78, len: 11.2, mat: paintedContainerMatA, variant: 'A', code: 'RNG-02' },
    { x: 26, z: -48, rot: 1.08, len: 6.2, mat: paintedContainerMatB, variant: 'B', code: 'TGT-04' },
  ];
  const containerRefs = [];
  for (const cd of containerDefs) {
    const ch = evaluateTerrainBaseHeight(cd.x, cd.z);
    const box = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.7, cd.len), cd.mat);
    box.position.set(cd.x, ch + 1.05, cd.z);
    box.rotation.y = cd.rot;
    box.castShadow = true;
    box.receiveShadow = true;
    landmarks.add(box);
    containerRefs.push({ mesh: box, def: cd });
    registerLandObstacle(cd.x, ch + 1.35, cd.z, 1.35, 1.4, cd.len * 0.5, cd.rot, 0, 0.52);
  }

  // Register bunker (slot 5)
  registerLandObstacle(bx, by + 1.8, bz, 7.9, 2.3, 4.9, bYaw, 0, 0.42);

  // 3) Steel lattice radar mast & rotating dish at (74, h, -36)
  // Upper steel lattice sits in radarUpper pivoted at base hinge y=0.7 for buckle & topple physics
  const rx = 74;
  const rz = -36;
  const ry = evaluateTerrainBaseHeight(rx, rz);
  const radarTower = new THREE.Group();
  const basePad = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.8, 1.6, 8), concreteMat);
  basePad.position.y = -0.1;
  radarTower.add(basePad);

  const radarUpper = new THREE.Group();
  radarUpper.position.y = 0.7;
  const legGeo = new THREE.CylinderGeometry(0.16, 0.24, 21.0, 6);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI * 0.5 + Math.PI * 0.25;
    const leg = new THREE.Mesh(legGeo, darkSteelMat);
    leg.position.set(Math.cos(a) * 1.35, 9.9, Math.sin(a) * 1.35);
    leg.rotation.z = Math.cos(a) * 0.065;
    leg.rotation.x = -Math.sin(a) * 0.065;
    radarUpper.add(leg);
  }
  for (let tier = 0; tier < 4; tier++) {
    const h = 2.9 + tier * 4.5;
    const s = 2.6 - tier * 0.36;
    const brace = new THREE.Mesh(new THREE.BoxGeometry(s, 0.18, s), darkSteelMat);
    brace.position.y = h;
    radarUpper.add(brace);
  }
  const deck = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 0.35, 10), darkSteelMat);
  deck.position.y = 20.2;
  radarUpper.add(deck);
  const radarHead = new THREE.Group();
  radarHead.position.y = 21.4;
  const dishPedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.65, 1.6, 10), darkSteelMat);
  const dishBar = new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.15, 0.42), paintedContainerMatA);
  dishBar.position.y = 1.05;
  const dishLight = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 8, 8),
    new THREE.MeshStandardMaterial({
      color: '#181818',
      emissive: '#ff7043',
      emissiveIntensity: 3.4,
      roughness: 0.28,
      metalness: 0.1,
    })
  );
  dishLight.position.set(0, 1.95, 0);
  radarHead.add(dishPedestal, dishBar, dishLight);
  radarUpper.add(radarHead);
  radarTower.add(radarUpper);
  radarTower.position.set(rx, ry, rz);
  setShadowFlags(radarTower, true, true);
  landmarks.add(radarTower);
  registerLandObstacle(rx, ry + 5.0, rz, 2.4, 10.0, 2.4, 0.0, 0, 0.55);

  // Range bollards marking 32m pad edge and 60m corridor
  const bollardGeo = new THREE.CylinderGeometry(0.26, 0.32, 2.2, 8);
  const bollardRng = createSeededRng(707);
  const bollardRefs = [];
  for (const rad of [33.5, 62.0]) {
    const count = rad < 40 ? 8 : 12;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + 0.18;
      const px = Math.cos(a) * rad;
      const pz = Math.sin(a) * rad;
      const py = evaluateTerrainBaseHeight(px, pz);
      const isHazard = i % 2 === 0;
      const b = new THREE.Mesh(bollardGeo, isHazard ? hazardMat : darkSteelMat);
      b.position.set(px, py + 0.85 + (bollardRng() - 0.5) * 0.08, pz);
      b.castShadow = true;
      b.receiveShadow = true;
      landmarks.add(b);
      bollardRefs.push({ mesh: b, x: px, y: py, z: pz, isHazard });
    }
  }

  // 4) Grounded instanced volcanic desert-basalt boulders shaded with BOULDER_PRO_VS/FS
  const rockRng = createSeededRng(99173);
  const rockBase = new THREE.IcosahedronGeometry(1.0, 2);
  const rp = rockBase.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const vx = rp.getX(i);
    const vy = rp.getY(i);
    const vz = rp.getZ(i);
    const n =
      0.80 +
      0.24 * Math.sin(vx * 3.1 + vy * 2.4 - vz * 2.7) +
      0.12 * Math.cos(vx * 5.7 - vz * 4.9);
    const flatBase = vy < -0.35 ? 0.62 : 1.0;
    rp.setXYZ(i, vx * n * 1.12, vy * n * 0.72 * flatBase, vz * n);
  }
  rockBase.computeVertexNormals();

  const boulderMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: BOULDER_PRO_VS,
    fragmentShader: BOULDER_PRO_FS,
    uniforms: {
      uTime: sharedSkyBlastUniforms.uTime,
      uEye: sharedSkyBlastUniforms.uEye,
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uSunColor: sharedSkyBlastUniforms.uSunColor,
      uAmbientSky: sharedSkyBlastUniforms.uAmbientSky,
      uSkyHorizon: sharedSkyBlastUniforms.uSkyHorizon,
      uHorizonCol: sharedSkyBlastUniforms.uHorizonCol,
      uSkyZenith: sharedSkyBlastUniforms.uSkyZenith,
      uNightFactor: sharedSkyBlastUniforms.uNightFactor,
      uDuskFactor: sharedSkyBlastUniforms.uDuskFactor,
      uCloudCover: sharedSkyBlastUniforms.uCloudCover,
      uStormFactor: sharedSkyBlastUniforms.uStormFactor,
      uWindXZ: sharedSkyBlastUniforms.uWindXZ,
      uLightningFlash: sharedSkyBlastUniforms.uLightningFlash,
      uBlastPos: sharedSkyBlastUniforms.uBlastPos,
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uBlastRadius: sharedSkyBlastUniforms.uBlastRadius,
      uFogDensity: sharedSkyBlastUniforms.uFogDensity,
      uRainIntensity: sharedSkyBlastUniforms.uRainIntensity,
      uMarineAerosol: sharedSkyBlastUniforms.uMarineAerosol,
      uObsCenterYaw: { value: activeObsCenterYaw },
      uObsHalfExt: { value: activeObsHalfExt },
      uObsCount: { value: 0 },
    },
  });

  const ROCK_COUNT = 84;
  const rockInst = new THREE.InstancedMesh(rockBase, boulderMat, ROCK_COUNT);
  const dummy = new THREE.Object3D();
  const rockRecords = [];
  let placed = 0;
  let attempts = 0;
  let bestBoulderObb = null;
  let bestBoulderIdx = -1;
  let bestBoulderScore = -1;

  while (placed < ROCK_COUNT && attempts < 450) {
    attempts++;
    const ang = rockRng() * Math.PI * 2;
    const dist = 39 + Math.pow(rockRng(), 0.78) * 195;
    const px = Math.cos(ang) * dist;
    const pz = Math.sin(ang) * dist;
    if (
      Math.hypot(px - bx, pz - bz) < 16 ||
      Math.hypot(px - rx, pz - rz) < 12 ||
      Math.hypot(px - wx, pz - wz) < 14
    ) {
      continue;
    }
    if (px < -12 && px > -150 && Math.abs(pz + 0.62 * px) < 9.5) continue;

    const py = evaluateTerrainBaseHeight(px, pz);
    const sx = 1.2 + Math.pow(rockRng(), 1.5) * 5.2;
    const sy = sx * (0.56 + rockRng() * 0.52);
    const sz = sx * (0.76 + rockRng() * 0.48);
    const ryRot = rockRng() * Math.PI * 2;
    const rxRot = (rockRng() - 0.5) * 0.25;
    const rzRot = (rockRng() - 0.5) * 0.25;
    const rockY = py + sy * 0.14 - 0.52;
    // Deep seated earthen contact so zero boulders ever float!
    dummy.position.set(px, rockY, pz);
    dummy.rotation.set(rxRot, ryRot, rzRot);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    rockInst.setMatrixAt(placed, dummy.matrix);

    rockRecords.push({
      index: placed,
      x: px,
      y: rockY,
      z: pz,
      rx: rxRot,
      ry: ryRot,
      rz: rzRot,
      sx,
      sy,
      sz,
      isObbBoulder: false,
      obb: null,
    });

    // Track largest nearby basalt boulder for Land OBB slot 8!
    if (dist < 78) {
      const score = sx * sy / (dist * 0.04 + 1.0);
      if (score > bestBoulderScore) {
        bestBoulderScore = score;
        bestBoulderIdx = placed;
        bestBoulderObb = {
          x: px,
          y: py + sy * 0.26,
          z: pz,
          hx: sx * 0.85,
          hy: sy * 0.62,
          hz: sz * 0.85,
          yaw: ryRot,
        };
      }
    }
    placed++;
  }
  rockInst.count = placed;
  rockInst.instanceMatrix.needsUpdate = true;
  landmarks.add(rockInst);

  if (bestBoulderObb) {
    registerLandObstacle(
      bestBoulderObb.x,
      bestBoulderObb.y,
      bestBoulderObb.z,
      bestBoulderObb.hx,
      bestBoulderObb.hy,
      bestBoulderObb.hz,
      bestBoulderObb.yaw,
      1,
      0.50
    );
    if (bestBoulderIdx >= 0 && rockRecords[bestBoulderIdx]) {
      rockRecords[bestBoulderIdx].isObbBoulder = true;
      rockRecords[bestBoulderIdx].obb = {
        cx: bestBoulderObb.x,
        cy: bestBoulderObb.y,
        cz: bestBoulderObb.z,
        hx: bestBoulderObb.hx,
        hy: bestBoulderObb.hy,
        hz: bestBoulderObb.hz,
        yaw: bestBoulderObb.yaw,
        kind: 1,
        restitution: 0.50,
        center: [bestBoulderObb.x, bestBoulderObb.y, bestBoulderObb.z],
        halfExtents: [bestBoulderObb.hx, bestBoulderObb.hy, bestBoulderObb.hz],
      };
    }
  }

  group.add(landmarks);
  group.visible = false;
  return {
    group,
    terrainMesh,
    terrainMat: mat,
    boulderMat,
    landmarks,
    radarTower,
    radarUpper,
    radarHead,
    radarPos: new THREE.Vector3(rx, ry, rz),
    bafflePos: new THREE.Vector3(wx, wy, wz),
    destructiblesInit: {
      baffle: { group: baffle, pos: { x: wx, y: wy, z: wz }, yaw: wYaw },
      bunker: { group: bunker, pos: { x: bx, y: by, z: bz }, yaw: bYaw, slitGlass, mast, beacon, bunkBody, roofLip },
      containers: containerRefs,
      radar: { tower: radarTower, upperGroup: radarUpper, head: radarHead, dishLight, pos: { x: rx, y: ry, z: rz } },
      bollards: bollardRefs,
      boulders: { instMesh: rockInst, records: rockRecords },
      materials: { concreteMat, darkSteelMat, paintedContainerMatA, paintedContainerMatB, hazardMat },
    },
  };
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
  tu.uBurnPoolCount.value = currentBurnPoolCount;
  if (primaryMachOrigin) {
    tu.uMachOrigin.value.copy(primaryMachOrigin);
    tu.uMachFront.value.copy(primaryMachFront);
    tu.uShockFrontM.value = primaryMachFront.x;
    tu.uShockStrength.value = primaryMachOrigin.z;
  } else {
    tu.uMachOrigin.value.set(0, 0, 0);
    tu.uShockFrontM.value = 0.0;
    tu.uShockStrength.value = 0.0;
  }
  if (destructiblesSystem && typeof destructiblesSystem.getFloodlightState === 'function') {
    const fl = destructiblesSystem.getFloodlightState();
    tu.uFloodExtinguished.value.set(fl[0] || 0, fl[1] || 0, fl[2] || 0);
  }
}

// ============================================================================
// Zero-Warning Pooled Ejecta Curtains (64x14), Cleaved Bouncing Debris,
// Landing Dust Puffs & Splash Crowns (ZERO runtime ShaderMaterial compilation!)
// ============================================================================
const EJECTA_POOL_SIZE = 8;
const DEBRIS_POOL_SIZE = 8;
const DUST_PUFF_POOL_SIZE = 10;
const SPLASH_CROWN_POOL_SIZE = 8;
const MAX_DEBRIS_PER_SLOT = 160;
const MAX_PUFFS_PER_SLOT = 160;

const ejectaCurtainGeo = new THREE.CylinderGeometry(1.58, 0.72, 1.0, 64, 14, true);
ejectaCurtainGeo.translate(0, 0.5, 0);

const cleavedDebrisGeo = createCleavedDebrisGeometry(31415);
const puffQuadBaseGeo = new THREE.PlaneGeometry(2, 2);
const splashCrownGeo = new THREE.CylinderGeometry(1.42, 0.72, 1.0, 40, 1, true);
splashCrownGeo.translate(0, 0.5, 0);

const ejectaCurtainPool = [];
for (let i = 0; i < EJECTA_POOL_SIZE; i++) {
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: EJECTA_CURTAIN_PRO_VS,
    fragmentShader: EJECTA_CURTAIN_PRO_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedSkyBlastUniforms.uTime,
      uLifeFrac: { value: 1.0 },
      uStrength: { value: 1.0 },
      uDustColor: { value: new THREE.Color(0.32, 0.24, 0.17) },
      uEmberColor: { value: new THREE.Color(1.0, 0.45, 0.1) },
      uHeat: { value: 0.0 },
      uFoamTex: { value: foamTex },
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uSeed: { value: 1.0 + i * 7.1 },
      uSceneDepthTex: { value: sceneRT.depthTexture },
      uViewport: { value: new THREE.Vector2(initDims.pw, initDims.ph) },
      uUseSceneDepth: { value: 1.0 },
      uCamNear: { value: camera.near },
      uCamFar: { value: camera.far },
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uSunColor: { value: atmoSunColorVec },
      uAmbientSky: { value: atmoAmbientSkyVec },
      uNightFactor: sharedSkyBlastUniforms.uNightFactor,
      uDuskFactor: sharedSkyBlastUniforms.uDuskFactor,
      uClusterMode: { value: 0.0 },
    },
  });
  const mesh = new THREE.Mesh(ejectaCurtainGeo, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  softTransparentScene.add(mesh);
  ejectaCurtainPool.push({
    active: false,
    typeId: 'he',
    radius: 18,
    age: 0,
    life: 2.5,
    mesh,
    mat,
  });
}

const debrisPool = [];
for (let i = 0; i < DEBRIS_POOL_SIZE; i++) {
  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.attributes.position = cleavedDebrisGeo.attributes.position;
  instGeo.attributes.normal = cleavedDebrisGeo.attributes.normal;
  const aOrigin = new Float32Array(MAX_DEBRIS_PER_SLOT * 3);
  const aVel = new Float32Array(MAX_DEBRIS_PER_SLOT * 3);
  const aMeta = new Float32Array(MAX_DEBRIS_PER_SLOT * 4);
  const aSpin = new Float32Array(MAX_DEBRIS_PER_SLOT * 4);
  const aBouncePos = new Float32Array(MAX_DEBRIS_PER_SLOT * 3);
  const aBounceVel = new Float32Array(MAX_DEBRIS_PER_SLOT * 3);
  const aBounceTime = new Float32Array(MAX_DEBRIS_PER_SLOT);
  const aScale3 = new Float32Array(MAX_DEBRIS_PER_SLOT * 3);

  instGeo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(aOrigin, 3));
  instGeo.setAttribute('aVel', new THREE.InstancedBufferAttribute(aVel, 3));
  instGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(aMeta, 4));
  instGeo.setAttribute('aSpin', new THREE.InstancedBufferAttribute(aSpin, 4));
  instGeo.setAttribute('aBouncePos', new THREE.InstancedBufferAttribute(aBouncePos, 3));
  instGeo.setAttribute('aBounceVel', new THREE.InstancedBufferAttribute(aBounceVel, 3));
  instGeo.setAttribute('aBounceTime', new THREE.InstancedBufferAttribute(aBounceTime, 1));
  instGeo.setAttribute('aScale3', new THREE.InstancedBufferAttribute(aScale3, 3));
  instGeo.instanceCount = 0;

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: DEBRIS_PRO_VS,
    fragmentShader: DEBRIS_PRO_FS,
    uniforms: {
      uAge: { value: 0.0 },
      uGravity: { value: 26.0 },
      uDrag: { value: 0.34 },
      uFloorY: { value: 0.0 },
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uSunColor: { value: atmoSunColorVec },
      uAmbientSky: { value: atmoAmbientSkyVec },
      uBaseColor: { value: new THREE.Color(0.22, 0.17, 0.13) },
      uEmberColor: { value: new THREE.Color(1.0, 0.45, 0.08) },
      uBlastPos: sharedSkyBlastUniforms.uBlastPos,
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uNightFactor: sharedSkyBlastUniforms.uNightFactor,
      uDuskFactor: sharedSkyBlastUniforms.uDuskFactor,
      uAirMode: { value: 0.0 },
    },
  });
  const mesh = new THREE.Mesh(instGeo, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  scene.add(mesh);
  debrisPool.push({
    active: false,
    age: 0,
    life: 4.8,
    mesh,
    geo: instGeo,
    mat,
    aOrigin,
    aVel,
    aMeta,
    aSpin,
    aBouncePos,
    aBounceVel,
    aBounceTime,
    aScale3,
  });
}

const dustPuffPool = [];
for (let i = 0; i < DUST_PUFF_POOL_SIZE; i++) {
  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = puffQuadBaseGeo.index;
  instGeo.attributes.position = puffQuadBaseGeo.attributes.position;
  const aPuffPos = new Float32Array(MAX_PUFFS_PER_SLOT * 3);
  const aPuffMeta = new Float32Array(MAX_PUFFS_PER_SLOT * 4);
  const aPuffNormal = new Float32Array(MAX_PUFFS_PER_SLOT * 3);

  instGeo.setAttribute('aPuffPos', new THREE.InstancedBufferAttribute(aPuffPos, 3));
  instGeo.setAttribute('aPuffMeta', new THREE.InstancedBufferAttribute(aPuffMeta, 4));
  instGeo.setAttribute('aPuffNormal', new THREE.InstancedBufferAttribute(aPuffNormal, 3));
  instGeo.instanceCount = 0;

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: DUST_PUFF_VS,
    fragmentShader: DUST_PUFF_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uAge: { value: 0.0 },
      uSurface: { value: 1.0 },
      uWindXZ: sharedSkyBlastUniforms.uWindXZ,
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uSunColor: { value: atmoSunColorVec },
      uAmbientSky: { value: atmoAmbientSkyVec },
      uNightFactor: sharedSkyBlastUniforms.uNightFactor,
      uDuskFactor: sharedSkyBlastUniforms.uDuskFactor,
      uBlastPos: sharedSkyBlastUniforms.uBlastPos,
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
      uSceneDepthTex: { value: sceneRT.depthTexture },
      uViewport: { value: new THREE.Vector2(initDims.pw, initDims.ph) },
      uUseSceneDepth: { value: 1.0 },
      uCamNear: { value: camera.near },
      uCamFar: { value: camera.far },
    },
  });
  const mesh = new THREE.Mesh(instGeo, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  softTransparentScene.add(mesh);
  dustPuffPool.push({
    active: false,
    age: 0,
    life: 4.5,
    mesh,
    geo: instGeo,
    mat,
    aPuffPos,
    aPuffMeta,
    aPuffNormal,
  });
}

const splashSystem = new SplashCrownSystem();
const splashCrownPool = [];
for (let i = 0; i < SPLASH_CROWN_POOL_SIZE; i++) {
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SPLASH_CROWN_VS,
    fragmentShader: SPLASH_CROWN_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: sharedSkyBlastUniforms.uTime,
      uLifeFrac: { value: 1.0 },
      uStrength: { value: 1.0 },
      uFoamTex: { value: foamTex },
      uBlastColor: sharedSkyBlastUniforms.uBlastColor,
      uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
    },
  });
  const mesh = new THREE.Mesh(splashCrownGeo, mat);
  mesh.visible = false;
  mesh.renderOrder = 3;
  scene.add(mesh);
  splashCrownPool.push({
    active: false,
    x: 0,
    z: 0,
    radius: 10,
    peakH: 10,
    life: 2.0,
    age: 0,
    mesh,
    mat,
  });
}

function acquirePoolSlot(pool) {
  for (let i = 0; i < pool.length; i++) {
    if (!pool[i].active) return pool[i];
  }
  let oldest = pool[0];
  for (let i = 1; i < pool.length; i++) {
    if (pool[i].age > oldest.age) oldest = pool[i];
  }
  return oldest;
}

function spawnDustPuffBatch(puffPos, puffMeta, puffNormal, puffCount, surface, maxLife) {
  if (!puffCount || puffCount <= 0) return;
  const slot = acquirePoolSlot(dustPuffPool);
  const n = Math.min(puffCount, MAX_PUFFS_PER_SLOT);
  slot.aPuffPos.set(puffPos.subarray(0, n * 3));
  slot.aPuffMeta.set(puffMeta.subarray(0, n * 4));
  slot.aPuffNormal.set(puffNormal.subarray(0, n * 3));
  slot.geo.attributes.aPuffPos.needsUpdate = true;
  slot.geo.attributes.aPuffMeta.needsUpdate = true;
  slot.geo.attributes.aPuffNormal.needsUpdate = true;
  slot.geo.instanceCount = n;
  slot.active = true;
  slot.age = 0.0;
  slot.life = maxLife;
  slot.mat.uniforms.uAge.value = 0.0;
  slot.mat.uniforms.uSurface.value = surface === SurfaceKind.Sea ? 0.0 : 1.0;
  slot.mesh.visible = true;
}

function spawnObstacleShockDust(obb, seed) {
  if (!obb || state.surface !== SurfaceKind.Land) return;
  const rng = createSeededRng((Math.floor(Math.abs(seed) * 971) + 41) >>> 0);
  const count = 12;
  const pPos = new Float32Array(count * 3);
  const pMeta = new Float32Array(count * 4);
  const pNorm = new Float32Array(count * 3);
  const c = Math.cos(obb.yaw);
  const s = Math.sin(obb.yaw);
  for (let i = 0; i < count; i++) {
    const u = (i / (count - 1)) * 2 - 1;
    const lx = u * obb.hx * 0.92;
    const lz = (rng() > 0.5 ? 1 : -1) * (obb.hz + 0.35);
    const wx = obb.cx + lx * c + lz * s;
    const wz = obb.cz - lx * s + lz * c;
    const wy = evaluateTerrainBaseHeight(wx, wz) + 0.3 + rng() * obb.hy * 1.4;
    pPos[i * 3] = wx;
    pPos[i * 3 + 1] = wy;
    pPos[i * 3 + 2] = wz;
    pMeta[i * 4] = rng() * 0.08;
    pMeta[i * 4 + 1] = 1.1 + rng() * 0.9;
    pMeta[i * 4 + 2] = 1.6 + rng() * 1.8;
    pMeta[i * 4 + 3] = rng() * 100.0;
    pNorm[i * 3] = s * 0.4;
    pNorm[i * 3 + 1] = 0.85;
    pNorm[i * 3 + 2] = c * 0.4;
  }
  spawnDustPuffBatch(pPos, pMeta, pNorm, count, SurfaceKind.Land, 2.4);
}

function spawnLandEjectaAndDebris(point, typeId, radius, surface, incomingDir, seedValue, isClusterSub = false) {
  const pal = surfacePlumePalette(typeId, surface);

  // 1. Soft-depth 64x14 Ejecta Curtain (Land only)
  if (surface === SurfaceKind.Land) {
    const isNuc = typeId === 'nuclear';
    const isJet = typeId === 'focused';
    const isInc = typeId === 'incendiary';
    const isThermo = typeId === 'thermobaric';
    const life = isNuc ? 4.2 : isJet ? 2.1 : isThermo ? 2.8 : isInc ? 1.8 : 2.5;
    const slot = acquirePoolSlot(ejectaCurtainPool);
    slot.active = true;
    slot.typeId = typeId;
    slot.radius = radius;
    slot.age = 0.0;
    slot.life = life;
    slot.mesh.position.set(point.x, point.y - 0.5, point.z);
    slot.mesh.scale.set(1, 0.5, 1);
    slot.mesh.visible = true;

    const u = slot.mat.uniforms;
    u.uLifeFrac.value = 0.0;
    u.uStrength.value = pal.debrisGain;
    u.uDustColor.value.setRGB(...pal.baseSurgeDust);
    u.uEmberColor.value.setRGB(...pal.emberTint);
    u.uHeat.value = pal.debrisHeat;
    u.uSeed.value = seedValue;
    u.uClusterMode.value = isClusterSub || typeId === 'cluster' ? 1.0 : 0.0;
  }

  // 2. Cleaved GPU-instanced Bouncing Debris + Paired Landing Dust Puffs / Sea Micro-Splashes
  const airMode = surface === SurfaceKind.Air;
  const isSmallSub = isClusterSub || (!airMode && radius < 14.0 && typeId === 'he');
  const count = Math.min(
    MAX_DEBRIS_PER_SLOT,
    airMode
      ? 48
      : isSmallSub
        ? 24
        : typeId === 'nuclear'
          ? 150
          : typeId === 'focused'
            ? 104
            : typeId === 'he'
              ? 104
              : typeId === 'incendiary'
                ? 76
                : 92
  );
  const rng = createSeededRng((Math.floor(Math.abs(seedValue) * 997) + 17) >>> 0);
  const slot = acquirePoolSlot(debrisPool);
  const origins = slot.aOrigin;
  const vels = slot.aVel;
  const metas = slot.aMeta;
  const spins = slot.aSpin;

  const ejState = evaluateEjectaCurtainState(typeId, 0.2, radius);
  const incNorm = incomingDir
    ? incomingDir.clone().normalize()
    : new THREE.Vector3(0.45, -0.78, 0.43).normalize();
  const surfNorm =
    surface === SurfaceKind.Land
      ? (() => {
          const n = evaluateTerrainBaseNormal(point.x, point.z);
          return new THREE.Vector3(n.x, n.y, n.z).normalize();
        })()
      : new THREE.Vector3(0, 1, 0);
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
    let dx;
    let dy;
    let dz;
    if (airMode && isJet) {
      if (rng() < 0.72) {
        const cone = 0.08 + 0.24 * rng();
        const tmp = incNorm
          .clone()
          .add(new THREE.Vector3(Math.cos(a) * cone, (rng() - 0.5) * cone, Math.sin(a) * cone))
          .normalize();
        dx = tmp.x;
        dy = tmp.y;
        dz = tmp.z;
      } else {
        const elev = (rng() - 0.5) * 0.45;
        dx = Math.cos(a) * Math.cos(elev);
        dy = Math.sin(elev);
        dz = Math.sin(a) * Math.cos(elev);
      }
    } else if (airMode) {
      const u = rng() * 2 - 1;
      const h = Math.sqrt(Math.max(0, 1 - u * u));
      dx = Math.cos(a) * h;
      dy = u;
      dz = Math.sin(a) * h;
    } else if (isJet) {
      const cone = 0.24 + 0.52 * rng();
      const tmp = new THREE.Vector3(Math.cos(a) * cone, 0.34 + rng() * 0.42, Math.sin(a) * cone)
        .addScaledVector(reflAxis, 0.78)
        .normalize();
      dx = tmp.x;
      dy = tmp.y;
      dz = tmp.z;
    } else {
      const elev = 0.58 + 0.58 * rng();
      const horiz = Math.cos(elev);
      dx = Math.cos(a) * horiz;
      dy = Math.sin(elev);
      dz = Math.sin(a) * horiz;
    }
    vels[i * 3] = dx * speed;
    vels[i * 3 + 1] = dy * speed;
    vels[i * 3 + 2] = dz * speed;

    const hotPick = rng() < pal.debrisHeat ? 0.62 + 0.38 * rng() : rng() * 0.14;
    const scaleBase = airMode ? 0.35 : isNuc ? 1.55 : isJet ? 0.72 : 0.85;
    metas[i * 4] = rng() * 0.08;
    metas[i * 4 + 1] = (isNuc ? 3.8 : 2.2) + rng() * 2.2;
    metas[i * 4 + 2] = scaleBase * (0.48 + Math.pow(rng(), 1.8) * 1.45);
    metas[i * 4 + 3] = hotPick;

    const ax = rng() * 2 - 1;
    const ay = rng() * 2 - 1;
    const az = rng() * 2 - 1;
    const al = Math.hypot(ax, ay, az) || 1;
    spins[i * 4] = ax / al;
    spins[i * 4 + 1] = ay / al;
    spins[i * 4 + 2] = az / al;
    spins[i * 4 + 3] = 2.5 + rng() * 9.5;
  }

  const drag = airMode ? 0.55 : 0.34;
  const gravity = 26.0;
  const bounced = traceDebrisBounces({
    origins,
    vels,
    metas,
    count,
    surface,
    gravity,
    drag,
    craterField: surface === SurfaceKind.Land ? landCraters : null,
    obstacles: activeObsList,
    seed: seedValue + 91.0,
  });

  slot.aBouncePos.set(bounced.bouncePos.subarray(0, count * 3));
  slot.aBounceVel.set(bounced.bounceVel.subarray(0, count * 3));
  slot.aBounceTime.set(bounced.bounceTime.subarray(0, count));
  slot.aScale3.set(bounced.scale3.subarray(0, count * 3));

  slot.geo.attributes.aOrigin.needsUpdate = true;
  slot.geo.attributes.aVel.needsUpdate = true;
  slot.geo.attributes.aMeta.needsUpdate = true;
  slot.geo.attributes.aSpin.needsUpdate = true;
  slot.geo.attributes.aBouncePos.needsUpdate = true;
  slot.geo.attributes.aBounceVel.needsUpdate = true;
  slot.geo.attributes.aBounceTime.needsUpdate = true;
  slot.geo.attributes.aScale3.needsUpdate = true;
  slot.geo.instanceCount = count;

  slot.active = true;
  slot.age = 0.0;
  slot.life = isNuc ? 6.5 : 4.8;
  slot.mat.uniforms.uAge.value = 0.0;
  slot.mat.uniforms.uDrag.value = drag;
  slot.mat.uniforms.uGravity.value = gravity;
  slot.mat.uniforms.uFloorY.value = point.y;
  slot.mat.uniforms.uAirMode.value = airMode ? 1.0 : 0.0;
  slot.mat.uniforms.uBaseColor.value.setRGB(...(airMode ? [0.18, 0.20, 0.23] : [0.22, 0.17, 0.13]));
  slot.mat.uniforms.uEmberColor.value.setRGB(...pal.emberTint);
  slot.mesh.visible = true;

  if (bounced.puffCount > 0 && !airMode) {
    spawnDustPuffBatch(
      bounced.puffPos,
      bounced.puffMeta,
      bounced.puffNormal,
      bounced.puffCount,
      surface,
      isNuc ? 7.2 : 5.4
    );
  }
}

function spawnSplashCrownMesh(x, z, radius, strength = 1.0) {
  const slot = acquirePoolSlot(splashCrownPool);
  slot.active = true;
  slot.x = x;
  slot.z = z;
  slot.radius = clamp(radius * 0.72, 6.0, 42.0);
  slot.life = clamp(1.5 + slot.radius * 0.045, 1.7, 3.8);
  slot.peakH = clamp(Math.sqrt(radius) * 2.15 * strength, 4.5, 28.0);
  slot.age = 0.0;
  slot.mesh.position.set(x, -0.4, z);
  slot.mesh.scale.set(slot.radius * 0.35, 0.5, slot.radius * 0.35);
  slot.mat.uniforms.uLifeFrac.value = 0.0;
  slot.mat.uniforms.uStrength.value = strength;
  slot.mesh.visible = true;
}

// ============================================================================
// US Navy DDG-51 USS Arleigh Burke (.glb) — Conformal Hull-SDF Foam (no flat
// collarMesh!), GLB Box3-Snapped Nav Lights, 5-pt Spring-Damped Buoyancy
// ============================================================================
const SHIP_GLB_URL = './assets/models/warship-destroyer.glb';
const SHIP_GLB_SCALE = 0.56;
const SHIP_HALF_LEN = 42.0;
const SHIP_HALF_BEAM = 6.4;

function buildNavalSteelTextures() {
  const size = 256;
  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const ctx = colCanvas.getContext('2d');
  ctx.fillStyle = '#b4c2d0';
  ctx.fillRect(0, 0, size, size);

  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = size;
  bmpCanvas.height = size;
  const bCtx = bmpCanvas.getContext('2d');
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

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
  const map = new THREE.CanvasTexture(colCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 1);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bmpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 1);
  return { map, bumpMap };
}

function buildFallbackVesselHull() {
  const g = new THREE.Group();
  const steelTex = buildNavalSteelTextures();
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
  const deckMat = new THREE.MeshStandardMaterial({ color: '#3c4856', roughness: 0.80, metalness: 0.14 });
  const bootMat = new THREE.MeshStandardMaterial({ color: '#5c2320', roughness: 0.65, metalness: 0.15 });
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
    depth: 5.0,
    bevelEnabled: true,
    bevelThickness: 0.55,
    bevelSize: 0.35,
    bevelSegments: 2,
  });
  hullGeo.rotateX(-Math.PI / 2);
  const hp = hullGeo.attributes.position;
  for (let i = 0; i < hp.count; i++) {
    const x = hp.getX(i);
    const y = hp.getY(i);
    const z = hp.getZ(i);
    const bowT = clamp((z - 6.0) / 28.0, 0, 1);
    const heightT = clamp(y / 5.0, 0, 1);
    hp.setXYZ(
      i,
      x * (1.0 + bowT * heightT * 0.24),
      y + bowT * bowT * heightT * 1.95 - 1.2,
      z + bowT * heightT * 3.8
    );
  }
  hullGeo.computeVertexNormals();
  g.add(new THREE.Mesh(hullGeo, hullMat));

  const bootGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 1.5, bevelEnabled: false });
  bootGeo.rotateX(-Math.PI / 2);
  const boot = new THREE.Mesh(bootGeo, bootMat);
  boot.position.y = -1.65;
  boot.scale.set(1.015, 1.0, 1.005);
  g.add(boot);

  const lowerHouse = new THREE.Mesh(new THREE.BoxGeometry(8.6, 3.4, 21.0), superMat);
  lowerHouse.position.set(0, 5.65, -1.5);
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.3, 5.6), superMat);
  bridge.position.set(0, 10.6, 5.2);
  const bridgeWindows = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.65, 0.22), glassMat);
  bridgeWindows.position.set(0, 10.8, 8.05);
  const mainMast = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 1.35, 9.6, 4), superMat);
  mainMast.rotation.set(-0.14, Math.PI * 0.25, 0);
  mainMast.position.set(0, 16.0, 2.2);
  const deckSlab = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.3, 52.0), deckMat);
  deckSlab.position.set(0, 4.0, 0);
  g.add(lowerHouse, bridge, bridgeWindows, mainMast, deckSlab);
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

  const fallback = buildFallbackVesselHull();
  hullSlot.add(fallback);

  const navGroup = new THREE.Group();
  const makeNavBulb = (hex, r) =>
    new THREE.Mesh(
      new THREE.SphereGeometry(r, 8, 8),
      new THREE.MeshStandardMaterial({
        color: '#161616',
        emissive: hex,
        emissiveIntensity: 3.6,
        roughness: 0.24,
        metalness: 0.1,
      })
    );
  const portLight = makeNavBulb('#ef4444', 0.18);
  portLight.position.set(-5.2, 10.55, 12.1);
  const stbdLight = makeNavBulb('#22c55e', 0.18);
  stbdLight.position.set(5.2, 10.55, 12.1);
  const mastLight = makeNavBulb('#fef08a', 0.16);
  mastLight.position.set(0, 24.62, 6.96);
  const aftLight = makeNavBulb('#fde68a', 0.16);
  aftLight.position.set(0, 4.9, -42.5);
  navGroup.add(portLight, stbdLight, mastLight, aftLight);
  g.add(navGroup);

  // NOTE: Legacy flat collarMesh retired — OCEAN_GPU_FS draws conformal hull-SDF waterline foam!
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

      // Measure scaled GLB bounds in local identity space BEFORE parenting under rotated shipTarget!
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      hullSlot.add(model);
      if (!box.isEmpty()) {
        const halfBeam = clamp((box.max.x - box.min.x) * 0.44, 4.2, 5.6);
        const bridgeY = box.min.y + (box.max.y - box.min.y) * 0.43;
        portLight.position.set(-halfBeam, bridgeY, 12.1);
        stbdLight.position.set(halfBeam, bridgeY, 12.1);
        mastLight.position.set(0, box.max.y - 0.12, 6.96);
        aftLight.position.set(0, Math.max(4.6, box.min.y + (box.max.y - box.min.y) * 0.22), box.min.z + 0.55);
      }

      shipModelLoaded = true;
      resolveShipReady(true);
    },
    undefined,
    () => {
      resolveShipReady(false);
    }
  );

  g.position.set(82, -0.55, -28);
  g.rotation.y = 0.62;
  g.userData.heading = 0.62;
  return g;
}

const shipTarget = buildReferenceVessel();
scene.add(shipTarget);

const shipBuoyancyState = {
  heaveY: -0.55,
  pitchRad: 0.0,
  rollRad: 0.0,
  heaveVel: 0.0,
  pitchVel: 0.0,
  rollVel: 0.0,
  initialized: false,
};

// Lightweight stern Kelvin V-wake ribbon (18x20 = 399 verts, < 0.03 ms) complementing GPU Kelvin waves
const wakeGeo = new THREE.PlaneGeometry(1, 1, 18, 20);
const wakePos = wakeGeo.attributes.position;
const wakeUv = wakeGeo.attributes.uv;
for (let i = 0; i < wakePos.count; i++) {
  wakeUv.setXY(i, wakeUv.getX(i), 1.0 - wakeUv.getY(i));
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

// ============================================================================
// Foreground Storm Rain (Pass 3c, depthTest: false, soft-depth vs sceneRT!)
// ============================================================================
const rainField = new RainField();
const rainLaneShifts = Array.from({ length: 8 }, () => new THREE.Vector4());
const rainLaneVels = Array.from({ length: 8 }, () => new THREE.Vector4());
const rainGeo = new THREE.InstancedBufferGeometry();
const rainBaseQuad = new THREE.PlaneGeometry(2, 2);
rainGeo.index = rainBaseQuad.index;
rainGeo.attributes.position = rainBaseQuad.attributes.position;
rainGeo.instanceCount = RAIN_LIMIT;

const rainMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: RAIN_FIELD_VS,
  fragmentShader: RAIN_FIELD_FS,
  transparent: true,
  depthWrite: false,
  depthTest: false,
  side: THREE.DoubleSide,
  uniforms: {
    uLaneShift: { value: rainLaneShifts },
    uLaneVel: { value: rainLaneVels },
    uEye: sharedSkyBlastUniforms.uEye,
    uViewport: { value: new THREE.Vector2(initDims.pw, initDims.ph) },
    uViewMat: { value: new THREE.Matrix4() },
    uProjMat: { value: new THREE.Matrix4() },
    uDropCount: { value: RAIN_LIMIT },
    uRainAlpha: { value: 0.0 },
    uSkyTint: { value: new THREE.Color(0.55, 0.68, 0.84) },
    uBlastPos: sharedSkyBlastUniforms.uBlastPos,
    uBlastColor: sharedSkyBlastUniforms.uBlastColor,
    uBlastIntensity: sharedSkyBlastUniforms.uBlastIntensity,
    uLightningFlash: sharedSkyBlastUniforms.uLightningFlash,
    uSceneDepthTex: { value: sceneRT.depthTexture },
    uCamNear: { value: camera.near },
    uCamFar: { value: camera.far },
    uUseSceneDepth: { value: 1.0 },
  },
});
const rainMesh = new THREE.Mesh(rainGeo, rainMat);
rainMesh.frustumCulled = false;
rainMesh.renderOrder = 8;
rainMesh.visible = false;
rainScene.add(rainMesh);

// ============================================================================
// Live Surface-Hugging Tactical Aim Blast-Radius Ring (Inner Crater + Outer 35 kPa)
// ============================================================================
const AIM_RING_SEGS = 64;

function buildAimReticle() {
  const g = new THREE.Group();

  const outerPositions = new Float32Array(AIM_RING_SEGS * 3);
  const innerPositions = new Float32Array(AIM_RING_SEGS * 3);
  const crossPositions = new Float32Array(8 * 3);
  for (let i = 0; i < AIM_RING_SEGS; i++) {
    const a = (i / AIM_RING_SEGS) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    outerPositions[i * 3] = c;
    outerPositions[i * 3 + 1] = 0;
    outerPositions[i * 3 + 2] = s;
    innerPositions[i * 3] = c * 0.35;
    innerPositions[i * 3 + 1] = 0;
    innerPositions[i * 3 + 2] = s * 0.35;
  }

  const outerGeo = new THREE.BufferGeometry();
  outerGeo.setAttribute('position', new THREE.BufferAttribute(outerPositions, 3));
  const outerRing = new THREE.LineLoop(
    outerGeo,
    new THREE.LineBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.90,
      depthWrite: false,
    })
  );

  const innerGeo = new THREE.BufferGeometry();
  innerGeo.setAttribute('position', new THREE.BufferAttribute(innerPositions, 3));
  const innerRing = new THREE.LineLoop(
    innerGeo,
    new THREE.LineBasicMaterial({
      color: '#fb923c',
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
    })
  );

  const crossGeo = new THREE.BufferGeometry();
  crossGeo.setAttribute('position', new THREE.BufferAttribute(crossPositions, 3));
  const cross = new THREE.LineSegments(
    crossGeo,
    new THREE.LineBasicMaterial({ color: '#f2f2f2', transparent: true, opacity: 0.78, depthWrite: false })
  );

  g.add(outerRing, innerRing, cross);
  g.userData = {
    outerGeo,
    innerGeo,
    crossGeo,
    outerPositions,
    innerPositions,
    crossPositions,
  };
  g.visible = false;
  return g;
}

const aimReticle = buildAimReticle();
scene.add(aimReticle);

function computeAimBlastRadii(surface) {
  const isNuc = state.typeId === 'nuclear';
  const effRadius = isNuc ? evaluateNuclearState(state.tier, 0, surface).radiusM : state.radius;
  const spec = EXPLOSION_SPECS[state.typeId] || EXPLOSION_SPECS.he;
  const craterRec = LandCraterField.makeRecord(0, 0, 0, state.typeId, effRadius);
  const innerR = clamp(
    isNuc ? Math.max(craterRec.apparentRadius, effRadius * 0.16) : Math.max(craterRec.apparentRadius, effRadius * 0.36),
    4.5,
    180.0
  );
  // Outer 35 kPa blast overpressure ring radius (m)
  const overpressureFactor = Number.isFinite(spec.overpressureFactor) ? spec.overpressureFactor : 1.0;
  const outerR = clamp(
    isNuc
      ? effRadius * 0.56
      : Math.max(innerR * 1.95, effRadius * (1.28 + 0.32 * overpressureFactor)),
    innerR + 6.0,
    360.0
  );
  return { innerR, outerR };
}

function updateSurfaceHuggingAimRing(point, surface) {
  const { innerR, outerR } = computeAimBlastRadii(surface);
  const ud = aimReticle.userData;
  const oPos = ud.outerPositions;
  const iPos = ud.innerPositions;
  const cPos = ud.crossPositions;
  const isLand = surface === SurfaceKind.Land;
  const isAir = surface === SurfaceKind.Air;
  const sampleY = (wx, wz) => (isLand ? evalLandTerrainHeight(wx, wz) + 0.35 : isAir ? point.y : 0.35);

  for (let i = 0; i < AIM_RING_SEGS; i++) {
    const a = (i / AIM_RING_SEGS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const ox = point.x + ca * outerR;
    const oz = point.z + sa * outerR;
    oPos[i * 3] = ox;
    oPos[i * 3 + 1] = sampleY(ox, oz);
    oPos[i * 3 + 2] = oz;

    const ix = point.x + ca * innerR;
    const iz = point.z + sa * innerR;
    iPos[i * 3] = ix;
    iPos[i * 3 + 1] = sampleY(ix, iz);
    iPos[i * 3 + 2] = iz;
  }

  const tickIn = innerR * 0.55;
  const tickOut = outerR * 1.12;
  const segs = [
    [-tickOut, 0, -tickIn, 0],
    [tickIn, 0, tickOut, 0],
    [0, -tickOut, 0, -tickIn],
    [0, tickIn, 0, tickOut],
  ];
  for (let k = 0; k < 4; k++) {
    const [dx0, dz0, dx1, dz1] = segs[k];
    const x0 = point.x + dx0;
    const z0 = point.z + dz0;
    const x1 = point.x + dx1;
    const z1 = point.z + dz1;
    const base = k * 6;
    cPos[base] = x0;
    cPos[base + 1] = sampleY(x0, z0);
    cPos[base + 2] = z0;
    cPos[base + 3] = x1;
    cPos[base + 4] = sampleY(x1, z1);
    cPos[base + 5] = z1;
  }

  ud.outerGeo.attributes.position.needsUpdate = true;
  ud.innerGeo.attributes.position.needsUpdate = true;
  ud.crossGeo.attributes.position.needsUpdate = true;
  ud.outerGeo.computeBoundingSphere();
  ud.innerGeo.computeBoundingSphere();
  ud.crossGeo.computeBoundingSphere();
  aimReticle.position.set(0, 0, 0);
  aimReticle.scale.setScalar(1);
  aimReticle.visible = true;
  return { innerR, outerR };
}

const aimLineGeo = new THREE.BufferGeometry().setFromPoints([
  new THREE.Vector3(),
  new THREE.Vector3(0, 100, 0),
]);
const aimPreviewLine = new THREE.Line(
  aimLineGeo,
  new THREE.LineBasicMaterial({ color: '#fb923c', transparent: true, opacity: 0.52, depthWrite: false })
);
aimPreviewLine.visible = false;
scene.add(aimPreviewLine);

const aimAltGeo = new THREE.BufferGeometry().setFromPoints([
  new THREE.Vector3(0, 0, 0),
  new THREE.Vector3(0, 96, 0),
]);
const aimAltLine = new THREE.Line(
  aimAltGeo,
  new THREE.LineBasicMaterial({ color: '#d8d8d8', transparent: true, opacity: 0.42, depthWrite: false })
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
    new THREE.LineBasicMaterial({ color: '#999999', transparent: true, opacity: 0.36, depthWrite: false })
  );
  ring.visible = false;
  return ring;
})();
scene.add(aimGroundZeroRing);

function hideAimVisuals() {
  aimReticle.visible = false;
  aimPreviewLine.visible = false;
  aimAltLine.visible = false;
  aimGroundZeroRing.visible = false;
}

// ============================================================================
// Wave-A VFX Systems: 3D Inbound Warhead Pool, Focused Lance, Incendiary WP,
// Sparks System & Zero-Compile-Stall Pooled VolumetricBlast Materials
// ============================================================================
const MAX_ACTIVE_BLASTS = 6;
const AUTO_LOOP_DELAY_SEC = 2.6;
const SALVO_STAGGER_SEC = 0.38;
const salvoQueue = [];

// Cross-Repo Live Apogee Bridge state (inbound carriers: Oreshnik / Kinzhal / Kalibr / Zircon)
// Built-in `inbound_warhead.js` is initialized strictly as offline-fallback when linked === false.
const crossLinkState = {
  linked: false,
  mode: 'offline-fallback',
  sourceUrl: null,
  bridgeVersion: null,
  bridgeRepo: null,
  activeCarrierEngine: 'local-fallback',
  deliveriesCount: 0,
  lastCarrier: null,
  error: null,
};
let apogeeBridge = null;
let apogeeInboundPool = null;
let apogeeSmokeMat = null;
let fallbackInboundPool = null;
const apogeeSmokeScene = new THREE.Scene();
const _apogeeImpactOrigin = new THREE.Vector3();
const _apogeeImpactDir = new THREE.Vector3();
const _fallbackInboundSnap = {
  active: false,
  typeId: 'thermobaric',
  carrierName: 'LocalFallback',
  start: new THREE.Vector3(),
  visualEnd: new THREE.Vector3(),
  targetPos: new THREE.Vector3(),
  pos: new THREE.Vector3(),
  dir: new THREE.Vector3(0, -1, 0),
  elapsed: 0.0,
  durationSec: 0.36,
  progress: 0.0,
};

function getPrimaryInboundSnapshot() {
  if (apogeeInboundPool && typeof apogeeInboundPool.getActiveDeliveries === 'function') {
    const active = apogeeInboundPool.getActiveDeliveries();
    if (active && active.length > 0) {
      for (let i = 0; i < active.length; i++) {
        if (active[i].active) return active[i];
      }
    }
    return null;
  }
  return _fallbackInboundSnap.active ? _fallbackInboundSnap : null;
}

function getCrossLinkStatus() {
  return {
    linked: crossLinkState.linked,
    mode: crossLinkState.mode,
    sourceUrl: crossLinkState.sourceUrl,
    bridgeVersion: crossLinkState.bridgeVersion,
    bridgeRepo: crossLinkState.bridgeRepo,
    activeCarrierEngine: crossLinkState.linked ? 'apogee-live' : 'local-fallback',
    deliveriesCount: crossLinkState.deliveriesCount,
    lastCarrier: crossLinkState.lastCarrier,
  };
}

function getInboundActiveCount() {
  if (apogeeInboundPool) return apogeeInboundPool.activeCount();
  if (fallbackInboundPool) return fallbackInboundPool.activeCount();
  return 0;
}

function getInboundLingeringCount() {
  if (apogeeInboundPool) {
    let visibleTrails = 0;
    const smokeChildren = apogeeInboundPool.smokeGroup?.children;
    if (smokeChildren) {
      for (let i = 0; i < smokeChildren.length; i++) {
        if (smokeChildren[i].visible) visibleTrails++;
      }
    }
    return Math.max(0, visibleTrails - apogeeInboundPool.activeCount());
  }
  if (fallbackInboundPool) return fallbackInboundPool.lingeringCount();
  return 0;
}

function clearInboundStrikes() {
  if (apogeeInboundPool) apogeeInboundPool.clear();
  if (fallbackInboundPool) fallbackInboundPool.clear();
  _fallbackInboundSnap.active = false;
}

function handleApogeeImpact(sn) {
  if (!sn) return;
  _apogeeImpactOrigin.set(
    Number.isFinite(sn.targetPos?.x) ? sn.targetPos.x : 0,
    Number.isFinite(sn.targetPos?.y) ? sn.targetPos.y : 0,
    Number.isFinite(sn.targetPos?.z) ? sn.targetPos.z : 0
  );
  _apogeeImpactDir.set(
    Number.isFinite(sn.dir?.x) ? sn.dir.x : 0,
    Number.isFinite(sn.dir?.y) ? sn.dir.y : -1,
    Number.isFinite(sn.dir?.z) ? sn.dir.z : 0
  );
  if (_apogeeImpactDir.lengthSq() > 1e-6) _apogeeImpactDir.normalize();
  else _apogeeImpactDir.set(0, -1, 0);

  const typeId = sn.payload?.typeId || sn.warheadType || state.typeId;
  const surface = Number.isFinite(sn.payload?.surface) ? sn.payload.surface : sn.surfaceKind;
  const radius = sn.payload?.radius ?? null;
  spawnDetonationImmediate(
    _apogeeImpactOrigin,
    surface,
    typeId,
    radius,
    true,
    _apogeeImpactDir
  );
}

function updateInboundStrikes(dt, wallTime, windXZ, triggerImpacts) {
  if (apogeeInboundPool) {
    if (apogeeSmokeMat && apogeeSmokeMat.uniforms) {
      if (apogeeSmokeMat.uniforms.uSunColor) {
        apogeeSmokeMat.uniforms.uSunColor.value.copy(sharedSkyBlastUniforms.uSunColor.value);
      }
      if (apogeeSmokeMat.uniforms.uAmbientSky) {
        apogeeSmokeMat.uniforms.uAmbientSky.value.copy(sharedSkyBlastUniforms.uAmbientSky.value);
      }
    }
    tmpViewport.set(sceneRT.width, sceneRT.height);
    apogeeInboundPool.update(dt, wallTime, camera, windXZ, {
      sunDir: STORM_SUN_DIR,
      sceneDepthTex: sceneRT.depthTexture,
      viewport: tmpViewport,
      onImpact: triggerImpacts ? handleApogeeImpact : null,
    });
  } else if (fallbackInboundPool) {
    fallbackInboundPool.update(
      dt,
      wallTime,
      windXZ,
      STORM_SUN_DIR,
      camera,
      triggerImpacts
        ? (impact) => {
            spawnDetonationImmediate(
              impact.end,
              impact.surface,
              impact.typeId,
              impact.payload?.radius ?? null,
              true,
              impact.dir
            );
          }
        : null
    );
  }
}

const focusedLancePool = createFocusedLancePool(4);
const incendiarySystem = createIncendiarySystem(4);
const sparkSystem = new SparkSystem(sparkScene, sharedSkyBlastUniforms, () => weatherEngine.windXZ());
sparkSystem.setSceneDepthTexture(sceneRT.depthTexture);

// Physical Destruction & Dynamic Rigid-Body System (Land Proving Range + Sea DDG-51)
destructiblesSystem = createDestructiblesSystem({
  landmarks: landRange.landmarks,
  shipTarget,
  ...landRange.destructiblesInit,
  evalLandTerrainHeight,
  callbacks: {
    onEmitDust(pPos, pMeta, pNorm, count, surface, maxLife) {
      spawnDustPuffBatch(pPos, pMeta, pNorm, count, surface, maxLife);
    },
    onEmitSparks(sparkOpts) {
      sparkSystem.spawnBurst({
        ...sparkOpts,
        craterField: sparkOpts.surface === SurfaceKind.Land ? landCraters : null,
        obstacles: activeObsList,
      });
    },
    onObstaclesDirty() {
      packActiveObstacles(state.surface);
    },
    onSecondaryDetonation(ev) {
      if (!ev || !ev.origin) return;
      const origin = ev.origin.isVector3
        ? ev.origin.clone()
        : new THREE.Vector3(ev.origin.x || 0, ev.origin.y || 0, ev.origin.z || 0);
      spawnDetonationImmediate(
        origin,
        SurfaceKind.Land,
        ev.typeId || 'thermobaric',
        Number.isFinite(ev.radius) ? ev.radius : 24,
        false,
        null,
        { isBleve: ev.isBleve !== false }
      );
      if (cameraDirector && typeof cameraDirector.notifySecondaryBlast === 'function') {
        cameraDirector.notifySecondaryBlast(origin, 0.85);
      }
    },
    onDestructionEvent(ev) {
      if (!ev) return;
      syncAudioListenerPose();
      audioEngine.triggerDestruction({
        kind: ev.kind || 'metal',
        pos: ev.pos,
        cameraPos: camera.position,
        cameraRight: _audioCamRight,
        intensity: Number.isFinite(ev.intensity) ? ev.intensity : 1.0,
        speedOfSound: true,
        seed: Number.isFinite(ev.seed) ? ev.seed : 1,
      });
    },
  },
});
// NOTE: destructiblesSystem's wreckage fire/smoke InstancedMeshes live inside `scene` (rendered into
// sceneRT in Pass 1 with hardware depthTest: true). Binding sceneRT.depthTexture here would form a
// WebGL2 FBO depth feedback loop (GL_INVALID_OPERATION), so pass null (uUseSceneDepth = 0.0).
if (destructiblesSystem && typeof destructiblesSystem.setSceneDepthTexture === 'function') {
  destructiblesSystem.setSceneDepthTexture(null, new THREE.Vector2(initDims.pw, initDims.ph), camera.near, camera.far);
}

const nuclearWaves = [];
const impactWaves = new SeaImpactWaves();
const activeBlasts = [];
let primaryBlast = null;
let simClock = 0;
let sceneClearedIdle = false;
let autoLoopCooldown = AUTO_LOOP_DELAY_SEC;

const blastRng = createSeededRng(20260417);

function seedRand(seed) {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

// Pre-allocated pooled ShaderMaterials (4 Nuclear + 4 Impact + 4 Shockwave Optics)
// Guarantees ZERO mid-flight shader compilation stalls and ZERO WebGL warnings!
function createPooledNuclearVolumeSlot() {
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VOLUME_PROXY_VS,
    fragmentShader: NUCLEAR_VOLUME_PRO_FS,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uInvVP: { value: new THREE.Matrix4() },
      uEye: { value: new THREE.Vector3() },
      uViewport: { value: new THREE.Vector2(initVolDims.vw, initVolDims.vh) },
      uDepthTex: { value: sceneRT.depthTexture },
      uSceneTex: { value: sceneRT.texture },
      uNoiseTex: { value: noise3DTex },
      uBlueNoiseTex: { value: blueNoiseTex },
      uHalfDepthTex: { value: halfDepthPass.halfDepthRT.texture },
      uCenter: { value: new THREE.Vector3() },
      uRadius: { value: 100.0 },
      uAge: { value: 0.0 },
      uSeed: { value: 1.0 },
      uPressureFront: { value: 0.0 },
      uSurface: { value: 0.0 },
      uShowShock: { value: 1.0 },
      uExposure: { value: 1.02 },
      uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
      uCraterDepth: { value: 0.0 },
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uSunColor: { value: atmoSunColorVec },
      uAmbientSky: { value: atmoAmbientSkyVec },
      uHumidity: sharedSkyBlastUniforms.uHumidity,
      uObsCenterYaw: { value: activeObsCenterYaw },
      uObsHalfExt: { value: activeObsHalfExt },
      uObsCount: { value: 0 },
    },
  });
  const mesh = new THREE.Mesh(quadGeo, mat);
  mesh.frustumCulled = false;
  return { inUse: false, mat, mesh };
}

function createPooledImpactVolumeSlot() {
  const subBlasts = Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0));
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VOLUME_PROXY_VS,
    fragmentShader: IMPACT_VOLUME_PRO_FS,
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uInvVP: { value: new THREE.Matrix4() },
      uEye: { value: new THREE.Vector3() },
      uViewport: { value: new THREE.Vector2(initVolDims.vw, initVolDims.vh) },
      uDepthTex: { value: sceneRT.depthTexture },
      uNoiseTex: { value: noise3DTex },
      uBlueNoiseTex: { value: blueNoiseTex },
      uHalfDepthTex: { value: halfDepthPass.halfDepthRT.texture },
      uCenter: { value: new THREE.Vector3() },
      uRadius: { value: 30.0 },
      uAge: { value: 0.0 },
      uSeed: { value: 1.0 },
      uLife: { value: 10.0 },
      uWarhead: { value: WarheadWire.Thermobaric },
      uSurface: { value: 0.0 },
      uIncoming: { value: new THREE.Vector3(0.45, -0.78, 0.43).normalize() },
      uShowShock: { value: 1.0 },
      uExposure: { value: 1.02 },
      uWindXZ: { value: new THREE.Vector2(6.17, 10.30) },
      uCraterDepth: { value: 0.0 },
      uSubBlasts: { value: subBlasts },
      uSubCount: { value: 0 },
      uSunDir: sharedSkyBlastUniforms.uSunDir,
      uSunColor: { value: atmoSunColorVec },
      uAmbientSky: { value: atmoAmbientSkyVec },
      uHumidity: sharedSkyBlastUniforms.uHumidity,
      uObsCenterYaw: { value: activeObsCenterYaw },
      uObsHalfExt: { value: activeObsHalfExt },
      uObsCount: { value: 0 },
    },
  });
  const mesh = new THREE.Mesh(quadGeo, mat);
  mesh.frustumCulled = false;
  return { inUse: false, mat, mesh, subBlasts };
}

function createPooledShockSlot() {
  const uniforms = createShockwaveOpticsUniforms({
    uSceneTex: sceneCopyRT.texture,
    uSceneDepthTex: sceneRT.depthTexture,
    uBlueNoiseTex: blueNoiseTex,
    uCamNear: camera.near,
    uCamFar: camera.far,
  });
  uniforms.uObsCenterYaw.value = activeObsCenterYaw;
  uniforms.uObsHalfExt.value = activeObsHalfExt;
  uniforms.uSunDir = sharedSkyBlastUniforms.uSunDir;
  uniforms.uSunColor.value = atmoSunColorVec;
  uniforms.uAmbientSky.value = atmoAmbientSkyVec;

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VOLUME_PROXY_VS,
    fragmentShader: SHOCKWAVE_OPTICS_PRO_FS,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    uniforms,
  });
  const mesh = new THREE.Mesh(quadGeo, mat);
  mesh.frustumCulled = false;
  return { inUse: false, mat, mesh };
}

const nuclearVolPool = Array.from({ length: MAX_ACTIVE_BLASTS + 2 }, createPooledNuclearVolumeSlot);
const impactVolPool = Array.from({ length: MAX_ACTIVE_BLASTS + 2 }, createPooledImpactVolumeSlot);
const shockOpticsPool = Array.from({ length: MAX_ACTIVE_BLASTS + 2 }, createPooledShockSlot);

function acquireMaterialSlot(pool) {
  for (let i = 0; i < pool.length; i++) {
    if (!pool[i].inUse) {
      pool[i].inUse = true;
      return pool[i];
    }
  }
  const fallback = pool[0];
  fallback.inUse = true;
  return fallback;
}

const _scissorCorner = new THREE.Vector4();
const _shockScissorOut = { x: 0, y: 0, width: 0, height: 0, visible: false };
let nextBlastId = 1;

class VolumetricBlast {
  constructor(opts) {
    this.id = nextBlastId++;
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
    this.released = false;

    // Causal shock-arrival interaction latches
    this.camShockHit = false;
    this.shipShockHit = false;
    this.radarShockHit = false;
    this.obsDustHitMask = 0;

    const isNuc = this.typeId === 'nuclear';
    this.renderRadius = isNuc
      ? evaluateNuclearState(this.tier, 0, this.surface).radiusM * 0.48
      : this.radius * this.spec.visualScaleMultiplier * 0.65;

    this.volSlot = acquireMaterialSlot(isNuc ? nuclearVolPool : impactVolPool);
    this.shockSlot = acquireMaterialSlot(shockOpticsPool);
    this.shaderMat = this.volSlot.mat;
    this.volumeMesh = this.volSlot.mesh;
    this.shockMat = this.shockSlot.mat;
    this.shockMesh = this.shockSlot.mesh;
    this.shockActive = false;
    this.currentShockRadiusM = 0.0;
    this.currentShockWidthM = 4.0;
    this.currentHeatStrength = 0.0;

    this.subQueue = [];
    let packedSubCount = 0;
    if (!isNuc) {
      for (let i = 0; i < 8; i++) this.volSlot.subBlasts[i].set(0, 0, 0, 0);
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
            oy = (seedRand(this.seed + (i + 1) * 19.37) - 0.5) * this.radius * 1.1;
          }
          const delay = 0.08 + i * 0.06;
          const offset = new THREE.Vector3(ox, oy, oz);
          this.subQueue.push({ delay, offset, triggered: false });
          this.volSlot.subBlasts[i].set(ox, oy, oz, delay);
        }
        packedSubCount = nSubs;
      }
    }

    const u = this.shaderMat.uniforms;
    u.uCenter.value.copy(this.center);
    u.uRadius.value = this.renderRadius;
    u.uAge.value = 0.0;
    u.uSeed.value = this.seed;
    u.uSurface.value = this.surface;
    u.uCraterDepth.value = this.craterDepth;
    if (!isNuc) {
      u.uLife.value = this.life;
      u.uWarhead.value = this.spec.wireId;
      u.uIncoming.value.copy(this.incomingDir);
      u.uSubCount.value = packedSubCount;
    } else {
      u.uPressureFront.value = 0.0;
    }

    const su = this.shockMat.uniforms;
    su.uBlastOrigin.value.copy(this.center);
    su.uBlastRadius.value = this.renderRadius;
    su.uSurface.value = this.surface;
    su.uSeed.value = this.seed;
    su.uWarhead.value = this.spec.wireId;
    su.uTerrainHeightScale.value = this.surface === SurfaceKind.Land ? 1.0 : 0.0;
  }

  triggerClusterSubmunitions() {
    if (this.typeId !== 'cluster') return;
    let subIdx = 0;
    for (const s of this.subQueue) {
      if (!s.triggered && this.age >= s.delay) {
        s.triggered = true;
        const pt = this.center.clone().add(s.offset);
        if (this.surface === SurfaceKind.Land) {
          pt.y = evaluateTerrainBaseHeight(pt.x, pt.z);
          landCraters.add(pt.x, pt.y, pt.z, 'he', this.radius * 0.52, this.seed + s.delay * 37.0, 0.72);
          if (subIdx < 5) {
            spawnLandEjectaAndDebris(
              pt,
              'he',
              this.radius * 0.45,
              SurfaceKind.Land,
              this.incomingDir,
              this.seed + s.delay * 19.0,
              true
            );
          }
        } else if (this.surface === SurfaceKind.Sea && state.showWaves) {
          impactWaves.start(pt.x, pt.z, this.radius, 1.0);
          splashSystem.trigger(pt.x, pt.z, this.radius * 0.72, 1.0);
          spawnSplashCrownMesh(pt.x, pt.z, this.radius * 0.68, 0.95);
          seaSplash.spawn(pt, this.radius * 0.72, 'cluster', this.seed + s.delay * 41.0);
          syncAudioListenerPose();
          audioEngine.triggerWaterCascade({
            pos: pt,
            cameraPos: camera.position,
            cameraRight: _audioCamRight,
            scale: clamp((this.radius * 0.72) / 22.0, 0.45, 2.2),
            seed: this.seed + s.delay * 41.0,
          });
        }
        syncAudioListenerPose();
        audioEngine.triggerDetonation({
          typeId: 'cluster',
          pos: pt,
          cameraPos: camera.position,
          cameraRight: _audioCamRight,
          cameraForward: _audioCamFwd,
          cameraTarget: controls.target,
          surface: this.surface,
          yieldScale: 0.52,
          tier: this.tier,
          subCount: 1,
          seed: this.seed + s.delay * 73.0,
        });
        sparkSystem.spawnBurst({
          point: pt,
          surface: this.surface,
          typeId: 'cluster',
          radius: this.radius * 0.55,
          incomingDir: this.incomingDir,
          seed: this.seed + s.delay * 53.0,
          craterField: this.surface === SurfaceKind.Land ? landCraters : null,
          obstacles: activeObsList,
        });
        if (destructiblesSystem) {
          destructiblesSystem.onDetonation({
            origin: pt,
            surface: this.surface,
            typeId: 'cluster',
            radius: this.radius * 0.55,
            tier: this.tier,
            incomingDir: this.incomingDir,
            isSub: true,
          });
        }
      }
      subIdx++;
    }
  }

  triggerCausalShockInteractions(frontM) {
    if (!(frontM > 1.0)) return;
    const isNuc = this.typeId === 'nuclear';

    // Note: Exact speed-of-sound camera recoil (t_arrive = dist / 343 m/s) is handled by camera_director.js!

    // 1) DDG-51 shock-arrival roll & heave impulse on Sea
    if (!this.shipShockHit && this.surface === SurfaceKind.Sea && shipTarget.visible) {
      const distShip = Math.hypot(
        shipTarget.position.x - this.center.x,
        shipTarget.position.z - this.center.z
      );
      if (frontM >= distShip - 7.0) {
        this.shipShockHit = true;
        const hd = shipTarget.userData.heading ?? 0.62;
        const rightX = Math.cos(hd);
        const rightZ = -Math.sin(hd);
        const dx = shipTarget.position.x - this.center.x;
        const dz = shipTarget.position.z - this.center.z;
        const sideSign = dx * rightX + dz * rightZ >= 0 ? 1.0 : -1.0;
        const impulseScale = clamp((this.renderRadius * 1.8) / Math.max(distShip, 24.0), 0.12, 1.0);
        shipBuoyancyState.rollVel += sideSign * impulseScale * (isNuc ? 0.46 : 0.24);
        shipBuoyancyState.heaveVel -= impulseScale * (isNuc ? 2.6 : 1.25);
      }
    }

    // 3) Land radar mast shock vibration + baffle/container dust burst on shock impact
    if (this.surface === SurfaceKind.Land && state.showCliff) {
      if (!this.radarShockHit) {
        const distRadar = Math.hypot(
          landRange.radarPos.x - this.center.x,
          landRange.radarPos.z - this.center.z
        );
        if (frontM >= distRadar - 3.0) {
          this.radarShockHit = true;
          radarVibAmp = Math.max(radarVibAmp, isNuc ? 0.045 : 0.024);
        }
      }
      const checkCount = Math.min(4, activeObsCount);
      for (let i = 0; i < checkCount; i++) {
        const bit = 1 << i;
        if (this.obsDustHitMask & bit) continue;
        const ob = activeObsList[i];
        if (!ob) continue;
        const dObs = Math.hypot(ob.cx - this.center.x, ob.cz - this.center.z);
        if (frontM >= dObs - Math.max(ob.hx, ob.hz) * 0.6) {
          this.obsDustHitMask |= bit;
          spawnObstacleShockDust(ob, this.seed + i * 29.7);
        }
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
    u.uHalfDepthTex.value = halfDepthPass.halfDepthRT.texture;
    u.uShowShock.value = state.showShock ? 1.0 : 0.0;
    u.uWindXZ.value.set(wx, wz);
    u.uCraterDepth.value = this.craterDepth;
    u.uObsCount.value = activeObsCount;

    // Update locked SHOCKWAVE_OPTICS_PRO_FS uniforms
    const su = this.shockMat.uniforms;
    su.uSceneTex.value = sceneCopyRT.texture;
    su.uSceneDepthTex.value = sceneRT.depthTexture;
    su.uBlueNoiseTex.value = blueNoiseTex;
    su.uViewport.value.copy(fullViewportVec);
    su.uCamPos.value.copy(camera.position);
    su.uInvProj.value.copy(camera.projectionMatrixInverse);
    su.uInvView.value.copy(camera.matrixWorld);
    su.uCamNear.value = camera.near;
    su.uCamFar.value = camera.far;
    su.uVP.value.copy(vp);
    su.uWindXZ.value.set(wx, wz);
    su.uObsCount.value = activeObsCount;
    su.uTerrainHeightScale.value = this.surface === SurfaceKind.Land ? 1.0 : 0.0;

    const heatStrength = clamp(
      (1.0 - smoothstep(this.spec.flameEndSec * 0.35, this.spec.flameEndSec * 2.4, this.age)) *
        (this.typeId === 'nuclear'
          ? 1.0
          : this.typeId === 'thermobaric'
            ? 0.92
            : this.typeId === 'incendiary'
              ? 0.85
              : 0.55),
      0.0,
      1.0
    );
    su.uHeatStrength.value = state.showShock ? heatStrength : 0.0;
    this.currentHeatStrength = state.showShock ? heatStrength : 0.0;
    this.shockActive = false;
    this.currentShockRadiusM = 0.0;
    this.currentShockWidthM = Math.max(2.0, this.renderRadius * 0.12);

    if (this.typeId === 'nuclear') {
      const ns = evaluateNuclearState(this.tier, this.age, this.surface);
      const frontM = ns.pressureFrontM * 0.42;
      const widthM = ns.bandWidthM || 8.0 + Math.min(this.age, 8.0) * 2.5;
      const opticsLife = ns.opticsLifeSec || (this.surface === SurfaceKind.Land ? 5.5 : 8.0);
      u.uAge.value = this.age;
      u.uPressureFront.value = frontM;
      u.uSceneTex.value = sceneRT.texture;
      this.currentShockRadiusM = frontM;
      this.currentShockWidthM = widthM;

      if (state.showShock && this.age > 0.001 && this.age < opticsLife) {
        // Optimized SHOCKWAVE_OPTICS_PRO_FS runs < 1.2 ms full-screen; sustain full Land/Sea optics envelope
        const activeCutSec = this.surface === SurfaceKind.Land ? 5.2 : 4.5;
        if (this.age < activeCutSec || heatStrength > 0.04) {
          su.uAge.value = this.age;
          su.uBlastRadius.value = this.renderRadius;
          su.uShockRadius.value = this.age < activeCutSec ? frontM : 0.0;
          su.uShockWidth.value = widthM;
          su.uPressureLife.value = Math.min(opticsLife, activeCutSec);
          const hazeFloor = 0.38 * (1.0 - smoothstep(1.8, activeCutSec, this.age));
          su.uShockStrength.value = this.age < activeCutSec ? Math.max(ns.refractionWeight, hazeFloor) : 0.0;
          this.shockActive = true;
        }
      }
      this.triggerCausalShockInteractions(frontM);
    } else if (this.typeId === 'focused') {
      const main = tandemMain(this.age);
      // Continuous WarheadWire.TandemJet with real age: renders standoff casing puff from t=0.015s
      // and main crater breach / sea geyser / midair directional trail smoothly without jump/gap!
      u.uWarhead.value = WarheadWire.TandemJet;
      u.uAge.value = this.age;
      u.uRadius.value = this.renderRadius;
      if (main.visible) {
        const pLife = 0.72;
        const refractLife = 0.56;
        if (state.showShock && main.age > 0.001 && main.age < pLife) {
          const frontNorm = 0.24 + main.age * 2.65;
          const frontM = frontNorm * this.renderRadius;
          const widthM = (0.08 + 0.04 * frontNorm) * this.renderRadius;
          su.uAge.value = main.age;
          su.uBlastRadius.value = this.renderRadius;
          su.uShockRadius.value = frontM;
          su.uShockWidth.value = widthM;
          su.uPressureLife.value = pLife;
          const rw = main.age < refractLife ? clamp((refractLife - main.age) / (refractLife * 0.45), 0, 1) : 0.25;
          su.uShockStrength.value = rw;
          this.currentShockRadiusM = frontM;
          this.currentShockWidthM = widthM;
          this.shockActive = true;
          this.triggerCausalShockInteractions(frontM);
        }
      }
    } else {
      u.uAge.value = this.age;
      const isThermo = this.typeId === 'thermobaric';
      const pLife = isThermo ? 1.15 : 0.72;
      const refractLife = isThermo ? 0.95 : 0.58;
      const speed = isThermo ? 2.75 : 2.15;
      const frontNorm = 0.28 + this.age * speed;
      const frontM = frontNorm * this.renderRadius;
      const widthM = ((isThermo ? 0.11 : 0.085) + 0.04 * frontNorm) * this.renderRadius;
      this.currentShockRadiusM = frontM;
      this.currentShockWidthM = widthM;

      if (state.showShock && this.age > 0.001 && this.age < pLife) {
        su.uAge.value = this.age;
        su.uBlastRadius.value = this.renderRadius;
        su.uShockRadius.value = frontM;
        su.uShockWidth.value = widthM;
        su.uPressureLife.value = pLife;
        const rw = this.age < refractLife ? clamp((refractLife - this.age) / (refractLife * 0.45), 0, 1) : 0.28;
        su.uShockStrength.value = rw;
        this.shockActive = true;
      } else if (state.showShock && heatStrength > 0.04) {
        // Keep convective heat shimmer active briefly behind fireball even after shock exits
        su.uAge.value = this.age;
        su.uBlastRadius.value = this.renderRadius;
        su.uShockRadius.value = 0.0;
        su.uShockWidth.value = widthM;
        su.uPressureLife.value = 0.0;
        su.uShockStrength.value = 0.0;
        this.shockActive = true;
      }
      if (this.age < pLife) {
        this.triggerCausalShockInteractions(frontM);
      }
    }
  }

  plumeFocusPoint() {
    const [wx, wz] = weatherEngine.windXZ();
    const safeAge = Math.max(this.age, 0.001);
    const r = Math.max(this.renderRadius, 1.0);
    if (this.typeId === 'nuclear') {
      // Exact locked stratified nuclear climb (MASTER-ABSOLUTE-SPEC §1 C5)
      const climb = NUCLEAR_CROWN_SPEC.stemHeight(safeAge) * r * 0.82;
      const drift = 0.24 * Math.pow(safeAge, 1.08) * 0.45;
      return new THREE.Vector3(this.center.x + wx * drift, this.center.y + climb, this.center.z + wz * drift);
    }
    const isThermo = this.typeId === 'thermobaric';
    const isInc = this.typeId === 'incendiary';
    const isCluster = this.typeId === 'cluster';
    const climbRate = isThermo ? 0.52 : isInc ? 0.42 : isCluster ? 0.36 : 0.46;
    const baseH = this.surface === SurfaceKind.Air ? 0.0 : isThermo ? 0.22 : isInc ? 0.16 : 0.18;
    const climb = (baseH + climbRate * Math.pow(safeAge, 0.74)) * r;
    const drift = 0.14 * Math.pow(safeAge, 1.05) * (this.surface === SurfaceKind.Air ? 0.85 : 0.65);
    return new THREE.Vector3(this.center.x + wx * drift, this.center.y + climb, this.center.z + wz * drift);
  }

  projectScissorRect(vp, targetW, targetH) {
    const safeAge = Math.max(this.age, 0.01);
    const r = Math.max(this.renderRadius, 1.0);
    const [wx, wz] = weatherEngine.windXZ();
    const isAir = this.surface === SurfaceKind.Air;
    const isLand = this.surface === SurfaceKind.Land;
    let minX;
    let maxX;
    let minY;
    let maxY;
    let minZ;
    let maxZ;

    if (this.typeId === 'nuclear') {
      const g = 1.0 - Math.exp(-safeAge * 1.5);
      const h = (0.24 + (1.02 * Math.pow(safeAge, 0.62)) / (1.0 + 0.12 * safeAge)) * r;
      const disp = 1.0 + 0.44 * smoothstep(3.6, 8.9, safeAge);
      const sp = (0.20 + g * 1.12 + 0.20 * Math.pow(safeAge, 0.86)) * r * disp;
      const surge =
        (isLand
          ? 1.25 + g * 1.55 + 0.48 * Math.pow(safeAge, 0.84)
          : 0.95 + g * 0.90 + 0.26 * Math.pow(safeAge, 0.82)) * r;
      const pad = Math.max(sp * 1.65 + r * 1.1, surge + r * 0.95);
      const lateShear = 1.0 + 0.52 * smoothstep(3.4, 8.8, safeAge);
      const windX = wx * 0.42 * lateShear * Math.pow(safeAge, 1.08);
      const windZ = wz * 0.42 * lateShear * Math.pow(safeAge, 1.08);
      minX = this.center.x + Math.min(0, windX) - pad;
      maxX = this.center.x + Math.max(0, windX) + pad;
      minZ = this.center.z + Math.min(0, windZ) - pad;
      maxZ = this.center.z + Math.max(0, windZ) + pad;
      minY = this.center.y - (isAir ? r * 1.9 : Math.max(r * 0.4, this.craterDepth + 4.0));
      maxY = this.center.y + h + sp * 1.38 + r * 1.25;
    } else if (this.typeId === 'focused') {
      const standoffM = computeFocusedStandoffMeters(r, this.surface);
      const noseX = this.center.x - this.incomingDir.x * standoffM;
      const noseY = this.center.y - this.incomingDir.y * standoffM;
      const noseZ = this.center.z - this.incomingDir.z * standoffM;
      const bAge = Math.max(0.01, safeAge);
      const disp = 1.0 + 0.56 * smoothstep(3.0, 8.6, bAge);
      const h = (0.05 + (1.12 * Math.pow(bAge, 0.74)) / (1.0 + 0.15 * bAge)) * r;
      const sp = (0.48 + 0.24 * Math.pow(bAge, 0.58)) * r * disp;
      const pad = Math.max(r * 2.2, sp * 2.6 + 28.0);
      const lateShear = 1.0 + 0.48 * smoothstep(2.4, 9.5, bAge);
      const windX = wx * 0.34 * lateShear * Math.pow(bAge, 1.08);
      const windZ = wz * 0.34 * lateShear * Math.pow(bAge, 1.08);
      const airFwdX = isAir ? this.center.x + this.incomingDir.x * (r * 2.6) : this.center.x;
      const airFwdY = isAir ? this.center.y + this.incomingDir.y * (r * 2.6) : this.center.y;
      const airFwdZ = isAir ? this.center.z + this.incomingDir.z * (r * 2.6) : this.center.z;
      minX = Math.min(this.center.x, noseX, airFwdX) + Math.min(0, windX) - pad;
      maxX = Math.max(this.center.x, noseX, airFwdX) + Math.max(0, windX) + pad;
      minZ = Math.min(this.center.z, noseZ, airFwdZ) + Math.min(0, windZ) - pad;
      maxZ = Math.max(this.center.z, noseZ, airFwdZ) + Math.max(0, windZ) + pad;
      minY = isAir
        ? Math.min(this.center.y, airFwdY) - Math.max(r * 1.8, 32.0)
        : this.center.y - Math.max(r * 0.5, this.craterDepth + 5.0);
      maxY = Math.max(
        this.center.y + h + sp * 1.7 + 22.0,
        noseY + 30.0 + 0.18 * Math.pow(bAge, 0.68) * r
      );
    } else {
      const isThermo = this.typeId === 'thermobaric';
      const isCluster = this.typeId === 'cluster';
      const climb = (0.25 + ((isThermo ? 0.56 : 0.48) * Math.pow(safeAge, 0.74)) / (1.0 + 0.06 * safeAge)) * r;
      const disp = 1.0 + 0.62 * smoothstep(3.0, this.life, safeAge);
      const sp = (0.65 + (isThermo ? 0.34 : 0.26) * Math.pow(safeAge, 0.62)) * r * disp;
      const clusterSpan = isCluster ? this.radius * 2.55 : 0;
      const pad = Math.max(sp * 2.3 + r * 1.0, clusterSpan + sp * 1.9 + r * 0.9);
      const lateShear = 1.0 + 0.48 * smoothstep(2.4, 9.5, safeAge);
      const windX = wx * 0.36 * lateShear * Math.pow(safeAge, 1.08);
      const windZ = wz * 0.36 * lateShear * Math.pow(safeAge, 1.08);
      minX = this.center.x + Math.min(0, windX) - pad;
      maxX = this.center.x + Math.max(0, windX) + pad;
      minZ = this.center.z + Math.min(0, windZ) - pad;
      maxZ = this.center.z + Math.max(0, windZ) + pad;
      minY = this.center.y - (isAir ? sp * 1.6 + clusterSpan * 0.6 + r * 0.7 : Math.max(r * 0.45, this.craterDepth + 4.0));
      maxY = this.center.y + climb + sp * 1.75 + clusterSpan * 0.5 + r * 0.9;
    }

    const ex = camera.position.x;
    const ey = camera.position.y;
    const ez = camera.position.z;
    if (
      ex >= minX - 4 &&
      ex <= maxX + 4 &&
      ey >= minY - 4 &&
      ey <= maxY + 4 &&
      ez >= minZ - 4 &&
      ez <= maxZ + 4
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
          _scissorCorner.set(xs[ix], ys[iy], zs[iz], 1.0).applyMatrix4(vp);
          if (_scissorCorner.w <= 0.1) {
            anyBehind = true;
            break;
          }
          const nx = _scissorCorner.x / _scissorCorner.w;
          const ny = _scissorCorner.y / _scissorCorner.w;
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

    const padPx = 12;
    const x0 = Math.max(0, Math.floor((ndcMinX * 0.5 + 0.5) * targetW) - padPx);
    const x1 = Math.min(targetW, Math.ceil((ndcMaxX * 0.5 + 0.5) * targetW) + padPx);
    const y0 = Math.max(0, Math.floor((ndcMinY * 0.5 + 0.5) * targetH) - padPx);
    const y1 = Math.min(targetH, Math.ceil((ndcMaxY * 0.5 + 0.5) * targetH) + padPx);
    if (x1 <= x0 || y1 <= y0) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  dispose() {
    if (this.released) return;
    this.released = true;
    this.volSlot.inUse = false;
    this.shockSlot.inUse = false;
  }
}

// ============================================================================
// Detonation Spawning & Inbound Strike Dispatch
// ============================================================================
function midairAltitudeForType(typeId = state.typeId) {
  return typeId === 'nuclear' ? 210 : 96;
}

function targetCenterForSurface(surface) {
  if (surface === SurfaceKind.Land) {
    return new THREE.Vector3(0, evaluateTerrainBaseHeight(0, 0), 0);
  }
  if (surface === SurfaceKind.Air) {
    return new THREE.Vector3(0, midairAltitudeForType(state.typeId), 0);
  }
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

function spawnDetonationImmediate(
  point,
  surface,
  typeIdOverride = null,
  radiusOverride = null,
  setPrimary = true,
  incomingDirOverride = null,
  detOpts = null
) {
  sceneClearedIdle = false;
  const typeId = typeIdOverride || state.typeId;
  const isBleve = Boolean(detOpts && detOpts.isBleve);
  const radius =
    radiusOverride !== null
      ? radiusOverride
      : typeId === 'nuclear'
        ? evaluateNuclearState(state.tier, 0, surface).radiusM
        : state.radius;

  packActiveObstacles(surface);

  const seedVal = blastRng() * 4096;
  let craterDepth = 0.0;
  let craterRadius = 0.0;
  if (surface === SurfaceKind.Land && (setPrimary || typeId !== 'cluster')) {
    const idx = landCraters.add(point.x, point.y, point.z, typeId, radius, seedVal, state.waveScale);
    if (idx >= 0 && landCraters.craters[idx]) {
      craterDepth = landCraters.craters[idx].depth;
      craterRadius = landCraters.craters[idx].apparentRadius;
    }
  }

  while (activeBlasts.length >= MAX_ACTIVE_BLASTS + 1) {
    const evictIdx = activeBlasts.findIndex((b) => b !== primaryBlast);
    const dead = activeBlasts.splice(evictIdx >= 0 ? evictIdx : 0, 1)[0];
    if (dead) dead.dispose();
  }
  if (activeBlasts.length >= MAX_ACTIVE_BLASTS) {
    const oldest = activeBlasts.find((b) => b !== primaryBlast) || activeBlasts[0];
    if (oldest) oldest.age = Math.max(oldest.age, oldest.life - 0.55);
  }

  const incDir = incomingDirOverride ? incomingDirOverride.clone().normalize() : makeIncomingDir();
  const inst = new VolumetricBlast({
    typeId,
    surface,
    center: point,
    radius,
    tier: state.tier,
    waveScale: state.waveScale,
    subCount: state.subCount,
    incomingDir: incDir,
    seed: seedVal,
    craterDepth,
  });

  activeBlasts.push(inst);
  if (setPrimary) primaryBlast = inst;

  // FocusedJet: full-res Pass 3c dead-straight Mach-diamond plasma/copper lance (18-24m standoff)
  if (typeId === 'focused') {
    const standoffM = computeFocusedStandoffMeters(inst.renderRadius, surface);
    focusedLancePool.spawn(point, incDir, inst.renderRadius, surface, { seed: seedVal, standoffM });
  }

  // Incendiary: 32-36 weeping WP smoke streamer ribbons + Land burn pools / Sea quench steam
  if (typeId === 'incendiary') {
    incendiarySystem.spawn(
      point,
      radius,
      surface,
      seedVal,
      activeObsList,
      surface === SurfaceKind.Land ? landCraters : null
    );
  }

  // Ejecta curtain + cleaved bouncing debris + landing dust puffs (Land & Air only — Sea throws splash crowns!)
  if (surface === SurfaceKind.Land) {
    shadowMapDirty = true;
    if (typeId !== 'cluster') {
      spawnLandEjectaAndDebris(point, typeId, radius, SurfaceKind.Land, incDir, seedVal, false);
    }
  } else if (surface === SurfaceKind.Air && setPrimary) {
    spawnLandEjectaAndDebris(point, typeId, radius, SurfaceKind.Air, incDir, seedVal, false);
  }

  // GPU-instanced velocity-aligned sparks with exact 3D OBB ricochet (baffle/containers/bunker/cliff/DDG-51)
  if (setPrimary || typeId !== 'he') {
    sparkSystem.spawnBurst({
      point,
      surface,
      typeId,
      radius,
      incomingDir: incDir,
      seed: seedVal,
      craterField: surface === SurfaceKind.Land ? landCraters : null,
      obstacles: activeObsList,
    });
  }

  // Shock-arrival triggered physical destruction (Land Proving Range landmarks + Sea DDG-51 deck response)
  if (destructiblesSystem) {
    destructiblesSystem.onDetonation({
      origin: point,
      surface,
      typeId,
      radius,
      tier: state.tier,
      incomingDir: incDir,
      craterRadius,
      isSub: !setPrimary && (typeId === 'cluster' || isBleve),
      isBleve,
    });
  }

  // Procedural Speed-of-Sound Spatial Physics Audio (no-op if muted; zero AudioContext before opt-in!)
  syncAudioListenerPose();
  audioEngine.triggerDetonation({
    typeId,
    pos: point,
    cameraPos: camera.position,
    cameraRight: _audioCamRight,
    cameraForward: _audioCamFwd,
    cameraTarget: controls.target,
    surface,
    yieldScale: clamp(radius / Math.max(12.0, EXPLOSION_SPECS[typeId]?.defaultRadiusM || 20.0), 0.45, 2.8),
    tier: state.tier,
    subCount: state.subCount,
    seed: seedVal,
    isBleve,
  });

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
      seaSplash.spawn(point, radius, typeId, seedVal);
      audioEngine.triggerWaterCascade({
        pos: point,
        cameraPos: camera.position,
        cameraRight: _audioCamRight,
        scale: clamp(1.35 * Math.cbrt(state.tier), 1.0, 2.8),
        seed: seedVal,
      });
    } else if (typeId !== 'cluster') {
      const strength = typeId === 'focused' ? 2.15 : typeId === 'thermobaric' ? 1.55 : 1.0;
      impactWaves.start(point.x, point.z, radius, strength);
      splashSystem.trigger(point.x, point.z, radius, strength);
      spawnSplashCrownMesh(point.x, point.z, radius, typeId === 'focused' ? 1.35 : 1.05);
      seaSplash.spawn(point, radius, typeId, seedVal);
      audioEngine.triggerWaterCascade({
        pos: point,
        cameraPos: camera.position,
        cameraRight: _audioCamRight,
        scale: clamp(radius / 22.0, 0.55, 2.4),
        seed: seedVal,
      });
    }
  }
}

function clearPooledEffects() {
  for (let i = 0; i < ejectaCurtainPool.length; i++) {
    ejectaCurtainPool[i].active = false;
    ejectaCurtainPool[i].mesh.visible = false;
  }
  for (let i = 0; i < debrisPool.length; i++) {
    debrisPool[i].active = false;
    debrisPool[i].mesh.visible = false;
    debrisPool[i].geo.instanceCount = 0;
  }
  for (let i = 0; i < dustPuffPool.length; i++) {
    dustPuffPool[i].active = false;
    dustPuffPool[i].mesh.visible = false;
    dustPuffPool[i].geo.instanceCount = 0;
  }
  for (let i = 0; i < splashCrownPool.length; i++) {
    splashCrownPool[i].active = false;
    splashCrownPool[i].mesh.visible = false;
  }
}

function launchInboundStrike(point, surface, clearPrevious = false, opts = null) {
  sceneClearedIdle = false;
  if (clearPrevious) {
    salvoQueue.length = 0;
    for (const b of activeBlasts) b.dispose();
    activeBlasts.length = 0;
    clearInboundStrikes();
    focusedLancePool.clear();
    incendiarySystem.clear();
    seaSplash.clear();
    nuclearWaves.length = 0;
    impactWaves.clear();
    primaryBlast = null;
  }

  const typeId = (opts && opts.typeId && EXPLOSION_SPECS[opts.typeId]) ? opts.typeId : state.typeId;
  const radiusOverride = opts && Number.isFinite(opts.radius) ? opts.radius : null;

  // Deterministic seeded rolling Salvo Barrage (x3 / x5 with ~0.38s stagger + real Apogee carriers!)
  const salvoCount = (opts && opts.isSalvoChild)
    ? 1
    : clamp(Math.round(Number(opts?.salvoCount ?? state.salvoCount) || 1), 1, 5);
  if (salvoCount > 1) {
    const salvoSeed = (Math.floor(blastRng() * 0x7fffffff) ^ (salvoCount * 7919)) >>> 0;
    const sRng = createSeededRng(salvoSeed || 1337);
    const spreadBase = typeId === 'nuclear' ? 68.0 : clamp((radiusOverride ?? state.radius) * 1.15, 18.0, 46.0);
    for (let k = 1; k < salvoCount; k++) {
      const ang = ((k - 1) / Math.max(1, salvoCount - 1)) * Math.PI * 2 + (sRng() - 0.5) * 0.55;
      const dist = spreadBase * (0.68 + 0.58 * sRng());
      const sx = point.x + Math.cos(ang) * dist;
      const sz = point.z + Math.sin(ang) * dist;
      let sy = point.y;
      if (surface === SurfaceKind.Land) {
        sy = evalLandTerrainHeight(sx, sz);
      } else if (surface === SurfaceKind.Sea) {
        sy = 0.0;
      } else {
        sy = clamp(point.y + (sRng() - 0.5) * 28.0, 48.0, 320.0);
      }
      salvoQueue.push({
        delaySec: k * SALVO_STAGGER_SEC,
        point: new THREE.Vector3(sx, sy, sz),
        surface,
        typeId,
        radius: radiusOverride,
      });
    }
  }

  if (!state.showApproach && !(opts && opts.forceApproach)) {
    spawnDetonationImmediate(point, surface, typeId, radiusOverride, true);
    return;
  }

  const dir = opts && opts.incomingDir ? opts.incomingDir.clone().normalize() : makeIncomingDir();
  const distStart = typeId === 'nuclear' ? 320 : 185;
  const spec = EXPLOSION_SPECS[typeId];
  const effRadius = radiusOverride !== null ? radiusOverride : state.radius;
  const standoffDist =
    typeId === 'focused' && surface !== SurfaceKind.Air
      ? computeFocusedStandoffMeters(effRadius * spec.visualScaleMultiplier * 0.65, surface)
      : 0;
  const visualEnd =
    standoffDist > 0 ? point.clone().sub(dir.clone().multiplyScalar(standoffDist)) : point.clone();
  const start = visualEnd.clone().sub(dir.clone().multiplyScalar(distStart));
  const duration = Number.isFinite(opts?.duration) ? opts.duration : (typeId === 'nuclear' ? 0.42 : 0.34);

  if (apogeeInboundPool && apogeeBridge) {
    const carrierType = apogeeBridge.warheadToApogeeCarrier(typeId);
    const carrierName =
      typeof apogeeBridge.carrierTypeName === 'function'
        ? apogeeBridge.carrierTypeName(carrierType)
        : String(carrierType);
    const seed = Math.floor(blastRng() * 0x7fffffff) >>> 0;
    const delivery = apogeeInboundPool.spawn({
      warheadType: typeId,
      carrierType,
      startPos: start,
      targetPos: point,
      visualEnd,
      durationSec: duration,
      surfaceKind: surface,
      seed,
      payload: {
        typeId,
        surface,
        radius: radiusOverride,
        standoffDist,
      },
    });
    crossLinkState.deliveriesCount += 1;
    crossLinkState.lastCarrier = delivery?.carrierName || carrierName;
  } else if (fallbackInboundPool) {
    fallbackInboundPool.spawn(start, point, duration, typeId, surface, {
      visualEnd,
      radius: radiusOverride,
    });
    _fallbackInboundSnap.active = true;
    _fallbackInboundSnap.typeId = typeId;
    _fallbackInboundSnap.start.copy(start);
    _fallbackInboundSnap.visualEnd.copy(visualEnd);
    _fallbackInboundSnap.targetPos.copy(point);
    _fallbackInboundSnap.pos.copy(start);
    _fallbackInboundSnap.dir.copy(dir);
    _fallbackInboundSnap.elapsed = 0.0;
    _fallbackInboundSnap.durationSec = Math.max(0.08, duration);
    _fallbackInboundSnap.progress = 0.0;
    crossLinkState.deliveriesCount += 1;
    crossLinkState.lastCarrier = 'LocalFallback';
  }

  if (cameraDirector) {
    cameraDirector.onStrikeLaunched({
      reEngage: false,
      snap: false,
      incomingDir: dir,
    });
  }
}

function resetPrimaryBlast() {
  state.paused = false;
  freeFlightVel.set(0, 0, 0);
  hud.syncUI();
  const pt = targetCenterForSurface(state.surface);
  launchInboundStrike(pt, state.surface, true);
  if (cameraDirector) {
    cameraDirector.onStrikeLaunched({
      reEngage: true,
      snap: true,
      incomingDir: makeIncomingDir(),
    });
  }
  frameCamera(true);
}

function clearSceneToIdle() {
  salvoQueue.length = 0;
  for (const b of activeBlasts) b.dispose();
  activeBlasts.length = 0;
  clearInboundStrikes();
  focusedLancePool.clear();
  incendiarySystem.clear();
  seaSplash.clear();
  skySystem.clear();
  audioEngine.cancelPending();
  postBloomPipeline.resetExposure(state.lightingMood === 'night' ? 1.12 : 1.0);
  nuclearWaves.length = 0;
  impactWaves.clear();
  landCraters.clear();
  currentBurnPoolCount = 0;
  for (let i = 0; i < 6; i++) burnPoolVec4s[i].set(0, 0, 0, 0);
  syncCraterUniforms(null, null);
  splashSystem.clear();
  clearPooledEffects();
  sparkSystem.clear();
  if (destructiblesSystem) {
    destructiblesSystem.reset();
    packActiveObstacles(state.surface);
    shadowMapDirty = true;
  }
  shipBuoyancyState.initialized = false;
  primaryBlast = null;
  sceneClearedIdle = true;
  blastPointLight.intensity = 0;
  blastSkyBounceLight.intensity = 0;
  sharedSkyBlastUniforms.uBlastIntensity.value = 0;
  if (cameraDirector) cameraDirector.resetRecoil();
  radarVibAmp = 0;
  hud.updateTelemetry(getTelemetrySnapshot());
  if (state.paused) stepAndRender(0.016, 0);
}

// ============================================================================
// Cinematic Auto-Camera Director Integration (Overview / Plume / Wave Slice)
// ============================================================================
function evalActiveSurfaceHeight(x, z) {
  if (state.surface === SurfaceKind.Land) {
    return evalLandTerrainHeight(x, z);
  }
  const seaEv = evaluateSeaSurfaceAt(
    x,
    z,
    simClock,
    weatherEngine.gustSpeed(),
    nuclearWaves,
    impactWaves,
    state.showWaves,
    null,
    splashSystem,
    null
  );
  return Math.max(0.0, Number.isFinite(seaEv.dy) ? seaEv.dy : 0.0);
}

cameraDirector = createCameraDirector({
  camera,
  controls,
  getSurfaceHeight: evalActiveSurfaceHeight,
  getObstacles: () => activeObsList,
  SurfaceKind,
  EXPLOSION_SPECS,
  NUCLEAR_CROWN_SPEC,
  evaluateNuclearState,
  computeFocusedStandoffMeters,
  IMPACT_WAVE_CONSTANTS,
});

const _dirDefaultOrigin = new THREE.Vector3();
const _dirDefaultInc = new THREE.Vector3();
const _dirPlumeFocus = new THREE.Vector3();
const _dirBlastSnap = {
  id: 0,
  typeId: 'thermobaric',
  surface: 0,
  center: new THREE.Vector3(),
  radius: 27,
  renderRadius: 56,
  tier: 1,
  age: 0,
  life: 14,
  seed: 1,
  expired: false,
  incomingDir: new THREE.Vector3(0.44, -0.79, 0.42),
  shockRadiusM: 0,
  shockWidthM: 4,
  plumeFocus: _dirPlumeFocus,
};
const _dirCtx = {
  mode: 'overview',
  surface: SurfaceKind.Sea,
  typeId: 'thermobaric',
  tier: 1,
  radius: 27,
  waveScale: 1.0,
  showCliff: true,
  simClock: 0,
  paused: false,
  captureMode: false,
  aspect: 1.6,
  defaultOrigin: _dirDefaultOrigin,
  defaultIncomingDir: _dirDefaultInc,
  inbound: null,
  primaryBlast: null,
  nuclearWaves,
  impactWaves,
  SurfaceKind,
  EXPLOSION_SPECS,
  NUCLEAR_CROWN_SPEC,
  evaluateNuclearState,
};

function buildDirectorContext() {
  _dirCtx.mode = state.camMode;
  _dirCtx.surface = state.surface;
  _dirCtx.typeId = state.typeId;
  _dirCtx.tier = state.tier;
  _dirCtx.radius = state.radius;
  _dirCtx.waveScale = state.waveScale;
  _dirCtx.showCliff = state.showCliff;
  _dirCtx.simClock = simClock;
  _dirCtx.paused = state.paused;
  _dirCtx.captureMode = externalCaptureMode || urlCaptureMode;
  _dirCtx.aspect = camera.aspect;

  if (state.surface === SurfaceKind.Land) {
    _dirDefaultOrigin.set(0, evaluateTerrainBaseHeight(0, 0), 0);
  } else if (state.surface === SurfaceKind.Air) {
    _dirDefaultOrigin.set(0, midairAltitudeForType(state.typeId), 0);
  } else {
    _dirDefaultOrigin.set(0, 0, 0);
  }

  const pitchRad = (state.pitchDeg * Math.PI) / 180;
  _dirDefaultInc
    .set(Math.cos(pitchRad) * 0.72, -Math.sin(pitchRad), Math.cos(pitchRad) * 0.69)
    .normalize();

  _dirCtx.inbound = getPrimaryInboundSnapshot();

  if (primaryBlast && !primaryBlast.expired) {
    _dirBlastSnap.id = primaryBlast.id;
    _dirBlastSnap.typeId = primaryBlast.typeId;
    _dirBlastSnap.surface = primaryBlast.surface;
    _dirBlastSnap.center.copy(primaryBlast.center);
    _dirBlastSnap.radius = primaryBlast.radius;
    _dirBlastSnap.renderRadius = primaryBlast.renderRadius;
    _dirBlastSnap.tier = primaryBlast.tier;
    _dirBlastSnap.age = primaryBlast.age;
    _dirBlastSnap.life = primaryBlast.life;
    _dirBlastSnap.seed = primaryBlast.seed;
    _dirBlastSnap.expired = primaryBlast.expired;
    _dirBlastSnap.incomingDir.copy(primaryBlast.incomingDir);
    _dirBlastSnap.shockRadiusM = primaryBlast.currentShockRadiusM;
    _dirBlastSnap.shockWidthM = primaryBlast.currentShockWidthM;
    _dirPlumeFocus.copy(primaryBlast.plumeFocusPoint());
    _dirCtx.primaryBlast = _dirBlastSnap;
  } else {
    _dirCtx.primaryBlast = null;
  }
  return _dirCtx;
}

function clampCameraAndSky() {
  const floorH = evalActiveSurfaceHeight(camera.position.x, camera.position.z);
  const minCamY = Math.max(3.0, floorH + 2.8);
  if (camera.position.y < minCamY) camera.position.y = minCamY;
  if (controls.target.y < -12.0) controls.target.y = -12.0;
  skySystem.skyMesh.position.copy(camera.position);
}

function frameCamera(snap = false) {
  if (!cameraDirector) return;
  cameraDirector.engage(snap, state.camMode);
  if (snap) {
    cameraDirector.update(0.016, 0, buildDirectorContext());
    clampCameraAndSky();
  }
}

// ============================================================================
// World Environment Update (GPU Ocean + 0.01ms 5-pt Buoyancy + Cliff + Land)
// ============================================================================
function getActivePressureFront() {
  if (!primaryBlast || primaryBlast.typeId !== 'nuclear' || !state.showShock || primaryBlast.age > 5.0) {
    return null;
  }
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

function updateWorldSurface(timeSec, dt) {
  updateAtmosphereLighting(timeSec, dt);
  packActiveObstacles(state.surface);

  const [wx, wz] = weatherEngine.windXZ();
  const wind = weatherEngine.gustSpeed();

  if (state.surface === SurfaceKind.Land) {
    if (!destructiblesSystem) {
      landRange.radarHead.rotation.y = timeSec * 0.52;
      if (radarVibAmp > 0.0005 && dt > 0) {
        radarVibPhase += dt * 32.0;
        radarVibAmp *= Math.exp(-dt * 2.8);
        landRange.radarTower.rotation.z = Math.sin(radarVibPhase) * radarVibAmp;
        landRange.radarTower.rotation.x = Math.cos(radarVibPhase * 0.85) * radarVibAmp * 0.65;
      } else if (radarVibAmp <= 0.0005) {
        landRange.radarTower.rotation.set(0, 0, 0);
      }
    }

    let machOrigin = null;
    let machFront = null;
    if (primaryBlast && state.showShock && primaryBlast.surface === SurfaceKind.Land) {
      const isNuc = primaryBlast.typeId === 'nuclear';
      const ns = isNuc ? evaluateNuclearState(primaryBlast.tier, primaryBlast.age, SurfaceKind.Land) : null;
      const frontR = isNuc
        ? ns.pressureFrontM * 0.42
        : (0.28 + primaryBlast.age * (primaryBlast.typeId === 'thermobaric' ? 2.75 : 2.15)) *
          primaryBlast.renderRadius;
      const w = isNuc ? Math.max(14.0, ns.radiusM * 0.12) : primaryBlast.renderRadius * 0.24;
      const maxLife = isNuc ? 5.5 : primaryBlast.typeId === 'thermobaric' ? 1.15 : 0.72;
      if (primaryBlast.age < maxLife) {
        const s =
          smoothstep(0.0, 0.08, primaryBlast.age) *
          (1.0 - smoothstep(maxLife * 0.45, maxLife, primaryBlast.age));
        machOrigin = new THREE.Vector3(primaryBlast.center.x, primaryBlast.center.z, s);
        machFront = new THREE.Vector2(frontR, w);
      }
    }
    syncCraterUniforms(machOrigin, machFront);
    return;
  }

  // Sea & Midair: 100% GPU Polar Ocean + Wet Basalt Cliff + Fast 0.01ms 5-pt DDG-51 Buoyancy!
  const useWaves = state.showWaves;
  const pressureFront = getActivePressureFront();
  const sx = shipTarget.position.x;
  const sz = shipTarget.position.z;
  const heading = shipTarget.userData.heading ?? 0.62;

  const sampleAt = (px, pz) =>
    evaluateSeaSurfaceAt(
      px,
      pz,
      timeSec,
      wind,
      nuclearWaves,
      impactWaves,
      useWaves,
      null,
      splashSystem,
      pressureFront
    );

  const targetPose = sampleHullBuoyancy(sampleAt, sx, sz, heading, 30.0, 6.0, -0.55);
  if (destructiblesSystem && typeof destructiblesSystem.getShipDamageState === 'function') {
    const shipDmg = destructiblesSystem.getShipDamageState();
    targetPose.heaveY += shipDmg.sinkOffsetM || 0;
    targetPose.pitchRad += shipDmg.trimPitchRad || 0;
    targetPose.rollRad += shipDmg.listRollRad || 0;
  }
  if (!shipBuoyancyState.initialized || dt <= 0) {
    shipBuoyancyState.heaveY = targetPose.heaveY;
    shipBuoyancyState.pitchRad = targetPose.pitchRad;
    shipBuoyancyState.rollRad = targetPose.rollRad;
    shipBuoyancyState.heaveVel = 0;
    shipBuoyancyState.pitchVel = 0;
    shipBuoyancyState.rollVel = 0;
    shipBuoyancyState.initialized = true;
  } else {
    stepSpringDampedBuoyancy(shipBuoyancyState, targetPose, dt, 4.2);
  }

  shipTarget.position.y = shipBuoyancyState.heaveY;
  shipTarget.rotation.order = 'YXZ';
  shipTarget.rotation.set(shipBuoyancyState.pitchRad, heading, shipBuoyancyState.rollRad);

  // Update GPU Polar Ocean (35k verts, ZERO CPU ocean loop!)
  oceanSystem.updateUniforms({
    time: timeSec,
    camPos: camera.position,
    sunDir: sharedSkyBlastUniforms.uSunDir.value,
    sunColor: sharedSkyBlastUniforms.uSunColor.value,
    ambientSky: sharedSkyBlastUniforms.uAmbientSky.value,
    skyHorizon: sharedSkyBlastUniforms.uSkyHorizon.value,
    horizonCol: sharedSkyBlastUniforms.uHorizonCol.value,
    skyZenith: sharedSkyBlastUniforms.uSkyZenith.value,
    nightFactor: sharedSkyBlastUniforms.uNightFactor.value,
    duskFactor: sharedSkyBlastUniforms.uDuskFactor.value,
    cloudCover: sharedSkyBlastUniforms.uCloudCover.value,
    stormFactor: sharedSkyBlastUniforms.uStormFactor.value,
    lightningFlash: sharedSkyBlastUniforms.uLightningFlash.value,
    windXZ: [wx, wz],
    windSpeed: wind,
    blastPos: sharedSkyBlastUniforms.uBlastPos.value,
    blastCol: sharedSkyBlastUniforms.uBlastColor.value,
    blastIntensity: sharedSkyBlastUniforms.uBlastIntensity.value,
    blastRadius: sharedSkyBlastUniforms.uBlastRadius.value,
    fogDensity: sharedSkyBlastUniforms.uFogDensity.value,
    rainIntensity: sharedSkyBlastUniforms.uRainIntensity.value,
    rainPhase: (timeSec * 1.15) % 1.0,
    marineAerosol: sharedSkyBlastUniforms.uMarineAerosol.value,
    useBlastWaves: useWaves,
    showWire: state.showWire,
    shipPose: {
      x: sx,
      z: sz,
      heading,
      speedMps: 9.5,
      halfLength: SHIP_HALF_LEN,
      halfBeam: SHIP_HALF_BEAM,
      visible: shipTarget.visible,
    },
    nuclearWaves,
    impactWaves,
    pressureFront,
    splashCrowns: splashSystem,
    obsCenterYaw: activeObsCenterYaw,
    obsHalfExt: activeObsHalfExt,
    obsCount: activeObsCount,
  });

  // Update Wet Triplanar Basalt Cliff + Wave-Conformed Breaking Surf
  cliffEnv.updateUniforms({
    time: timeSec,
    camPos: camera.position,
    sunDir: sharedSkyBlastUniforms.uSunDir.value,
    sunColor: sharedSkyBlastUniforms.uSunColor.value,
    ambientSky: sharedSkyBlastUniforms.uAmbientSky.value,
    skyHorizon: sharedSkyBlastUniforms.uSkyHorizon.value,
    horizonCol: sharedSkyBlastUniforms.uHorizonCol.value,
    skyZenith: sharedSkyBlastUniforms.uSkyZenith.value,
    nightFactor: sharedSkyBlastUniforms.uNightFactor.value,
    duskFactor: sharedSkyBlastUniforms.uDuskFactor.value,
    cloudCover: sharedSkyBlastUniforms.uCloudCover.value,
    stormFactor: sharedSkyBlastUniforms.uStormFactor.value,
    lightningFlash: sharedSkyBlastUniforms.uLightningFlash.value,
    windXZ: [wx, wz],
    windSpeed: wind,
    blastPos: sharedSkyBlastUniforms.uBlastPos.value,
    blastCol: sharedSkyBlastUniforms.uBlastColor.value,
    blastIntensity: sharedSkyBlastUniforms.uBlastIntensity.value,
    blastRadius: sharedSkyBlastUniforms.uBlastRadius.value,
    fogDensity: sharedSkyBlastUniforms.uFogDensity.value,
    marineAerosol: sharedSkyBlastUniforms.uMarineAerosol.value,
    useBlastWaves: useWaves,
    nuclearWaves,
    impactWaves,
    obsCenterYaw: activeObsCenterYaw,
    obsHalfExt: activeObsHalfExt,
    obsCount: activeObsCount,
  });

  // Conform lightweight 399-vert stern Kelvin wake ribbon to live waves
  if (kelvinWakeMesh.visible) {
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const rightX = Math.cos(heading);
    const rightZ = -Math.sin(heading);
    const sternX = sx - fx * 39.5;
    const sternZ = sz - fz * 39.5;
    const wakeLen = 185.0;
    const kelvinTan = 0.35355339;
    for (let i = 0; i < wakePos.count; i++) {
      const u = wakeUv.getX(i) * 2.0 - 1.0;
      const t = wakeUv.getY(i);
      const aft = t * wakeLen;
      const halfW = 6.2 + aft * kelvinTan * 1.12;
      const px = sternX - fx * aft + rightX * (u * halfW);
      const pz = sternZ - fz * aft + rightZ * (u * halfW);
      const wy = sampleAt(px, pz).dy + 0.34;
      wakePos.setXYZ(i, px, wy, pz);
    }
    wakePos.needsUpdate = true;
  }
}

// ============================================================================
// Telemetry Snapshot SSOT & HUD Integration (`demo/hud.js?v=23`)
// ============================================================================
function getTelemetrySnapshot() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const active = Boolean(primaryBlast && !primaryBlast.expired);
  const inbound = getInboundActiveCount() > 0;
  const age = active ? primaryBlast.age : 0;
  const isNuc = state.typeId === 'nuclear';
  const origin = primaryBlast ? primaryBlast.center : targetCenterForSurface(state.surface);

  let phase = inbound ? 'Inbound' : 'Idle';
  if (active) {
    if (age < 0.22) phase = state.typeId === 'focused' ? 'Precursor' : 'Flash & cavity';
    else if (age < spec.flameEndSec) phase = state.typeId === 'focused' ? 'Mach lance' : 'Fireball & shock';
    else if (age < spec.smokeFadeStartSec) phase = 'Buoyant ascent';
    else phase = 'Dissipating';
  }

  const radius = active ? primaryBlast.radius : state.radius;
  const shockRadiusM = computeShockRadiusM({
    active,
    typeId: state.typeId,
    surface: state.surface,
    age,
    tier: state.tier,
    radius,
    spec,
  });

  const snap = {
    active,
    inbound,
    phase,
    typeId: state.typeId,
    surface: state.surface,
    age,
    lifetimeSec: spec.lifetimeSec,
    tier: state.tier,
    radius,
    shockRadiusM,
  };

  if (state.surface === SurfaceKind.Land) {
    const newest = landCraters.craters.reduce(
      (best, c) => (c.active && (!best || c.age < best.age) ? c : best),
      null
    );
    const craterSample = newest
      ? landCraters.evaluate(newest.x, newest.z)
      : landCraters.evaluate(origin.x, origin.z);
    const maxCr = landCraters.craters.reduce(
      (acc, c) => (c.active ? Math.max(acc, c.apparentRadius) : acc),
      0
    );
    snap.craterRadiusM = maxCr || (newest ? newest.apparentRadius : 0);
    snap.craterDepthM = craterSample.dy;
    snap.craterCount = landCraters.activeCount();
    snap.craterProfile = sampleCraterCrossSection(landCraters, origin.x, origin.z, isNuc ? 90 : 48, 88);
    snap.sensors = destructiblesSystem && typeof destructiblesSystem.getSensorReadings === 'function'
      ? destructiblesSystem.getSensorReadings()
      : [];
  } else if (state.surface === SurfaceKind.Air) {
    snap.altitudeM = active ? primaryBlast.center.y : midairAltitudeForType(state.typeId);
    snap.burstRadiusM = active ? primaryBlast.renderRadius : state.radius;
  } else {
    let maxFront = 0;
    for (const w of nuclearWaves) if (w.front > maxFront) maxFront = w.front;
    for (const w of impactWaves.waves) {
      const f = IMPACT_WAVE_CONSTANTS.speed * w.spatialScale * w.age;
      if (f > maxFront) maxFront = f;
    }
    snap.waveFrontM = maxFront;
    if (isNuc) {
      const centerSample = nuclearWaves[0]
        ? evaluateSeaNuclearWave(nuclearWaves[0], nuclearWaves[0].x, nuclearWaves[0].z).height
        : 0;
      snap.waveHeightM =
        Math.abs(centerSample) > 0.2 ? centerSample : nuclearWaves[0]?.amplitude || 0;
    } else {
      snap.waveHeightM = impactWaves.waves[0]
        ? impactWaves.evaluate(
            impactWaves.waves[0].x +
              IMPACT_WAVE_CONSTANTS.speed * impactWaves.waves[0].spatialScale * impactWaves.waves[0].age,
            impactWaves.waves[0].z
          ).height
        : 0;
    }
    snap.waveProfile = sampleWaveCrossSection(nuclearWaves, impactWaves, origin.x, origin.z, isNuc ? 260 : 120, 88);
  }

  return snap;
}

function syncSceneVisibilityAndWeather() {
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
  oceanSystem.mesh.visible = !isLand;
  oceanSystem.wireMesh.visible = !isLand && state.showWire;
  cliffEnv.group.visible = !isLand && state.showCliff;
  cliffEnv.deckMesh.visible = false;
  shipTarget.visible = !isLand;
  kelvinWakeMesh.visible = !isLand;
  landRange.terrainMat.wireframe = isLand && state.showWire;
  blastPointLight.castShadow = isLand;
  if (destructiblesSystem && typeof destructiblesSystem.setLightingMood === 'function') {
    destructiblesSystem.setLightingMood(state.lightingMood);
  }
  postBloomPipeline.setOpticsMode(state.opticsMode);

  packActiveObstacles(state.surface);
}

function applyLightingMood(mood, immediate = false) {
  const m = (mood === 'dusk' || mood === 'night') ? mood : 'day';
  state.lightingMood = m;
  skySystem.setLightingMood(m, immediate || externalCaptureMode || urlCaptureMode);
  if (immediate || externalCaptureMode || urlCaptureMode) {
    currentDuskFactor = m === 'dusk' ? 1.0 : 0.0;
    currentNightFactor = m === 'night' ? 1.0 : 0.0;
    sharedSkyBlastUniforms.uDuskFactor.value = currentDuskFactor;
    sharedSkyBlastUniforms.uNightFactor.value = currentNightFactor;
  }
  oceanSystem.setLightingMood(m);
  cliffEnv.setLightingMood(m);
  if (destructiblesSystem && typeof destructiblesSystem.setLightingMood === 'function') {
    destructiblesSystem.setLightingMood(m);
  }
  hud.syncUI();
  if (state.paused) stepAndRender(0.016, 0);
}

function applyOpticsMode(mode) {
  const m = (mode === 'flir' || mode === 'schlieren') ? mode : 'optical';
  state.opticsMode = m;
  postBloomPipeline.setOpticsMode(m);
  hud.syncUI();
  if (state.paused) stepAndRender(0.016, 0);
}

function applySalvoCount(n) {
  const count = n === 3 || n === 5 ? n : 1;
  state.salvoCount = count;
  hud.syncUI();
}

function syncAllUI() {
  syncSceneVisibilityAndWeather();
  if (!state.manualTrigger && !shiftHeld) {
    hideAimVisuals();
  }
  hud.syncUI();
}

const hud = createShockwaveHud({
  state,
  ORDER,
  EXPLOSION_SPECS,
  WEATHER_PRESETS,
  SurfaceKind,
  onSelectType(id) {
    if (!EXPLOSION_SPECS[id]) return;
    state.typeId = id;
    if (id !== 'nuclear') state.radius = EXPLOSION_SPECS[id].defaultRadiusM;
    syncAllUI();
    resetPrimaryBlast();
  },
  onSelectSurface(nextSurf) {
    if (nextSurf !== state.surface) {
      clearSceneToIdle();
    }
    state.surface = nextSurf;
    syncAllUI();
    if (state.autoLoop) {
      sceneClearedIdle = false;
      resetPrimaryBlast();
    } else {
      frameCamera(true);
    }
  },
  onSelectCamera(cam) {
    state.camMode = cam;
    hud.syncUI();
    frameCamera(false);
  },
  onDetonate() {
    resetPrimaryBlast();
  },
  onTogglePause() {
    state.paused = !state.paused;
    audioEngine.setPaused(state.paused);
    hud.syncUI();
  },
  onClear() {
    clearSceneToIdle();
    hud.syncUI();
  },
  onToggleAudio() {
    audioEngine.toggle();
    hud.syncUI();
  },
  isAudioEnabled() {
    return audioEngine.isEnabled();
  },
  onSelectLighting(mood) {
    applyLightingMood(mood, false);
  },
  onSelectOptics(mode) {
    applyOpticsMode(mode);
  },
  onSelectSalvo(count) {
    applySalvoCount(count);
  },
  onToggleAim(force) {
    state.manualTrigger = typeof force === 'boolean' ? force : !state.manualTrigger;
    if (!state.manualTrigger && !shiftHeld) {
      hideAimVisuals();
      hud.setAimHover(null, null);
    }
    hud.syncUI();
  },
  onToggleAutoLoop(force) {
    state.autoLoop = typeof force === 'boolean' ? force : !state.autoLoop;
    autoLoopCooldown = AUTO_LOOP_DELAY_SEC;
    hud.syncUI();
  },
  onSetSpeed(v) {
    state.speed = clamp(Number.isFinite(v) ? v : 1.0, 0.1, 3.0);
    audioEngine.setTimeScale(state.speed);
    hud.syncUI();
  },
  onResetCamera() {
    freeFlightVel.set(0, 0, 0);
    frameCamera(true);
  },
  onAdjustTimeScale(deltaDir) {
    const stops = [0.1, 0.25, 0.5, 1.0, 1.5, 2.0];
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < stops.length; i++) {
      const d = Math.abs(state.speed - stops[i]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const nextIdx = clamp(bestIdx + (deltaDir > 0 ? 1 : -1), 0, stops.length - 1);
    state.speed = stops[nextIdx];
    audioEngine.setTimeScale(state.speed);
    hud.syncUI();
  },
  onStepFrame() {
    if (!state.paused) return;
    const stepSec = 1.0 / 60.0;
    stepAndRender(stepSec, stepSec);
    hud.updateTelemetry(getTelemetrySnapshot());
  },
  onToggleHudHide(force) {
    if (typeof force === 'boolean') {
      document.body.classList.toggle('hud-hidden', force);
    } else {
      document.body.classList.toggle('hud-hidden');
    }
  },
  onParamChange(key, val) {
    state[key] = val;
    if (key === 'windSpeed' || key === 'rainPct' || key === 'fogPct') {
      state.weatherPreset = 'custom';
    }
    syncAllUI();
  },
  onSelectWeather(presetKey) {
    const preset = WEATHER_PRESETS[presetKey];
    if (!preset) return;
    state.weatherPreset = presetKey;
    state.rainPct = preset.rain;
    state.fogPct = preset.mist;
    state.windSpeed = preset.windSpeed;
    syncAllUI();
  },
  onReset() {
    clearSceneToIdle();
    Object.assign(state, DEFAULT_PARAMS);
    audioEngine.setTimeScale(state.speed);
    audioEngine.setPaused(false);
    applyLightingMood(state.lightingMood, true);
    applyOpticsMode(state.opticsMode);
    syncAllUI();
    resetPrimaryBlast();
  },
  getTelemetrySnapshot,
  getCrossLinkStatus,
});
audioEngine.onChange(() => hud.syncUI());

// ============================================================================
// 60 FPS Layout-Safe Free-Flight Camera Navigation (WASD + Q/E + Shift)
// Uses e.code so Russian & English keyboard layouts fly identically, even while paused!
// ============================================================================
const freeFlightKeys = new Set();
const freeFlightVel = new THREE.Vector3();
const _flyFwd = new THREE.Vector3();
const _flyRight = new THREE.Vector3();
const _flyTargetVel = new THREE.Vector3();
const _flyDelta = new THREE.Vector3();
const FREE_FLIGHT_CODES = new Set([
  'KeyW',
  'KeyS',
  'KeyA',
  'KeyD',
  'KeyQ',
  'KeyE',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ShiftLeft',
  'ShiftRight',
]);

function isEditableTarget(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isAnyModalOpen() {
  if (hud && typeof hud.isModalOpen === 'function') return hud.isModalOpen();
  return Boolean(document.querySelector('.portal-backdrop:not([hidden])'));
}

function clearFreeFlightState() {
  freeFlightKeys.clear();
  freeFlightVel.set(0, 0, 0);
}

function updateFreeFlightCamera(rawDt) {
  if (!(rawDt > 0)) return;
  if (isAnyModalOpen()) {
    freeFlightKeys.clear();
  }

  let moveFwd = 0;
  let moveRight = 0;
  let moveUp = 0;
  if (freeFlightKeys.has('KeyW') || freeFlightKeys.has('ArrowUp')) moveFwd += 1;
  if (freeFlightKeys.has('KeyS') || freeFlightKeys.has('ArrowDown')) moveFwd -= 1;
  if (freeFlightKeys.has('KeyD') || freeFlightKeys.has('ArrowRight')) moveRight += 1;
  if (freeFlightKeys.has('KeyA') || freeFlightKeys.has('ArrowLeft')) moveRight -= 1;
  if (freeFlightKeys.has('KeyE')) moveUp += 1;
  if (freeFlightKeys.has('KeyQ')) moveUp -= 1;

  const hasInput = moveFwd !== 0 || moveRight !== 0 || moveUp !== 0;
  if (hasInput && cameraDirector) {
    cameraDirector.notifyUserInput('keyboard');
  }

  if (!hasInput && freeFlightVel.lengthSq() < 1e-4) {
    freeFlightVel.set(0, 0, 0);
    return;
  }

  camera.getWorldDirection(_flyFwd);
  _flyFwd.y = 0;
  if (_flyFwd.lengthSq() > 1e-6) _flyFwd.normalize();
  else _flyFwd.set(0, 0, -1);
  _flyRight.set(-_flyFwd.z, 0, _flyFwd.x);

  const camDist = camera.position.distanceTo(controls.target);
  const boost = freeFlightKeys.has('ShiftLeft') || freeFlightKeys.has('ShiftRight') ? 3.0 : 1.0;
  const speedMps = clamp(camDist * 0.65, 24.0, 165.0) * boost;

  _flyTargetVel.set(0, 0, 0);
  if (hasInput) {
    _flyTargetVel.addScaledVector(_flyFwd, moveFwd);
    _flyTargetVel.addScaledVector(_flyRight, moveRight);
    _flyTargetVel.y += moveUp;
    if (_flyTargetVel.lengthSq() > 1e-6) _flyTargetVel.normalize().multiplyScalar(speedMps);
  }

  const damp = 1.0 - Math.exp(-11.0 * rawDt);
  freeFlightVel.lerp(_flyTargetVel, damp);
  if (!hasInput && freeFlightVel.lengthSq() < 1e-3) {
    freeFlightVel.set(0, 0, 0);
    return;
  }

  _flyDelta.copy(freeFlightVel).multiplyScalar(rawDt);
  const prevY = camera.position.y;
  camera.position.add(_flyDelta);
  controls.target.add(_flyDelta);

  const floorH = evalActiveSurfaceHeight(camera.position.x, camera.position.z);
  const minCamY = Math.max(3.0, floorH + 2.8);
  if (camera.position.y < minCamY) {
    const pushY = minCamY - camera.position.y;
    camera.position.y = minCamY;
    controls.target.y += pushY;
    if (camera.position.y <= prevY && freeFlightVel.y < 0) freeFlightVel.y = 0;
  }
}

// Tab visibility / focus guard prevents stale dt jumps, stuck flight keys, or instant surprise blasts
document.addEventListener('visibilitychange', () => {
  clearFreeFlightState();
  if (!document.hidden) {
    lastTs = performance.now();
    autoLoopCooldown = Math.max(autoLoopCooldown, 3.0);
  }
});
window.addEventListener('focus', () => {
  lastTs = performance.now();
  autoLoopCooldown = Math.max(autoLoopCooldown, 2.5);
});

// ============================================================================
// Raycast Hover Reticle + Range/Bearing Readout + Click-to-Detonate
// ============================================================================
const raycaster = new THREE.Raycaster();
const ndcPointer = new THREE.Vector2();
const seaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let downPos = { x: 0, y: 0 };

function isObjectChainVisible(obj) {
  for (let cur = obj; cur; cur = cur.parent) {
    if (!cur.visible) return false;
  }
  return true;
}

function pickAimSurface(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  ndcPointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  ndcPointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndcPointer, camera);

  if (state.surface === SurfaceKind.Land && landRange.group.visible) {
    const landHits = raycaster.intersectObject(landRange.terrainMesh, false);
    const propHits = state.showCliff
      ? raycaster.intersectObject(landRange.landmarks, true).filter((h) => isObjectChainVisible(h.object))
      : [];
    const bestTerrain = landHits.length > 0 ? landHits[0] : null;
    const bestProp = propHits.length > 0 ? propHits[0] : null;
    if (bestProp && (!bestTerrain || bestProp.distance <= bestTerrain.distance + 0.25)) {
      const pt = bestProp.point.clone();
      pt.y = evalLandTerrainHeight(pt.x, pt.z);
      return { point: pt, surface: SurfaceKind.Land };
    }
    if (bestTerrain) {
      const pt = bestTerrain.point.clone();
      pt.y = evalLandTerrainHeight(pt.x, pt.z);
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
      if (camDist >= 24 && camDist <= 480 && hitPt.length() < 650) {
        return { point: hitPt, surface: SurfaceKind.Air };
      }
    }
    const targetDist = clamp(
      camera.position.distanceTo(controls.target) * 0.96,
      isNuc ? 260 : 135,
      isNuc ? 520 : 310
    );
    const skyPt = raycaster.ray.origin.clone().addScaledVector(raycaster.ray.direction, targetDist);
    skyPt.y = clamp(skyPt.y, burstAlt * 0.60, isNuc ? 380 : 220);
    return { point: skyPt, surface: SurfaceKind.Air };
  }
  if (state.surface === SurfaceKind.Sea && shipTarget.visible) {
    const shipHits = raycaster.intersectObject(shipTarget, true).filter((h) => isObjectChainVisible(h.object));
    if (shipHits.length > 0) {
      const pt = shipHits[0].point.clone();
      pt.y = 0;
      return { point: pt, surface: SurfaceKind.Sea };
    }
  }
  if (cliffEnv.group.visible) {
    const cliffHits = raycaster.intersectObjects([cliffEnv.cliffMesh, ...cliffEnv.stackMeshes], false);
    if (cliffHits.length > 0 && cliffHits[0].point.y > 1.2) {
      return { point: cliffHits[0].point.clone(), surface: SurfaceKind.Land };
    }
  }
  if (oceanSystem.mesh.visible) {
    const seaPt = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(seaPlane, seaPt) && Math.hypot(seaPt.x, seaPt.z) < 2200) {
      seaPt.y = 0;
      return { point: seaPt, surface: SurfaceKind.Sea };
    }
  }
  return null;
}

renderer.domElement.addEventListener('pointermove', (e) => {
  shiftHeld = e.shiftKey;
  const aiming = state.manualTrigger || shiftHeld;
  viewportEl.classList.toggle('aiming', aiming);
  if (!aiming) {
    hideAimVisuals();
    hud.setAimHover(null, null);
    return;
  }

  const hit = pickAimSurface(e.clientX, e.clientY);
  if (!hit) {
    hideAimVisuals();
    hud.setAimHover(null, null, 'Out of range');
    return;
  }

  const isNuc = state.typeId === 'nuclear';
  const { outerR } = updateSurfaceHuggingAimRing(hit.point, hit.surface);

  const incDir = makeIncomingDir();
  const start = hit.point.clone().sub(incDir.multiplyScalar(isNuc ? 260 : 150));
  aimLineGeo.setFromPoints([start, hit.point]);
  aimPreviewLine.visible = true;

  if (hit.surface === SurfaceKind.Air) {
    aimAltGeo.setFromPoints([new THREE.Vector3(hit.point.x, 0.25, hit.point.z), hit.point]);
    aimAltLine.visible = true;
    aimGroundZeroRing.position.set(hit.point.x, 0.35, hit.point.z);
    aimGroundZeroRing.scale.setScalar(outerR * 0.55);
    aimGroundZeroRing.visible = true;
  } else {
    aimAltLine.visible = false;
    aimGroundZeroRing.visible = false;
  }

  const dx = hit.point.x - camera.position.x;
  const dz = hit.point.z - camera.position.z;
  const rangeM = Math.hypot(dx, hit.point.y - camera.position.y, dz);
  const bearingDeg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  hud.setAimHover(rangeM, bearingDeg);
});

renderer.domElement.addEventListener('pointerleave', () => {
  hideAimVisuals();
  hud.setAimHover(null, null);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    shiftHeld = true;
    viewportEl.classList.add('aiming');
  }
  if (FREE_FLIGHT_CODES.has(e.code)) {
    if (isEditableTarget(e.target) || isAnyModalOpen()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    freeFlightKeys.add(e.code);
    if (e.code.startsWith('Arrow')) {
      const openMenu = document.querySelector('.portal-menu:not([hidden])');
      if (!openMenu) e.preventDefault();
    }
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
    shiftHeld = false;
    freeFlightKeys.delete('ShiftLeft');
    freeFlightKeys.delete('ShiftRight');
    if (!state.manualTrigger) {
      viewportEl.classList.remove('aiming');
      hideAimVisuals();
      hud.setAimHover(null, null);
    }
  }
  freeFlightKeys.delete(e.code);
});
window.addEventListener('blur', () => {
  shiftHeld = false;
  clearFreeFlightState();
  if (!state.manualTrigger) {
    viewportEl.classList.remove('aiming');
    hideAimVisuals();
    hud.setAimHover(null, null);
  }
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('pointerup', (e) => {
  const move = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  if (move > 10 || (!state.manualTrigger && !e.shiftKey)) return;
  const hit = pickAimSurface(e.clientX, e.clientY);
  if (!hit) return;
  launchInboundStrike(hit.point, hit.surface, false);
  hud.setAimHover(null, null, 'Inbound');
});

// ============================================================================
// Resize Handler (Rebuilds RenderTargets + HalfDepth + PostBloom cleanly)
// ============================================================================
function handleResize() {
  const w = viewportEl.clientWidth;
  const h = viewportEl.clientHeight;
  if (w <= 0 || h <= 0) return;

  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);

  const { pw, ph } = getDrawingDims();
  const { vw, vh } = getVolDims(pw, ph);

  sceneRT.dispose();
  hdrRT.dispose();
  sceneCopyRT.dispose();
  volRT.dispose();

  sceneRT = createRenderTarget(pw, ph, true);
  hdrRT = createRenderTarget(pw, ph, false);
  sceneCopyRT = createRenderTarget(pw, ph, false);
  volRT = createVolRenderTarget(vw, vh);

  halfDepthPass.resize(vw, vh);
  postBloomPipeline.resize(pw, ph);

  volBilateralMat.uniforms.uVolTex.value = volRT.texture;
  volBilateralMat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
  volBilateralMat.uniforms.uHalfDepthTex.value = halfDepthPass.halfDepthRT.texture;
  hdrCopyMat.uniforms.uSceneTex.value = sceneRT.texture;
  sparkSystem.setSceneDepthTexture(sceneRT.depthTexture);
  rainMat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
  if (destructiblesSystem && typeof destructiblesSystem.setSceneDepthTexture === 'function') {
    destructiblesSystem.setSceneDepthTexture(null, new THREE.Vector2(pw, ph), camera.near, camera.far);
  }

  for (let i = 0; i < ejectaCurtainPool.length; i++) {
    ejectaCurtainPool[i].mat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
  }
  for (let i = 0; i < dustPuffPool.length; i++) {
    dustPuffPool[i].mat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
  }

  stepAndRender(0.016, 0);
}

window.addEventListener('resize', handleResize);

// ============================================================================
// Simulation Substep + Locked 5-Pass Linear HDR Frame Graph
// ============================================================================
let lastTs = performance.now();
const tmpVP = new THREE.Matrix4();
const tmpInvVP = new THREE.Matrix4();
const tmpViewport = new THREE.Vector2();
const tmpVolViewport = new THREE.Vector2();
let externalCaptureMode = false;
let shadowMapDirty = false;
let lastHudDrawMs = 0;

// Rolling frame-time perf tracker for window.__shockwave.getPerfStats()
const PERF_RING_CAP = 120;
const perfRingMs = new Float64Array(PERF_RING_CAP);
let perfRingCount = 0;
let perfRingCursor = 0;

function recordPerfSample(ms) {
  if (!Number.isFinite(ms) || ms <= 0 || ms > 500) return;
  perfRingMs[perfRingCursor] = ms;
  perfRingCursor = (perfRingCursor + 1) % PERF_RING_CAP;
  if (perfRingCount < PERF_RING_CAP) perfRingCount++;
}

function advanceSimulationSubstep(dt) {
  if (!(dt > 0)) return;
  simClock += dt;

  const [wx, wz] = weatherEngine.windXZ();

  // Rolling Salvo Barrage queue (~0.38s stagger)
  if (salvoQueue.length > 0) {
    for (let i = salvoQueue.length - 1; i >= 0; i--) {
      const q = salvoQueue[i];
      q.delaySec -= dt;
      if (q.delaySec <= 0) {
        salvoQueue.splice(i, 1);
        launchInboundStrike(q.point, q.surface, false, {
          typeId: q.typeId,
          radius: q.radius,
          isSalvoChild: true,
        });
      }
    }
  }

  // Live Apogee inbound strike pool (or local offline-fallback pool)
  updateInboundStrikes(dt, simClock, [wx, wz], true);
  if (_fallbackInboundSnap.active) {
    _fallbackInboundSnap.elapsed += dt;
    const u = clamp(_fallbackInboundSnap.elapsed / _fallbackInboundSnap.durationSec, 0.0, 1.0);
    _fallbackInboundSnap.progress = u;
    _fallbackInboundSnap.pos.lerpVectors(_fallbackInboundSnap.start, _fallbackInboundSnap.visualEnd, u);
    if (u >= 1.0) _fallbackInboundSnap.active = false;
  }

  // FocusedJet Pass 3c lance + Incendiary WP streamers & burn pools
  focusedLancePool.update(dt, simClock);
  incendiarySystem.update(dt, simClock, [wx, wz], sharedSkyBlastUniforms.uSunDir.value, atmoSunColorVec, atmoAmbientSkyVec);
  currentBurnPoolCount = incendiarySystem.getBurnPools(burnPoolVec4s);

  // Sea waves, Land craters, Sparks, Splash crowns, Weather & Rain
  for (let i = nuclearWaves.length - 1; i >= 0; i--) {
    nuclearWaves[i].advance(dt);
    if (!nuclearWaves[i].active) nuclearWaves.splice(i, 1);
  }
  impactWaves.advance(dt);
  landCraters.advance(dt);
  if (destructiblesSystem) {
    destructiblesSystem.update(dt, {
      windXZ: [wx, wz],
      sunDir: sharedSkyBlastUniforms.uSunDir.value,
      sunColor: atmoSunColorVec,
      ambientSky: atmoAmbientSkyVec,
      blastPos: sharedSkyBlastUniforms.uBlastPos.value,
      blastColor: sharedSkyBlastUniforms.uBlastColor.value,
      blastIntensity: sharedSkyBlastUniforms.uBlastIntensity.value,
    });
  }
  sparkSystem.advance(dt);
  splashSystem.advance(dt);
  weatherEngine.advance(dt);

  const [nwx, nwz] = weatherEngine.windXZ();
  rainField.advance(dt, nwx, nwz);

  // Pooled Ejecta Curtains
  for (let i = 0; i < ejectaCurtainPool.length; i++) {
    const ej = ejectaCurtainPool[i];
    if (!ej.active) continue;
    ej.age += dt;
    if (ej.age >= ej.life) {
      ej.active = false;
      ej.mesh.visible = false;
      continue;
    }
    const st = evaluateEjectaCurtainState(ej.typeId, ej.age, ej.radius);
    ej.mesh.scale.set(
      Math.max(1.0, st.sheetRadius),
      Math.max(0.5, st.sheetHeight),
      Math.max(1.0, st.sheetRadius)
    );
    ej.mat.uniforms.uLifeFrac.value = ej.age / ej.life;
  }

  // Pooled Bouncing Cleaved Debris
  for (let i = 0; i < debrisPool.length; i++) {
    const db = debrisPool[i];
    if (!db.active) continue;
    db.age += dt;
    if (db.age >= db.life) {
      db.active = false;
      db.mesh.visible = false;
      db.geo.instanceCount = 0;
      continue;
    }
    db.mat.uniforms.uAge.value = db.age;
  }

  // Pooled Landing Dust Puffs & Sea Micro-Splashes
  for (let i = 0; i < dustPuffPool.length; i++) {
    const dp = dustPuffPool[i];
    if (!dp.active) continue;
    dp.age += dt;
    if (dp.age >= dp.life) {
      dp.active = false;
      dp.mesh.visible = false;
      dp.geo.instanceCount = 0;
      continue;
    }
    dp.mat.uniforms.uAge.value = dp.age;
  }

  // Pooled Sea Splash Crowns
  for (let i = 0; i < splashCrownPool.length; i++) {
    const sm = splashCrownPool[i];
    if (!sm.active) continue;
    sm.age += dt;
    if (sm.age >= sm.life) {
      sm.active = false;
      sm.mesh.visible = false;
      continue;
    }
    const u = sm.age / sm.life;
    const rad = sm.radius * (0.35 + 0.92 * Math.sqrt(u));
    const h = sm.peakH * Math.sin(Math.min(1, u * 1.45) * Math.PI * 0.5) * Math.pow(1 - u, 0.72);
    sm.mesh.scale.set(rad, Math.max(0.5, h), rad);
    sm.mat.uniforms.uLifeFrac.value = u;
  }

  // Advance Baker-shot towering Sea water columns & cascading curtains cleanly per substep
  _seaSplashBlastLight.pos.copy(sharedSkyBlastUniforms.uBlastPos.value);
  _seaSplashBlastLight.color.copy(sharedSkyBlastUniforms.uBlastColor.value);
  _seaSplashBlastLight.intensity = sharedSkyBlastUniforms.uBlastIntensity.value;
  seaSplash.update(
    dt,
    simClock,
    [nwx, nwz],
    sharedSkyBlastUniforms.uSunDir.value,
    atmoSunColorVec,
    atmoAmbientSkyVec,
    _seaSplashBlastLight,
    sceneRT.depthTexture,
    tmpViewport
  );
}

function stepAndRender(rawDt, dt) {
  // 60 FPS Free-Flight WASD + Q/E + Shift navigation (runs on real wall rawDt — works while paused!)
  updateFreeFlightCamera(rawDt);

  if (cameraDirector && !cameraDirector.isUserOverriding()) {
    cameraDirector.update(rawDt, dt, buildDirectorContext());
  } else {
    controls.update();
  }

  clampCameraAndSky();

  if (dt > 0) {
    advanceSimulationSubstep(dt);
  } else {
    // Keep contrail camera-facing orientation crisp even while paused!
    const [wx, wz] = weatherEngine.windXZ();
    updateInboundStrikes(0, simClock, [wx, wz], false);
    currentBurnPoolCount = incendiarySystem.getBurnPools(burnPoolVec4s);
  }

  camera.updateMatrixWorld();
  tmpVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  tmpInvVP.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
  renderer.getDrawingBufferSize(tmpViewport);
  tmpVolViewport.set(volRT.width, volRT.height);

  // Refresh atmosphere, GPU ocean, cliff, DDG-51 5-pt buoyancy & unified 3D OBBs
  updateWorldSurface(simClock, dt);

  // Keep spatial audio listener & surface/storm ambience synced every frame (zero AudioContext until opt-in)
  syncAudioListenerPose();
  audioEngine.updateAmbience({
    surface: state.surface,
    stormIntensity: weatherEngine.storm,
    windSpeed: weatherEngine.gustSpeed(),
    paused: state.paused,
  });

  // Update active blasts + physical blast flash lighting (7,200..18,500 cd!) across ALL active blasts (main + BLEVE + salvo)
  let physicalLightIntensity = 0;
  let skyBounceIntensity = 0;
  let shaderBlastIntensity = 0;
  let shaderBlastRadius = 60.0;
  let peakFlashEnergy = 0.0;

  for (let i = activeBlasts.length - 1; i >= 0; i--) {
    const b = activeBlasts[i];
    b.update(dt, tmpVP, tmpInvVP, tmpVolViewport, tmpViewport);
    if (b.expired) {
      if (primaryBlast === b) primaryBlast = activeBlasts[i - 1] || null;
      activeBlasts.splice(i, 1);
    } else {
      const fadeIn = smoothstep(0.0, 0.055, b.age);
      const fadeOut = 1 - smoothstep(b.spec.flameEndSec * 0.25, b.spec.flameEndSec * 1.25, b.age);
      const fade = fadeIn * fadeOut;
      const isNuc = b.typeId === 'nuclear';
      const isFocused = b.typeId === 'focused';
      const candPhys = fade * (isNuc ? 18500 : isFocused ? 7200 : 10800);
      // Physical camera auto-iris flash energy (nuclear double-flash peaks ~1.15; conventional ~0.45..0.68)
      const nucDoubleFlash = isNuc
        ? (Math.exp(-Math.pow((b.age - 0.04) / 0.06, 2.0)) * 0.85 + Math.exp(-Math.pow((b.age - 0.34) / 0.28, 2.0)) * 1.15)
        : 0.0;
      const candFlashEnergy = isNuc
        ? Math.max(fade * 0.95, nucDoubleFlash)
        : fade * (b.typeId === 'thermobaric' ? 0.68 : isFocused ? 0.45 : 0.52);
      if (candFlashEnergy > peakFlashEnergy) peakFlashEnergy = candFlashEnergy;

      if (candPhys >= physicalLightIntensity) {
        physicalLightIntensity = candPhys;
        skyBounceIntensity = Math.max(skyBounceIntensity, fade * (isNuc ? 1.85 : 0.95));
        shaderBlastRadius = b.renderRadius;
        sharedSkyBlastUniforms.uBlastPos.value.copy(b.center);
        if (isFocused) {
          sharedSkyBlastUniforms.uBlastColor.value.setRGB(0.35, 0.78, 1.0);
          blastPointLight.color.set('#7dd3fc');
          blastSkyBounceLight.color.set('#7dd3fc');
          shaderBlastIntensity = Math.max(shaderBlastIntensity, fade * 2.45);
        } else {
          sharedSkyBlastUniforms.uBlastColor.value.setRGB(1.0, 0.44, 0.06);
          blastPointLight.color.set('#ff8f22');
          blastSkyBounceLight.color.set('#ff9638');
          shaderBlastIntensity = Math.max(shaderBlastIntensity, fade * (isNuc ? 2.55 : 2.15));
        }
        blastPointLight.position.copy(b.center).add(new THREE.Vector3(0, Math.max(8, b.renderRadius * 0.46), 0));
        blastSkyBounceLight.position.copy(b.center).add(new THREE.Vector3(0, 220, 0));
      }
    }
  }

  blastPointLight.intensity = physicalLightIntensity;
  blastSkyBounceLight.intensity = skyBounceIntensity;
  sharedSkyBlastUniforms.uBlastIntensity.value = shaderBlastIntensity;
  sharedSkyBlastUniforms.uBlastRadius.value = shaderBlastRadius;

  // Drive optical auto-exposure iris adaptation every frame from real blast flash radiance
  postBloomPipeline.updateExposureAdaptation(
    rawDt,
    peakFlashEnergy,
    state.lightingMood === 'night' ? 1.12 : 1.0
  );

  // Sync soft-depth & Baker-shot towering Sea water columns (Pass 1b; age already stepped in advanceSimulationSubstep)
  if (destructiblesSystem && typeof destructiblesSystem.setSceneDepthTexture === 'function') {
    destructiblesSystem.setSceneDepthTexture(null, tmpViewport, camera.near, camera.far);
  }
  const [swx, swz] = weatherEngine.windXZ();
  _seaSplashBlastLight.pos.copy(sharedSkyBlastUniforms.uBlastPos.value);
  _seaSplashBlastLight.color.copy(sharedSkyBlastUniforms.uBlastColor.value);
  _seaSplashBlastLight.intensity = sharedSkyBlastUniforms.uBlastIntensity.value;
  const seaSplashActive = seaSplash.update(
    0.0,
    simClock,
    [swx, swz],
    sharedSkyBlastUniforms.uSunDir.value,
    atmoSunColorVec,
    atmoAmbientSkyVec,
    _seaSplashBlastLight,
    sceneRT.depthTexture,
    tmpViewport
  );

  // Static blast light position -> render Land 6-face shadow map ONCE per detonation (0.0 ms sustained cost!)
  if (state.surface === SurfaceKind.Land && physicalLightIntensity > 50.0 && shadowMapDirty) {
    renderer.shadowMap.needsUpdate = true;
    shadowMapDirty = false;
  }

  // Update soft-depth viewport uniforms on Pass 1b transparent pools & Pass 3c rain
  let hasSoftTransparent = seaSplashActive;
  for (let i = 0; i < ejectaCurtainPool.length; i++) {
    const ej = ejectaCurtainPool[i];
    if (!ej.active) continue;
    hasSoftTransparent = true;
    ej.mat.uniforms.uViewport.value.copy(tmpViewport);
    ej.mat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
  }
  for (let i = 0; i < dustPuffPool.length; i++) {
    const dp = dustPuffPool[i];
    if (!dp.active) continue;
    hasSoftTransparent = true;
    dp.mat.uniforms.uViewport.value.copy(tmpViewport);
    dp.mat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
  }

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
    rainMat.uniforms.uRainAlpha.value = clamp(0.32 + weatherEngine.rain * 0.42, 0.0, 0.72);
    rainMat.uniforms.uDropCount.value = Math.round(RAIN_LIMIT * (0.28 + 0.72 * weatherEngine.rain));
    rainMat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
    rainMat.uniforms.uSkyTint.value.copy(sharedSkyBlastUniforms.uSunColor.value).multiplyScalar(0.75);
  }

  // Auto-loop cooldown with clear-idle & tab-return guards
  if (activeBlasts.length > 0 || getInboundActiveCount() > 0) {
    autoLoopCooldown = AUTO_LOOP_DELAY_SEC;
  } else if (
    state.autoLoop &&
    !state.paused &&
    !state.manualTrigger &&
    !externalCaptureMode &&
    !sceneClearedIdle
  ) {
    autoLoopCooldown = Math.max(0, autoLoopCooldown - rawDt);
    if (autoLoopCooldown <= 0) {
      autoLoopCooldown = AUTO_LOOP_DELAY_SEC;
      launchInboundStrike(targetCenterForSurface(state.surface), state.surface, true);
    }
  }

  // Update HUD + Retina 2x charts cleanly (throttle live 2D canvas redraws to 30 Hz during 60 FPS loop; instant in step())
  const nowHudMs = performance.now();
  if (externalCaptureMode || dt === 0 || nowHudMs - lastHudDrawMs >= 33) {
    lastHudDrawMs = nowHudMs;
    hud.updateTelemetry(getTelemetrySnapshot());
  }

  // ==========================================================================
  // Pass 1 (sceneRT, Full-Res HalfFloat + Depth24):
  // Sky, GPU polar ocean, wet basalt cliff + surf, DDG-51, proving range
  // terrain + landmarks + grounded boulders, Apogee/fallback 3D inbound airframes,
  // debris, splash crowns
  // ==========================================================================
  renderer.setScissorTest(false);
  renderer.setRenderTarget(sceneRT);
  renderer.clear();
  renderer.render(scene, camera);

  // Copy Linear HDR sceneRT -> hdrRT
  hdrCopyMat.uniforms.uSceneTex.value = sceneRT.texture;
  renderer.setRenderTarget(hdrRT);
  renderer.clear();
  volumeScene.children.length = 0;
  volumeScene.add(hdrCopyMesh);
  renderer.render(volumeScene, orthoCam);

  // Pass 1b (hdrRT, depthTest: false reading sceneRT.depthTexture):
  // Soft depth-feathered Ejecta Curtains, Landing Dust Puffs & Apogee Worley Contrails (0 feedback loop!)
  if (hasSoftTransparent) {
    renderer.setRenderTarget(hdrRT);
    renderer.render(softTransparentScene, camera);
  }
  if (apogeeInboundPool) {
    renderer.setRenderTarget(hdrRT);
    renderer.render(apogeeSmokeScene, camera);
  }

  // ==========================================================================
  // Pass 2 (halfDepthRT, RG16F matching volRT dims): Min/Max Linear Depth
  // Active whenever volumetric blasts OR live Apogee exhaust/reentry plasma vols are active!
  // ==========================================================================
  const hasApogeeVols = Boolean(apogeeInboundPool && apogeeInboundPool.hasActiveVols());
  let sortedBlasts = null;
  if (activeBlasts.length > 0 || hasApogeeVols) {
    halfDepthPass.render(renderer, sceneRT.depthTexture, camera.near, camera.far);

    // ========================================================================
    // Pass 3 (volRT, Half-Res HalfFloat, hardware-scissored per volume):
    // Apogee Mach Plume/Reentry Plasma + Shockwave Oz/Nubis Plumes -> Bilateral -> hdrRT
    // ========================================================================
    volRT.scissorTest = false;
    renderer.setRenderTarget(volRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.setClearColor(0x000000, 1);

    let drewAnyVol = false;
    if (hasApogeeVols) {
      apogeeInboundPool.renderVolPass(
        renderer,
        camera,
        halfDepthPass.halfDepthRT.texture,
        volRT,
        blueNoiseTex
      );
      drewAnyVol = true;
    }

    if (activeBlasts.length > 0) {
      sortedBlasts = [...activeBlasts].sort(
        (a, b) =>
          camera.position.distanceToSquared(b.plumeFocusPoint()) -
          camera.position.distanceToSquared(a.plumeFocusPoint())
      );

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
    }

    if (drewAnyVol) {
      volBilateralMat.uniforms.uVolTex.value = volRT.texture;
      volBilateralMat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
      volBilateralMat.uniforms.uHalfDepthTex.value = halfDepthPass.halfDepthRT.texture;
      volBilateralMat.uniforms.uCameraNear.value = camera.near;
      volBilateralMat.uniforms.uCameraFar.value = camera.far;
      renderer.setRenderTarget(hdrRT);
      volumeScene.children.length = 0;
      volumeScene.add(volCompositeMesh);
      renderer.render(volumeScene, orthoCam);
    }

    // ========================================================================
    // Pass 3b (sceneCopyRT, LAZY — skipped completely when no active shockwaves!):
    // Copy hdrRT -> sceneCopyRT, render hardware-scissored SHOCKWAVE_OPTICS_PRO_FS
    // ========================================================================
    if (sortedBlasts && sortedBlasts.length > 0) {
      let shocksDrawn = 0;
      for (let i = sortedBlasts.length - 1; i >= 0 && shocksDrawn < 1; i--) {
        const b = sortedBlasts[i];
        if (!b.shockActive) continue;
        const sc = computeShockwaveScissorRect(
          b.center,
          b.currentShockRadiusM,
          b.currentShockWidthM,
          b.renderRadius,
          b.surface,
          camera,
          hdrRT.width,
          hdrRT.height,
          b.currentHeatStrength,
          _shockScissorOut
        );
        if (!sc.visible) continue;
        shocksDrawn++;

        hdrCopyMat.uniforms.uSceneTex.value = hdrRT.texture;
        sceneCopyRT.scissorTest = false;
        renderer.setRenderTarget(sceneCopyRT);
        renderer.clear();
        volumeScene.children.length = 0;
        volumeScene.add(hdrCopyMesh);
        renderer.render(volumeScene, orthoCam);

        hdrRT.scissor.set(sc.x, sc.y, sc.width, sc.height);
        hdrRT.scissorTest = true;
        renderer.setRenderTarget(hdrRT);
        volumeScene.children.length = 0;
        volumeScene.add(b.shockMesh);
        renderer.render(volumeScene, orthoCam);
        hdrRT.scissorTest = false;
      }
    }
  }

  // ==========================================================================
  // Pass 3c (hdrRT, Full-Res, depthTest: false reading sceneRT.depthTexture):
  // Apogee HDR Rocket Torch/Reentry Glow -> FocusedJet Lance -> WP Streamers -> Sparks -> Rain
  // ==========================================================================
  renderer.setRenderTarget(hdrRT);
  if (hasApogeeVols) {
    apogeeInboundPool.renderTorchPass(renderer, camera, sceneRT.depthTexture, tmpViewport, simClock);
  }
  focusedLancePool.renderPass3c(renderer, camera, sceneRT.depthTexture, tmpViewport);
  incendiarySystem.renderPass3c(renderer, camera, sceneRT.depthTexture, tmpViewport);
  if (sparkSystem.activeCount() > 0) {
    renderer.render(sparkScene, camera);
  }
  if (rainActive) {
    renderer.render(rainScene, camera);
  }

  // ==========================================================================
  // Pass 4 (Screen): 4-Mip Dual-Kawase HDR Bloom + AgX Filmic + TPDF Dither
  // ==========================================================================
  postBloomPipeline.render(renderer, hdrRT.texture, null);
}

function animate(now) {
  requestAnimationFrame(animate);
  if (externalCaptureMode) return;
  const deltaMs = now - lastTs;
  lastTs = now;
  recordPerfSample(deltaMs);
  const rawDt = Math.min(0.05, Math.max(0.001, deltaMs / 1000));
  const dt = state.paused ? 0 : rawDt * state.speed;
  stepAndRender(rawDt, dt);
}

// ============================================================================
// Boot-Time Zero-Warning Shader Warm-Up (Eliminates First-Detonation Stalls!)
// ============================================================================
function warmUpAllShaders() {
  try {
    // Ensure valid dummy textures bound everywhere during shader compile
    sparkSystem.warmUp(renderer, camera);
    focusedLancePool.warmUp(renderer, camera);
    incendiarySystem.warmUp(renderer, camera);
    skySystem.warmUp(renderer, camera);
    seaSplash.warmUp(renderer, camera);
    if (apogeeInboundPool) {
      apogeeInboundPool.warmUp(renderer, camera, stormEnvMap);
    } else if (fallbackInboundPool) {
      fallbackInboundPool.warmUp(renderer, camera, stormEnvMap);
    }

    // Warm up Land & Sea scenes once so GPU ocean, cliff, terrain, boulders & Apogee airframes
    // compile against Shockwave's exact lighting + shadow variants at boot (0 mid-flight stalls!)
    const prevLandVis = landRange.group.visible;
    const prevSeaVis = oceanSystem.mesh.visible;
    const prevCliffVis = cliffEnv.group.visible;
    const prevRainVis = rainMesh.visible;
    const prevEjVis = ejectaCurtainPool[0].mesh.visible;
    const prevDebVis = debrisPool[0].mesh.visible;
    const prevPuffVis = dustPuffPool[0].mesh.visible;
    const prevSplVis = splashCrownPool[0].mesh.visible;

    const apogeeWarmRestore = [];
    if (apogeeInboundPool) {
      const engLight = apogeeInboundPool.getEngineLight?.();
      if (engLight) {
        apogeeWarmRestore.push([engLight, engLight.visible]);
        engLight.visible = true;
      }
      const slot0 = apogeeInboundPool.group.getObjectByName('apogee_inbound_slot_0');
      if (slot0) {
        apogeeWarmRestore.push([slot0, slot0.visible]);
        slot0.visible = true;
        for (let c = 0; c < slot0.children.length; c++) {
          const ch = slot0.children[c];
          apogeeWarmRestore.push([ch, ch.visible]);
          ch.visible = true;
        }
      }
    }

    landRange.group.visible = true;
    landRange.landmarks.visible = true;
    if (destructiblesSystem) destructiblesSystem.setWarmUpVisible(true);
    oceanSystem.mesh.visible = true;
    cliffEnv.group.visible = true;
    debrisPool[0].mesh.visible = true;
    debrisPool[0].geo.instanceCount = 1;
    splashCrownPool[0].mesh.visible = true;
    // Compile BOTH non-shadow (Sea/Midair) and shadow-casting (Land) PBR variants at boot!
    const prevCastShadow = blastPointLight.castShadow;
    const prevBlastInt = blastPointLight.intensity;
    blastPointLight.castShadow = false;
    blastPointLight.intensity = 1000;
    renderer.compile(scene, camera);
    blastPointLight.castShadow = true;
    renderer.shadowMap.needsUpdate = true;
    renderer.compile(scene, camera);
    renderer.setRenderTarget(sceneRT);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    blastPointLight.castShadow = prevCastShadow;
    blastPointLight.intensity = prevBlastInt;

    for (let i = 0; i < apogeeWarmRestore.length; i++) {
      apogeeWarmRestore[i][0].visible = apogeeWarmRestore[i][1];
    }

    ejectaCurtainPool[0].mesh.visible = true;
    ejectaCurtainPool[0].mat.uniforms.uSceneDepthTex.value = fallbackDepthTex;
    dustPuffPool[0].mesh.visible = true;
    dustPuffPool[0].geo.instanceCount = 1;
    dustPuffPool[0].mat.uniforms.uSceneDepthTex.value = fallbackDepthTex;
    renderer.compile(softTransparentScene, camera);

    rainMesh.visible = true;
    rainMat.uniforms.uSceneDepthTex.value = fallbackDepthTex;
    renderer.compile(rainScene, camera);

    // Warm up pooled Nuclear Volume, Impact Volume, Shockwave Optics, Bilateral Composite & HDR Copy
    volumeScene.children.length = 0;
    volumeScene.add(
      hdrCopyMesh,
      volCompositeMesh,
      nuclearVolPool[0].mesh,
      impactVolPool[0].mesh,
      shockOpticsPool[0].mesh
    );
    renderer.compile(volumeScene, orthoCam);
    volumeScene.children.length = 0;

    // Restore exact clean initial visibility & live depth texture bindings
    if (destructiblesSystem) destructiblesSystem.setWarmUpVisible(false);
    landRange.group.visible = prevLandVis;
    oceanSystem.mesh.visible = prevSeaVis;
    cliffEnv.group.visible = prevCliffVis;
    rainMesh.visible = prevRainVis;
    rainMat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
    ejectaCurtainPool[0].mesh.visible = prevEjVis;
    ejectaCurtainPool[0].mat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
    debrisPool[0].mesh.visible = prevDebVis;
    debrisPool[0].geo.instanceCount = 0;
    dustPuffPool[0].mesh.visible = prevPuffVis;
    dustPuffPool[0].geo.instanceCount = 0;
    dustPuffPool[0].mat.uniforms.uSceneDepthTex.value = sceneRT.depthTexture;
    splashCrownPool[0].mesh.visible = prevSplVis;
  } catch {
    // Non-fatal fallback if headless driver defers compilation
  }
}

// ============================================================================
// Deterministic Debug & Verification Harness (attached after async bridge boot)
// ============================================================================
const shockwaveApi = {
  setCaptureMode(enabled) {
    externalCaptureMode = Boolean(enabled);
    if (externalCaptureMode) {
      if (cameraDirector) cameraDirector.resetRecoil();
    } else {
      lastTs = performance.now();
    }
  },
  resetPerfStats() {
    perfRingCount = 0;
    perfRingCursor = 0;
    lastTs = performance.now();
  },
  configure(opts = {}) {
    if (opts.weatherPreset && WEATHER_PRESETS[opts.weatherPreset]) {
      const p = WEATHER_PRESETS[opts.weatherPreset];
      state.weatherPreset = opts.weatherPreset;
      state.rainPct = p.rain;
      state.fogPct = p.mist;
      state.windSpeed = p.windSpeed;
    }
    if (
      opts.clearAll !== false &&
      typeof opts.surface === 'number' &&
      opts.surface !== state.surface
    ) {
      clearSceneToIdle();
    }
    Object.assign(state, opts);
    syncAllUI();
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
    clearSceneToIdle();
    simClock = 0;
  },
  detonate(opts = {}) {
    const x = opts.x ?? 0;
    const y =
      opts.y ??
      ((opts.surface ?? state.surface) === SurfaceKind.Land
        ? evaluateTerrainBaseHeight(x, opts.z ?? 0)
        : (opts.surface ?? state.surface) === SurfaceKind.Air
          ? midairAltitudeForType(opts.typeId ?? state.typeId)
          : 0);
    const z = opts.z ?? 0;
    const surface = opts.surface ?? state.surface;
    const typeId = opts.typeId ?? state.typeId;
    const radius = opts.radius ?? null;
    if (opts.clear !== false) this.clearAll();
    const incDir = Array.isArray(opts.incomingDir)
      ? new THREE.Vector3(opts.incomingDir[0], opts.incomingDir[1], opts.incomingDir[2])
      : null;
    spawnDetonationImmediate(new THREE.Vector3(x, y, z), surface, typeId, radius, true, incDir);
  },
  launchInbound(opts = {}) {
    const surface = opts.surface ?? state.surface;
    const typeId = opts.typeId ?? state.typeId;
    const x = opts.x ?? 0;
    const z = opts.z ?? 0;
    const y =
      opts.y ??
      (surface === SurfaceKind.Land
        ? evaluateTerrainBaseHeight(x, z)
        : surface === SurfaceKind.Air
          ? midairAltitudeForType(typeId)
          : 0);
    if (opts.clear !== false) this.clearAll();
    const incDir = Array.isArray(opts.incomingDir)
      ? new THREE.Vector3(opts.incomingDir[0], opts.incomingDir[1], opts.incomingDir[2])
      : null;
    launchInboundStrike(new THREE.Vector3(x, y, z), surface, opts.clear !== false, {
      typeId,
      radius: opts.radius ?? null,
      duration: opts.duration,
      incomingDir: incDir,
      forceApproach: true,
    });
  },
  getCrossLinkStatus() {
    return getCrossLinkStatus();
  },
  setShipPose(x, z, heading) {
    shipTarget.position.x = x;
    shipTarget.position.z = z;
    if (typeof heading === 'number') shipTarget.userData.heading = heading;
    packActiveObstacles(state.surface);
  },
  setCamera(pos, target) {
    if (cameraDirector) {
      cameraDirector.notifyUserInput('api');
      cameraDirector.resetRecoil();
    }
    camera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(target[0], target[1], target[2]);
    controls.update();
    clampCameraAndSky();
  },
  setCameraMode(mode, snap = true) {
    if (mode !== 'overview' && mode !== 'follow' && mode !== 'wave' && mode !== 'director') return;
    state.camMode = mode;
    hud.syncUI();
    frameCamera(Boolean(snap));
  },
  getCameraDirectorState() {
    return cameraDirector ? cameraDirector.getState() : null;
  },
  step(dt) {
    if (dt <= 0) {
      stepAndRender(0.016, 0);
      return;
    }
    const steps = Math.max(1, Math.ceil(Math.abs(dt) / 0.05));
    const sub = dt / steps;
    for (let i = 0; i < steps - 1; i++) {
      if (cameraDirector && !cameraDirector.isUserOverriding()) {
        cameraDirector.update(sub, sub, buildDirectorContext());
        clampCameraAndSky();
      }
      advanceSimulationSubstep(sub);
      let subPeakFlash = 0.0;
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
          const fadeIn = smoothstep(0.0, 0.055, b.age);
          const fadeOut = 1 - smoothstep(b.spec.flameEndSec * 0.25, b.spec.flameEndSec * 1.25, b.age);
          const fade = fadeIn * fadeOut;
          const isNuc = b.typeId === 'nuclear';
          const nucDF = isNuc
            ? (Math.exp(-Math.pow((b.age - 0.04) / 0.06, 2.0)) * 0.85 + Math.exp(-Math.pow((b.age - 0.34) / 0.28, 2.0)) * 1.15)
            : 0.0;
          const fl = isNuc ? Math.max(fade * 0.95, nucDF) : fade * (b.typeId === 'thermobaric' ? 0.68 : 0.50);
          if (fl > subPeakFlash) subPeakFlash = fl;
        }
      }
      postBloomPipeline.updateExposureAdaptation(sub, subPeakFlash, state.lightingMood === 'night' ? 1.12 : 1.0);
      // Step world surface, sky clouds/lightning & spring-damped buoyancy across intermediate substeps
      updateWorldSurface(simClock, sub);
    }
    stepAndRender(sub, sub);
  },
  whenShipReady() {
    return shipReadyPromise;
  },
  getPerfStats() {
    const n = perfRingCount;
    if (n === 0) {
      return {
        sampleCount: 0,
        avgFps: 0,
        avgMs: 0,
        p95Ms: 0,
        maxMs: 0,
        lastMs: 0,
        dpr,
        drawWidth: sceneRT.width,
        drawHeight: sceneRT.height,
        volWidth: volRT.width,
        volHeight: volRT.height,
      };
    }
    const samples = Array.from(perfRingMs.subarray(0, n)).sort((a, b) => a - b);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += samples[i];
    const avgMs = sum / n;
    const p95Ms = samples[Math.min(n - 1, Math.floor(n * 0.95))];
    const maxMs = samples[n - 1];
    const lastIdx = (perfRingCursor - 1 + PERF_RING_CAP) % PERF_RING_CAP;
    return {
      sampleCount: n,
      avgFps: avgMs > 0 ? 1000 / avgMs : 0,
      avgMs,
      p95Ms,
      maxMs,
      lastMs: perfRingMs[lastIdx],
      dpr,
      drawWidth: sceneRT.width,
      drawHeight: sceneRT.height,
      volWidth: volRT.width,
      volHeight: volRT.height,
    };
  },
  getDiffractionProbe(x, y, z) {
    packActiveObstacles(state.surface);
    const origin = primaryBlast ? primaryBlast.center : targetCenterForSurface(state.surface);
    const frontR = primaryBlast ? primaryBlast.currentShockRadiusM : 0;
    const frontW = primaryBlast ? primaryBlast.currentShockWidthM : 8.0;
    const obbDiff = evaluateObstacleDiffraction(
      x,
      y,
      z,
      origin.x,
      origin.y,
      origin.z,
      frontR,
      frontW,
      activeObsList
    );
    const seaDiff =
      state.surface === SurfaceKind.Sea
        ? evaluateSeaWaveDiffraction(x, z, origin.x, origin.z, frontR, Math.max(frontW, 18.0), activeObsList)
        : null;
    return {
      obstacleCount: activeObsCount,
      frontRadiusM: frontR,
      frontWidthM: frontW,
      ...obbDiff,
      seaWaveDiffraction: seaDiff,
    };
  },
  getWindAngleDeg() {
    return ((weatherEngine.angle * 180) / Math.PI + 360) % 360;
  },
  getTelemetrySnapshot() {
    return getTelemetrySnapshot();
  },
  getDestructiblesState() {
    return destructiblesSystem ? destructiblesSystem.getState() : null;
  },
  setLightingMood(mood, immediate = true) {
    applyLightingMood(mood, immediate);
    return state.lightingMood;
  },
  getLightingMood() {
    return skySystem.getLightingMood();
  },
  setOpticsMode(mode) {
    applyOpticsMode(mode);
    return postBloomPipeline.getOpticsMode();
  },
  getOpticsMode() {
    return postBloomPipeline.getOpticsMode();
  },
  setSalvoCount(count) {
    applySalvoCount(Number(count));
    return state.salvoCount;
  },
  triggerLightning(x = 0, z = -460, seed = 77) {
    return skySystem.triggerLightning(x, z, seed);
  },
  getSensorReadings() {
    return destructiblesSystem && typeof destructiblesSystem.getSensorReadings === 'function'
      ? destructiblesSystem.getSensorReadings()
      : [];
  },
  getShipDamageState() {
    return destructiblesSystem && typeof destructiblesSystem.getShipDamageState === 'function'
      ? destructiblesSystem.getShipDamageState()
      : null;
  },
  getAudioState() {
    return audioEngine.getState();
  },
  setAudioEnabled(enabled) {
    return audioEngine.setEnabled(Boolean(enabled));
  },
  getExposureAdapt() {
    return postBloomPipeline.getExposureAdapt();
  },
  showAimPreviewAt(x = 0, z = 0) {
    const surface = state.surface;
    const y = surface === SurfaceKind.Land ? evalLandTerrainHeight(x, z) : surface === SurfaceKind.Air ? midairAltitudeForType(state.typeId) : 0;
    const pt = new THREE.Vector3(x, y, z);
    const radii = updateSurfaceHuggingAimRing(pt, surface);
    const isNuc = state.typeId === 'nuclear';
    const incDir = makeIncomingDir();
    const start = pt.clone().sub(incDir.multiplyScalar(isNuc ? 260 : 150));
    aimLineGeo.setFromPoints([start, pt]);
    aimPreviewLine.visible = true;
    return { x, y, z, ...radii };
  },
  hideAimPreview() {
    hideAimVisuals();
  },
  projectWorldToClient(x, y, z) {
    camera.updateMatrixWorld();
    const v = new THREE.Vector3(x, y, z).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
      ndcZ: v.z,
      visible: v.z >= -1 && v.z <= 1 && v.x >= -1 && v.x <= 1 && v.y >= -1 && v.y <= 1,
    };
  },
  getCameraState() {
    const dirState = cameraDirector ? cameraDirector.getState() : null;
    return {
      pos: [
        Number(camera.position.x.toFixed(3)),
        Number(camera.position.y.toFixed(3)),
        Number(camera.position.z.toFixed(3)),
      ],
      target: [
        Number(controls.target.x.toFixed(3)),
        Number(controls.target.y.toFixed(3)),
        Number(controls.target.z.toFixed(3)),
      ],
      fov: Number(camera.fov.toFixed(3)),
      beat: dirState ? dirState.beat : 'idle',
      userOverride: dirState ? dirState.userOverride : false,
    };
  },
  getSpeed() {
    return state.speed;
  },
  getState() {
    const [wx, wz] = weatherEngine.windXZ();
    const activeEjectaCount =
      ejectaCurtainPool.reduce((n, s) => n + (s.active ? 1 : 0), 0) +
      debrisPool.reduce((n, s) => n + (s.active ? 1 : 0), 0) +
      dustPuffPool.reduce((n, s) => n + (s.active ? 1 : 0), 0);
    return {
      simClock,
      age: primaryBlast ? primaryBlast.age : 0,
      typeId: state.typeId,
      surface: state.surface,
      camMode: state.camMode,
      lightingMood: state.lightingMood,
      opticsMode: state.opticsMode,
      salvoCount: state.salvoCount,
      salvoPending: salvoQueue.length,
      seaSplashActive: seaSplash.hasActive(),
      exposureAdapt: postBloomPipeline.getExposureAdapt(),
      audioEnabled: audioEngine.isEnabled(),
      activeBlasts: activeBlasts.length,
      inboundWarheads: getInboundActiveCount(),
      lingeringContrails: getInboundLingeringCount(),
      crossLinkLinked: crossLinkState.linked,
      lastCarrier: crossLinkState.lastCarrier,
      sceneClearedIdle,
      waves: nuclearWaves.length,
      impacts: impactWaves.waves.length,
      craters: landCraters.activeCount(),
      ejectaActive: activeEjectaCount,
      sparkBursts: sparkSystem.activeCount(),
      sparksTotal: sparkSystem.totalSparkCount(),
      lastBounces: sparkSystem.getLastBounceCount(),
      lastHullBounces: sparkSystem.getLastObstacleBounceCount(),
      totalObstacleBounces: sparkSystem.getTotalObstacleBounceCount(),
      incendiaryStreamers: incendiarySystem.streamerCount(),
      burnPools: currentBurnPoolCount,
      obstacleCount: activeObsCount,
      windAngleDeg: ((weatherEngine.angle * 180) / Math.PI + 360) % 360,
      windXZ: [wx, wz],
      shipY: shipTarget.position.y,
      shipRollRad: shipBuoyancyState.rollRad,
      shipPitchRad: shipBuoyancyState.pitchRad,
      shipModelLoaded,
      captureMode: externalCaptureMode || urlCaptureMode,
    };
  },
};

// ============================================================================
// Async Cross-Repo Bridge Init & Boot Sequence (Pre-WarmUp, Zero Stall!)
// ============================================================================
async function initCrossRepoApogeeBridge() {
  const res = await loadApogeeBridge({ version: '28', timeoutMs: 2600 });
  if (res && res.linked && res.bridge && typeof res.bridge.createApogeeInboundStrikePool === 'function') {
    apogeeBridge = res.bridge;
    apogeeInboundPool = apogeeBridge.createApogeeInboundStrikePool(renderer, noise3DTex, {
      maxSlots: 6,
      blueNoiseTex,
      airframeScale: 1.0,
      sunDir: STORM_SUN_DIR,
    });
    scene.add(apogeeInboundPool.group);
    if (apogeeInboundPool.smokeGroup) {
      apogeeInboundPool.smokeGroup.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          obj.material.depthTest = false;
          if (obj.material.uniforms && !apogeeSmokeMat) {
            apogeeSmokeMat = obj.material;
          }
        }
      });
      apogeeSmokeScene.add(apogeeInboundPool.smokeGroup);
    }
    crossLinkState.linked = true;
    crossLinkState.mode = res.mode || 'local-sibling';
    crossLinkState.sourceUrl = res.sourceUrl || null;
    crossLinkState.bridgeVersion = res.version || apogeeBridge.APOGEE_BRIDGE_VERSION || '28.0';
    crossLinkState.bridgeRepo = res.repo || apogeeBridge.APOGEE_BRIDGE_REPO || 'iddictive/Apogee';
    crossLinkState.activeCarrierEngine = 'apogee-live';
    crossLinkState.error = null;
  } else {
    fallbackInboundPool = createInboundWarheadPool(6);
    scene.add(fallbackInboundPool.group);
    crossLinkState.linked = false;
    crossLinkState.mode = res?.mode || 'offline-fallback';
    crossLinkState.sourceUrl = null;
    crossLinkState.bridgeVersion = null;
    crossLinkState.bridgeRepo = null;
    crossLinkState.activeCarrierEngine = 'local-fallback';
    crossLinkState.error = res?.error || null;
  }
}

await initCrossRepoApogeeBridge();
syncAllUI();
warmUpAllShaders();
resetPrimaryBlast();
window.__shockwave = shockwaveApi;
window.__shockwaveDebug = shockwaveApi;
requestAnimationFrame(animate);

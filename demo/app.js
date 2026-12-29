import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  EXPLOSION_SPECS,
  IMPACT_WAVE_CONSTANTS,
  NUCLEAR_WAVE_CONSTANTS,
  SeaImpactWaves,
  SeaNuclearWave,
  SurfaceKind,
  WarheadWire,
  accumulateAndClampNuclearWaves,
  clamp,
  evaluateNuclearState,
  evaluateSeaNuclearWave,
  sampleWaveCrossSection,
  smoothstep,
  tandemMain,
  tandemPrecursor,
} from './explosion_math.js';
import {
  FULLSCREEN_BLIT_FS,
  FULLSCREEN_BLIT_VS,
  IMPACT_VOLUME_FS,
  NUCLEAR_VOLUME_FS,
  OCEAN_FS,
  OCEAN_VS,
  SKY_FS,
  SKY_VS,
  VOLUME_PROXY_VS,
} from './shaders.js';

// ============================================================================
// State & Presets
// ============================================================================
const ORDER = ['thermobaric', 'he', 'cluster', 'incendiary', 'focused', 'nuclear'];
const DEFAULT_PARAMS = {
  typeId: 'thermobaric',
  surface: SurfaceKind.Sea,
  tier: 1,
  waveScale: 1.0,
  radius: 27,
  subCount: 8,
  pitchDeg: 52,
  windSpeed: 12,
  speed: 1.0,
  showWaves: true,
  showApproach: true,
  showWire: false,
  showShock: true,
  showCliff: true,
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
  surfBtns: [...document.querySelectorAll('.surf-btn')],
  camBtns: [...document.querySelectorAll('[data-cam]')],
  btnReplay: document.getElementById('btn-replay'),
  btnPause: document.getElementById('btn-pause'),
  btnMobileAim: document.getElementById('btn-mobile-aim'),
  btnParams: document.getElementById('btn-params'),
  btnCpp: document.getElementById('btn-cpp'),
  btnReset: document.getElementById('btn-reset'),
  btnCollapse: document.getElementById('btn-collapse'),
  btnManual: document.getElementById('btn-manual'),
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
  ctrlWaves: document.getElementById('ctrl-waves'),
  ctrlApproach: document.getElementById('ctrl-approach'),
  ctrlWire: document.getElementById('ctrl-wire'),
  ctrlShock: document.getElementById('ctrl-shock'),
  ctrlCliff: document.getElementById('ctrl-cliff'),
  specLife: document.getElementById('spec-life'),
  specTnt: document.getElementById('spec-tnt'),
  specFlame: document.getElementById('spec-flame'),
  specWspeed: document.getElementById('spec-wspeed'),
  hudPhase: document.getElementById('hud-phase'),
  hudTime: document.getElementById('hud-time'),
  hudWfront: document.getElementById('hud-wfront'),
  hudHeight: document.getElementById('hud-height'),
  hudShock: document.getElementById('hud-shock'),
  mobileLiveHud: document.getElementById('mobile-live-hud'),
  mobHudPhase: document.getElementById('mob-hud-phase'),
  mobHudMetrics: document.getElementById('mob-hud-metrics'),
  chartWave: document.getElementById('chart-wave'),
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
// WebGL2 Renderer + Depth-Aware Render Target + 3D Noise Lattice
// ============================================================================
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
const dpr = Math.min(window.devicePixelRatio || 1, 2);
renderer.setPixelRatio(dpr);
renderer.setSize(dom.viewport.clientWidth, dom.viewport.clientHeight);
renderer.autoClear = false;
dom.viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(48, dom.viewport.clientWidth / dom.viewport.clientHeight, 0.5, 4800);
camera.position.set(110, 56, 145);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxPolarAngle = Math.PI * 0.492;
controls.minDistance = 12;
controls.maxDistance = 1600;
controls.target.set(0, 14, 0);

let userInteracting = false;
let camGoalPos = null;
let camGoalTarget = null;
controls.addEventListener('start', () => {
  userInteracting = true;
  camGoalPos = null;
  camGoalTarget = null;
});

function createSceneTarget() {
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
  });
  const depthTex = new THREE.DepthTexture(pw, ph, THREE.UnsignedIntType);
  depthTex.format = THREE.DepthFormat;
  depthTex.minFilter = THREE.NearestFilter;
  depthTex.magFilter = THREE.NearestFilter;
  rt.depthTexture = depthTex;
  return rt;
}

let sceneRT = createSceneTarget();

// Immutable 64^3 xorshift scalar lattice matching PhonkNuclearRenderer & ClusterImpactRenderer
function build3DNoiseTexture() {
  const side = 64;
  const data = new Uint8Array(side * side * side);
  let s = 0x6d2b79f5 >>> 0;
  for (let i = 0; i < data.length; i++) {
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    s = (s ^ (s << 5)) >>> 0;
    data[i] = (s >>> 24) & 0xff;
  }
  const tex = new THREE.Data3DTexture(data, side, side, side);
  tex.format = THREE.RedFormat;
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
// Consumed by Corsairs GLSL3 antiTilingSampleNatural + seaTsunamiFoam + seaNuclearFoam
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
    const px = u * f;
    const py = v * f;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    let d1 = 999;
    let d2 = 999;
    for (let oy = -1; oy <= 1; oy++) {
      const cy = ((iy + oy) % f + f) % f;
      for (let ox = -1; ox <= 1; ox++) {
        const cx = ((ix + ox) % f + f) % f;
        const idx = cy * f + cx;
        const rx = (sites.sx[idx] - cx) + (ix + ox) - px;
        const ry = (sites.sy[idx] - cy) + (iy + oy) - py;
        const d = Math.hypot(rx, ry);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    // Thin bright lacy filament walls along Voronoi cell edges
    const edge = d2 - d1;
    return Math.exp(-edge * edge * 36.0);
  }

  function tileValueNoise(u, v, freq, seed) {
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
      // Gentle periodic domain warp so foam webs curl organically
      const wx = u + (tileValueNoise(u, v, 5, 401) - 0.5) * 0.08 + (tileValueNoise(u, v, 10, 419) - 0.5) * 0.035;
      const wy = v + (tileValueNoise(u, v, 5, 431) - 0.5) * 0.08 + (tileValueNoise(u, v, 10, 449) - 0.5) * 0.035;
      const wu = ((wx % 1) + 1) % 1;
      const wv = ((wy % 1) + 1) % 1;

      const w1 = worleyWeb(wu, wv, s1);
      const w2 = worleyWeb(wu, wv, s2);
      const w3 = worleyWeb(wu, wv, s3);
      const clumping = tileValueNoise(u, v, 4, 503) * 0.55 + tileValueNoise(u, v, 8, 521) * 0.30 + tileValueNoise(u, v, 16, 541) * 0.15;

      // Combine multi-scale lacy cellular webs with wispy aerated clumps
      const lace = w1 * 0.48 + w2 * 0.34 + w3 * 0.24;
      const foam = clamp((lace * (0.40 + 0.72 * clumping) + Math.max(0, clumping - 0.62) * 0.42) * 0.98, 0, 1);
      const val = Math.round(foam * 255);
      const p = (y * size + x) * 4;
      data[p] = val;
      data[p + 1] = val;
      data[p + 2] = val;
      data[p + 3] = 255;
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

// Post-blit + Volumetric fullscreen scene
const volumeScene = new THREE.Scene();
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);

const blitMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: FULLSCREEN_BLIT_VS,
  fragmentShader: FULLSCREEN_BLIT_FS,
  uniforms: {
    uSceneTex: { value: sceneRT.texture },
    uExposure: { value: 1.05 },
  },
  depthTest: false,
  depthWrite: false,
});
const blitMesh = new THREE.Mesh(quadGeo, blitMat);
blitMesh.frustumCulled = false;

// ============================================================================
// Lighting & Moody Storm-Cloud Sky Dome (matches Corsairs real-blast/scene.png)
// ============================================================================
const STORM_SUN_DIR = new THREE.Vector3(0.68, 0.38, -0.62).normalize();
const STORM_FOG_DENSITY = 0.00118;

const hemiLight = new THREE.HemisphereLight('#b2cce6', '#182838', 1.35);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight('#e2eefc', 1.95);
sunLight.position.copy(STORM_SUN_DIR).multiplyScalar(380);
scene.add(sunLight);

const fillLight = new THREE.DirectionalLight('#6b8fae', 0.85);
fillLight.position.set(-180, 90, 220);
scene.add(fillLight);

const blastPointLight = new THREE.PointLight('#ff962e', 0, 1400, 1.25);
blastPointLight.position.set(0, 28, 0);
scene.add(blastPointLight);

const sharedSkyBlastUniforms = {
  uTime: { value: 0 },
  uEye: { value: new THREE.Vector3() },
  uSunDir: { value: STORM_SUN_DIR },
  uBlastPos: { value: new THREE.Vector3(0, 0, 0) },
  uBlastColor: { value: new THREE.Color(1.0, 0.52, 0.12) },
  uBlastIntensity: { value: 0 },
};

const skyGeo = new THREE.SphereGeometry(3400, 40, 24);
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
// Displaced 3D Ocean Mesh (GLSL3 Corsairs Ocean Shader + Warped Horizon Skirt)
// ============================================================================
const SEA_SEG = 240;
const seaGeo = new THREE.PlaneGeometry(2, 2, SEA_SEG, SEA_SEG);
seaGeo.rotateX(-Math.PI / 2);

const seaPos = seaGeo.attributes.position;
const seaRestX = new Float32Array(seaPos.count);
const seaRestZ = new Float32Array(seaPos.count);
const seaFoam = new Float32Array(seaPos.count);
const seaWaveLoad = new Float32Array(seaPos.count);
// Smooth non-linear coordinate warp: dense ~3.2m grid across inner ±340m, seamless skirt to ±2550m!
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
seaGeo.setAttribute('aFoam', seaFoamAttr);
seaGeo.setAttribute('aWaveLoad', seaLoadAttr);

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

// Coastal Volcanic Headland (sculpted terrain mesh replacing blocky cylinders)
function buildCliffIsland() {
  const group = new THREE.Group();
  const size = 165;
  const segs = 72;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x * 0.92, z * 1.12);
    const ang = Math.atan2(z, x);

    const wx = x + Math.sin(z * 0.09) * 8.0;
    const wz = z + Math.cos(x * 0.08) * 8.0;
    const ridge1 = 1.0 - Math.abs(Math.sin(wx * 0.055 + wz * 0.032));
    const ridge2 = 1.0 - Math.abs(Math.cos(wx * 0.11 - wz * 0.085));
    const slopeNoise = Math.sin(ang * 4.0 + 0.7) * 5.2 + Math.cos(ang * 7.0 - 0.9) * 2.8;

    const radialMask = clamp(1.0 - smoothstep(14, 72, r + slopeNoise * 0.85), 0, 1);
    const crag = Math.pow(ridge1, 1.5) * 9.5 + Math.pow(ridge2, 1.8) * 5.2;

    const plateauMask = 1.0 - smoothstep(9, 25, r);
    // Drop submerged cliff apron well below deep nuclear wave craters (-22m) so no corner pokes out
    const skirtDrop = smoothstep(54, 80, r) * 20.0;
    const rawH = -4.2 - skirtDrop + (24.0 + crag) * Math.pow(radialMask, 1.25);
    const y = rawH * (1.0 - plateauMask * 0.68) + 21.5 * (plateauMask * 0.68);
    pos.setY(i, y);

    if (y < 1.2) {
      c.setRGB(0.08, 0.11, 0.15); // wet dark basalt shoreline
    } else if (y < 11.5) {
      c.setRGB(0.17 + 0.04 * (y / 11.5), 0.19 + 0.03 * (y / 11.5), 0.22);
    } else {
      const t = clamp((y - 11.5) / 16.0, 0, 1);
      c.setRGB(0.24 + 0.10 * t, 0.26 + 0.08 * t, 0.25 + 0.04 * t); // weathered coastal scrub / basalt
    }
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  geo.computeVertexNormals();

  const cliffMesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.91,
      metalness: 0.06,
      flatShading: false,
    })
  );
  group.add(cliffMesh);

  const deckMesh = new THREE.Mesh(
    new THREE.RingGeometry(5.2, 6.8, 36).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#fb923c', transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })
  );
  deckMesh.position.y = 22.0;
  group.add(deckMesh);

  group.position.set(-116, 0, -58);
  return { group, cliffMesh, deckMesh };
}
const cliff = buildCliffIsland();
scene.add(cliff.group);

// Reference Guided-Missile Destroyer Silhouette (115 m scale anchor that rides ocean wave elevation & slope)
function buildReferenceVessel() {
  const g = new THREE.Group();
  const hullMat = new THREE.MeshStandardMaterial({ color: '#47576a', roughness: 0.56, metalness: 0.30 });
  const trimMat = new THREE.MeshStandardMaterial({ color: '#5c6e82', roughness: 0.50, metalness: 0.36 });

  // Tapered raked hull via ExtrudeGeometry in XZ + extruded vertically
  const shape = new THREE.Shape();
  shape.moveTo(0, 31);        // sharp bow
  shape.lineTo(5.6, 15);
  shape.lineTo(6.2, -24);
  shape.lineTo(4.4, -30);     // transom stern
  shape.lineTo(-4.4, -30);
  shape.lineTo(-6.2, -24);
  shape.lineTo(-5.6, 15);
  shape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(shape, { depth: 4.4, bevelEnabled: true, bevelThickness: 0.5, bevelSize: 0.4, bevelSegments: 2 });
  hullGeo.rotateX(-Math.PI / 2);
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = -0.8;
  g.add(hull);

  // Foredeck stealth turret & VLS block
  const vls = new THREE.Mesh(new THREE.BoxGeometry(5.2, 1.0, 7.5), trimMat);
  vls.position.set(0, 4.1, 14.5);
  g.add(vls);

  // Main angled bridge superstructure
  const deckHouse = new THREE.Mesh(new THREE.BoxGeometry(7.8, 4.4, 18.0), hullMat);
  deckHouse.position.set(0, 5.8, 0.5);
  g.add(deckHouse);

  const bridge = new THREE.Mesh(new THREE.BoxGeometry(6.4, 3.2, 8.5), trimMat);
  bridge.position.set(0, 9.2, 3.5);
  g.add(bridge);

  // Stealth phased-array mast
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 1.4, 9.5, 4), trimMat);
  mast.rotation.y = Math.PI * 0.25;
  mast.position.set(0, 14.8, 1.5);
  g.add(mast);

  // Aft hangar + funnel
  const funnel = new THREE.Mesh(new THREE.BoxGeometry(3.8, 3.6, 5.4), trimMat);
  funnel.position.set(0, 9.2, -5.8);
  g.add(funnel);

  // Helipad circle on stern
  const heliPad = new THREE.Mesh(
    new THREE.RingGeometry(2.8, 3.3, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#94a3b8', transparent: true, opacity: 0.6, side: THREE.DoubleSide })
  );
  heliPad.position.set(0, 3.65, -21.5);
  g.add(heliPad);

  g.position.set(82, 0, -28);
  g.rotation.y = 0.62;
  return g;
}
const shipTarget = buildReferenceVessel();
scene.add(shipTarget);

// Tactical Target Aim Reticle + Approach Preview Line (matches Apogee ergonomics)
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

// ============================================================================
// Incoming Warheads + Volumetric Blasts + Crisp Ballistic Sparks
// ============================================================================
const nuclearWaves = [];
const impactWaves = new SeaImpactWaves();
const activeBlasts = [];
const inboundWarheads = [];
let primaryBlast = null;
let simClock = 0;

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
    this.age = 0;
    this.life = this.spec.lifetimeSec;
    this.expired = false;

    const isNuc = this.typeId === 'nuclear';
    this.renderRadius = isNuc
      ? evaluateNuclearState(this.tier, 0, this.surface).radiusM * 0.48
      : this.radius * this.spec.visualScaleMultiplier * 0.65;

    this.shaderMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VOLUME_PROXY_VS,
      fragmentShader: isNuc ? NUCLEAR_VOLUME_FS : IMPACT_VOLUME_FS,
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
          },
    });
    this.volumeMesh = new THREE.Mesh(quadGeo, this.shaderMat);
    this.volumeMesh.frustumCulled = false;

    // Optional sparks streak lines in 3D opaque/forward scene
    this.sparksData = null;
    this.sparkGeo = null;
    this.sparkMesh = null;
    if (!isNuc && (this.typeId === 'incendiary' || this.typeId === 'focused' || this.typeId === 'thermobaric' || this.typeId === 'cluster')) {
      this.buildSparks(this.typeId === 'incendiary' ? 32 : this.typeId === 'focused' ? 28 : 20, this.typeId === 'focused');
    }

    // Submunition child blasts for Cluster mode
    this.subQueue = [];
    if (this.typeId === 'cluster') {
      for (let i = 0; i < this.subCount; i++) {
        const g = i * 2.39996 + this.seed;
        const distFrac = 0.28 + 0.72 * Math.sqrt((i + 0.5) / this.subCount);
        const r = this.radius * 2.1 * distFrac;
        this.subQueue.push({
          delay: 0.08 + i * 0.06,
          offset: new THREE.Vector3(Math.cos(g) * r, 0, Math.sin(g) * r),
          triggered: false,
        });
      }
    }
  }

  buildSparks(count, jetMode) {
    this.sparksData = [];
    const positions = new Float32Array(count * 6);
    const ejectDir = this.incomingDir.clone().negate();
    for (let i = 0; i < count; i++) {
      const a = seedRand(this.seed + i * 3.1) * Math.PI * 2;
      const b = seedRand(this.seed + i * 7.7);
      const speedScale = (this.typeId === 'incendiary' ? 0.9 : jetMode ? 1.8 : 1.05) * this.renderRadius;
      const speed = (0.55 + 1.15 * seedRand(this.seed + i * 5.3)) * speedScale;
      let dir;
      if (jetMode) {
        const sp = 0.42 * (1 - b * 0.65);
        dir = ejectDir.clone().add(new THREE.Vector3(Math.cos(a) * sp, Math.sin(a) * sp * 0.4, Math.sin(a) * sp)).normalize();
      } else {
        const up = this.surface === SurfaceKind.Air ? b * 2 - 1 : 0.24 + 0.76 * b;
        const h = Math.sqrt(Math.max(0, 1 - up * up));
        dir = new THREE.Vector3(Math.cos(a) * h, up, Math.sin(a) * h);
      }
      this.sparksData.push({
        vx: dir.x * speed,
        vy: dir.y * speed,
        vz: dir.z * speed,
        delay: seedRand(this.seed + i * 1.9) * 0.05,
        lifetime: this.typeId === 'incendiary' ? 0.75 + 0.9 * b : 0.35 + 0.5 * b,
        drag: this.typeId === 'incendiary' ? 0.9 : 1.5,
      });
    }
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: jetMode ? '#bae6fd' : '#fdba74',
      transparent: true,
      opacity: 0.90,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.LineSegments(this.sparkGeo, mat);
    this.sparkMesh.position.copy(this.center);
    scene.add(this.sparkMesh);
  }

  updateSparks(age) {
    if (!this.sparksData || !this.sparkGeo) return;
    const effAge = this.typeId === 'focused' ? tandemMain(age).age : age;
    if (effAge <= 0) {
      this.sparkMesh.visible = false;
      return;
    }
    const pos = this.sparkGeo.attributes.position;
    const grav = -24.0;
    let alive = false;
    for (let i = 0; i < this.sparksData.length; i++) {
      const sp = this.sparksData[i];
      const t = effAge - sp.delay;
      if (t <= 0 || t >= sp.lifetime) {
        pos.setXYZ(i * 2, 0, -999, 0);
        pos.setXYZ(i * 2 + 1, 0, -999, 0);
        continue;
      }
      const travel = (1 - Math.exp(-sp.drag * t)) / sp.drag;
      const py = sp.vy * travel + 0.5 * grav * t * t;
      if (this.surface !== SurfaceKind.Air && py < 0.1) {
        pos.setXYZ(i * 2, 0, -999, 0);
        pos.setXYZ(i * 2 + 1, 0, -999, 0);
        continue;
      }
      alive = true;
      const px = sp.vx * travel;
      const pz = sp.vz * travel;
      const dec = Math.exp(-sp.drag * t);
      const streak = 0.045;
      pos.setXYZ(i * 2, px - sp.vx * dec * streak, py - (sp.vy * dec + grav * t) * streak, pz - sp.vz * dec * streak);
      pos.setXYZ(i * 2 + 1, px, py, pz);
    }
    pos.needsUpdate = true;
    this.sparkMesh.visible = alive;
  }

  update(dt, invVP, viewportVec) {
    this.age += dt;
    if (this.age >= this.life) {
      this.expired = true;
      this.dispose();
      return;
    }

    // Trigger staggered Cluster sub-impacts cleanly
    if (this.typeId === 'cluster') {
      for (const s of this.subQueue) {
        if (!s.triggered && this.age >= s.delay) {
          s.triggered = true;
          const pt = this.center.clone().add(s.offset);
          if (this.surface === SurfaceKind.Sea && state.showWaves) {
            impactWaves.start(pt.x, pt.z, this.radius);
          }
          spawnDetonationImmediate(pt, this.surface, 'he', this.radius * 0.55, false);
        }
      }
    }

    const u = this.shaderMat.uniforms;
    u.uInvVP.value.copy(invVP);
    u.uEye.value.copy(camera.position);
    u.uViewport.value.copy(viewportVec);
    u.uDepthTex.value = sceneRT.depthTexture;
    u.uShowShock.value = state.showShock ? 1.0 : 0.0;

    if (this.typeId === 'nuclear') {
      const ns = evaluateNuclearState(this.tier, this.age, this.surface);
      u.uAge.value = this.age;
      u.uPressureFront.value = ns.pressureFrontM * 0.42;
      u.uSceneTex.value = sceneRT.texture;
    } else if (this.typeId === 'focused') {
      // Two-stage tandem phase timing matching phonk_warhead.hpp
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
      } else {
        u.uWarhead.value = WarheadWire.TandemJet;
        u.uAge.value = 0.0;
      }
    } else {
      u.uAge.value = this.age;
    }

    this.updateSparks(this.age);
  }

  plumeFocusPoint() {
    if (this.typeId === 'nuclear') {
      const ns = evaluateNuclearState(this.tier, this.age, this.surface);
      return new THREE.Vector3(this.center.x, this.center.y + this.renderRadius * ns.stemRiseRatio * 0.62, this.center.z);
    }
    const lift = smoothstep(0.05, Math.max(4, this.life * 0.6), this.age);
    return new THREE.Vector3(this.center.x, this.center.y + this.renderRadius * (0.28 + 1.15 * lift), this.center.z);
  }

  dispose() {
    this.shaderMat.dispose();
    if (this.sparkGeo) {
      scene.remove(this.sparkMesh);
      this.sparkGeo.dispose();
      this.sparkMesh.material.dispose();
    }
  }
}

function targetCenterForSurface(surface) {
  if (surface === SurfaceKind.Land) return new THREE.Vector3(-116, 22, -58);
  if (surface === SurfaceKind.Air) return new THREE.Vector3(0, state.typeId === 'nuclear' ? 88 : 44, 0);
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
  const typeId = typeIdOverride || state.typeId;
  const spec = EXPLOSION_SPECS[typeId];
  const radius = radiusOverride !== null
    ? radiusOverride
    : (typeId === 'nuclear' ? evaluateNuclearState(state.tier, 0, surface).radiusM : state.radius);

  const inst = new VolumetricBlast({
    typeId,
    surface,
    center: point,
    radius,
    tier: state.tier,
    waveScale: state.waveScale,
    subCount: state.subCount,
    incomingDir: makeIncomingDir(),
    seed: Math.random() * 4096,
  });

  activeBlasts.push(inst);
  if (setPrimary) primaryBlast = inst;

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
    } else if (typeId !== 'cluster') {
      impactWaves.start(point.x, point.z, radius);
    }
  }
}

function launchInboundStrike(point, surface, clearPrevious = false) {
  if (clearPrevious) {
    for (const b of activeBlasts) b.dispose();
    activeBlasts.length = 0;
    for (const w of inboundWarheads) {
      scene.remove(w.line);
      scene.remove(w.head);
      w.line.geometry.dispose();
      w.line.material.dispose();
      w.head.geometry.dispose();
      w.head.material.dispose();
    }
    inboundWarheads.length = 0;
    nuclearWaves.length = 0;
    impactWaves.clear();
    primaryBlast = null;
  }

  if (!state.showApproach) {
    spawnDetonationImmediate(point, surface, null, null, true);
    return;
  }

  const dir = makeIncomingDir();
  const distStart = state.typeId === 'nuclear' ? 320 : 185;
  const start = point.clone().sub(dir.clone().multiplyScalar(distStart));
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

  inboundWarheads.push({ start, end: point.clone(), surface, elapsed: 0, duration, line, head });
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
// Smart Auto-Camera (Box3 Fit + Plume Follow + Wave Slice + Interruptible)
// ============================================================================
function computeOverviewGoal() {
  const origin = primaryBlast ? primaryBlast.center : targetCenterForSurface(state.surface);
  const spec = EXPLOSION_SPECS[state.typeId];
  const isNuc = state.typeId === 'nuclear';
  const estRenderR = primaryBlast
    ? primaryBlast.renderRadius
    : (isNuc ? evaluateNuclearState(state.tier, 0, state.surface).radiusM * 0.48 : state.radius * spec.visualScaleMultiplier * 0.65);
  const box = new THREE.Box3();
  const spanR = isNuc ? (145 + state.tier * 14) : Math.max(54, estRenderR * 1.45);
  const topH = isNuc ? (240 + state.tier * 16) : Math.max(66, estRenderR * 2.15);

  box.expandByPoint(new THREE.Vector3(origin.x - spanR, Math.max(0, origin.y), origin.z - spanR));
  box.expandByPoint(new THREE.Vector3(origin.x + spanR, origin.y + topH, origin.z + spanR));
  if (state.surface === SurfaceKind.Land && state.showCliff) {
    box.expandByPoint(cliff.group.position.clone().add(new THREE.Vector3(0, 24, 0)));
  }

  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  const fovRad = (camera.fov * Math.PI) / 180;
  const fitDist = Math.max(
    (size.y * 0.66) / Math.tan(fovRad * 0.5),
    (Math.hypot(size.x, size.z) * 0.48) / (Math.tan(fovRad * 0.5) * Math.max(0.35, camera.aspect))
  );

  const goalT = new THREE.Vector3(center.x * 0.25 + origin.x * 0.75, origin.y + topH * 0.38, center.z * 0.25 + origin.z * 0.75);
  const goalP = new THREE.Vector3(
    goalT.x + fitDist * 0.48,
    Math.max(20, origin.y + fitDist * 0.26),
    goalT.z + fitDist * 1.15
  );
  return { goalP, goalT };
}

function frameCamera(snap = false) {
  userInteracting = false;
  const origin = primaryBlast ? primaryBlast.center : targetCenterForSurface(state.surface);
  const isNuc = state.typeId === 'nuclear';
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
    desiredPos = focus.clone().add(new THREE.Vector3(span * 0.78, span * 0.12, span * 1.05));
    desiredPos.y = Math.max(14, desiredPos.y);
  } else {
    const span = (isNuc ? 210 : Math.max(54, state.radius * 3.0)) * aspectPad;
    desiredLook = origin.clone().add(new THREE.Vector3(0, isNuc ? 18 : 6, 0));
    desiredPos = origin.clone().add(new THREE.Vector3(span * 1.05, isNuc ? 18 : 9, span * 1.25));
  }

  if (snap) {
    camera.position.copy(desiredPos);
    controls.target.copy(desiredLook);
    controls.update();
    camGoalPos = null;
    camGoalTarget = null;
  } else {
    camGoalPos = desiredPos;
    camGoalTarget = desiredLook;
  }
}

// ============================================================================
// Sea Vertex Displacement & Foam Shading
// ============================================================================
const tmpNuc = { height: 0, slopeX: 0, slopeZ: 0, foam: 0, load: 0 };

function updateSeaMesh(timeSec) {
  const useWaves = state.showWaves;
  const hasNuc = nuclearWaves.length > 0;
  const hasImp = impactWaves.active();
  const windScale = clamp(state.windSpeed / 12.0, 0.25, 2.2);

  for (let i = 0; i < seaPos.count; i++) {
    const x = seaRestX[i], z = seaRestZ[i];
    // Multi-wave storm swell displacement damped smoothly far from origin
    const farDist = Math.abs(x) + Math.abs(z);
    const swellFade = farDist < 700 ? 1.0 : Math.max(0.0, 1.0 - (farDist - 700) / 1400);
    let h = (0.34 * Math.sin(0.048 * x + timeSec * 1.05) * Math.cos(0.041 * z - timeSec * 0.85) +
             0.18 * Math.sin(0.095 * (x - z * 0.82) + timeSec * 1.55)) * windScale * swellFade;
    let foam = 0, load = 0;

    if (useWaves && (hasNuc || hasImp)) {
      if (hasNuc) {
        tmpNuc.height = 0; tmpNuc.slopeX = 0; tmpNuc.slopeZ = 0; tmpNuc.foam = 0; tmpNuc.load = 0;
        for (let k = 0; k < nuclearWaves.length; k++) {
          const s = evaluateSeaNuclearWave(nuclearWaves[k], x, z);
          tmpNuc.height += s.height;
          tmpNuc.slopeX += s.slopeX;
          tmpNuc.slopeZ += s.slopeZ;
          if (s.foam > tmpNuc.foam) tmpNuc.foam = s.foam;
          if (s.load > tmpNuc.load) tmpNuc.load = s.load;
        }
        accumulateAndClampNuclearWaves(tmpNuc);
        h += tmpNuc.height;
        foam = tmpNuc.foam;
        load = tmpNuc.load;
      }
      if (hasImp) {
        const imp = impactWaves.evaluate(x, z);
        h += imp.height;
        if (imp.height > 0.14) {
          foam = Math.max(foam, clamp((imp.height - 0.14) / 0.85, 0, 0.92));
          load = Math.max(load, clamp(imp.height / 1.4, 0, 0.85));
        }
      }
    }

    seaPos.setY(i, h);
    seaFoam[i] = clamp(foam, 0, 1);
    seaWaveLoad[i] = clamp(load, 0, 1);
  }

  seaPos.needsUpdate = true;
  seaFoamAttr.needsUpdate = true;
  seaLoadAttr.needsUpdate = true;
  seaGeo.computeVertexNormals();
  seaWireMesh.visible = state.showWire;

  // Keep sky/ocean uniforms synced with camera & wind
  sharedSkyBlastUniforms.uTime.value = timeSec;
  sharedSkyBlastUniforms.uEye.value.copy(camera.position);
  seaMat.uniforms.uWindSpeed.value = state.windSpeed;

  // Float & pitch the reference destroyer on actual wave displacement & slopes
  const sx = shipTarget.position.x, sz = shipTarget.position.z;
  let shipH = (0.34 * Math.sin(0.048 * sx + timeSec * 1.05) * Math.cos(0.041 * sz - timeSec * 0.85) +
               0.18 * Math.sin(0.095 * (sx - sz * 0.82) + timeSec * 1.55)) * windScale;
  let sxSlope = 0, szSlope = 0;
  if (useWaves && (hasNuc || hasImp)) {
    if (hasNuc) {
      tmpNuc.height = 0; tmpNuc.slopeX = 0; tmpNuc.slopeZ = 0; tmpNuc.foam = 0; tmpNuc.load = 0;
      for (let k = 0; k < nuclearWaves.length; k++) {
        const s = evaluateSeaNuclearWave(nuclearWaves[k], sx, sz);
        tmpNuc.height += s.height;
        tmpNuc.slopeX += s.slopeX;
        tmpNuc.slopeZ += s.slopeZ;
      }
      accumulateAndClampNuclearWaves(tmpNuc);
      shipH += tmpNuc.height;
      sxSlope += tmpNuc.slopeX;
      szSlope += tmpNuc.slopeZ;
    }
    if (hasImp) {
      const imp = impactWaves.evaluate(sx, sz);
      shipH += imp.height;
      sxSlope += imp.slopeX;
      szSlope += imp.slopeZ;
    }
  }
  shipTarget.position.y = shipH;
  const heading = 0.62;
  const fwdSlope = Math.sin(heading) * sxSlope + Math.cos(heading) * szSlope;
  const rightSlope = Math.cos(heading) * sxSlope - Math.sin(heading) * szSlope;
  shipTarget.rotation.set(clamp(-fwdSlope * 0.65, -0.35, 0.35), heading, clamp(rightSlope * 0.75, -0.35, 0.35));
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
    const maxR = isNuc ? 260 : 120;
    const pts = sampleWaveCrossSection(nuclearWaves, impactWaves, origin.x, origin.z, maxR, 88);
    let maxAbs = 2.0;
    for (const p of pts) if (Math.abs(p.height) > maxAbs) maxAbs = Math.abs(p.height);
    const midY = H * 0.56, scaleY = (H * 0.40) / maxAbs;

    ctx.strokeStyle = 'rgba(148,163,184,0.25)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, midY); ctx.lineTo(W, midY); ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath(); ctx.moveTo(0, midY);
    for (let i = 0; i < pts.length; i++) ctx.lineTo((i / (pts.length - 1)) * W, midY - pts[i].height * scaleY);
    ctx.lineTo(W, midY); ctx.closePath();
    ctx.fillStyle = 'rgba(56,189,248,0.20)'; ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const x = (i / (pts.length - 1)) * W, y = midY - pts[i].height * scaleY;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.8; ctx.stroke();
    dom.chartWaveMax.textContent = `±${maxAbs.toFixed(1)} m`;
  }

  {
    const c = dom.chartEnv, ctx = c.getContext('2d'), W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    const spec = EXPLOSION_SPECS[state.typeId], T = spec.lifetimeSec, N = 64;

    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * T;
      const fl = smoothstep(0.01, 0.08, t) * (1 - smoothstep(spec.flameEndSec * 0.35, spec.flameEndSec, t));
      const x = (i / N) * W, y = H - 8 - fl * (H - 18);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 1.8; ctx.stroke();

    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * T;
      const sProg = clamp(t / Math.max(0.1, spec.shockMaxSec), 0, 1);
      const env = t <= spec.shockMaxSec ? Math.pow(1 - sProg, 0.7) * smoothstep(0.005, 0.04, t) : 0;
      const x = (i / N) * W, y = H - 8 - env * (H - 18);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#7dd3fc'; ctx.lineWidth = 1.4; ctx.stroke();

    const cx = clamp(age / T, 0, 1) * W;
    ctx.strokeStyle = 'rgba(255,255,255,0.65)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(cx, 4); ctx.lineTo(cx, H - 4); ctx.stroke();
    dom.chartEnvMax.textContent = isNuc
      ? `Shock ${Math.round(evaluateNuclearState(state.tier, age, state.surface).visibleShockRadiusM)} m`
      : `${spec.flameEndSec.toFixed(2)} s burn`;
  }
}

let lastMobHudMetrics = '0.0s · Wave 0m · 0.00 m';

function updateTelemetry() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const age = primaryBlast ? primaryBlast.age : 0;

  let phase = inboundWarheads.length ? 'INBOUND' : 'IDLE';
  if (primaryBlast && !primaryBlast.expired) {
    if (age < 0.22) phase = state.typeId === 'focused' ? 'PRECURSOR' : 'FLASH / CAVITY';
    else if (age < spec.flameEndSec) phase = state.typeId === 'focused' ? 'MACH LANCE' : 'FIREBALL & SHOCK';
    else if (age < spec.smokeFadeStartSec) phase = 'BUOYANT ASCENT';
    else phase = 'DISSIPATING';
  }
  dom.hudPhase.textContent = phase;
  dom.hudTime.textContent = `${age.toFixed(2)} / ${spec.lifetimeSec.toFixed(2)} s`;

  let maxFront = 0;
  for (const w of nuclearWaves) if (w.front > maxFront) maxFront = w.front;
  for (const w of impactWaves.waves) {
    const f = IMPACT_WAVE_CONSTANTS.speed * w.spatialScale * w.age;
    if (f > maxFront) maxFront = f;
  }
  dom.hudWfront.textContent = `${maxFront.toFixed(1)} m`;

  if (state.typeId === 'nuclear') {
    const ns = evaluateNuclearState(state.tier, age, state.surface);
    const centerSample = nuclearWaves[0]
      ? evaluateSeaNuclearWave(nuclearWaves[0], nuclearWaves[0].x, nuclearWaves[0].z).height
      : 0;
    dom.hudHeight.textContent = `${(Math.abs(centerSample) > 0.2 ? centerSample : (nuclearWaves[0]?.amplitude || 0)).toFixed(2)} m`;
    dom.hudShock.textContent = `${Math.round(ns.pressureFrontM)} m`;
  } else {
    const activeH = impactWaves.waves[0]
      ? impactWaves.evaluate(
          impactWaves.waves[0].x + IMPACT_WAVE_CONSTANTS.speed * impactWaves.waves[0].spatialScale * impactWaves.waves[0].age,
          impactWaves.waves[0].z
        ).height
      : 0;
    const shockR = age < spec.shockMaxSec
      ? spec.visualScaleMultiplier * state.radius * 0.65 * (0.22 + age * spec.shockSpeedRatio)
      : 0;
    dom.hudHeight.textContent = `${activeH.toFixed(2)} m`;
    dom.hudShock.textContent = shockR > 0 ? `${shockR.toFixed(0)} m` : '0 m';
  }
  dom.mobHudPhase.textContent = phase;
  lastMobHudMetrics = `${age.toFixed(1)}s · Wave ${maxFront.toFixed(0)}m · ${dom.hudHeight.textContent}`;
  dom.mobHudMetrics.textContent = state.manualTrigger
    ? `Tap sea/cliff · ${age.toFixed(1)}s · ${maxFront.toFixed(0)}m`
    : lastMobHudMetrics;
  drawCharts();
}

// ============================================================================
// UI Initialization & Event Bindings
// ============================================================================
const SHORT_ROLES = {
  thermobaric: '750 kg fuel-air pressure wave',
  he: '450 kg unitary HE · 5-lobe core',
  cluster: 'Cascading submunition salvo',
  incendiary: '280 kg slow thermal burn',
  focused: 'Tandem precursor + Mach lance',
  nuclear: '15 kt mushroom + 14 m sea wave',
};

const isMobileViewport = () => window.matchMedia('(max-width: 900px)').matches;

function setMobileParamsOpen(open) {
  dom.inspector.classList.toggle('mobile-open', open);
  document.body.classList.toggle('mobile-sheet-open', open);
  dom.btnParams.classList.toggle('active', open);
  dom.btnParams.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function syncCollapseLabel() {
  if (isMobileViewport()) {
    dom.btnCollapse.textContent = '✕ Done';
    dom.btnCollapse.title = 'Close parameters';
  } else {
    dom.btnCollapse.textContent = dom.inspector.classList.contains('collapsed') ? '+' : '−';
    dom.btnCollapse.title = 'Collapse / Expand';
  }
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
        resetPrimaryBlast();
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
    setMobileParamsOpen(false);
    positionTypeMenu();
    dom.typePortalMenu.hidden = false;
    dom.pickerBtn.setAttribute('aria-expanded', 'true');
  } else {
    closeTypeMenu();
  }
});
document.addEventListener('pointerdown', (e) => {
  if (!dom.typePortalMenu.hidden && !dom.typePortalMenu.contains(e.target) && !dom.pickerBtn.contains(e.target)) {
    closeTypeMenu();
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dom.typePortalMenu.hidden) closeTypeMenu();
});

function updatePauseBtn() {
  dom.btnPause.textContent = state.paused ? '▶' : '⏸';
  dom.btnPause.classList.toggle('active', state.paused);
}

function updateAimCursorState() {
  const aiming = state.manualTrigger || shiftHeld;
  dom.viewport.classList.toggle('aiming', aiming);
  dom.btnManual.classList.toggle('active', state.manualTrigger);
  dom.btnMobileAim.classList.toggle('active', state.manualTrigger);
  dom.fireLabel.textContent = state.manualTrigger ? 'Click-to-Detonate: On' : 'Click-to-Detonate: Off';
  dom.mobHudMetrics.textContent = state.manualTrigger ? 'Tap sea or cliff to strike' : lastMobHudMetrics;
  if (!aiming) {
    aimReticle.visible = false;
    aimPreviewLine.visible = false;
    dom.aimReadout.textContent = 'Shift + Click sea/cliff to strike';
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
  dom.ctrlSpeed.value = state.speed.toFixed(1);
  dom.valSpeed.textContent = `${state.speed.toFixed(1)}×`;
  dom.ctrlMobSpeed.value = state.speed.toFixed(1);
  dom.valMobSpeed.textContent = `${state.speed.toFixed(1)}×`;

  dom.ctrlWaves.checked = state.showWaves;
  dom.ctrlApproach.checked = state.showApproach;
  dom.ctrlWire.checked = state.showWire;
  dom.ctrlShock.checked = state.showShock;
  dom.ctrlCliff.checked = state.showCliff;
  cliff.group.visible = state.showCliff || state.surface === SurfaceKind.Land;
  shipTarget.visible = true;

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
  dom.cppTitle.textContent = `C++20 Integration · ${spec.name} (${surfLabel})`;
  dom.cppCode.textContent = buildCppSnippet();
  dom.cppBackdrop.hidden = false;
}

function closeCppModal() {
  dom.cppBackdrop.hidden = true;
}

function buildCppSnippet() {
  const surfNames = ['SurfaceKind::Sea', 'SurfaceKind::Land', 'SurfaceKind::Air'];
  const sName = surfNames[state.surface] || 'SurfaceKind::Sea';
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
  const enumMap = {
    he: 'ExplosionKind::HighExplosive',
    cluster: 'ExplosionKind::Cluster',
    incendiary: 'ExplosionKind::Incendiary',
    thermobaric: 'ExplosionKind::Thermobaric',
    focused: 'ExplosionKind::FocusedJet',
  };
  return `#include <shockwave/shockwave.hpp>

constexpr auto spec =
    shockwave::explosionSpec(shockwave::${enumMap[state.typeId]});

SeaImpactWaves impacts;
impacts.Start(hitX, hitZ, /*blastRadius=*/${state.radius.toFixed(1)}f);
impacts.Advance(dt);

const auto ripple = impacts.Evaluate(queryX, queryZ);`;
}

// Event Listeners
for (const b of dom.surfBtns) {
  b.addEventListener('click', () => { state.surface = Number(b.dataset.surf); syncUI(); resetPrimaryBlast(); });
}
for (const b of dom.camBtns) {
  b.addEventListener('click', () => { state.camMode = b.dataset.cam; syncUI(); frameCamera(false); });
}
dom.btnReplay.addEventListener('click', resetPrimaryBlast);
dom.btnPause.addEventListener('click', () => { state.paused = !state.paused; updatePauseBtn(); });
dom.btnParams.addEventListener('click', (e) => {
  e.stopPropagation();
  closeTypeMenu();
  setMobileParamsOpen(!dom.inspector.classList.contains('mobile-open'));
});
dom.btnCollapse.addEventListener('click', () => {
  if (isMobileViewport()) {
    setMobileParamsOpen(false);
    return;
  }
  dom.inspector.classList.toggle('collapsed');
  syncCollapseLabel();
});
syncCollapseLabel();
dom.btnReset.addEventListener('click', () => { Object.assign(state, DEFAULT_PARAMS); syncUI(); resetPrimaryBlast(); });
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
dom.ctrlWind.addEventListener('input', () => { state.windSpeed = Number(dom.ctrlWind.value); syncUI(); });
dom.ctrlWaves.addEventListener('change', () => { state.showWaves = dom.ctrlWaves.checked; syncUI(); });
dom.ctrlApproach.addEventListener('change', () => { state.showApproach = dom.ctrlApproach.checked; syncUI(); });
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

  if (cliff.group.visible) {
    const cliffHits = raycaster.intersectObjects([cliff.deckMesh, cliff.cliffMesh], false);
    if (cliffHits.length > 0 && cliffHits[0].point.y > 1.2) {
      return { point: cliffHits[0].point.clone(), surface: SurfaceKind.Land };
    }
  }
  const seaHits = raycaster.intersectObject(seaMesh, false);
  if (seaHits.length > 0) {
    const pt = seaHits[0].point.clone();
    pt.y = 0;
    return { point: pt, surface: SurfaceKind.Sea };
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
    dom.aimReadout.textContent = 'Move cursor over water or coastal cliff · Click to strike';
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

  const surfLabel = hit.surface === SurfaceKind.Land ? 'Land Cliff' : 'Sea';
  dom.aimReadout.textContent = `${surfLabel} (${hit.point.x.toFixed(0)}, ${hit.point.z.toFixed(0)}) m · R ${Math.round(ringR)} m · Click to Detonate`;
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
  dom.aimReadout.textContent = `Strike inbound -> (${hit.point.x.toFixed(0)}, ${hit.point.z.toFixed(0)}) m`;
});

window.addEventListener('resize', () => {
  if (!isMobileViewport()) setMobileParamsOpen(false);
  syncCollapseLabel();
  if (!dom.typePortalMenu.hidden) positionTypeMenu();
  const w = dom.viewport.clientWidth, h = dom.viewport.clientHeight;
  if (w > 0 && h > 0) {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    sceneRT.dispose();
    sceneRT = createSceneTarget();
    blitMat.uniforms.uSceneTex.value = sceneRT.texture;
  }
});

// ============================================================================
// Main Frame Loop (Depth-Aware RenderTarget -> Blit -> Volumetric Raymarch)
// ============================================================================
let lastTs = performance.now();
const tmpInvVP = new THREE.Matrix4();
const tmpViewport = new THREE.Vector2();
let externalCaptureMode = false;

function stepAndRender(rawDt, dt) {
  simClock += dt;

  // Smart auto-camera update unless user manually took over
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

  // Advance inbound warhead tracers
  if (dt > 0) {
    for (let i = inboundWarheads.length - 1; i >= 0; i--) {
      const w = inboundWarheads[i];
      w.elapsed += dt;
      const u = clamp(w.elapsed / w.duration, 0, 1);
      const pos = w.start.clone().lerp(w.end, u);
      const tail = w.start.clone().lerp(w.end, Math.max(0, u - 0.35));
      w.line.geometry.setFromPoints([tail, pos]);
      w.head.position.copy(pos);
      if (u >= 1) {
        scene.remove(w.line); scene.remove(w.head);
        w.line.geometry.dispose(); w.line.material.dispose();
        w.head.geometry.dispose(); w.head.material.dispose();
        inboundWarheads.splice(i, 1);
        spawnDetonationImmediate(w.end, w.surface, null, null, true);
      }
    }

    for (let i = nuclearWaves.length - 1; i >= 0; i--) {
      nuclearWaves[i].advance(dt);
      if (!nuclearWaves[i].active) nuclearWaves.splice(i, 1);
    }
    impactWaves.advance(dt);
  }

  camera.updateMatrixWorld();
  tmpInvVP.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
  renderer.getDrawingBufferSize(tmpViewport);

  let brightLight = 0;
  let oceanBlastIntensity = 0;
  let oceanBlastRadius = 60.0;
  for (let i = activeBlasts.length - 1; i >= 0; i--) {
    const b = activeBlasts[i];
    b.update(dt, tmpInvVP, tmpViewport);
    if (b.expired) {
      if (primaryBlast === b) primaryBlast = activeBlasts[i - 1] || null;
      activeBlasts.splice(i, 1);
    } else if (b === primaryBlast) {
      const fadeIn = smoothstep(0.0, 0.08, b.age);
      const fadeOut = 1 - smoothstep(b.spec.flameEndSec * 0.25, b.spec.flameEndSec * 1.15, b.age);
      const fade = fadeIn * fadeOut;
      const isNuc = b.typeId === 'nuclear';
      const isFocused = b.typeId === 'focused';
      brightLight = Math.max(brightLight, fade * (isNuc ? 10.5 : isFocused ? 7.0 : 5.5));
      oceanBlastIntensity = Math.max(oceanBlastIntensity, fade * (isNuc ? 2.65 : isFocused ? 1.85 : 1.75));
      oceanBlastRadius = b.renderRadius;
      sharedSkyBlastUniforms.uBlastPos.value.copy(b.center);
      if (isFocused) {
        sharedSkyBlastUniforms.uBlastColor.value.setRGB(0.65, 0.80, 1.0);
        blastPointLight.color.set('#bae6fd');
      } else {
        sharedSkyBlastUniforms.uBlastColor.value.setRGB(1.0, 0.44, 0.06);
        blastPointLight.color.set('#ff8f22');
      }
      oceanBlastIntensity = Math.max(oceanBlastIntensity, fade * (isNuc ? 2.15 : isFocused ? 1.55 : 1.65));
      blastPointLight.position.copy(b.center).add(new THREE.Vector3(0, b.renderRadius * 0.48, 0));
    }
  }
  blastPointLight.intensity = brightLight;
  sharedSkyBlastUniforms.uBlastIntensity.value = oceanBlastIntensity;
  seaMat.uniforms.uBlastRadius.value = oceanBlastRadius;

  if (!state.paused && !externalCaptureMode && activeBlasts.length === 0 && inboundWarheads.length === 0) {
    launchInboundStrike(targetCenterForSurface(state.surface), state.surface, true);
  }

  updateSeaMesh(simClock);
  updateTelemetry();

  // Pass 1: Render opaque ocean / cliff / ship / sky / sparks into Depth-backed RenderTarget
  renderer.setRenderTarget(sceneRT);
  renderer.clear();
  renderer.render(scene, camera);

  // Pass 2: Blit scene onto screen
  renderer.setRenderTarget(null);
  renderer.clear();
  volumeScene.children.length = 0;
  volumeScene.add(blitMesh);
  renderer.render(volumeScene, orthoCam);

  // Pass 3: Sort & composite active volumetric raymarched blasts back-to-front with real DepthTexture occlusion
  if (activeBlasts.length > 0) {
    const sorted = [...activeBlasts].sort(
      (a, b) => camera.position.distanceToSquared(b.center) - camera.position.distanceToSquared(a.center)
    );
    volumeScene.children.length = 0;
    for (const b of sorted) volumeScene.add(b.volumeMesh);
    renderer.render(volumeScene, orthoCam);
  }
}

function animate(now) {
  requestAnimationFrame(animate);
  if (externalCaptureMode) return;
  const rawDt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
  lastTs = now;
  const dt = state.paused ? 0 : rawDt * state.speed;
  stepAndRender(rawDt, dt);
}

// Deterministic capture helper for frame-exact screenshots & 30fps video recording
window.__shockwave = {
  setCaptureMode(enabled) {
    externalCaptureMode = !!enabled;
  },
  configure(opts = {}) {
    Object.assign(state, opts);
    syncUI();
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
  setCamera(pos, target) {
    userInteracting = true;
    camGoalPos = null;
    camGoalTarget = null;
    camera.position.set(pos[0], pos[1], pos[2]);
    controls.target.set(target[0], target[1], target[2]);
    controls.update();
  },
  step(dt) {
    const steps = Math.max(1, Math.ceil(Math.abs(dt) / 0.05));
    if (dt <= 0) {
      stepAndRender(0.016, 0);
      return;
    }
    const sub = dt / steps;
    for (let i = 0; i < steps - 1; i++) {
      // Advance physics without redundant intermediate GPU renders
      simClock += sub;
      for (let j = nuclearWaves.length - 1; j >= 0; j--) {
        nuclearWaves[j].advance(sub);
        if (!nuclearWaves[j].active) nuclearWaves.splice(j, 1);
      }
      impactWaves.advance(sub);
      for (const b of activeBlasts) b.age += sub;
    }
    stepAndRender(sub, sub);
  },
  getState() {
    return {
      simClock,
      age: primaryBlast ? primaryBlast.age : 0,
      typeId: state.typeId,
      waves: nuclearWaves.length,
      impacts: impactWaves.waves.length,
      shipY: shipTarget.position.y,
    };
  },
};

renderTypeButtons();
syncUI();
resetPrimaryBlast();
requestAnimationFrame(animate);

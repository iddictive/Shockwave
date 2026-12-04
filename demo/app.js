import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  EXPLOSION_SPECS,
  IMPACT_WAVE_CONSTANTS,
  NUCLEAR_WAVE_CONSTANTS,
  SeaImpactWaves,
  SeaNuclearWave,
  SurfaceKind,
  TANDEM_DELAY,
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

// ============================================================================
// State & Presets
// ============================================================================
const ORDER = ['nuclear', 'he', 'cluster', 'incendiary', 'thermobaric', 'focused'];
const DEFAULT_PARAMS = {
  typeId: 'nuclear',
  surface: SurfaceKind.Sea,
  tier: 1,
  waveScale: 1.0,
  radius: 18,
  subCount: 8,
  pitchDeg: 52,
  windSpeed: 12,
  speed: 1.0,
  showWaves: true,
  showWire: false,
  showShock: true,
  showCliff: true,
  camMode: 'overview',
  manualTrigger: false,
  paused: false,
};

const state = { ...DEFAULT_PARAMS };

const dom = {
  viewport: document.getElementById('viewport'),
  typeGrid: document.getElementById('type-grid'),
  typeRole: document.getElementById('type-role'),
  surfBtns: [...document.querySelectorAll('.surf-btn')],
  camBtns: [...document.querySelectorAll('[data-cam]')],
  btnReplay: document.getElementById('btn-replay'),
  btnPause: document.getElementById('btn-pause'),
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
  chartWave: document.getElementById('chart-wave'),
  chartEnv: document.getElementById('chart-env'),
  chartWaveMax: document.getElementById('chart-wave-max'),
  chartEnvMax: document.getElementById('chart-env-max'),
};

// ============================================================================
// Three.js Scene & Lighting
// ============================================================================
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(dom.viewport.clientWidth, dom.viewport.clientHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
dom.viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#090e18');
scene.fog = new THREE.FogExp2('#090e18', 0.00085);

const camera = new THREE.PerspectiveCamera(48, dom.viewport.clientWidth / dom.viewport.clientHeight, 0.5, 4500);
camera.position.set(220, 125, 290);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxPolarAngle = Math.PI * 0.492;
controls.minDistance = 12;
controls.maxDistance = 1400;
controls.target.set(0, 24, 0);

const hemiLight = new THREE.HemisphereLight('#94b8e6', '#101827', 0.72);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight('#fff3e0', 1.45);
sunLight.position.set(-180, 320, -120);
scene.add(sunLight);

const rimLight = new THREE.DirectionalLight('#38bdf8', 0.45);
rimLight.position.set(220, 90, 240);
scene.add(rimLight);

const blastPointLight = new THREE.PointLight('#ff9e44', 0, 900, 1.4);
blastPointLight.position.set(0, 25, 0);
scene.add(blastPointLight);

// ============================================================================
// Dynamic Displaced 3D Ocean Surface + Reference Rings + Coastal Cliff
// ============================================================================
const SEA_SIZE = 720;
const SEA_SEG = 136;
const seaGeo = new THREE.PlaneGeometry(SEA_SIZE, SEA_SIZE, SEA_SEG, SEA_SEG);
seaGeo.rotateX(-Math.PI / 2);

const seaPos = seaGeo.attributes.position;
const seaRestX = new Float32Array(seaPos.count);
const seaRestZ = new Float32Array(seaPos.count);
const seaColors = new Float32Array(seaPos.count * 3);
for (let i = 0; i < seaPos.count; i++) {
  seaRestX[i] = seaPos.getX(i);
  seaRestZ[i] = seaPos.getZ(i);
  seaColors[i * 3] = 0.04;
  seaColors[i * 3 + 1] = 0.14;
  seaColors[i * 3 + 2] = 0.25;
}
seaGeo.setAttribute('color', new THREE.BufferAttribute(seaColors, 3));

const seaMat = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.26,
  metalness: 0.34,
});
const seaMesh = new THREE.Mesh(seaGeo, seaMat);
seaMesh.receiveShadow = true;
scene.add(seaMesh);

const seaWireMat = new THREE.MeshBasicMaterial({
  color: '#38bdf8',
  wireframe: true,
  transparent: true,
  opacity: 0.22,
  depthWrite: false,
});
const seaWireMesh = new THREE.Mesh(seaGeo, seaWireMat);
seaWireMesh.position.y = 0.14;
seaWireMesh.visible = false;
seaWireMesh.renderOrder = 1;
scene.add(seaWireMesh);

// Subtle range reference rings on ocean surface
const ringGroup = new THREE.Group();
for (const r of [60, 140, 240, 340]) {
  const ringGeo = new THREE.RingGeometry(r - 0.55, r + 0.55, 112);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: r === 140 ? 0.16 : 0.08,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const m = new THREE.Mesh(ringGeo, ringMat);
  m.position.y = 0.22;
  m.renderOrder = 2;
  ringGroup.add(m);
}
scene.add(ringGroup);

// Stylized coastal island cliff for Land Cliff impacts & raycasting
function buildCliffIsland() {
  const group = new THREE.Group();
  const baseGeo = new THREE.CylinderGeometry(34, 62, 28, 12, 4);
  const pos = baseGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const n = 0.86 + 0.18 * Math.sin(ang * 3 + 0.7) + 0.11 * Math.cos(ang * 5 - 1.1);
    const plateauFlatten = y > 11 ? 1.0 : n;
    pos.setXYZ(i, x * plateauFlatten, y, z * plateauFlatten);
  }
  baseGeo.computeVertexNormals();
  const rockMat = new THREE.MeshStandardMaterial({
    color: '#2b3445',
    roughness: 0.88,
    metalness: 0.08,
    flatShading: true,
  });
  const cliffMesh = new THREE.Mesh(baseGeo, rockMat);
  cliffMesh.position.y = 10;
  group.add(cliffMesh);

  // Flat impact deck marker on top
  const deckGeo = new THREE.CylinderGeometry(28, 30, 1.6, 12);
  const deckMat = new THREE.MeshStandardMaterial({
    color: '#374151',
    roughness: 0.92,
    metalness: 0.04,
    flatShading: true,
  });
  const deckMesh = new THREE.Mesh(deckGeo, deckMat);
  deckMesh.position.y = 24.0;
  group.add(deckMesh);

  // Target beacon pad
  const padGeo = new THREE.RingGeometry(4.5, 6.2, 32);
  padGeo.rotateX(-Math.PI / 2);
  const padMat = new THREE.MeshBasicMaterial({
    color: '#fb923c',
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const padMesh = new THREE.Mesh(padGeo, padMat);
  padMesh.position.y = 24.9;
  padMesh.renderOrder = 3;
  group.add(padMesh);

  group.position.set(-78, 0, -28);
  return { group, cliffMesh, deckMesh };
}
const cliff = buildCliffIsland();
scene.add(cliff.group);

// Reference frigate target silhouette for scale context (120m length)
function buildReferenceVessel() {
  const g = new THREE.Group();
  const hullGeo = new THREE.BoxGeometry(10, 4.5, 52);
  const hullMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.65, metalness: 0.28 });
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = 1.6;
  const bridgeGeo = new THREE.BoxGeometry(6.5, 6.5, 13);
  const bridge = new THREE.Mesh(bridgeGeo, hullMat);
  bridge.position.set(0, 6.0, -4);
  const mastGeo = new THREE.CylinderGeometry(0.35, 0.7, 9, 6);
  const mast = new THREE.Mesh(mastGeo, hullMat);
  mast.position.set(0, 12.5, -5);
  g.add(hull, bridge, mast);
  g.position.set(78, 0, -34);
  g.rotation.y = 0.55;
  return g;
}
const shipTarget = buildReferenceVessel();
scene.add(shipTarget);

// Shared Pooled Unit Geometries for Zero-Leak Instancing
const UNIT_PUFF_GEO = new THREE.IcosahedronGeometry(1, 2);
const UNIT_SPHERE_GEO = new THREE.SphereGeometry(1, 32, 20);
const UNIT_TORUS_GEO = new THREE.TorusGeometry(1, 0.36, 14, 36);
const UNIT_RING_GEO = new THREE.RingGeometry(0.84, 1.0, 64);
UNIT_RING_GEO.rotateX(-Math.PI / 2);
const UNIT_CONE_GEO = new THREE.ConeGeometry(1, 1, 20, 1, true);
UNIT_CONE_GEO.translate(0, 0.5, 0);

// ============================================================================
// Active Physics Waves & Visual Blast Instances
// ============================================================================
const nuclearWaves = [];
const impactWaves = new SeaImpactWaves();
const activeBlasts = [];
let primaryBlast = null;
let simClock = 0;

function seedRand(seed) {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

class BlastInstance {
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

    this.root = new THREE.Group();
    this.root.position.copy(this.center);
    scene.add(this.root);

    this.puffs = [];
    this.firePuffs = [];
    this.subBursts = [];
    this.sparksData = null;
    this.sparkGeo = null;
    this.sparkMesh = null;
    this.shockMesh = null;
    this.shockMesh2 = null;
    this.groundRing = null;
    this.flashMesh = null;
    this.jetGroup = null;

    this.buildVisuals();
  }

  makeMat(colorHex, emissiveHex, opacity = 1, additive = false) {
    return new THREE.MeshStandardMaterial({
      color: colorHex,
      emissive: emissiveHex,
      emissiveIntensity: emissiveHex === '#000000' ? 0 : 1.5,
      roughness: 0.85,
      metalness: 0.02,
      transparent: true,
      opacity,
      depthWrite: !additive && opacity > 0.72,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
  }

  addPuff(list, cfg) {
    const mat = this.makeMat(cfg.color, cfg.emissive || '#000000', cfg.opacity ?? 0.9, cfg.additive ?? false);
    const mesh = new THREE.Mesh(UNIT_PUFF_GEO, mat);
    this.root.add(mesh);
    list.push({ mesh, mat, ...cfg });
  }

  buildVisuals() {
    const water = this.surface === SurfaceKind.Sea;
    const air = this.surface === SurfaceKind.Air;
    const isNuc = this.typeId === 'nuclear';
    const isCluster = this.typeId === 'cluster';
    const isIncend = this.typeId === 'incendiary';
    const isThermo = this.typeId === 'thermobaric';
    const isFocused = this.typeId === 'focused';

    // Flash core
    const flashMat = new THREE.MeshBasicMaterial({
      color: isFocused ? '#c4f1ff' : isNuc ? '#fff7d6' : '#ffecd2',
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashMesh = new THREE.Mesh(UNIT_SPHERE_GEO, flashMat);
    this.root.add(this.flashMesh);

    // Spherical Condensation Shock Dome
    const domeMat = new THREE.MeshBasicMaterial({
      color: water ? '#bae6fd' : '#e7e5e4',
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.shockMesh = new THREE.Mesh(UNIT_SPHERE_GEO, domeMat);
    this.shockMesh.renderOrder = 6;
    this.root.add(this.shockMesh);

    if (isThermo || isNuc) {
      const dome2Mat = new THREE.MeshBasicMaterial({
        color: isThermo ? '#fed7aa' : '#e0f2fe',
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      this.shockMesh2 = new THREE.Mesh(UNIT_SPHERE_GEO, dome2Mat);
      this.shockMesh2.renderOrder = 6;
      this.root.add(this.shockMesh2);
    }

    // Ground/Water Skirt Pressure Ring
    if (!air && !isFocused) {
      const ringMat = new THREE.MeshBasicMaterial({
        color: water ? '#e0f2fe' : '#d6c7b2',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      this.groundRing = new THREE.Mesh(UNIT_RING_GEO, ringMat);
      this.groundRing.position.y = 0.6;
      this.groundRing.renderOrder = 5;
      this.root.add(this.groundRing);
    }

    if (isNuc) {
      // Stem puffs (10 rising column nodes)
      for (let i = 0; i < 10; i++) {
        const ang = i * 2.39996 + this.seed;
        this.addPuff(this.puffs, {
          role: 'stem',
          frac: i / 9,
          ang,
          wobble: 0.15 + 0.25 * seedRand(this.seed + i),
          color: '#3f3b3a',
          emissive: '#9a3412',
          opacity: 0.9,
        });
      }
      // Toroidal mushroom cap puffs (14 ring + 6 crown)
      for (let i = 0; i < 14; i++) {
        const ang = (i / 14) * Math.PI * 2 + this.seed * 0.4;
        this.addPuff(this.puffs, {
          role: 'capRing',
          ang,
          layer: i % 2,
          color: '#524c48',
          emissive: '#ea580c',
          opacity: 0.92,
        });
      }
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + 0.5;
        this.addPuff(this.puffs, {
          role: 'capCrown',
          ang,
          distFrac: i === 0 ? 0 : 0.48,
          color: '#78716c',
          emissive: '#c2410c',
          opacity: 0.9,
        });
      }
      // Skirt collar at sea/ground contact
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        this.addPuff(this.puffs, {
          role: 'skirt',
          ang,
          color: water ? '#cbd5e1' : '#a89984',
          emissive: '#000000',
          opacity: 0.55,
        });
      }
      // Central incandescent fireball core lobes
      for (let i = 0; i < 4; i++) {
        this.addPuff(this.firePuffs, {
          role: 'nucFire',
          ang: i * 1.6,
          color: '#fff7ed',
          emissive: '#fb923c',
          opacity: 0.96,
        });
      }
      return;
    }

    if (isFocused) {
      this.jetGroup = new THREE.Group();
      // Align -Z / +Y of cone with reversed incoming vector (explosive ejection outward from impact point)
      const ejectDir = this.incomingDir.clone().negate();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), ejectDir);
      this.jetGroup.quaternion.copy(quat);

      // Core plasma lance + copper outer sheath + Mach diamond rings
      const lanceMat = new THREE.MeshBasicMaterial({
        color: '#e0f2fe',
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sheathMat = new THREE.MeshBasicMaterial({
        color: '#f97316',
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const lance = new THREE.Mesh(UNIT_CONE_GEO, lanceMat);
      const sheath = new THREE.Mesh(UNIT_CONE_GEO, sheathMat);
      this.jetGroup.add(lance, sheath);

      const diamonds = [];
      for (let i = 0; i < 5; i++) {
        const dm = new THREE.MeshBasicMaterial({
          color: '#7dd3fc',
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const node = new THREE.Mesh(UNIT_SPHERE_GEO, dm);
        this.jetGroup.add(node);
        diamonds.push({ mesh: node, mat: dm, idx: i });
      }
      this.root.add(this.jetGroup);
      this.jetParts = { lance, lanceMat, sheath, sheathMat, diamonds, ejectDir };

      // Venting directional smoke column
      for (let i = 0; i < 6; i++) {
        this.addPuff(this.puffs, {
          role: 'jetSmoke',
          frac: i / 5,
          ang: i * 2.1,
          color: water ? '#64748b' : '#57534e',
          emissive: '#9a3412',
          opacity: 0.85,
        });
      }
      this.buildSparks(32, true);
      return;
    }

    if (isCluster) {
      // Parent airburst dispenser flash + N staggered submunitions
      this.addPuff(this.firePuffs, {
        role: 'dispenser',
        ang: 0,
        color: '#fef3c7',
        emissive: '#f59e0b',
        opacity: 0.9,
      });
      for (let i = 0; i < this.subCount; i++) {
        const golden = i * 2.39996 + this.seed;
        const distFrac = 0.25 + 0.75 * Math.sqrt((i + 0.5) / this.subCount);
        const rad = this.radius * 2.2 * distFrac;
        const ox = Math.cos(golden) * rad;
        const oz = Math.sin(golden) * rad;
        const delay = 0.08 + i * 0.055;

        const fireMat = this.makeMat('#ffedd5', '#f97316', 0.95);
        const smokeMat = this.makeMat(water ? '#64748b' : '#57534e', '#7c2d12', 0.88);
        const fireM = new THREE.Mesh(UNIT_PUFF_GEO, fireMat);
        const smokeM = new THREE.Mesh(UNIT_PUFF_GEO, smokeMat);
        const tracerMat = new THREE.LineBasicMaterial({ color: '#fde68a', transparent: true, opacity: 0.8 });
        const tracerGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(ox * 0.25, air ? 0 : 42, oz * 0.25),
          new THREE.Vector3(ox, 0, oz),
        ]);
        const tracer = new THREE.Line(tracerGeo, tracerMat);
        this.root.add(fireM, smokeM, tracer);
        this.subBursts.push({ ox, oz, delay, fireM, fireMat, smokeM, smokeMat, tracer, tracerMat, spawnedWave: false });
      }
      this.buildSparks(26, false);
      return;
    }

    // HE, Incendiary, Thermobaric volumetric multi-lobe flame + smoke plume
    const fireCount = isIncend || isThermo ? 5 : 4;
    for (let i = 0; i < fireCount; i++) {
      this.addPuff(this.firePuffs, {
        role: 'fire',
        idx: i,
        ang: (i / fireCount) * Math.PI * 2 + this.seed,
        color: isThermo ? '#fffbeb' : isIncend ? '#fef3c7' : '#ffedd5',
        emissive: isThermo ? '#fb923c' : isIncend ? '#ef4444' : '#f97316',
        opacity: 0.95,
      });
    }
    const smokeCount = isThermo ? 8 : 6;
    for (let i = 0; i < smokeCount; i++) {
      this.addPuff(this.puffs, {
        role: 'smoke',
        idx: i,
        frac: i / Math.max(1, smokeCount - 1),
        ang: i * 2.1 + this.seed,
        color: isIncend ? '#1c1917' : water ? '#64748b' : '#5c5346',
        emissive: isIncend ? '#9a3412' : '#7c2d12',
        opacity: 0.88,
      });
    }
    if (isIncend || isThermo) {
      this.buildSparks(isIncend ? 34 : 18, false);
    }
  }

  buildSparks(count, jetMode) {
    this.sparksData = [];
    const positions = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const a = seedRand(this.seed + i * 3.1) * Math.PI * 2;
      const b = seedRand(this.seed + i * 7.7);
      const speedScale = (this.typeId === 'incendiary' ? 0.85 : jetMode ? 1.85 : 1.05) * this.radius * 2.2;
      const speed = (0.55 + 1.15 * seedRand(this.seed + i * 5.3)) * speedScale;
      let dir;
      if (jetMode && this.jetParts) {
        const spread = 0.45 * (1 - b * 0.6);
        dir = this.jetParts.ejectDir
          .clone()
          .add(new THREE.Vector3(Math.cos(a) * spread, Math.sin(a) * spread * 0.4, Math.sin(a) * spread))
          .normalize();
      } else {
        const up = this.surface === SurfaceKind.Air ? b * 2 - 1 : 0.22 + 0.78 * b;
        const horiz = Math.sqrt(Math.max(0, 1 - up * up));
        dir = new THREE.Vector3(Math.cos(a) * horiz, up, Math.sin(a) * horiz);
      }
      this.sparksData.push({
        vx: dir.x * speed,
        vy: dir.y * speed,
        vz: dir.z * speed,
        delay: seedRand(this.seed + i * 1.9) * 0.06,
        lifetime: (this.typeId === 'incendiary' ? 0.75 + 0.9 * b : 0.35 + 0.5 * b),
        drag: this.typeId === 'incendiary' ? 0.9 : 1.5,
      });
    }
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: jetMode ? '#bae6fd' : '#fdba74',
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.LineSegments(this.sparkGeo, mat);
    this.root.add(this.sparkMesh);
  }

  updateSparks(age) {
    if (!this.sparksData || !this.sparkGeo) return;
    const posAttr = this.sparkGeo.attributes.position;
    const grav = -24.0;
    let anyAlive = false;
    for (let i = 0; i < this.sparksData.length; i++) {
      const sp = this.sparksData[i];
      const t = age - sp.delay;
      if (t <= 0 || t >= sp.lifetime) {
        posAttr.setXYZ(i * 2, 0, -999, 0);
        posAttr.setXYZ(i * 2 + 1, 0, -999, 0);
        continue;
      }
      anyAlive = true;
      const travel = (1 - Math.exp(-sp.drag * t)) / sp.drag;
      const decay = Math.exp(-sp.drag * t);
      const px = sp.vx * travel;
      const py = sp.vy * travel + 0.5 * grav * t * t;
      const pz = sp.vz * travel;
      if (this.surface !== SurfaceKind.Air && py < 0.1) {
        posAttr.setXYZ(i * 2, 0, -999, 0);
        posAttr.setXYZ(i * 2 + 1, 0, -999, 0);
        continue;
      }
      const vx = sp.vx * decay;
      const vy = sp.vy * decay + grav * t;
      const vz = sp.vz * decay;
      const streak = 0.045;
      posAttr.setXYZ(i * 2, px - vx * streak, py - vy * streak, pz - vz * streak);
      posAttr.setXYZ(i * 2 + 1, px, py, pz);
    }
    posAttr.needsUpdate = true;
    this.sparkMesh.visible = anyAlive;
  }

  update(dt, windVec) {
    this.age += dt;
    if (this.age >= this.life) {
      this.expired = true;
      this.dispose();
      return;
    }

    const age = this.age;
    const scaleMult = this.spec.visualScaleMultiplier;
    const visualR = this.typeId === 'nuclear' ? this.radius : this.radius * scaleMult * 0.55;

    // Flash pulse
    const flashFade = 1 - smoothstep(0.02, this.typeId === 'nuclear' ? 0.55 : 0.18, age);
    this.flashMesh.visible = flashFade > 0.01;
    if (this.flashMesh.visible) {
      const fR = visualR * (this.typeId === 'nuclear' ? 0.55 + age * 1.4 : 0.48 + age * 2.1);
      this.flashMesh.scale.setScalar(fR);
      this.flashMesh.position.y = this.surface === SurfaceKind.Air ? 0 : fR * 0.42;
      this.flashMesh.material.opacity = flashFade * 0.92;
    }

    // Shock dome update
    if (this.shockMesh) {
      const showDome = state.showShock;
      if (this.typeId === 'nuclear') {
        const ns = evaluateNuclearState(this.tier, age, this.surface);
        const shockProg = clamp(age / 3.8, 0, 1);
        const alpha = showDome ? (1 - smoothstep(0.45, 3.6, age)) * smoothstep(0.02, 0.14, age) * 0.34 : 0;
        this.shockMesh.visible = alpha > 0.005;
        if (this.shockMesh.visible) {
          const r = 24 + ns.pressureFrontM * 0.38;
          this.shockMesh.scale.set(r, r * (this.surface === SurfaceKind.Air ? 1 : 0.86), r);
          this.shockMesh.material.opacity = alpha * (1 - 0.35 * shockProg);
        }
        if (this.shockMesh2) {
          const alpha2 = showDome ? (1 - smoothstep(0.8, 4.4, age)) * smoothstep(0.15, 0.45, age) * 0.22 : 0;
          this.shockMesh2.visible = alpha2 > 0.005;
          if (this.shockMesh2.visible) {
            const bellR = ns.radiusM * (0.45 + 1.35 * smoothstep(0.15, 3.8, age));
            this.shockMesh2.position.y = ns.radiusM * ns.stemRiseRatio * 0.62;
            this.shockMesh2.scale.set(bellR, bellR * 0.52, bellR);
            this.shockMesh2.material.opacity = alpha2;
          }
        }
        if (this.groundRing) {
          const ringAlpha = showDome ? (1 - smoothstep(1.2, 5.2, age)) * smoothstep(0.02, 0.16, age) * 0.58 : 0;
          this.groundRing.visible = ringAlpha > 0.005;
          if (this.groundRing.visible) {
            const rr = 30 + ns.pressureFrontM * 0.42;
            this.groundRing.scale.set(rr, 1, rr);
            this.groundRing.material.opacity = ringAlpha;
          }
        }
      } else {
        const sMax = this.spec.shockMaxSec * 1.4;
        const speed = this.spec.shockSpeedRatio * visualR * 1.9;
        const alpha = showDome && age < sMax ? (1 - smoothstep(0.08, sMax, age)) * smoothstep(0.008, 0.05, age) * (this.typeId === 'thermobaric' ? 0.38 : 0.22) : 0;
        this.shockMesh.visible = alpha > 0.004;
        if (this.shockMesh.visible) {
          const sr = visualR * 0.25 + age * speed;
          this.shockMesh.scale.set(sr, sr * (this.surface === SurfaceKind.Air ? 1 : 0.82), sr);
          this.shockMesh.material.opacity = alpha;
        }
        if (this.shockMesh2) {
          const dAge = age - 0.09;
          const alpha2 = showDome && dAge > 0 && dAge < sMax * 1.2 ? (1 - smoothstep(0.1, sMax * 1.2, dAge)) * smoothstep(0.01, 0.06, dAge) * 0.32 : 0;
          this.shockMesh2.visible = alpha2 > 0.004;
          if (this.shockMesh2.visible) {
            const sr2 = visualR * 0.32 + dAge * speed * 1.15;
            this.shockMesh2.scale.set(sr2, sr2 * 0.88, sr2);
            this.shockMesh2.material.opacity = alpha2;
          }
        }
        if (this.groundRing) {
          const ringAlpha = showDome && age < sMax * 1.15 ? (1 - smoothstep(0.08, sMax * 1.15, age)) * smoothstep(0.01, 0.04, age) * 0.46 : 0;
          this.groundRing.visible = ringAlpha > 0.004;
          if (this.groundRing.visible) {
            const rr = visualR * 0.28 + age * speed * 1.12;
            this.groundRing.scale.set(rr, 1, rr);
            this.groundRing.material.opacity = ringAlpha;
          }
        }
      }
    }

    // Focused Shaped-Charge Jet update
    if (this.typeId === 'focused' && this.jetParts) {
      const pPre = tandemPrecursor(age);
      const pMain = tandemMain(age);
      const jAge = Math.max(0, pMain.age);
      const jetLife = 1 - smoothstep(0.24, 0.72, jAge);
      const jetPunch = smoothstep(0.005, 0.045, jAge);

      if (pPre.visible) {
        this.flashMesh.visible = true;
        this.flashMesh.scale.setScalar(visualR * 0.55);
        this.flashMesh.material.opacity = 0.88;
      }

      const showJet = pMain.visible && jetLife > 0.01;
      this.jetGroup.visible = showJet;
      if (showJet) {
        const reach = visualR * (0.9 + 2.6 * jetPunch);
        const w = visualR * (0.14 + 0.06 * jetPunch) * jetLife;
        this.jetParts.lance.scale.set(w * 0.55, reach * 1.15, w * 0.55);
        this.jetParts.sheath.scale.set(w * 1.35, reach * 0.72, w * 1.35);
        this.jetParts.lanceMat.opacity = jetLife * 0.96;
        this.jetParts.sheathMat.opacity = jetLife * 0.72;
        for (const dm of this.jetParts.diamonds) {
          const u = (dm.idx + 0.35) / 5;
          const pulse = 0.72 + 0.28 * Math.cos(u * 14 - jAge * 36);
          dm.mesh.position.set(0, reach * u * 0.85, 0);
          dm.mesh.scale.setScalar(w * 0.85 * pulse);
          dm.mat.opacity = jetLife * 0.85 * pulse;
        }
      }

      const ashIn = smoothstep(0.055, 0.28, age);
      const ashOut = 1 - smoothstep(3.2, this.life, age);
      const ashLife = ashIn * ashOut;
      const eject = this.jetParts.ejectDir;
      for (const puff of this.puffs) {
        const lift = smoothstep(0.08, 3.2, age);
        const dist = visualR * (0.35 + puff.frac * 2.2) * (0.3 + 0.9 * lift);
        const spread = visualR * (0.28 + 0.45 * puff.frac + 0.4 * lift);
        puff.mesh.position.set(
          eject.x * dist + windVec.x * age * 0.65 * puff.frac + Math.cos(puff.ang) * spread * 0.22,
          Math.max(0.5, eject.y * dist + 1.8 * puff.frac * lift * visualR * 0.3),
          eject.z * dist + windVec.z * age * 0.65 * puff.frac + Math.sin(puff.ang) * spread * 0.22
        );
        const rad = spread * 0.62;
        puff.mesh.scale.set(rad, rad * 0.9, rad);
        puff.mat.opacity = 0.8 * ashLife;
        puff.mat.emissiveIntensity = Math.max(0, (1 - smoothstep(0.15, 1.1, age)) * 1.2 * (1 - puff.frac * 0.7));
      }
      this.updateSparks(pMain.visible ? jAge : 0);
      return;
    }

    // Cluster Submunitions update
    if (this.typeId === 'cluster') {
      const dispAlpha = 1 - smoothstep(0.04, 0.32, age);
      if (this.firePuffs[0]) {
        const fp = this.firePuffs[0];
        fp.mesh.visible = dispAlpha > 0.01;
        fp.mesh.position.set(0, this.surface === SurfaceKind.Air ? 6 : 36, 0);
        fp.mesh.scale.setScalar(this.radius * (0.35 + age * 2.2));
        fp.mat.opacity = dispAlpha;
      }
      const smokeOut = 1 - smoothstep(this.spec.smokeFadeStartSec, this.life, age);
      for (const sub of this.subBursts) {
        const sAge = age - sub.delay;
        const fallWindow = sAge + 0.22;
        if (sAge < 0 && fallWindow > 0 && this.surface !== SurfaceKind.Air) {
          sub.tracer.visible = true;
          sub.tracerMat.opacity = 0.8;
        } else {
          sub.tracer.visible = false;
        }
        if (sAge < 0) {
          sub.fireM.visible = false;
          sub.smokeM.visible = false;
          continue;
        }
        if (!sub.spawnedWave) {
          sub.spawnedWave = true;
          if (this.surface === SurfaceKind.Sea && state.showWaves) {
            impactWaves.start(this.center.x + sub.ox, this.center.z + sub.oz, this.radius);
          }
        }
        const fIn = smoothstep(0.005, 0.04, sAge);
        const fOut = 1 - smoothstep(0.18, 0.62, sAge);
        const fEnv = fIn * fOut;
        const sIn = smoothstep(0.04, 0.22, sAge);
        const sEnv = sIn * smokeOut * (1 - smoothstep(3.0, 8.2, sAge));
        const subR = this.radius * 0.62;

        sub.fireM.visible = fEnv > 0.01;
        if (sub.fireM.visible) {
          const sr = subR * (0.55 + sAge * 1.45);
          sub.fireM.position.set(sub.ox, sr * 0.45, sub.oz);
          sub.fireM.scale.set(sr, sr * 1.15, sr);
          sub.fireMat.opacity = fEnv;
          sub.fireMat.emissiveIntensity = 1.6 * fEnv;
        }
        sub.smokeM.visible = sEnv > 0.01;
        if (sub.smokeM.visible) {
          const lift = smoothstep(0.05, 6.5, sAge);
          const smR = subR * (0.65 + 1.55 * lift);
          sub.smokeM.position.set(
            sub.ox + windVec.x * sAge * 0.4,
            smR * 0.55 + lift * this.radius * 1.65,
            sub.oz + windVec.z * sAge * 0.4
          );
          sub.smokeM.scale.set(smR, smR * 0.92, smR);
          sub.smokeMat.opacity = sEnv * 0.85;
          sub.smokeMat.emissiveIntensity = fEnv * 0.9;
        }
      }
      this.updateSparks(age);
      return;
    }

    // Nuclear Mushroom Cap, Stem, Fireball & Skirt
    if (this.typeId === 'nuclear') {
      const ns = evaluateNuclearState(this.tier, age, this.surface);
      const R = ns.radiusM * 0.42;
      const capY = R * ns.stemRiseRatio;
      const capR = R * ns.capRadiusRatio;
      const fadeOut = 1 - smoothstep(6.0, 9.0, age);
      const glowDecay = 1 - smoothstep(0.5, 4.4, age);

      for (const fp of this.firePuffs) {
        fp.mesh.visible = glowDecay > 0.01;
        if (!fp.mesh.visible) continue;
        const fr = capR * (0.58 + 0.16 * Math.sin(age * 5 + fp.ang));
        fp.mesh.position.set(
          Math.cos(fp.ang) * capR * 0.18 + windVec.x * age * 0.35,
          Math.max(fr * 0.5, capY * 0.86),
          Math.sin(fp.ang) * capR * 0.18 + windVec.z * age * 0.35
        );
        fp.mesh.scale.set(fr, fr * 0.84, fr);
        fp.mat.opacity = glowDecay * 0.95;
        fp.mat.emissiveIntensity = 1.9 * glowDecay;
      }

      for (const puff of this.puffs) {
        puff.mesh.visible = fadeOut > 0.01;
        if (!puff.mesh.visible) continue;
        if (puff.role === 'stem') {
          const h = capY * (0.08 + puff.frac * 0.82);
          const stemR = R * (0.28 - 0.08 * Math.sin(puff.frac * Math.PI)) * (0.7 + 0.45 * smoothstep(0, 3, age));
          const drift = windVec.clone().multiplyScalar(age * (0.15 + puff.frac * 0.45));
          puff.mesh.position.set(
            drift.x + Math.cos(puff.ang) * stemR * 0.18,
            h,
            drift.z + Math.sin(puff.ang) * stemR * 0.18
          );
          puff.mesh.scale.set(stemR, stemR * 1.18, stemR);
          puff.mat.opacity = 0.88 * fadeOut * smoothstep(0.02, 0.35, age);
          puff.mat.emissiveIntensity = glowDecay * (1.2 - puff.frac * 0.4);
        } else if (puff.role === 'capRing') {
          const lobeR = capR * (0.44 + 0.08 * Math.sin(age * 2 + puff.ang));
          const orbit = capR * (0.64 + 0.10 * Math.cos(age * 1.4 + puff.ang));
          const curlY = capY + (puff.layer ? 0.16 : -0.14) * capR;
          puff.mesh.position.set(
            Math.cos(puff.ang) * orbit + windVec.x * age * 0.55,
            curlY,
            Math.sin(puff.ang) * orbit + windVec.z * age * 0.55
          );
          puff.mesh.scale.set(lobeR, lobeR * 0.82, lobeR);
          puff.mat.opacity = 0.90 * fadeOut;
          puff.mat.emissiveIntensity = (puff.layer ? 0.45 : 1.35) * glowDecay;
        } else if (puff.role === 'capCrown') {
          const lobeR = capR * 0.56;
          puff.mesh.position.set(
            Math.cos(puff.ang) * capR * puff.distFrac + windVec.x * age * 0.55,
            capY + capR * 0.34,
            Math.sin(puff.ang) * capR * puff.distFrac + windVec.z * age * 0.55
          );
          puff.mesh.scale.set(lobeR, lobeR * 0.72, lobeR);
          puff.mat.opacity = 0.86 * fadeOut;
          puff.mat.emissiveIntensity = 0.25 * glowDecay;
        } else if (puff.role === 'skirt') {
          const skirtR = R * (0.62 + 1.35 * smoothstep(0.05, 4.2, age));
          const skirtFade = 1 - smoothstep(2.5, 7.5, age);
          const size = R * 0.34 * (0.7 + 0.6 * smoothstep(0, 2, age));
          puff.mesh.position.set(Math.cos(puff.ang) * skirtR, size * 0.28, Math.sin(puff.ang) * skirtR);
          puff.mesh.scale.set(size * 1.35, size * 0.42, size * 1.35);
          puff.mat.opacity = 0.55 * skirtFade;
        }
      }
      return;
    }

    // HE, Incendiary, Thermobaric volumetric multi-lobe flame + smoke plume
    const flameOut = 1 - smoothstep(this.spec.flameEndSec * 0.38, this.spec.flameEndSec, age);
    const flameIn = smoothstep(0.008, 0.06, age);
    const flameLife = flameIn * flameOut;
    const smokeIn = smoothstep(0.07, 0.32, age);
    const smokeOut = 1 - smoothstep(this.spec.smokeFadeStartSec, this.life, age);
    const smokeLife = smokeIn * Math.pow(Math.max(0, smokeOut), 1.4);

    const open = smoothstep(0.015, this.typeId === 'incendiary' ? 0.95 : 0.65, age);
    const lift = smoothstep(0.08, this.life * 0.85, age);
    for (const fp of this.firePuffs) {
      fp.mesh.visible = flameLife > 0.01;
      if (!fp.mesh.visible) continue;
      const spread = visualR * (0.20 + 0.42 * open);
      const lobeR = visualR * (this.typeId === 'thermobaric' ? 0.55 + 0.36 * open : 0.38 + 0.28 * open);
      const yLift = this.typeId === 'thermobaric' ? visualR * (0.28 + 1.15 * open) : visualR * (0.22 + 0.65 * open);
      fp.mesh.position.set(
        Math.cos(fp.ang) * spread * 0.7 + windVec.x * age * 0.22,
        this.surface === SurfaceKind.Air ? Math.sin(fp.ang * 2) * spread * 0.35 : Math.max(lobeR * 0.45, yLift),
        Math.sin(fp.ang) * spread * 0.7 + windVec.z * age * 0.22
      );
      fp.mesh.scale.set(lobeR, lobeR * (this.typeId === 'incendiary' ? 0.82 : 1.08), lobeR);
      fp.mat.opacity = 0.95 * flameLife;
      fp.mat.emissiveIntensity = 1.75 * flameLife;
    }

    for (const puff of this.puffs) {
      puff.mesh.visible = smokeLife > 0.01;
      if (!puff.mesh.visible) continue;
      const driftRatio = 0.22 + puff.frac * 0.65;
      const colHeight = visualR * (this.typeId === 'thermobaric' ? 3.2 : 2.25);
      const h = (this.surface === SurfaceKind.Air ? 0.35 : 1.0) * (visualR * 0.32 + colHeight * lift * (0.3 + puff.frac * 0.72));
      const rad = visualR * (0.34 + 0.42 * puff.frac + 0.72 * lift);
      const radialSpread = visualR * (0.25 + 0.52 * lift) * (0.35 + puff.frac * 0.45);
      puff.mesh.position.set(
        Math.cos(puff.ang) * radialSpread + windVec.x * age * driftRatio * 0.65,
        h,
        Math.sin(puff.ang) * radialSpread + windVec.z * age * driftRatio * 0.65
      );
      puff.mesh.scale.set(rad, rad * (this.typeId === 'thermobaric' && puff.frac > 0.7 ? 0.82 : 0.96), rad);
      puff.mat.opacity = 0.88 * smokeLife;
      puff.mat.emissiveIntensity = (this.typeId === 'incendiary' ? 1.15 : 0.75) * flameLife * (1 - puff.frac * 0.6);
    }

    this.updateSparks(age);
  }

  dispose() {
    scene.remove(this.root);
    for (const p of this.puffs) p.mat.dispose();
    for (const fp of this.firePuffs) fp.mat.dispose();
    for (const sub of this.subBursts) {
      sub.fireMat.dispose();
      sub.smokeMat.dispose();
      sub.tracerMat.dispose();
      sub.tracer.geometry.dispose();
    }
    if (this.sparkGeo) {
      this.sparkGeo.dispose();
      this.sparkMesh.material.dispose();
    }
    if (this.flashMesh) this.flashMesh.material.dispose();
    if (this.shockMesh) this.shockMesh.material.dispose();
    if (this.shockMesh2) this.shockMesh2.material.dispose();
    if (this.groundRing) this.groundRing.material.dispose();
    if (this.jetParts) {
      this.jetParts.lanceMat.dispose();
      this.jetParts.sheathMat.dispose();
      for (const d of this.jetParts.diamonds) d.mat.dispose();
    }
  }
}

// ============================================================================
// Detonation Spawner & UI Controller
// ============================================================================
function targetCenterForSurface(surface) {
  if (surface === SurfaceKind.Land) {
    return new THREE.Vector3(-78, 25, -28);
  }
  if (surface === SurfaceKind.Air) {
    const alt = state.typeId === 'nuclear' ? 95 : 46;
    return new THREE.Vector3(0, alt, 0);
  }
  return new THREE.Vector3(0, 0, 0);
}

function detonateAt(point, overrideSurface = null, clearPrevious = false) {
  if (clearPrevious) {
    for (const b of activeBlasts) b.dispose();
    activeBlasts.length = 0;
    nuclearWaves.length = 0;
    impactWaves.clear();
  }

  const surf = overrideSurface !== null ? overrideSurface : state.surface;
  const spec = EXPLOSION_SPECS[state.typeId];
  let radius = state.typeId === 'nuclear'
    ? evaluateNuclearState(state.tier, 0, surf).radiusM
    : state.radius;

  const pitchRad = (state.pitchDeg * Math.PI) / 180;
  const incomingDir = new THREE.Vector3(
    Math.cos(pitchRad) * 0.72,
    -Math.sin(pitchRad),
    Math.cos(pitchRad) * 0.69
  ).normalize();

  const instance = new BlastInstance({
    typeId: state.typeId,
    surface: surf,
    center: point,
    radius,
    tier: state.tier,
    waveScale: state.waveScale,
    subCount: state.subCount,
    incomingDir,
    seed: Math.random() * 4096,
  });

  activeBlasts.push(instance);
  primaryBlast = instance;

  if (surf === SurfaceKind.Sea && state.showWaves) {
    if (state.typeId === 'nuclear') {
      const liveCount = nuclearWaves.filter((w) => !w.retiring).length;
      if (liveCount >= NUCLEAR_WAVE_CONSTANTS.maxActiveWaves) {
        const oldest = nuclearWaves.find((w) => !w.retiring);
        if (oldest) {
          oldest.retiring = true;
          oldest.retirementRemaining = NUCLEAR_WAVE_CONSTANTS.retirementTime;
        }
      }
      const nw = new SeaNuclearWave(point.x, point.z, state.waveScale);
      nuclearWaves.push(nw);
    } else if (state.typeId !== 'cluster') {
      impactWaves.start(point.x, point.z, radius);
    }
  }
}

function resetPrimaryBlast() {
  state.paused = false;
  updatePauseBtn();
  const pt = targetCenterForSurface(state.surface);
  detonateAt(pt, state.surface, true);
  frameCamera(true);
}

// ============================================================================
// Camera Modes
// ============================================================================
let targetCamPos = null;
let targetLookPos = null;

function frameCamera(snap = false) {
  const origin = primaryBlast ? primaryBlast.center : targetCenterForSurface(state.surface);
  const isNuc = state.typeId === 'nuclear';
  const span = isNuc ? 160 + state.tier * 14 : Math.max(46, state.radius * 3.1);

  const desiredPos = new THREE.Vector3();
  const desiredLook = origin.clone();

  if (state.camMode === 'overview') {
    desiredPos.copy(origin).add(new THREE.Vector3(span * 1.15, span * 0.62, span * 1.38));
    desiredLook.y += isNuc ? span * 0.24 : span * 0.18;
  } else if (state.camMode === 'follow') {
    desiredPos.copy(origin).add(new THREE.Vector3(span * 0.65, span * 0.38, span * 0.92));
    desiredLook.y += isNuc ? span * 0.42 : span * 0.28;
  } else {
    // Wave slice: low grazing angle across the displaced 3D ocean surface
    desiredPos.copy(origin).add(new THREE.Vector3(span * 1.05, isNuc ? 26 : 12, span * 1.25));
    desiredLook.y = origin.y + (isNuc ? 14 : 5);
  }

  if (snap) {
    camera.position.copy(desiredPos);
    controls.target.copy(desiredLook);
    controls.update();
    targetCamPos = null;
    targetLookPos = null;
  } else {
    targetCamPos = desiredPos;
    targetLookPos = desiredLook;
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

  for (let i = 0; i < seaPos.count; i++) {
    const x = seaRestX[i];
    const z = seaRestZ[i];
    let h = 0.24 * Math.sin(0.055 * x + timeSec * 1.05) * Math.cos(0.048 * z - timeSec * 0.85) +
            0.12 * Math.sin(0.11 * (x - z) + timeSec * 1.7);
    let foam = 0;
    let load = 0;

    if (useWaves && (hasNuc || hasImp)) {
      if (hasNuc) {
        tmpNuc.height = 0;
        tmpNuc.slopeX = 0;
        tmpNuc.slopeZ = 0;
        tmpNuc.foam = 0;
        tmpNuc.load = 0;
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
        if (imp.height > 0.35) {
          foam = Math.max(foam, clamp((imp.height - 0.35) / 1.4, 0, 0.82));
        }
      }
    }

    seaPos.setY(i, h);

    // Rich physically-grounded water shading from depth cavity -> crest foam
    const trough = clamp(-h / 8.0, 0, 1);
    const crest = clamp(h / 7.5, 0, 1);
    let r = 0.035 * (1 - trough * 0.45) + 0.08 * crest + 0.06 * load;
    let g = 0.135 * (1 - trough * 0.35) + 0.25 * crest + 0.16 * load;
    let b = 0.245 * (1 - trough * 0.25) + 0.30 * crest + 0.22 * load;
    if (foam > 0.01) {
      r = r + (0.90 - r) * foam;
      g = g + (0.96 - g) * foam;
      b = b + (1.00 - b) * foam;
    }
    seaColors[i * 3] = clamp(r, 0, 1);
    seaColors[i * 3 + 1] = clamp(g, 0, 1);
    seaColors[i * 3 + 2] = clamp(b, 0, 1);
  }

  seaPos.needsUpdate = true;
  seaGeo.attributes.color.needsUpdate = true;
  seaGeo.computeVertexNormals();
  seaWireMesh.visible = state.showWire;
}

// ============================================================================
// Telemetry & Real-Time Canvas Charts
// ============================================================================
function drawCharts() {
  const origin = primaryBlast ? primaryBlast.center : new THREE.Vector3(0, 0, 0);
  const age = primaryBlast ? primaryBlast.age : 0;
  const isNuc = state.typeId === 'nuclear';

  // 1. Radial Sea Wave Cross-Section h(r)
  {
    const canvas = dom.chartWave;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const maxR = isNuc ? 260 : 120;
    const pts = sampleWaveCrossSection(nuclearWaves, impactWaves, origin.x, origin.z, maxR, 88);
    let maxAbs = 2.0;
    for (const p of pts) {
      if (Math.abs(p.height) > maxAbs) maxAbs = Math.abs(p.height);
    }
    const midY = H * 0.56;
    const scaleY = (H * 0.40) / maxAbs;

    // Equilibrium dashed baseline
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(W, midY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Fill curve
    ctx.beginPath();
    ctx.moveTo(0, midY);
    for (let i = 0; i < pts.length; i++) {
      const x = (i / (pts.length - 1)) * W;
      const y = midY - pts[i].height * scaleY;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, midY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.20)';
    ctx.fill();

    // Stroke curve with orange highlight at breaking foam crests
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const x = (i / (pts.length - 1)) * W;
      const y = midY - pts[i].height * scaleY;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    dom.chartWaveMax.textContent = `±${maxAbs.toFixed(1)} m`;
  }

  // 2. Thermal / Shock Envelope over Explosion Lifetime
  {
    const canvas = dom.chartEnv;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const spec = EXPLOSION_SPECS[state.typeId];
    const T = spec.lifetimeSec;
    const N = 64;

    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * T;
      const flame = smoothstep(0.01, 0.08, t) * (1 - smoothstep(spec.flameEndSec * 0.35, spec.flameEndSec, t));
      const x = (i / N) * W;
      const y = H - 8 - flame * (H - 18);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#fb923c';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Shock decay curve
    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * T;
      const sProg = clamp(t / Math.max(0.1, spec.shockMaxSec), 0, 1);
      const env = t <= spec.shockMaxSec ? Math.pow(1 - sProg, 0.7) * smoothstep(0.005, 0.04, t) : 0;
      const x = (i / N) * W;
      const y = H - 8 - env * (H - 18);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#7dd3fc';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Current time cursor
    const cx = clamp(age / T, 0, 1) * W;
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, 4);
    ctx.lineTo(cx, H - 4);
    ctx.stroke();

    if (isNuc) {
      const ns = evaluateNuclearState(state.tier, age, state.surface);
      dom.chartEnvMax.textContent = `${Math.round(ns.visibleShockRadiusM)} m shock`;
    } else {
      dom.chartEnvMax.textContent = `${spec.flameEndSec.toFixed(2)} s burn`;
    }
  }
}

function updateTelemetry() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const age = primaryBlast ? primaryBlast.age : 0;

  let phase = 'IDLE';
  if (primaryBlast && !primaryBlast.expired) {
    if (age < 0.22) phase = state.typeId === 'focused' ? 'PRECURSOR' : 'FLASH / CAVITY';
    else if (age < spec.flameEndSec) phase = state.typeId === 'focused' ? 'MACH LANCE' : 'FIREBALL & SHOCK';
    else if (age < spec.smokeFadeStartSec) phase = 'BUOYANT ASCENT';
    else phase = 'DISSIPATING';
  }
  dom.hudPhase.textContent = phase;
  dom.hudTime.textContent = `${age.toFixed(2)} / ${spec.lifetimeSec.toFixed(2)} s`;

  // Active wave front & peak/cavity sample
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
    const displayH = Math.abs(centerSample) > 0.2 ? centerSample : (nuclearWaves[0]?.amplitude || 0);
    dom.hudHeight.textContent = `${displayH.toFixed(2)} m`;
    dom.hudShock.textContent = `${Math.round(ns.pressureFrontM)} m`;
  } else {
    const activeH = impactWaves.waves[0]
      ? impactWaves.evaluate(
          impactWaves.waves[0].x + IMPACT_WAVE_CONSTANTS.speed * impactWaves.waves[0].spatialScale * impactWaves.waves[0].age,
          impactWaves.waves[0].z
        ).height
      : 0;
    const shockR = age < spec.shockMaxSec
      ? spec.visualScaleMultiplier * state.radius * 0.55 * (0.25 + age * spec.shockSpeedRatio * 1.9)
      : 0;
    dom.hudHeight.textContent = `${activeH.toFixed(2)} m`;
    dom.hudShock.textContent = shockR > 0 ? `${shockR.toFixed(0)} m` : '0 m';
  }

  drawCharts();
}

// ============================================================================
// UI Initialization & Synchronization
// ============================================================================
function renderTypeButtons() {
  const groups = { Strategic: [], Conventional: [] };
  for (const id of ORDER) {
    const spec = EXPLOSION_SPECS[id];
    groups[spec.group].push(spec);
  }
  dom.typeGrid.innerHTML = '';
  for (const [groupName, items] of Object.entries(groups)) {
    const row = document.createElement('div');
    row.className = 'type-row';
    const label = document.createElement('span');
    label.className = 'type-group-label';
    label.textContent = groupName;
    row.appendChild(label);

    const pills = document.createElement('div');
    pills.className = 'type-pills';
    for (const spec of items) {
      const btn = document.createElement('button');
      btn.className = 'type-btn' + (spec.id === state.typeId ? ' active' : '');
      btn.dataset.type = spec.id;
      btn.innerHTML = `<span class="dot" style="background:${spec.color}"></span>${spec.name}`;
      btn.addEventListener('click', () => {
        state.typeId = spec.id;
        state.radius = Math.round(spec.defaultRadiusM);
        syncUI();
        resetPrimaryBlast();
      });
      pills.appendChild(btn);
    }
    row.appendChild(pills);
    dom.typeGrid.appendChild(row);
  }
}

function updatePauseBtn() {
  dom.btnPause.textContent = state.paused ? '▶' : '⏸';
  dom.btnPause.classList.toggle('active', state.paused);
}

function syncUI() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const isNuc = state.typeId === 'nuclear';
  const isCluster = state.typeId === 'cluster';
  const isFocused = state.typeId === 'focused';

  for (const b of dom.typeGrid.querySelectorAll('.type-btn')) {
    b.classList.toggle('active', b.dataset.type === state.typeId);
  }
  dom.typeRole.textContent = spec.subtitle;

  for (const b of dom.surfBtns) {
    b.classList.toggle('active', Number(b.dataset.surf) === state.surface);
  }
  for (const b of dom.camBtns) {
    b.classList.toggle('active', b.dataset.cam === state.camMode);
  }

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

  dom.ctrlWaves.checked = state.showWaves;
  dom.ctrlWire.checked = state.showWire;
  dom.ctrlShock.checked = state.showShock;
  dom.ctrlCliff.checked = state.showCliff;
  cliff.group.visible = state.showCliff || state.surface === SurfaceKind.Land;
  shipTarget.visible = true;

  // Contract specs card
  dom.specLife.textContent = `${spec.lifetimeSec.toFixed(1)} s`;
  if (isNuc) {
    const ns = evaluateNuclearState(state.tier, 0, state.surface);
    dom.specTnt.textContent = `${(state.tier * 15)} kt`;
    dom.specFlame.textContent = `${Math.round(ns.radiusM)} m R`;
    dom.specWspeed.textContent = `${(NUCLEAR_WAVE_CONSTANTS.speed * Math.sqrt(state.waveScale)).toFixed(1)} m/s`;
  } else {
    dom.specTnt.textContent = `${spec.tntEquivalentKg} kg`;
    dom.specFlame.textContent = `${spec.flameEndSec.toFixed(2)} s`;
    const sp = IMPACT_WAVE_CONSTANTS.speed * Math.sqrt(Math.sqrt(state.radius / 18));
    dom.specWspeed.textContent = `${sp.toFixed(1)} m/s`;
  }

  dom.btnManual.classList.toggle('active', state.manualTrigger);
  dom.viewport.classList.toggle('aiming', state.manualTrigger);
  dom.fireLabel.textContent = state.manualTrigger ? 'Click-to-Detonate: On' : 'Click-to-Detonate: Off';
}

function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => { dom.toast.hidden = true; }, 2200);
}

function buildCppSnippet() {
  const spec = EXPLOSION_SPECS[state.typeId];
  const surfNames = ['SurfaceKind::Sea', 'SurfaceKind::Land', 'SurfaceKind::Air'];
  const sName = surfNames[state.surface] || 'SurfaceKind::Sea';
  if (state.typeId === 'nuclear') {
    return `#include <ballistic_explosions/explosions.hpp>

const auto state = ballistic_explosions::evaluateNuclearState(${state.tier}, /*age=*/1.0f, ballistic_explosions::${sName});
SeaNuclearWave wave{};
wave.x = 0.0f; wave.z = 0.0f; wave.active = true; wave.lengthScale = ${state.waveScale.toFixed(1)}f;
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
  return `#include <ballistic_explosions/explosions.hpp>

constexpr auto spec = ballistic_explosions::explosionSpec(ballistic_explosions::${enumMap[state.typeId]});
SeaImpactWaves impacts;
impacts.Start(hitX, hitZ, /*blastRadius=*/${state.radius.toFixed(1)}f);
impacts.Advance(dt);
const auto ripple = impacts.Evaluate(queryX, queryZ);`;
}

// Bind all interactive events
for (const b of dom.surfBtns) {
  b.addEventListener('click', () => {
    state.surface = Number(b.dataset.surf);
    syncUI();
    resetPrimaryBlast();
  });
}

for (const b of dom.camBtns) {
  b.addEventListener('click', () => {
    state.camMode = b.dataset.cam;
    syncUI();
    frameCamera(false);
  });
}

dom.btnReplay.addEventListener('click', resetPrimaryBlast);
dom.btnPause.addEventListener('click', () => {
  state.paused = !state.paused;
  updatePauseBtn();
});
dom.btnCollapse.addEventListener('click', () => {
  const collapsed = dom.inspector.classList.toggle('collapsed');
  dom.btnCollapse.textContent = collapsed ? '+' : '−';
});
dom.btnReset.addEventListener('click', () => {
  Object.assign(state, DEFAULT_PARAMS);
  syncUI();
  resetPrimaryBlast();
});
dom.btnCpp.addEventListener('click', async () => {
  const code = buildCppSnippet();
  try {
    await navigator.clipboard.writeText(code);
    showToast('Copied C++20 snippet');
  } catch {
    showToast('C++20 snippet printed in console');
    console.log(code);
  }
});
dom.btnManual.addEventListener('click', () => {
  state.manualTrigger = !state.manualTrigger;
  syncUI();
});

dom.ctrlSpeed.addEventListener('input', () => { state.speed = Number(dom.ctrlSpeed.value); syncUI(); });
dom.ctrlTier.addEventListener('input', () => { state.tier = Number(dom.ctrlTier.value); syncUI(); });
dom.ctrlWscale.addEventListener('input', () => { state.waveScale = Number(dom.ctrlWscale.value); syncUI(); });
dom.ctrlRadius.addEventListener('input', () => { state.radius = Number(dom.ctrlRadius.value); syncUI(); });
dom.ctrlCount.addEventListener('input', () => { state.subCount = Number(dom.ctrlCount.value); syncUI(); });
dom.ctrlAngle.addEventListener('input', () => { state.pitchDeg = Number(dom.ctrlAngle.value); syncUI(); });
dom.ctrlWind.addEventListener('input', () => { state.windSpeed = Number(dom.ctrlWind.value); syncUI(); });
dom.ctrlWaves.addEventListener('change', () => { state.showWaves = dom.ctrlWaves.checked; syncUI(); });
dom.ctrlWire.addEventListener('change', () => { state.showWire = dom.ctrlWire.checked; syncUI(); });
dom.ctrlShock.addEventListener('change', () => { state.showShock = dom.ctrlShock.checked; syncUI(); });
dom.ctrlCliff.addEventListener('change', () => { state.showCliff = dom.ctrlCliff.checked; syncUI(); });

// Raycast Click-to-Detonate on Sea or Coastal Cliff
const raycaster = new THREE.Raycaster();
const ndcPointer = new THREE.Vector2();
let downPos = { x: 0, y: 0 };

renderer.domElement.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  const move = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  if (move > 6) return;
  if (!state.manualTrigger && !e.shiftKey) return;

  const rect = renderer.domElement.getBoundingClientRect();
  ndcPointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  ndcPointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndcPointer, camera);

  if (cliff.group.visible) {
    const cliffHits = raycaster.intersectObjects([cliff.deckMesh, cliff.cliffMesh], false);
    if (cliffHits.length > 0 && cliffHits[0].point.y > 1.2) {
      const hit = cliffHits[0].point;
      dom.aimReadout.textContent = `Cliff hit (${hit.x.toFixed(0)}, ${hit.y.toFixed(1)}, ${hit.z.toFixed(0)}) m`;
      detonateAt(hit, SurfaceKind.Land, false);
      return;
    }
  }

  const seaHits = raycaster.intersectObject(seaMesh, false);
  if (seaHits.length > 0) {
    const hit = seaHits[0].point;
    hit.y = 0;
    dom.aimReadout.textContent = `Sea hit (${hit.x.toFixed(0)}, ${hit.z.toFixed(0)}) m · ${nuclearWaves.length + impactWaves.waves.length + 1} active`;
    detonateAt(hit, SurfaceKind.Sea, false);
  }
});

window.addEventListener('resize', () => {
  const w = dom.viewport.clientWidth;
  const h = dom.viewport.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
});

// ============================================================================
// Main Render Loop
// ============================================================================
let lastTs = performance.now();

function animate(now) {
  requestAnimationFrame(animate);
  const rawDt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
  lastTs = now;
  const dt = state.paused ? 0 : rawDt * state.speed;
  simClock += dt;

  // Smooth camera transition
  if (targetCamPos && targetLookPos) {
    camera.position.lerp(targetCamPos, Math.min(1, rawDt * 6));
    controls.target.lerp(targetLookPos, Math.min(1, rawDt * 6));
    if (camera.position.distanceTo(targetCamPos) < 0.8) {
      targetCamPos = null;
      targetLookPos = null;
    }
  }
  controls.update();

  // Advance physics waves
  if (dt > 0) {
    for (let i = nuclearWaves.length - 1; i >= 0; i--) {
      nuclearWaves[i].advance(dt);
      if (!nuclearWaves[i].active) nuclearWaves.splice(i, 1);
    }
    impactWaves.advance(dt);
  }

  // Advance explosion visuals & pool cleanup
  const windVec = new THREE.Vector3(state.windSpeed * 0.72, 0, state.windSpeed * 0.35);
  let brightLight = 0;
  for (let i = activeBlasts.length - 1; i >= 0; i--) {
    const b = activeBlasts[i];
    if (dt > 0) {
      b.update(dt, windVec);
    }
    if (b.expired) {
      if (primaryBlast === b) primaryBlast = activeBlasts[i - 1] || null;
      activeBlasts.splice(i, 1);
    } else if (b === primaryBlast) {
      const fade = 1 - smoothstep(0.05, b.spec.flameEndSec, b.age);
      brightLight = Math.max(brightLight, fade * (b.typeId === 'nuclear' ? 4.5 : 2.2));
      blastPointLight.position.copy(b.center).add(new THREE.Vector3(0, b.radius * 0.4, 0));
    }
  }
  blastPointLight.intensity = brightLight;

  // Auto-replay primary blast cleanly after expiration when idle
  if (!state.paused && activeBlasts.length === 0) {
    detonateAt(targetCenterForSurface(state.surface), state.surface, true);
  }

  updateSeaMesh(simClock);
  updateTelemetry();
  renderer.render(scene, camera);
}

renderTypeButtons();
syncUI();
resetPrimaryBlast();
requestAnimationFrame(animate);

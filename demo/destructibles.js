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
} from './explosion_math.js?v=21';

const GRAVITY = 24.5;
const MAX_PENDING_EVENTS = 64;
const MAX_CONCRETE_CHUNKS = 20;
const CONTAINER_PANEL_COUNT = 7;
const SHIP_SCORCH_SLOTS = 3;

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

  const simRng = createSeededRng(48151623);
  let simClock = 0.0;
  let globalSparkCooldown = 0.0;
  let globalDustCooldown = 0.0;
  let obbsDirty = false;

  const pendingBlasts = [];

  // Dedicated dynamic wreckage root inside Land landmarks (automatically toggles with Land visibility!)
  const wreckageGroup = new THREE.Group();
  wreckageGroup.name = 'destructible-wreckage';
  landmarks.add(wreckageGroup);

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

      // Base shear sparks + dish electrical arc
      emitSparks(radarState.pos.x, radarState.pos.y + 1.0, radarState.pos.z, SurfaceKind.Land, 'he', 8.5, dirX, 0.6, dirZ, true);
      emitSparks(radarState.pos.x, radarState.pos.y + 22.0, radarState.pos.z, SurfaceKind.Land, 'focused', 7.5, dirX, 0.4, dirZ, false);
      emitDustPuffs(radarState.pos.x, radarState.pos.y + 0.5, radarState.pos.z, 8, 2.5, 1.1, 2.4, 2.2, SurfaceKind.Land, 0.9);
    } else {
      // 15..42 kPa: intense elastic whip + dish electrical spark burst!
      radarState.state = 'whipping';
      radarState.whipDirX = dirX;
      radarState.whipDirZ = dirZ;
      radarState.whipAmp = Math.max(radarState.whipAmp, clamp(0.055 + (ps - 15.0) * 0.0032, 0.055, 0.145));
      emitSparks(radarState.pos.x, radarState.pos.y + 22.1, radarState.pos.z, SurfaceKind.Land, 'focused', 6.5, dirX, 0.5, dirZ, true);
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

  function triggerSeaShipShock(blast) {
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
      const dx = shipTarget.position.x - blast.origin.x;
      const dz = shipTarget.position.z - blast.origin.z;
      const distShip = Math.hypot(dx, dz);
      const lethalRange = typeId === 'nuclear' ? 260.0 * Math.cbrt(blast.tier) : Math.max(radius * 2.5, 64.0);
      if (distShip <= lethalRange) {
        const metrics = computeBlastMetrics(blast, shipTarget.position, null);
        schedulePending(simClock + Math.max(0.02, (distShip - 12.0) / Math.max(metrics.shockSpeed, 45.0)), () => {
          triggerSeaShipShock(blast);
        });
      }
      return;
    }

    if (surface !== SurfaceKind.Land) return;

    const intactBaffle = !baffleState.breached ? baffleState.intactObb : null;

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

    // 5) Range Markers / Stanchions (20)
    for (let i = 0; i < bollardRecords.length; i++) {
      const rec = bollardRecords[i];
      if (rec.snapped) continue;
      const m = computeBlastMetrics(blast, rec.body.pos, intactBaffle);
      if (m.overpressureKpa > 10.0) {
        schedulePending(simClock + m.tArrive, () => triggerBollardShock(rec, blast, m));
      }
    }

    // 6) Near-Crater Proving-Range Boulders (84)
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

  function update(dt) {
    if (!(dt > 0.0) || !Number.isFinite(dt)) return;
    const subSteps = dt > 0.036 ? 2 : 1;
    const h = dt / subSteps;

    for (let step = 0; step < subSteps; step++) {
      simClock += h;
      if (globalSparkCooldown > 0.0) globalSparkCooldown = Math.max(0.0, globalSparkCooldown - h);
      if (globalDustCooldown > 0.0) globalDustCooldown = Math.max(0.0, globalDustCooldown - h);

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

      // 7) Sea DDG-51 Superstructural Deck-Scorch Flash Decay
      for (let i = 0; i < shipScorchSlots.length; i++) {
        const slot = shipScorchSlots[i];
        if (!slot.active) continue;
        if (slot.flash > 0.004) {
          slot.flash *= Math.exp(-h * 2.4);
          if (slot.flash < 0.004) slot.flash = 0.0;
          slot.mat.uniforms.uFlash.value = slot.flash;
        }
      }
    }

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

    // Priority 2: Standing or resting non-shattered ISO Shipping Containers (dynamic OBBs!)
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
    obbsDirty = false;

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

    // 7) Restore Sea DDG-51 Deck Scorch Overlays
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

    if (onObstaclesDirty) onObstaclesDirty();
  }

  /**
   * Temporarily reveals all pre-allocated fracture assemblies, panels, chunks, rebar, and ship scorch
   * shaders so caller's boot `renderer.compile(scene, camera)` compiles every variant ONCE!
   */
  function setWarmUpVisible(enabled) {
    const show = Boolean(enabled);
    baffleBreachedGroup.visible = show ? true : baffleState.breached;
    for (let i = 0; i < concreteChunks.length; i++) {
      if (concreteChunks[i].mesh) concreteChunks[i].mesh.visible = show ? true : concreteChunks[i].active;
    }
    for (let i = 0; i < containerRecords.length; i++) {
      const rec = containerRecords[i];
      for (let j = 0; j < rec.pieces.length; j++) {
        rec.pieces[j].body.mesh.visible = show ? true : rec.state === 'shattered';
      }
    }
    for (let i = 0; i < shipScorchSlots.length; i++) {
      shipScorchSlots[i].mesh.visible = show ? true : shipScorchSlots[i].active;
    }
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
    getState,
    wreckageGroup,
    baffleBreachedGroup,
    bunkerDoorGroup,
  };
}

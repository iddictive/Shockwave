// Shockwave Cinematic Auto-Camera Director (?v=23)
// 100% deterministic (ZERO Math.random()), zero per-frame heap allocations,
// critically-damped tracking springs, exact speed-of-sound causal shockwave recoil
// (t_arrive = dist / 343 m/s), multi-beat motivated cinema choreography across
// Overview, Plume (Director), and Wave Slice modes, and instant zero-fight handoff
// to manual mouse/wheel/WASD/Q/E control.

import * as THREE from 'three';
import { clamp, smoothstep } from './explosion_math.js?v=23';

const SPEED_OF_SOUND_MPS = 343.0;
const DEG2RAD = Math.PI / 180.0;
const MIN_CLEARANCE_ABS = 3.0;
const MIN_CLEARANCE_OFFSET = 2.8;

// Deterministic hash in [-1, 1] for bounded recoil torque asymmetry (zero Math.random)
function detSignedHash(seed, salt) {
  const s = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  const f = s - Math.floor(s);
  return f * 2.0 - 1.0;
}

function wrapAngleRad(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2.0;
  while (r < -Math.PI) r += Math.PI * 2.0;
  return r;
}

/**
 * Solves a motivated viewing azimuth (radians from +Z toward +X) that frames the
 * plunging trajectory at a crisp ~62..72 deg oblique broadside while staying on the
 * open +Z viewing hemisphere (never snapping 180 deg, never backing into cliffs/bunkers).
 */
function solveHeroAzimuth(incomingDir) {
  const dx = incomingDir && Number.isFinite(incomingDir.x) ? incomingDir.x : 0.44;
  const dz = incomingDir && Number.isFinite(incomingDir.z) ? incomingDir.z : 0.42;
  const horizLen = Math.hypot(dx, dz);
  if (horizLen < 1e-3) return -0.38; // ~ -22 deg fallback

  const diveAz = Math.atan2(dx, dz);
  // Two oblique broadside candidates (~68 deg off the horizontal dive plane)
  const candA = wrapAngleRad(diveAz - 1.18);
  const candB = wrapAngleRad(diveAz + 1.18);
  // Prefer the candidate closest to our classic viewing corridor (-22 deg = -0.38 rad)
  // so DDG-51 (+82,-28) sits right-third and Basalt Cliff / Baffle Wall sit left-third.
  const pref = -0.38;
  const errA = Math.abs(wrapAngleRad(candA - pref));
  const errB = Math.abs(wrapAngleRad(candB - pref));
  const chosen = errA <= errB ? candA : candB;
  return clamp(chosen, -0.78, 0.56);
}

/**
 * Computes the exact physical plume vertical & horizontal envelope so Beat 3
 * and Overview frame the entire rising Nuclear mushroom cap / debris cloud
 * without ever clipping top or bottom across Sea, Land, and Midair.
 */
function computePlumeEnvelope(ctx, out) {
  const { surface, typeId, tier, radius, SurfaceKind, EXPLOSION_SPECS, NUCLEAR_CROWN_SPEC, evaluateNuclearState } = ctx;
  const blast = ctx.primaryBlast;
  const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.thermobaric;
  const isNuc = typeId === 'nuclear';
  const isAir = surface === SurfaceKind.Air;
  const isLand = surface === SurfaceKind.Land;
  const origin = blast ? blast.center : ctx.defaultOrigin;
  const age = blast ? Math.max(0.0, blast.age) : 0.0;

  const renderRadius = blast
    ? Math.max(1.0, blast.renderRadius)
    : isNuc
      ? evaluateNuclearState(tier, 0, surface).radiusM * 0.48
      : Math.max(6.0, radius * spec.visualScaleMultiplier * 0.65);

  if (isNuc) {
    const safeAge = Math.max(age, 0.01);
    const growth = 1.0 - Math.exp(-safeAge * 1.42);
    const stemH = NUCLEAR_CROWN_SPEC.stemHeight(safeAge);
    const capSpread = NUCLEAR_CROWN_SPEC.capSpread(safeAge);
    const dispersal = 1.0 + 0.40 * smoothstep(3.6, 8.9, safeAge);
    const crownH =
      (0.18 + growth * 0.54 + 0.045 * Math.pow(safeAge, 0.70)) *
      (1.0 - 0.18 * smoothstep(2.4, 6.4, safeAge));

    const visTopNorm = stemH + crownH + 0.62;
    const visCapRNorm = capSpread * dispersal + 0.34;

    out.renderRadius = renderRadius;
    out.yBottom = isAir ? origin.y - renderRadius * 0.78 : origin.y - (isLand ? 6.0 : 4.0);
    out.yTop = origin.y + Math.max(renderRadius * 1.25, visTopNorm * renderRadius);
    out.horizRadius = Math.max(renderRadius * 1.20, visCapRNorm * renderRadius);
    out.stemFocusY = origin.y + stemH * renderRadius * 0.72;
    return out;
  }

  const safeAge = Math.max(age, 0.01);
  const isThermo = typeId === 'thermobaric';
  const isCluster = typeId === 'cluster';
  const isInc = typeId === 'incendiary';
  const climbRate = isThermo ? 0.54 : isInc ? 0.44 : isCluster ? 0.38 : 0.48;
  const baseH = isAir ? 0.0 : isThermo ? 0.22 : 0.18;
  const climb = (baseH + (climbRate * Math.pow(safeAge, 0.74)) / (1.0 + 0.06 * safeAge)) * renderRadius;
  const puffR = renderRadius * (0.58 + 0.24 * Math.pow(safeAge, 0.56)) * (1.0 + 0.32 * smoothstep(3.2, spec.lifetimeSec, safeAge));
  const clusterSpan = isCluster ? radius * 2.35 : 0.0;

  out.renderRadius = renderRadius;
  out.yBottom = isAir ? origin.y - Math.max(puffR * 0.92, renderRadius * 0.65) : origin.y - 4.0;
  out.yTop = origin.y + climb + puffR * 1.38 + (isInc ? 12.0 : 4.0);
  out.horizRadius = Math.max(puffR * 1.35, clusterSpan + puffR * 0.75, renderRadius * 1.25);
  out.stemFocusY = origin.y + climb * 0.85;
  return out;
}

/**
 * Exact projective frustum distance solver ensuring a vertical span [yBottom, yTop]
 * and horizontal radius `horizRadius` stay cleanly inside frame with balanced margins.
 */
function solveFrustumFitDistance(totalH, horizRadius, fovDeg, aspect, fillV = 0.72, fillH = 0.76) {
  const safeAspect = clamp(Number.isFinite(aspect) ? aspect : 1.6, 0.42, 3.0);
  const tanHalfV = Math.tan(clamp(fovDeg, 22.0, 56.0) * 0.5 * DEG2RAD);
  const tanHalfH = tanHalfV * safeAspect;
  const dVert = (Math.max(12.0, totalH) * 0.5) / Math.max(0.08, fillV * tanHalfV);
  const dHoriz = Math.max(8.0, horizRadius) / Math.max(0.08, fillH * tanHalfH);
  return Math.max(dVert, dHoriz);
}

/**
 * Creates the Shockwave Cinematic Auto-Camera Director.
 */
export function createCameraDirector(options) {
  const {
    camera,
    controls,
    getSurfaceHeight,
    getObstacles,
    SurfaceKind,
    EXPLOSION_SPECS,
    NUCLEAR_CROWN_SPEC,
    evaluateNuclearState,
    computeFocusedStandoffMeters,
    IMPACT_WAVE_CONSTANTS,
  } = options;

  // Internal continuous camera state (critically-damped springs, zero 1-frame pops)
  const curPos = camera.position.clone();
  const curTarget = controls.target.clone();
  let curFov = camera.fov || 44.0;

  // Pre-allocated scratch vectors (ZERO per-frame GC allocations)
  const _goalPos = new THREE.Vector3();
  const _goalTarget = new THREE.Vector3();
  const _b2Pos = new THREE.Vector3();
  const _b2Target = new THREE.Vector3();
  const _b3Pos = new THREE.Vector3();
  const _b3Target = new THREE.Vector3();
  const _origin = new THREE.Vector3();
  const _plumeFocus = new THREE.Vector3();
  const _standoffPt = new THREE.Vector3();
  const _incDir = new THREE.Vector3();
  const _radial = new THREE.Vector3();
  const _rightAxis = new THREE.Vector3();
  const _finalPos = new THREE.Vector3();
  const _finalTarget = new THREE.Vector3();
  const _envelope = {
    renderRadius: 30,
    yBottom: 0,
    yTop: 60,
    horizRadius: 40,
    stemFocusY: 20,
  };

  // Second-order damped optical shockwave recoil spring (exact dist / 343 m/s arrival!)
  const recoilPos = new THREE.Vector3();
  const recoilVel = new THREE.Vector3();
  const recoilApplied = new THREE.Vector3();
  const targetRecoilPos = new THREE.Vector3();
  const targetRecoilVel = new THREE.Vector3();
  let fovRecoil = 0.0;
  let fovRecoilVel = 0.0;
  let lastRecoilBlastId = -1;
  let lastRecoilArrivalSec = 0.0;
  let lastRecoilTriggered = false;
  let lastRecoilPeakMag = 0.0;

  // Director control & telemetry state
  let userOverride = false;
  let overrideReason = null;
  let activeBeat = 'idle'; // 'idle' | 'overview' | 'inbound' | 'impact_hold' | 'crane_reveal' | 'wave_slice'
  let activeMode = 'overview';
  let strikeElapsedSec = 0.0;
  let modeBlendBoost = 0.0; // eases transitions gently after a mode switch
  let goalFov = 43.0;
  let pendingSnap = false;
  let initialized = false;

  // Track last strike context so Wave Slice / Plume keep cohesive azimuth after inbound -> impact
  let latchedAz = -0.38;

  function sampleFloorHeight(x, z) {
    if (typeof getSurfaceHeight === 'function') {
      const h = getSurfaceHeight(x, z);
      return Number.isFinite(h) ? h : 0.0;
    }
    return 0.0;
  }

  /**
   * Enforces strict terrain/water clearance (`y >= max(3.0, surfaceH + 2.8)`)
   * and pushes director-computed camera positions smoothly clear of 3D OBB obstacles
   * (cliff headland, sea stacks, concrete baffle wall, bunker, containers, DDG-51).
   */
  function enforceDirectorClearance(posVec, applyObstaclePush = true) {
    if (applyObstaclePush && typeof getObstacles === 'function') {
      const obsList = getObstacles();
      if (obsList && obsList.length > 0) {
        const margin = 5.5;
        for (let i = 0; i < obsList.length; i++) {
          const ob = obsList[i];
          if (!ob) continue;
          const dx = posVec.x - ob.cx;
          const dy = posVec.y - ob.cy;
          const dz = posVec.z - ob.cz;
          const cs = Math.cos(ob.yaw || 0);
          const sn = Math.sin(ob.yaw || 0);
          // World -> OBB local frame
          const lx = dx * cs - dz * sn;
          const lz = dx * sn + dz * cs;
          const ex = (ob.hx || 2) + margin;
          const ey = (ob.hy || 2) + margin;
          const ez = (ob.hz || 2) + margin;
          if (Math.abs(lx) < ex && Math.abs(dy) < ey && Math.abs(lz) < ez) {
            const penX = ex - Math.abs(lx);
            const penY = ey - Math.abs(dy);
            const penZ = ez - Math.abs(lz);
            if (penY <= penX && penY <= penZ) {
              posVec.y = ob.cy + ey;
            } else if (penX <= penZ) {
              const pushLocalX = (lx >= 0 ? 1 : -1) * penX;
              posVec.x += pushLocalX * cs;
              posVec.z -= pushLocalX * sn;
            } else {
              const pushLocalZ = (lz >= 0 ? 1 : -1) * penZ;
              posVec.x += pushLocalZ * sn;
              posVec.z += pushLocalZ * cs;
            }
          }
        }
      }
    }

    const floorH = sampleFloorHeight(posVec.x, posVec.z);
    const minY = Math.max(MIN_CLEARANCE_ABS, floorH + MIN_CLEARANCE_OFFSET);
    if (posVec.y < minY) {
      posVec.y = minY;
    }
    return minY;
  }

  function resetRecoilState() {
    recoilPos.set(0, 0, 0);
    recoilVel.set(0, 0, 0);
    recoilApplied.set(0, 0, 0);
    targetRecoilPos.set(0, 0, 0);
    targetRecoilVel.set(0, 0, 0);
    fovRecoil = 0.0;
    fovRecoilVel = 0.0;
  }

  function flushOrbitDamping() {
    if (!controls) return;
    const prevDamp = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = prevDamp;
  }

  /**
   * Yields 100% manual control the instant the user drags, zooms, or flies WASD/Q/E.
   * ZERO snap-back, ZERO rubber-band fighting!
   */
  function notifyUserInput(reason = 'manual') {
    if (!userOverride) {
      // Absorb current visual camera pose seamlessly so there is zero 1-frame jump
      recoilApplied.set(0, 0, 0);
      recoilPos.set(0, 0, 0);
      recoilVel.set(0, 0, 0);
      targetRecoilPos.set(0, 0, 0);
      targetRecoilVel.set(0, 0, 0);
      fovRecoil = 0.0;
      fovRecoilVel = 0.0;
      curPos.copy(camera.position);
      curTarget.copy(controls.target);
      curFov = camera.fov;
    }
    userOverride = true;
    overrideReason = reason;
    pendingSnap = false;
  }

  /**
   * Re-engages the cinematic director cleanly (on mode click, 0/Home, or fresh Detonate).
   * When snap === false, seeds springs from the exact current camera pose for a silky
   * zero-pop transition back into motivated choreography.
   */
  function engage(snap = false, nextMode = null) {
    if (nextMode) activeMode = nextMode;
    userOverride = false;
    overrideReason = null;
    if (snap) {
      resetRecoilState();
      pendingSnap = true;
      modeBlendBoost = 0.0;
    } else {
      // Remove any recoil offset cleanly, seed continuous state from current camera
      curPos.copy(camera.position).sub(recoilApplied);
      curTarget.copy(controls.target);
      curFov = camera.fov;
      recoilApplied.set(0, 0, 0);
      pendingSnap = false;
      modeBlendBoost = 1.0;
    }
    flushOrbitDamping();
  }

  /**
   * Called when a fresh strike is launched (inbound or immediate detonation).
   * If the user is NOT overriding and `reEngage` is true, snaps cleanly into Beat 1
   * (or Overview/Wave Slice starting frame) so fast 0.34..0.42 s dives are framed
   * from frame 1.
   */
  function onStrikeLaunched({ reEngage = false, snap = false, incomingDir = null } = {}) {
    if (incomingDir) {
      latchedAz = solveHeroAzimuth(incomingDir);
    }
    strikeElapsedSec = 0.0;
    lastRecoilTriggered = false;
    lastRecoilBlastId = -1;
    lastRecoilArrivalSec = 0.0;
    lastRecoilPeakMag = 0.0;
    if (reEngage) {
      engage(snap);
    } else if (!userOverride && snap) {
      resetRecoilState();
      pendingSnap = true;
    }
  }

  /**
   * Evaluates Beat 1 — Inbound Apogee Strike Tracking (telephoto anticipation shot
   * framed across baffle wall / DDG-51 / basalt cliff, tilting seamlessly with the
   * plunging missile & billowing contrail all the way into target impact).
   */
  function evalBeat1Inbound(ctx, outPos, outTarget) {
    const { surface, typeId, tier, radius, aspect, SurfaceKind, EXPLOSION_SPECS, evaluateNuclearState } = ctx;
    const inbound = ctx.inbound;
    const isNuc = typeId === 'nuclear';
    const isFocused = typeId === 'focused';
    const isAir = surface === SurfaceKind.Air;
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.thermobaric;

    if (inbound && inbound.targetPos) {
      _origin.set(inbound.targetPos.x, inbound.targetPos.y, inbound.targetPos.z);
    } else {
      _origin.copy(ctx.defaultOrigin);
    }

    if (inbound && inbound.dir) {
      _incDir.set(inbound.dir.x, inbound.dir.y, inbound.dir.z);
      if (_incDir.lengthSq() > 1e-6) _incDir.normalize();
      else _incDir.copy(ctx.defaultIncomingDir);
    } else {
      _incDir.copy(ctx.defaultIncomingDir);
    }

    const baseAz = solveHeroAzimuth(_incDir);
    latchedAz = baseAz;
    const progress = inbound ? clamp(inbound.progress, 0.0, 1.0) : 0.0;
    // Subtle motivated anticipation glide (+4 deg across inbound dive — unidirectional!)
    const az = baseAz + progress * 0.075;
    const sinAz = Math.sin(az);
    const cosAz = Math.cos(az);

    const estRenderR = isNuc
      ? evaluateNuclearState(tier, 0, surface).radiusM * 0.48
      : Math.max(8.0, radius * spec.visualScaleMultiplier * 0.65);

    const fov = isFocused ? 36.5 : isNuc ? 38.5 : 37.5;
    const aspectPad = 1.0 / clamp(aspect / 1.42, 0.52, 1.0);

    if (isAir) {
      const dist = (isNuc ? Math.max(385.0, estRenderR * 3.7) : Math.max(168.0, estRenderR * 3.45)) * aspectPad;
      const camY = isNuc ? 44.0 : 20.0;
      outPos.set(_origin.x + sinAz * dist, camY, _origin.z + cosAz * dist);

      // Blend target smoothly from plunging missile down to airburst target point
      const trackWeight = inbound ? 0.36 * (1.0 - smoothstep(0.15, 0.98, progress)) : 0.0;
      if (inbound && inbound.pos) {
        outTarget.set(
          _origin.x + (inbound.pos.x - _origin.x) * trackWeight,
          _origin.y + (inbound.pos.y - _origin.y) * trackWeight + (isNuc ? 14.0 : 4.0),
          _origin.z + (inbound.pos.z - _origin.z) * trackWeight
        );
      } else {
        outTarget.set(_origin.x, _origin.y + (isNuc ? 14.0 : 4.0), _origin.z);
      }
      return fov;
    }

    // Sea & Land telephoto anticipation framed across baffle wall / DDG-51 / basalt cliff
    const baseDist = isNuc
      ? clamp(estRenderR * 2.62, 230.0, 440.0)
      : isFocused
        ? clamp(estRenderR * 3.15, 68.0, 112.0)
        : clamp(estRenderR * 2.55, 80.0, 175.0);
    const dist = baseDist * aspectPad;
    const camY = _origin.y + (isNuc ? 34.0 : isFocused ? 14.0 : 19.5);
    outPos.set(_origin.x + sinAz * dist, camY, _origin.z + cosAz * dist);

    // Horizon-preserving tilt: catches plunging warhead + contrail in upper 2/3 while
    // anchoring ground zero + baffle wall / DDG-51 / basalt cliff solidly in the lower third!
    const baseLookY = _origin.y + (isNuc ? 26.0 : isFocused ? 8.5 : 13.0);
    if (inbound && inbound.pos) {
      const tiltWeight = 0.28 * (1.0 - smoothstep(0.16, 0.98, progress));
      const rawLookX = _origin.x + (inbound.pos.x - _origin.x) * (tiltWeight * 0.58);
      const rawLookZ = _origin.z + (inbound.pos.z - _origin.z) * (tiltWeight * 0.58);
      // Clamp maximum upward pitch so sea/terrain horizon, DDG-51 & basalt stacks stay crisp above lower HUD
      const maxHorizonLift = dist * 0.21;
      const rawLookY = baseLookY + (inbound.pos.y - baseLookY) * tiltWeight;
      outTarget.set(rawLookX, clamp(rawLookY, baseLookY, camY + maxHorizonLift), rawLookZ);
    } else {
      outTarget.set(_origin.x, baseLookY, _origin.z);
    }

    return fov;
  }

  /**
   * Evaluates Beat 2 — Detonation, Diffraction & Destruction Hold (t = 0 .. 1.5 s).
   * Locks crisp rule-of-thirds telephoto framing onto ground zero, FocusedJet 3D blast
   * torus + Mach lance, concrete baffle wall breach / shipping containers / DDG-51 ricochets.
   */
  function evalBeat2ImpactHold(ctx, outPos, outTarget) {
    const { surface, typeId, aspect, SurfaceKind } = ctx;
    const blast = ctx.primaryBlast;
    const isNuc = typeId === 'nuclear';
    const isFocused = typeId === 'focused';
    const isAir = surface === SurfaceKind.Air;
    const isLand = surface === SurfaceKind.Land;
    const age = blast ? clamp(blast.age, 0.0, 2.0) : 0.0;

    computePlumeEnvelope(ctx, _envelope);
    const renderR = _envelope.renderRadius;

    if (blast) {
      _origin.copy(blast.center);
      _incDir.copy(blast.incomingDir);
    } else {
      _origin.copy(ctx.defaultOrigin);
      _incDir.copy(ctx.defaultIncomingDir);
    }

    const baseAz = solveHeroAzimuth(_incDir);
    latchedAz = baseAz;
    // Slow unidirectional gyro-turret glide during hold (+4.5 deg across 0..1.5 s)
    const holdFrac = clamp(age / 1.5, 0.0, 1.0);
    const az = baseAz + 0.075 + holdFrac * 0.085;
    const sinAz = Math.sin(az);
    const cosAz = Math.cos(az);
    _rightAxis.set(cosAz, 0.0, -sinAz);

    const fov = isFocused ? 36.5 : isNuc ? 38.5 : 37.5;
    const aspectPad = 1.0 / clamp(aspect / 1.42, 0.52, 1.0);

    if (isFocused) {
      // Heroic 3/4 broadside lock framing BOTH the 3D volumetric blast torus at standoff
      // AND the blazing Mach-diamond plasma lance striking ground zero / baffle / sea!
      const standoffM = computeFocusedStandoffMeters(renderR, surface);
      _standoffPt.copy(_origin).addScaledVector(_incDir, -standoffM);
      outTarget.lerpVectors(_origin, _standoffPt, 0.44);

      if (isAir) {
        const dist = Math.max(138.0, standoffM * 4.4, renderR * 3.8) * aspectPad;
        outPos.set(outTarget.x + sinAz * dist, Math.max(18.0, outTarget.y - dist * 0.34), outTarget.z + cosAz * dist);
        return fov;
      }

      const dist = Math.max(66.0, standoffM * 3.25, renderR * 2.95) * aspectPad;
      const camY = _origin.y + 13.5 + holdFrac * 2.0;
      outPos.set(outTarget.x + sinAz * dist, camY, outTarget.z + cosAz * dist);
      // Slight rule-of-thirds composition bias keeping left baffle wall & right container legible
      outTarget.addScaledVector(_rightAxis, isLand ? -2.2 : 3.5);
      outTarget.y = Math.max(_origin.y + 4.5, outTarget.y);
      return fov;
    }

    if (isAir) {
      const dist = (isNuc ? Math.max(410.0, renderR * 3.95) : Math.max(178.0, renderR * 3.55)) * aspectPad;
      const camY = isNuc ? 46.0 + holdFrac * 8.0 : 21.0 + holdFrac * 4.0;
      outTarget.set(_origin.x, _origin.y + (isNuc ? 26.0 : 8.0) * (0.4 + 0.6 * holdFrac), _origin.z);
      outPos.set(_origin.x + sinAz * dist, camY, _origin.z + cosAz * dist);
      return fov;
    }

    // Sea & Land rule-of-thirds telephoto lock on fireball, Wilson dome, baffle breach & ship ricochets
    const holdDist = (isNuc
      ? clamp(renderR * (2.68 + holdFrac * 0.34), 245.0, 480.0)
      : clamp(renderR * (2.52 + holdFrac * 0.24), 78.0, 195.0)) * aspectPad;
    const camY = _origin.y + (isNuc ? 35.0 + holdFrac * 10.0 : 19.0 + holdFrac * 4.0);

    // Subtle rule-of-thirds framing bias toward nearby Proving Range landmarks / DDG-51 corridor
    const nearDefaultOrigin = Math.hypot(_origin.x, _origin.z) < 42.0;
    const thirdShift = nearDefaultOrigin ? (isLand ? -2.8 : isNuc ? 8.0 : 5.5) : 0.0;
    const lookY = _origin.y + (isNuc ? 46.0 + holdFrac * 34.0 : Math.max(11.0, renderR * (0.44 + holdFrac * 0.20)));

    outTarget.set(
      _origin.x + _rightAxis.x * thirdShift,
      lookY,
      _origin.z + _rightAxis.z * thirdShift
    );
    outPos.set(_origin.x + sinAz * holdDist, camY, _origin.z + cosAz * holdDist);
    return fov;
  }

  /**
   * Evaluates Beat 3 — Plume Crane & Orbit Reveal (t = 1.5 .. 9+ s).
   * Smoothly breathes FOV (37 -> 47 deg), cranes upward & arcs ~26..32 deg around the
   * rising Nuclear mushroom / Wilson dome / debris cloud with exact vertical/horizontal
   * frustum fit across Sea, Land, and Midair (ZERO top or bottom clipping!).
   */
  function evalBeat3CraneReveal(ctx, outPos, outTarget) {
    const { surface, typeId, aspect, SurfaceKind, EXPLOSION_SPECS } = ctx;
    const blast = ctx.primaryBlast;
    const isNuc = typeId === 'nuclear';
    const isAir = surface === SurfaceKind.Air;
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.thermobaric;
    const age = blast ? Math.max(1.5, blast.age) : 2.5;
    const life = blast ? Math.max(6.0, blast.life) : spec.lifetimeSec;

    computePlumeEnvelope(ctx, _envelope);
    if (blast) {
      _origin.copy(blast.center);
      _incDir.copy(blast.incomingDir);
      if (blast.plumeFocus) _plumeFocus.copy(blast.plumeFocus);
      else _plumeFocus.copy(blast.center);
    } else {
      _origin.copy(ctx.defaultOrigin);
      _incDir.copy(ctx.defaultIncomingDir);
      _plumeFocus.copy(_origin);
    }

    const revealSpan = Math.max(5.5, Math.min(life - 1.5, 8.5));
    const uLin = clamp((age - 1.5) / revealSpan, 0.0, 1.0);
    // Smooth saturating reveal curve (graceful acceleration, poised settle — zero jerk)
    const uReveal = 1.0 - Math.exp(-2.4 * uLin);
    const uRevealNorm = uReveal / (1.0 - Math.exp(-2.4));

    // Smooth optical FOV breathing: telephoto 37.5..38.5 deg -> expansive 46.5..47.5 deg
    const baseFov = isNuc ? 38.5 : 37.5;
    const peakFov = isNuc ? 47.5 : 46.0;
    const fov = baseFov + (peakFov - baseFov) * smoothstep(1.35, 5.4, age);

    // Unidirectional cinematic orbit arc (+26..+32 deg smoothly across Beat 3)
    const baseAz = solveHeroAzimuth(_incDir);
    const arcSpan = isNuc ? 0.56 : 0.48; // ~32 deg / ~27.5 deg
    const az = baseAz + 0.16 + uRevealNorm * arcSpan;
    const sinAz = Math.sin(az);
    const cosAz = Math.cos(az);

    // Exact projective fit over live rising plume [yBottom .. yTop] + horizontal cap spread
    // Guarantees generous sky headroom above Nuclear mushroom crown + clean sea/range anchor below!
    const totalH = Math.max(48.0, _envelope.yTop - _envelope.yBottom);
    const fillV = isNuc ? 0.61 : 0.68;
    const fillH = isNuc ? 0.71 : 0.74;
    const fitDist = solveFrustumFitDistance(totalH, _envelope.horizRadius, fov, aspect, fillV, fillH);

    // Track wind-sheared plume stem laterally while staying anchored to ground zero
    const windFollow = isAir ? 0.52 : 0.36;
    const lookX = _origin.x + (_plumeFocus.x - _origin.x) * windFollow;
    const lookZ = _origin.z + (_plumeFocus.z - _origin.z) * windFollow;

    if (isAir) {
      // Midair buoyant cloud: keep camera well BELOW cloud center looking heroically UP
      // while fitting the entire mushroom cap / fireball + ocean horizon with generous top margin!
      const lookY = _envelope.yBottom + totalH * (isNuc ? 0.54 : 0.50);
      const craneY = isNuc
        ? clamp(52.0 + uRevealNorm * 68.0, 44.0, Math.min(132.0, _origin.y * 0.60))
        : clamp(25.0 + uRevealNorm * 34.0, 20.0, Math.min(62.0, _origin.y * 0.60));
      const dy = Math.max(0.0, lookY - craneY);
      const horizDist = Math.sqrt(Math.max(fitDist * fitDist - dy * dy * 0.55, fitDist * fitDist * 0.58));
      outTarget.set(lookX, lookY, lookZ);
      outPos.set(lookX + sinAz * horizDist, craneY, lookZ + cosAz * horizDist);
      return fov;
    }

    // Sea & Land: crane smoothly upward so ground zero + breached range / sea wave anchor
    // the lower fifth and the towering mushroom cap crowns the upper third with ~15% sky headroom!
    const lookY = _envelope.yBottom + totalH * (isNuc ? 0.51 : 0.46);
    const craneElev = _origin.y + Math.max(isNuc ? 48.0 : 24.0, fitDist * (isNuc ? 0.22 : 0.25) * (0.68 + 0.32 * uRevealNorm));
    outTarget.set(lookX, lookY, lookZ);
    outPos.set(lookX + sinAz * fitDist, craneElev, lookZ + cosAz * fitDist);
    return fov;
  }

  /**
   * Evaluates Overview Mode — Poised tactical/cinema establishing shot with subtle
   * unidirectional living drift, inbound anticipation awareness, and full-cap framing.
   */
  function evalOverviewMode(ctx, outPos, outTarget) {
    const { surface, typeId, tier, radius, showCliff, aspect, SurfaceKind, EXPLOSION_SPECS, evaluateNuclearState } = ctx;
    const blast = ctx.primaryBlast;
    const inbound = ctx.inbound;
    const isNuc = typeId === 'nuclear';
    const isAir = surface === SurfaceKind.Air;
    const isLand = surface === SurfaceKind.Land;
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.thermobaric;

    if (blast) _origin.copy(blast.center);
    else if (inbound && inbound.targetPos) _origin.set(inbound.targetPos.x, inbound.targetPos.y, inbound.targetPos.z);
    else _origin.copy(ctx.defaultOrigin);

    const estRenderR = blast
      ? blast.renderRadius
      : isNuc
        ? evaluateNuclearState(tier, 0, surface).radiusM * 0.48
        : Math.max(8.0, radius * spec.visualScaleMultiplier * 0.65);

    const age = blast ? Math.max(0.0, blast.age) : 0.0;
    // Gentle telephoto-to-establishing lens breathe (42.5 -> 45.5 deg)
    const fov = isNuc ? 43.0 + 2.5 * smoothstep(1.2, 6.0, age) : 43.0 + 1.5 * smoothstep(1.5, 6.5, age);

    // Subtle unidirectional cinema dolly arc (bounded, poised — zero pendulum sway!)
    const driftAge = blast ? age : (inbound ? inbound.elapsed * 0.5 : 0.0);
    const subtleArc = 0.17 * (1.0 - Math.exp(-driftAge * 0.24));
    const baseAz = isLand ? 0.32 : 0.34; // ~ +19 deg classic 3/4 establishing view
    const az = baseAz - subtleArc;
    const sinAz = Math.sin(az);
    const cosAz = Math.cos(az);

    // Compute generous establishing envelope covering peak Nuclear cap + Land landmarks
    const topH = isNuc ? Math.max(estRenderR * 3.15, 295.0) : Math.max(66.0, estRenderR * 2.25);
    const spanR = isNuc
      ? Math.max(estRenderR * 2.15, 210.0)
      : Math.max(isLand && showCliff ? 72.0 : 54.0, estRenderR * 1.55);

    if (isAir) {
      const totalH = isNuc ? topH + estRenderR * 0.85 : topH + estRenderR * 0.8;
      const fitDist = solveFrustumFitDistance(totalH, spanR, fov, aspect, 0.72, 0.76);
      const airDist = Math.max(fitDist, isNuc ? 530.0 : 205.0);
      const camY = isNuc ? 44.0 + subtleArc * 95.0 : 20.0 + subtleArc * 35.0;
      const lookY = _origin.y + topH * (isNuc ? 0.28 : 0.16);
      outTarget.set(_origin.x, lookY, _origin.z);
      outPos.set(_origin.x + sinAz * airDist, camY, _origin.z + cosAz * airDist);
      return fov;
    }

    const fitDist = solveFrustumFitDistance(topH + 8.0, spanR, fov, aspect, 0.74, 0.78);
    const lookY = _origin.y + topH * (isNuc ? 0.44 : 0.38);

    // Subtle anticipation lean up toward inbound warhead while keeping entire range framed
    let inboundLift = 0.0;
    if (inbound && !blast && inbound.pos) {
      const w = 0.18 * (1.0 - smoothstep(0.2, 0.98, inbound.progress));
      inboundLift = clamp((inbound.pos.y - lookY) * w, 0.0, fitDist * 0.12);
    }

    outTarget.set(_origin.x, lookY + inboundLift, _origin.z);
    outPos.set(
      _origin.x + sinAz * fitDist,
      Math.max(20.0, _origin.y + fitDist * (isNuc ? 0.21 : 0.25)),
      _origin.z + cosAz * fitDist
    );
    return fov;
  }

  /**
   * Evaluates Wave Slice Cinema Mode — Low grazing telephoto (y = 6..18 m above sea/terrain)
   * smoothly tracking the advancing sea wave crest / Land Mach ground ring and refracting
   * shock dome past the basalt cliff / concrete baffle wall / DDG-51 hull!
   */
  function evalWaveSliceMode(ctx, outPos, outTarget) {
    const {
      surface,
      typeId,
      tier,
      radius,
      aspect,
      SurfaceKind,
      EXPLOSION_SPECS,
      evaluateNuclearState,
      nuclearWaves,
      impactWaves,
    } = ctx;
    const blast = ctx.primaryBlast;
    const inbound = ctx.inbound;
    const isNuc = typeId === 'nuclear';
    const isLand = surface === SurfaceKind.Land;
    const isAir = surface === SurfaceKind.Air;
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.thermobaric;

    if (blast) _origin.copy(blast.center);
    else if (inbound && inbound.targetPos) _origin.set(inbound.targetPos.x, inbound.targetPos.y, inbound.targetPos.z);
    else _origin.copy(ctx.defaultOrigin);

    const estRenderR = blast
      ? blast.renderRadius
      : isNuc
        ? evaluateNuclearState(tier, 0, surface).radiusM * 0.48
        : Math.max(8.0, radius * spec.visualScaleMultiplier * 0.65);

    const age = blast ? Math.max(0.0, blast.age) : 0.0;
    const aspectPad = 1.0 / clamp(aspect / 1.42, 0.52, 1.0);

    if (isAir) {
      // Low grazing marine-horizon telephoto looking up through the refracting shock sphere & DDG-51
      const fov = 38.5 + 3.0 * smoothstep(1.0, 5.0, age);
      const az = -0.22 + 0.30 * (1.0 - Math.exp(-age * 0.32));
      const dist = (isNuc ? Math.max(415.0, estRenderR * 4.0) : Math.max(175.0, estRenderR * 3.6)) * aspectPad;
      const grazeY = clamp(10.5 + (isNuc ? 4.5 : 1.0), 8.0, 17.5);
      outPos.set(_origin.x + Math.sin(az) * dist, grazeY, _origin.z + Math.cos(az) * dist);
      const lookY = _origin.y - (isNuc ? 18.0 : 12.0) + Math.min(age, 4.0) * (isNuc ? 14.0 : 5.0);
      outTarget.set(_origin.x, Math.max(12.0, lookY), _origin.z);
      return fov;
    }

    if (isLand) {
      // Low grazing desert proving-range slice tracking the Land Mach ground ring & baffle diffraction
      const estShock = blast
        ? (isNuc
            ? evaluateNuclearState(tier, age, surface).pressureFrontM * 0.42
            : (0.28 + age * (typeId === 'thermobaric' ? 2.75 : 2.15)) * estRenderR)
        : 0.0;
      const shockR = blast && blast.shockRadiusM > 1.0 ? blast.shockRadiusM : estShock;
      const trackFront = clamp(shockR, 0.0, isNuc ? 220.0 : 115.0);
      const fov = 37.0 + 3.5 * smoothstep(1.2, 5.5, age);
      // Sweep cleanly from baffle-wall grazing angle (-28 deg) toward proving corridor (-4 deg)
      const az = -0.49 + 0.42 * (1.0 - Math.exp(-age * 0.35));
      const sinAz = Math.sin(az);
      const cosAz = Math.cos(az);
      const dist = clamp((isNuc ? 145.0 : 72.0) + trackFront * 0.58, 72.0, isNuc ? 310.0 : 165.0) * aspectPad;

      const camX = _origin.x + sinAz * dist;
      const camZ = _origin.z + cosAz * dist;
      const localTerrain = sampleFloorHeight(camX, camZ);
      // Strictly within grazing y = 6..18 m above live terrain!
      const grazeOffset = clamp((isNuc ? 10.5 : 7.2) + trackFront * 0.025, 6.5, 16.5);
      outPos.set(camX, localTerrain + grazeOffset, camZ);

      // Look target rides low along the baffle-wall / container Mach ground ring slice
      const nearPad = Math.hypot(_origin.x, _origin.z) < 40.0;
      const baffleBias = nearPad ? (1.0 - smoothstep(1.8, 5.5, age)) : 0.0;
      const lookX = _origin.x - 8.5 * baffleBias + sinAz * Math.min(trackFront * 0.24, 28.0);
      const lookZ = _origin.z + 3.5 * baffleBias + cosAz * Math.min(trackFront * 0.24, 28.0);
      const lookY = _origin.y + (isNuc ? 14.0 + Math.min(age, 4.0) * 4.5 : 6.5 + Math.min(age, 3.0) * 1.8);
      if (inbound && !blast && inbound.pos) {
        const w = 0.32 * (1.0 - smoothstep(0.15, 0.98, inbound.progress));
        outTarget.set(
          lookX + (inbound.pos.x - lookX) * w * 0.5,
          clamp(lookY + (inbound.pos.y - lookY) * w, lookY, outPos.y + dist * 0.28),
          lookZ + (inbound.pos.z - lookZ) * w * 0.5
        );
      } else {
        outTarget.set(lookX, lookY, lookZ);
      }
      return fov;
    }

    // Sea Wave Slice: ultra-low ocean-skimming telephoto tracking the advancing sea wave crest,
    // refracting shock dome, basalt cliff 1.8x surf splash & DDG-51 pitching in the surge!
    let waveFrontR = 0.0;
    if (nuclearWaves && nuclearWaves.length > 0) {
      for (let i = 0; i < nuclearWaves.length; i++) {
        if (nuclearWaves[i].active && nuclearWaves[i].front > waveFrontR) {
          waveFrontR = nuclearWaves[i].front;
        }
      }
    }
    if (impactWaves && impactWaves.waves && impactWaves.waves.length > 0) {
      for (let i = 0; i < impactWaves.waves.length; i++) {
        const w = impactWaves.waves[i];
        if (!w.active) continue;
        const f = IMPACT_WAVE_CONSTANTS.speed * w.spatialScale * w.age;
        if (f > waveFrontR) waveFrontR = f;
      }
    }

    const fov = 37.5 + 4.0 * smoothstep(1.5, 6.0, age);
    // Track gracefully from left-oblique (-18 deg, framing cliff & crest) across to +14 deg (framing DDG-51 & wave train)
    const az = -0.31 + 0.54 * (1.0 - Math.exp(-(age * 0.26 + waveFrontR * 0.0035)));
    const sinAz = Math.sin(az);
    const cosAz = Math.cos(az);

    const leadStand = isNuc ? 102.0 : 58.0;
    const minDist = isNuc ? 158.0 : 84.0;
    const maxDist = isNuc ? 360.0 : 185.0;
    const dist = clamp(Math.max(minDist, waveFrontR + leadStand), minDist, maxDist) * aspectPad;

    const camX = _origin.x + sinAz * dist;
    const camZ = _origin.z + cosAz * dist;
    const localWater = Math.max(0.0, sampleFloorHeight(camX, camZ));
    // Strictly within grazing y = 6..18 m above water surface!
    const grazeAboveWater = clamp((isNuc ? 9.5 : 7.0) + Math.min(waveFrontR, 180.0) * 0.032, 6.5, 16.5);
    outPos.set(camX, localWater + grazeAboveWater, camZ);

    // Look point rides along the advancing wave crest corridor between ground zero, cliff & DDG-51
    const crestTrackR = Math.min(waveFrontR * 0.44, isNuc ? 78.0 : 38.0);
    const lookX = _origin.x + sinAz * crestTrackR + (isNuc ? 6.0 : 2.0);
    const lookZ = _origin.z + cosAz * crestTrackR;
    const lookY = isNuc
      ? clamp(8.5 + Math.min(waveFrontR, 140.0) * 0.085, 8.5, 22.0)
      : clamp(5.0 + Math.min(age, 3.0) * 1.4, 5.0, 10.0);

    if (inbound && !blast && inbound.pos) {
      const w = 0.34 * (1.0 - smoothstep(0.15, 0.98, inbound.progress));
      outTarget.set(
        lookX + (inbound.pos.x - lookX) * w * 0.5,
        clamp(lookY + (inbound.pos.y - lookY) * w, lookY, outPos.y + dist * 0.28),
        lookZ + (inbound.pos.z - lookZ) * w * 0.5
      );
    } else {
      outTarget.set(lookX, lookY, lookZ);
    }

    return fov;
  }

  /**
   * Evaluates exact speed-of-sound causal shockwave arrival (`t_arrive = dist / 343 m/s`)
   * and fires a physically scaled second-order spring optical recoil jolt once per blast.
   */
  function stepCausalShockwaveRecoil(rawDt, ctx) {
    const blast = ctx.primaryBlast;
    const isOverview = ctx.mode === 'overview';
    const disabled = Boolean(ctx.captureMode);

    if (blast && !blast.expired) {
      const camDist = curPos.distanceTo(blast.center);
      const tArrive = camDist / SPEED_OF_SOUND_MPS;
      lastRecoilArrivalSec = tArrive;

      const blastId = Number.isFinite(blast.id) ? blast.id : Math.round((blast.seed || 0) * 100);
      if (blastId !== lastRecoilBlastId && blast.age >= tArrive && blast.age < tArrive + 0.65) {
        lastRecoilBlastId = blastId;
        lastRecoilTriggered = true;

        if (!disabled && !userOverride) {
          _radial.copy(curPos).sub(blast.center);
          if (_radial.lengthSq() > 1e-4) _radial.normalize();
          else _radial.set(0.0, 0.35, 1.0).normalize();

          const typePunch =
            blast.typeId === 'nuclear'
              ? 1.0
              : blast.typeId === 'thermobaric'
                ? 0.80
                : blast.typeId === 'focused'
                  ? 0.64
                  : blast.typeId === 'he'
                    ? 0.60
                    : blast.typeId === 'cluster'
                      ? 0.52
                      : 0.38;

          const distAtten = clamp((Math.max(12.0, blast.renderRadius) * 1.95) / Math.max(camDist, 22.0), 0.14, 1.0);
          const modeScale = isOverview ? 0.62 : 1.0;
          const kick = distAtten * typePunch * modeScale * (blast.typeId === 'nuclear' ? 2.85 : 1.65);
          lastRecoilPeakMag = kick;

          const latSign = detSignedHash(blast.seed || 1.7, 3.1);
          const upJitter = 0.36 + 0.14 * detSignedHash(blast.seed || 1.7, 9.7);
          _rightAxis.set(-_radial.z, 0.0, _radial.x);
          if (_rightAxis.lengthSq() > 1e-4) _rightAxis.normalize();

          // Sharp causal optical pressure-wave recoil impulse
          recoilVel.addScaledVector(_radial, kick * 10.5);
          recoilVel.y += kick * 5.2 * upJitter;
          recoilVel.addScaledVector(_rightAxis, kick * 3.4 * latSign);

          // Complementary brief optical gimbal pitch/yaw tremor
          targetRecoilVel.y += kick * 6.5;
          targetRecoilVel.addScaledVector(_rightAxis, kick * 4.2 * (-latSign));

          // Crisp micro telephoto lens punch (+0.35..+1.1 deg peak excursion)
          fovRecoilVel += kick * 3.2;
        }
      }
    }

    if (disabled || !(rawDt > 0)) {
      resetRecoilState();
      return;
    }

    // Second-order damped recoil spring (omega = 16.0 rad/s, zeta = 0.68 -> crisp snap + clean decay)
    const omega = 16.0;
    const zeta = 0.68;
    const w2 = omega * omega;
    const damp2 = 2.0 * zeta * omega;

    const stepDt = Math.min(rawDt, 0.033);
    const ax = -w2 * recoilPos.x - damp2 * recoilVel.x;
    const ay = -w2 * recoilPos.y - damp2 * recoilVel.y;
    const az = -w2 * recoilPos.z - damp2 * recoilVel.z;
    recoilVel.x += ax * stepDt;
    recoilVel.y += ay * stepDt;
    recoilVel.z += az * stepDt;
    recoilPos.x += recoilVel.x * stepDt;
    recoilPos.y += recoilVel.y * stepDt;
    recoilPos.z += recoilVel.z * stepDt;

    const tax = -w2 * targetRecoilPos.x - damp2 * targetRecoilVel.x;
    const tay = -w2 * targetRecoilPos.y - damp2 * targetRecoilVel.y;
    const taz = -w2 * targetRecoilPos.z - damp2 * targetRecoilVel.z;
    targetRecoilVel.x += tax * stepDt;
    targetRecoilVel.y += tay * stepDt;
    targetRecoilVel.z += taz * stepDt;
    targetRecoilPos.x += targetRecoilVel.x * stepDt;
    targetRecoilPos.y += targetRecoilVel.y * stepDt;
    targetRecoilPos.z += targetRecoilVel.z * stepDt;

    const afov = -(omega * 0.85) * (omega * 0.85) * fovRecoil - 2.0 * 0.76 * (omega * 0.85) * fovRecoilVel;
    fovRecoilVel += afov * stepDt;
    fovRecoil = clamp(fovRecoil + fovRecoilVel * stepDt, -1.5, 2.2);

    if (recoilPos.lengthSq() < 1e-6 && recoilVel.lengthSq() < 1e-6) {
      recoilPos.set(0, 0, 0);
      recoilVel.set(0, 0, 0);
    }
    if (targetRecoilPos.lengthSq() < 1e-6 && targetRecoilVel.lengthSq() < 1e-6) {
      targetRecoilPos.set(0, 0, 0);
      targetRecoilVel.set(0, 0, 0);
    }
    if (Math.abs(fovRecoil) < 1e-4 && Math.abs(fovRecoilVel) < 1e-4) {
      fovRecoil = 0.0;
      fovRecoilVel = 0.0;
    }
  }

  /**
   * Main per-frame director update.
   * When `userOverride === true`, does ZERO writes to camera/controls (100% manual control!).
   */
  function update(rawDt, simDt, ctx) {
    const safeRawDt = Number.isFinite(rawDt) ? clamp(rawDt, 0.0, 0.05) : 0.016;
    const safeSimDt = Number.isFinite(simDt) ? clamp(simDt, 0.0, 0.05) : 0.0;
    activeMode = ctx.mode || 'overview';

    // Always yield 100% manual control when user has interacted!
    if (userOverride) {
      recoilApplied.set(0, 0, 0);
      return;
    }

    if (safeSimDt > 0) {
      strikeElapsedSec += safeSimDt;
    }

    // Remove previous frame's recoil before evaluating base springs
    recoilApplied.set(0, 0, 0);

    const mode = activeMode;
    const blast = ctx.primaryBlast && !ctx.primaryBlast.expired ? ctx.primaryBlast : null;
    const inbound = ctx.inbound && ctx.inbound.active ? ctx.inbound : null;

    let kPos = 5.2;
    let kTarget = 7.8;
    let kFov = 3.8;

    if (mode === 'overview') {
      activeBeat = inbound && !blast ? 'inbound' : 'overview';
      goalFov = evalOverviewMode(ctx, _goalPos, _goalTarget);
      kPos = 4.8;
      kTarget = 6.8;
      kFov = 3.4;
    } else if (mode === 'wave') {
      activeBeat = 'wave_slice';
      goalFov = evalWaveSliceMode(ctx, _goalPos, _goalTarget);
      kPos = 5.0;
      kTarget = 7.6;
      kFov = 3.6;
    } else {
      // 'follow' ("Plume") & 'director': Full Multi-Beat Motivated Cinema Choreography!
      if (inbound && !blast) {
        activeBeat = 'inbound';
        goalFov = evalBeat1Inbound(ctx, _goalPos, _goalTarget);
        kPos = 7.2;
        kTarget = 10.5;
        kFov = 5.0;
      } else if (blast) {
        const age = Math.max(0.0, blast.age);
        if (age < 1.35) {
          activeBeat = 'impact_hold';
          goalFov = evalBeat2ImpactHold(ctx, _goalPos, _goalTarget);
          kPos = 5.6;
          kTarget = 8.4;
          kFov = 4.2;
        } else if (age < 2.55) {
          // Seamless C2 cross-blend from Beat 2 Hold into Beat 3 Plume Crane & Orbit Reveal
          const blend = smoothstep(1.35, 2.55, age);
          activeBeat = blend < 0.45 ? 'impact_hold' : 'crane_reveal';
          const fov2 = evalBeat2ImpactHold(ctx, _b2Pos, _b2Target);
          const fov3 = evalBeat3CraneReveal(ctx, _b3Pos, _b3Target);
          _goalPos.lerpVectors(_b2Pos, _b3Pos, blend);
          _goalTarget.lerpVectors(_b2Target, _b3Target, blend);
          goalFov = fov2 + (fov3 - fov2) * blend;
          kPos = 4.4;
          kTarget = 6.8;
          kFov = 3.4;
        } else {
          activeBeat = 'crane_reveal';
          goalFov = evalBeat3CraneReveal(ctx, _goalPos, _goalTarget);
          kPos = 3.6;
          kTarget = 6.0;
          kFov = 3.0;
        }
      } else {
        // Idle waiting for strike: poise cleanly on Beat 1 telephoto establishing frame
        activeBeat = 'idle';
        goalFov = evalBeat1Inbound(ctx, _goalPos, _goalTarget);
        kPos = 4.4;
        kTarget = 6.2;
        kFov = 3.2;
      }
    }

    // Ensure director's target camera position clears terrain, waves, cliffs, baffle & DDG-51
    enforceDirectorClearance(_goalPos, true);

    if (pendingSnap || !initialized) {
      curPos.copy(_goalPos);
      curTarget.copy(_goalTarget);
      curFov = goalFov;
      pendingSnap = false;
      initialized = true;
      modeBlendBoost = 0.0;
    } else if (safeRawDt > 0) {
      // Smooth critically-damped exponential approach (slightly softer on mode transitions -> zero whip!)
      if (modeBlendBoost > 0.001) {
        modeBlendBoost *= Math.exp(-safeRawDt * 2.8);
      }
      const modeEase = 1.0 - modeBlendBoost * 0.28;
      const aPos = 1.0 - Math.exp(-safeRawDt * kPos * modeEase);
      const aTarget = 1.0 - Math.exp(-safeRawDt * kTarget * modeEase);
      const aFov = 1.0 - Math.exp(-safeRawDt * kFov);

      curPos.lerp(_goalPos, aPos);
      curTarget.lerp(_goalTarget, aTarget);
      curFov += (goalFov - curFov) * aFov;
    }

    // Step exact speed-of-sound causal shockwave recoil spring
    stepCausalShockwaveRecoil(safeRawDt, ctx);

    // Apply base pose + recoil jolt, then enforce hard terrain/water clearance
    _finalPos.copy(curPos).add(recoilPos);
    enforceDirectorClearance(_finalPos, false);
    recoilApplied.copy(_finalPos).sub(curPos);

    _finalTarget.copy(curTarget).add(targetRecoilPos);
    if (_finalTarget.y < -12.0) _finalTarget.y = -12.0;

    camera.position.copy(_finalPos);
    controls.target.copy(_finalTarget);
    camera.lookAt(_finalTarget);

    const nextFov = clamp(curFov + fovRecoil, 30.0, 49.5);
    if (Math.abs(camera.fov - nextFov) > 1e-4) {
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }
  }

  function getState() {
    return {
      mode: activeMode,
      beat: activeBeat,
      userOverride,
      overrideReason,
      fov: Number(camera.fov.toFixed(3)),
      goalFov: Number(goalFov.toFixed(3)),
      latchedAzDeg: Number((latchedAz / DEG2RAD).toFixed(2)),
      recoilTriggered: lastRecoilTriggered,
      recoilArrivalSec: Number(lastRecoilArrivalSec.toFixed(4)),
      recoilPeakMag: Number(lastRecoilPeakMag.toFixed(4)),
      recoilOffsetLen: Number(recoilPos.length().toFixed(4)),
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
    };
  }

  return {
    update,
    engage,
    notifyUserInput,
    onStrikeLaunched,
    enforceClearance: enforceDirectorClearance,
    resetRecoil: resetRecoilState,
    isUserOverriding() {
      return userOverride;
    },
    getState,
  };
}

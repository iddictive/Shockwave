// Exact JavaScript port of Shockwave C++20 physics & shader parameters
// Mirrors sea_nuclear_wave.hpp, sea_impact_wave.hpp, phonk_warhead.hpp, explosion_profiles.hpp
// Enhanced for cinematic WebGL2 preview with crossed Gerstner storm swells and asymmetric breaking blast surges.

export const SurfaceKind = Object.freeze({
  Sea: 0,
  Land: 1,
  Air: 2,
});

export const WarheadWire = Object.freeze({
  HE: 1,
  Cluster: 2,
  Incendiary: 4,
  Thermobaric: 6,
  TandemJet: 7,
  FocusedContact: 11,
  Nuclear: 100,
});

export const TANDEM_DELAY = 0.22;
export const TANDEM_PRECURSOR_LIFE = 0.16;

export function tandemPrecursor(age) {
  return { age, radiusScale: 0.28, visible: age >= 0 && age < TANDEM_PRECURSOR_LIFE };
}

export function tandemMain(age) {
  return { age: age - TANDEM_DELAY, radiusScale: 1.0, visible: age >= TANDEM_DELAY };
}

export function impactNeedsPressureSnapshot(warhead, age) {
  return age >= 0 && age < 0.62 + (warhead === WarheadWire.TandemJet ? TANDEM_DELAY : 0);
}

export const EXPLOSION_SPECS = Object.freeze({
  nuclear: {
    id: 'nuclear',
    group: 'Strategic',
    name: 'Nuclear',
    subtitle: 'Toroidal buoyant mushroom plume, Wilson condensation shock dome & 14 m sea wave train',
    wireId: WarheadWire.Nuclear,
    color: '#fb923c',
    lifetimeSec: 9.0,
    flameEndSec: 4.2,
    smokeFadeStartSec: 6.0,
    smokeEndSec: 9.0,
    shockMaxSec: 8.0,
    shockSpeedRatio: 1.0,
    visualScaleMultiplier: 1.0,
    defaultRadiusM: 220.0,
    tntEquivalentKg: 15000000.0,
    overpressureFactor: 1.0,
    waveCoupling: 'nuclear',
  },
  he: {
    id: 'he',
    group: 'Conventional',
    name: 'HE Blast',
    subtitle: '450 kg TNT unitary warhead 5-lobe thermal core transitioning to cooling soot column',
    wireId: WarheadWire.HE,
    color: '#f59e0b',
    lifetimeSec: 12.0,
    flameEndSec: 0.84,
    smokeFadeStartSec: 4.6,
    smokeEndSec: 11.4,
    shockMaxSec: 0.42,
    shockSpeedRatio: 2.15,
    visualScaleMultiplier: 2.5,
    defaultRadiusM: 18.0,
    tntEquivalentKg: 450.0,
    overpressureFactor: 1.0,
    waveCoupling: 'impact',
  },
  cluster: {
    id: 'cluster',
    group: 'Conventional',
    name: 'Cluster',
    subtitle: 'Cascading submunition salvo coalescing impact wave rings & crisp flak sparks',
    wireId: WarheadWire.Cluster,
    color: '#38bdf8',
    lifetimeSec: 8.5,
    flameEndSec: 0.56,
    smokeFadeStartSec: 2.8,
    smokeEndSec: 8.1,
    shockMaxSec: 0.34,
    shockSpeedRatio: 2.15,
    visualScaleMultiplier: 2.0,
    defaultRadiusM: 15.0,
    tntEquivalentKg: 18.0,
    overpressureFactor: 1.0,
    waveCoupling: 'impact',
  },
  incendiary: {
    id: 'incendiary',
    group: 'Conventional',
    name: 'Incendiary',
    subtitle: 'Long-burn magnesium thermal pool, heavy dark carbon soot & arcing ballistic embers',
    wireId: WarheadWire.Incendiary,
    color: '#ef4444',
    lifetimeSec: 16.5,
    flameEndSec: 2.45,
    smokeFadeStartSec: 7.2,
    smokeEndSec: 15.8,
    shockMaxSec: 0.38,
    shockSpeedRatio: 2.15,
    visualScaleMultiplier: 2.5,
    defaultRadiusM: 15.4,
    tntEquivalentKg: 280.0,
    overpressureFactor: 0.88,
    waveCoupling: 'impact',
  },
  thermobaric: {
    id: 'thermobaric',
    group: 'Conventional',
    name: 'Thermobaric',
    subtitle: '750 kg fuel-air overpressure wave sustained fireball & expanded condensation dome',
    wireId: WarheadWire.Thermobaric,
    color: '#f97316',
    lifetimeSec: 14.0,
    flameEndSec: 1.35,
    smokeFadeStartSec: 5.8,
    smokeEndSec: 13.4,
    shockMaxSec: 0.56,
    shockSpeedRatio: 2.85,
    visualScaleMultiplier: 3.2,
    defaultRadiusM: 27.3,
    tntEquivalentKg: 750.0,
    overpressureFactor: 1.28,
    waveCoupling: 'impact',
  },
  focused: {
    id: 'focused',
    group: 'Conventional',
    name: 'Focused Jet',
    subtitle: 'Two-stage tandem shaped charge (0.16s precursor + 0.22s delayed Mach plasma lance)',
    wireId: WarheadWire.TandemJet,
    color: '#60a5fa',
    lifetimeSec: 12.0,
    flameEndSec: 0.62,
    smokeFadeStartSec: 3.2,
    smokeEndSec: 8.2,
    shockMaxSec: 0.28,
    shockSpeedRatio: 2.85,
    visualScaleMultiplier: 2.6,
    defaultRadiusM: 14.0,
    tntEquivalentKg: 160.0,
    overpressureFactor: 1.30,
    waveCoupling: 'impact',
  },
});

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function smooth01(t) {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

// Fast deterministic trigonometric FBM helper for irregular azimuthal wave breaking lobes
function pseudoAzimuthNoise(nx, nz, dist, phase) {
  const theta = Math.atan2(nz, nx);
  const w1 = Math.sin(theta * 3.0 + phase * 1.13 + dist * 0.011);
  const w2 = Math.cos(theta * 5.0 - phase * 0.87 + Math.sin(theta * 2.0 + 0.4) * 1.15);
  const w3 = Math.sin(theta * 7.0 + phase * 1.71 - dist * 0.019 + w1 * 0.65);
  const w4 = Math.cos(theta * 11.0 - phase * 2.13 + w2 * 0.72 + dist * 0.027);
  const w5 = Math.sin(theta * 17.0 + phase * 1.43 - w3 * 0.55);
  const value = w1 * 0.34 + w2 * 0.26 + w3 * 0.20 + w4 * 0.12 + w5 * 0.08;
  const deriv =
    Math.cos(theta * 3.0 + phase * 1.13 + dist * 0.011) * 3.0 * 0.34 -
    Math.sin(theta * 5.0 - phase * 0.87 + Math.sin(theta * 2.0 + 0.4) * 1.15) * 5.0 * 0.26 +
    Math.cos(theta * 7.0 + phase * 1.71 - dist * 0.019 + w1 * 0.65) * 7.0 * 0.20 -
    Math.sin(theta * 11.0 - phase * 2.13 + w2 * 0.72 + dist * 0.027) * 11.0 * 0.12;
  return { value, deriv };
}

// ============================================================================
// 6 Crossed Trochoidal Gerstner Storm Swells (real horizontal x,z displacement + Jacobian foam)
// Delivers ~1.4–2.6 m living ocean chop everywhere so the sea is never a calm mirror.
// ============================================================================
const GERSTNER_WAVES = (() => {
  const specs = [
    // [dirX, dirZ, wavelengthM, amplitudeM, steepness, phaseOffset]
    [0.86, 0.51, 96.0, 0.92, 0.54, 0.4],
    [0.24, 0.97, 62.0, 0.64, 0.56, 2.1],
    [-0.64, 0.77, 41.0, 0.48, 0.58, 4.3],
    [0.95, -0.31, 29.0, 0.33, 0.52, 1.7],
    [-0.42, -0.91, 21.0, 0.23, 0.48, 5.2],
    [0.58, -0.81, 14.5, 0.16, 0.44, 3.5],
  ];
  const g = 9.81;
  return specs.map(([dx, dz, lambda, amp, q, phase]) => {
    const len = Math.hypot(dx, dz);
    const nx = dx / len;
    const nz = dz / len;
    const k = (2 * Math.PI) / lambda;
    const c = Math.sqrt(g / k); // deep-water phase speed
    const omega = k * c;
    // Normalized Q share divided by wave count so combined Jacobian avoids excessive self-looping
    const qi = q / (k * amp * specs.length * 0.55);
    return { nx, nz, k, omega, amp, qi, phase };
  });
})();

const GERSTNER_COUNT = GERSTNER_WAVES.length;

export function evaluateGerstnerOcean(x, z, timeSec, windSpeed = 12.0, fade = 1.0) {
  if (fade <= 0.001) {
    return { dx: 0, dy: 0, dz: 0, slopeX: 0, slopeZ: 0, foam: 0, steepness: 0 };
  }
  const windNorm = clamp(windSpeed / 12.0, 0.35, 2.0);
  const ampScale = (0.72 + 0.38 * windNorm) * fade;
  const speedScale = 0.85 + 0.22 * windNorm;

  let dx = 0;
  let dy = 0;
  let dz = 0;
  let dXdx = 1;
  let dXdz = 0;
  let dZdz = 1;
  let dYdx = 0;
  let dYdz = 0;
  let crestSum = 0;

  for (let i = 0; i < GERSTNER_COUNT; i++) {
    const w = GERSTNER_WAVES[i];
    const amp = w.amp * ampScale;
    const q = Math.min(w.qi * 0.65, 0.85 / (w.k * Math.max(amp, 0.05) * GERSTNER_COUNT * 0.42));
    const phase = w.k * (w.nx * x + w.nz * z) - w.omega * speedScale * timeSec + w.phase;
    const c = Math.cos(phase);
    const s = Math.sin(phase);
    const qA = q * amp;
    const wA = w.k * amp;

    // Trochoidal horizontal orbital shift concentrates water into sharp crests and wide troughs
    dx += qA * w.nx * c;
    dz += qA * w.nz * c;
    dy += amp * s;

    // Partial derivatives for exact analytical normal & Jacobian compression determinant
    const sTerm = q * wA * s;
    dXdx -= w.nx * w.nx * sTerm;
    dXdz -= w.nx * w.nz * sTerm;
    dZdz -= w.nz * w.nz * sTerm;

    const cTerm = wA * c;
    dYdx += w.nx * cTerm;
    dYdz += w.nz * cTerm;

    if (s > 0.35) crestSum += (s - 0.35) * amp;
  }

  // Jacobian determinant det(J) = dX/dx * dZ/dz - (dX/dz)^2 -> < 1 means crest folding/breaking!
  const jacobian = dXdx * dZdz - dXdz * dXdz;
  const compression = clamp((0.92 - jacobian) * 1.45, 0, 1);
  const steepness = clamp(crestSum * 0.62 + compression * 0.72, 0, 1);

  // Convert tangent/bitangent surface slopes (accounting for horizontal folding damping)
  const invJac = 1 / Math.max(0.45, jacobian);
  const slopeX = clamp(dYdx * invJac * 0.82, -1.1, 1.1);
  const slopeZ = clamp(dYdz * invJac * 0.82, -1.1, 1.1);

  // Natural whitecap foaming along compressed storm wave crests
  const foam = clamp(smoothstep(0.32, 0.78, compression + crestSum * 0.28) * fade * (0.45 + 0.55 * windNorm), 0, 0.88);

  return { dx, dy, dz, slopeX, slopeZ, foam, steepness };
}

export function cubeRootBlastRadius(baseRadiusM, tntEquivalentKg, referenceKg = 450, overpressureFactor = 1) {
  if (!(baseRadiusM > 0) || !(tntEquivalentKg > 0)) return 0;
  return baseRadiusM * Math.cbrt(tntEquivalentKg / referenceKg) * Math.max(0.1, overpressureFactor);
}

export function evaluateNuclearState(tier, ageSeconds, surface = SurfaceKind.Sea) {
  const t = clamp(Math.round(tier), 1, 10);
  const cubeScale = Math.cbrt(t);
  const age = Math.max(0, Number.isFinite(ageSeconds) ? ageSeconds : 0);
  const refractLife = 1.80;
  const fullPressureLife = 8.0;
  const opticsLife = surface === SurfaceKind.Land ? 5.5 : fullPressureLife;

  const radiusM = 220 * cubeScale;
  const fireRadiusM = 200 * cubeScale;
  const effectRadiusM = 600 * Math.pow(t, 0.45);
  const visibleShockRadiusM = 2500 * Math.pow(t, 0.35);
  const pressureFrontM = visibleShockRadiusM * clamp(age / fullPressureLife, 0, 1);
  let refractionWeight = age < refractLife ? clamp((refractLife - age) / 0.70, 0, 1) : 0;
  if (age >= opticsLife) refractionWeight = 0;

  const u = clamp(age / 9.0, 0, 1);
  const rise = 1 - Math.pow(1 - u, 1.8);
  return {
    tier: t,
    radiusM,
    fireRadiusM,
    effectRadiusM,
    visibleShockRadiusM,
    pressureFrontM,
    refractionWeight,
    stemRiseRatio: 0.25 + 2.35 * rise,
    capRadiusRatio: 0.38 + 0.95 * Math.sqrt(Math.min(1, u * 2.2)),
  };
}

// ============================================================================
// SeaNuclearWave (mirror of sea_nuclear_wave.hpp API + asymmetric breaking surge wall)
// ============================================================================
export const NUCLEAR_WAVE_CONSTANTS = Object.freeze({
  speed: 28.0,
  width: 76.0,
  radius: 680.0,
  maxHeight: 14.0,
  maxActiveWaves: 32,
  retirementTime: 2.5,
  maxCombinedHeight: 22.0,
  maxCombinedSlope: 0.85,
});

function fastExpNegNuclear(x) {
  if (x <= 0) return 1;
  if (x >= 12) return 0;
  const t = 1 + x * (0.25 + x * (0.03125 + x * 0.0026));
  const t2 = t * t;
  return 1 / (t2 * t2);
}

export class SeaNuclearWave {
  constructor(x = 0, z = 0, lengthScale = 1) {
    this.x = x;
    this.z = z;
    this.age = 0;
    this.amplitude = 0;
    this.active = true;
    this.lengthScale = clamp(lengthScale, 1, 10);
    this.normalizedAmplitude = 0;
    this.retirementRemaining = 0;
    this.retiring = false;
    this.front = 0;
    this.sampleWidth = NUCLEAR_WAVE_CONSTANTS.width * this.lengthScale;
    this.innerSquared = 0;
    this.outerSquared = this.sampleWidth * this.sampleWidth;
    this.phaseSin = 0;
    this.phaseCos = 1;
    this.craterAmplitude = 0;
    this.craterRadius = this.sampleWidth;
    this.invWidth = 1 / this.sampleWidth;
    this.invCraterRadius = 1 / this.sampleWidth;
    this.craterNorm = 0;
  }

  lifetime() {
    return (NUCLEAR_WAVE_CONSTANTS.radius * Math.sqrt(this.lengthScale)) / NUCLEAR_WAVE_CONSTANTS.speed;
  }

  advance(seconds) {
    if (!this.active || !(seconds > 0) || !Number.isFinite(seconds)) return;
    this.age += seconds;
    const lifetime = this.lifetime();
    if (this.age >= lifetime) {
      this.active = false;
      this.amplitude = 0;
      this.craterAmplitude = 0;
      this.normalizedAmplitude = 0;
      return;
    }
    const { speed, width, radius, maxHeight, retirementTime } = NUCLEAR_WAVE_CONSTANTS;
    const scaleRoot = Math.sqrt(this.lengthScale);
    this.sampleWidth = width * this.lengthScale;
    this.invWidth = 1 / Math.max(1, this.sampleWidth);
    this.front = this.age * speed * scaleRoot;
    this.craterRadius = this.sampleWidth * 0.85;
    this.invCraterRadius = 1 / Math.max(1, this.craterRadius);

    const craterRise = smooth01(this.age / 0.12);
    const craterDecay = Math.exp(-this.age / (0.68 * scaleRoot));
    this.craterAmplitude = maxHeight * Math.sqrt(scaleRoot) * 0.92 * craterRise * craterDecay;
    this.craterNorm = this.craterAmplitude / maxHeight;

    const effectiveRadius = radius * scaleRoot;
    const progress = clamp(this.front / Math.max(1, effectiveRadius), 0, 1);
    const radialDecay = 1 / (1 + 0.58 * progress + 1.3 * progress * progress);
    const tailFade = smooth01((lifetime - this.age) / (lifetime * 0.35));
    this.normalizedAmplitude = smooth01(this.age / 0.16) * radialDecay * tailFade;

    if (this.retiring) {
      this.retirementRemaining = Math.max(0, this.retirementRemaining - seconds);
      if (this.retirementRemaining <= 0) {
        this.active = false;
        this.amplitude = 0;
        this.craterAmplitude = 0;
        this.normalizedAmplitude = 0;
        return;
      }
      const retireFade = smooth01(this.retirementRemaining / retirementTime);
      this.normalizedAmplitude *= retireFade;
      this.craterAmplitude *= retireFade;
      this.craterNorm *= retireFade;
    }
    this.amplitude = maxHeight * Math.sqrt(scaleRoot) * this.normalizedAmplitude;

    const trainLength = this.sampleWidth * 2.85;
    const leadMargin = this.sampleWidth * 0.92;
    const inner = this.craterAmplitude > 0.05 ? 0 : Math.max(0, this.front - trainLength);
    const outer = Math.max(this.craterRadius * 1.18, this.front + leadMargin);
    this.innerSquared = inner * inner;
    this.outerSquared = outer * outer;

    const phase = this.age * 0.18 + this.x * 0.037 + this.z * 0.053;
    this.phaseSin = Math.sin(phase);
    this.phaseCos = Math.cos(phase);
  }
}

export function evaluateSeaNuclearWave(wave, x, z) {
  if (!wave.active || (wave.amplitude <= 0 && wave.craterAmplitude <= 0)) {
    return { height: 0, dx: 0, dz: 0, slopeX: 0, slopeZ: 0, foam: 0, load: 0 };
  }
  const dx = x - wave.x;
  const dz = z - wave.z;
  const squared = dx * dx + dz * dz;
  if (squared >= wave.outerSquared || (wave.innerSquared > 0 && squared <= wave.innerSquared)) {
    return { height: 0, dx: 0, dz: 0, slopeX: 0, slopeZ: 0, foam: 0, load: 0 };
  }

  const width = wave.sampleWidth;
  const front = wave.front;
  const distance = Math.sqrt(squared);
  const invDist = distance > 0.001 ? 1 / distance : 0;
  const nx = distance > 0.001 ? dx * invDist : 1;
  const nz = distance > 0.001 ? dz * invDist : 0;

  // Multi-frequency irregular azimuthal breaking lobes (kills sterile circular bullseye!)
  const phase = wave.age * 0.24 + wave.x * 0.037 + wave.z * 0.053;
  const az = pseudoAzimuthNoise(nx, nz, distance, phase);
  const azSecondary = pseudoAzimuthNoise(nz, -nx, distance * 1.35 + 17.0, -phase * 0.72 + 1.4);
  const lobe = az.value;
  const lobeDeriv = az.deriv;

  let height = 0;
  let dispRadial = 0;
  let radialSlope = 0;
  let angularSlope = 0;
  let foam = 0;
  let load = 0;

  // Violent scalloped cavitation crater with raised irregular collapse rim
  if (wave.craterAmplitude > 0.01 && distance < wave.craterRadius * 1.2) {
    const warpedR = wave.craterRadius * (0.94 + 0.16 * lobe);
    if (distance < warpedR) {
      const q = distance / Math.max(1, warpedR);
      const rim = 1 - q * q;
      const cavity = rim * rim;
      // Sharp inner depression + chaotic rebound spike
      const rebound = Math.exp(-q * q * 18.0) * smooth01((wave.age - 0.35) / 0.65) * 0.52;
      const lipBump = Math.exp(-Math.pow((q - 0.84) / 0.16, 2.0)) * (0.28 + 0.24 * Math.max(0, azSecondary.value));
      const chop = 0.08 * Math.sin(q * 21.0 - wave.age * 5.0 + azSecondary.value * 2.8) * rim;
      height += wave.craterAmplitude * (-cavity * 1.15 + rebound + lipBump + chop);
      if (distance > 0.001) {
        const dCavity = -4 * q * rim / Math.max(1, warpedR);
        radialSlope += wave.craterAmplitude * (-1.15 * dCavity + (lipBump * (-2 * (q - 0.84) / (0.16 * 0.16)) / Math.max(1, warpedR)));
      }
      foam = Math.max(foam, wave.craterNorm * clamp(lipBump * 1.85 + cavity * 0.55 + Math.abs(chop) * 2.5, 0, 1));
    }
  }

  // Asymmetric steep-fronted breaking surge wall + turbulent trailing wake
  if (wave.amplitude > 0.01) {
    const radialWarp = width * (0.17 * lobe + 0.06 * azSecondary.value);
    const warpedDist = distance - radialWarp;
    // u = 0 at surge crest; u < 0 ahead of crest (steep face); u > 0 behind crest (trailing chaotic wake)
    const u = (front - warpedDist) * wave.invWidth;

    if (u > -0.78 && u < 2.75) {
      // Forward-skewed steep breaking wall profile:
      // rises abruptly on the leading face (u in [-0.30, 0.04]) and falls off slowly into a broken wake
      const surgeFace = smooth01((u + 0.42) / 0.44);
      const surgeBack = fastExpNegNuclear(Math.max(0, u - 0.02) * 1.48);
      const mainWall = surgeFace * surgeBack * (1.0 + 0.22 * smooth01(1.0 - Math.abs(u - 0.02) / 0.26));

      // Secondary trailing asymmetric wave train with irregular breaking chop
      const wakeEnv = smooth01((u - 0.24) / 0.42) * fastExpNegNuclear(Math.max(0, u - 0.35) * 0.85);
      const wPhi = 5.4 * (u - 0.22) + 0.45 * Math.sin(5.4 * (u - 0.22)) + azSecondary.value * 1.45;
      const wakeChop = Math.sin(wPhi) * 0.42 + Math.sin(wPhi * 2.13 + az.value * 2.4) * 0.14;
      const wake = wakeEnv * wakeChop;

      // Subtle leading trough draw-down right in front of the breaking surge wall
      const drawDown = -0.26 * Math.exp(-Math.pow((u + 0.42) / 0.28, 2.0));

      const shape = mainWall * 1.18 + wake + drawDown;
      // Strong azimuthal sector breakup so parts of the ring surge high & curl while others lag
      const sector = clamp(0.76 + 0.34 * lobe + 0.16 * azSecondary.value, 0.40, 1.38);
      const hLocal = wave.amplitude * sector * shape;
      height += hLocal;

      // Horizontal forward push at the steep crest creates genuine leaning breaking-wave overhang!
      dispRadial += hLocal * 0.46 * (mainWall > 0.15 ? 1.0 : 0.35);

      // Finite-difference radial slope for robust steep front normals
      const eps = 0.035;
      const u2 = u + eps;
      const wall2 = smooth01((u2 + 0.42) / 0.44) * fastExpNegNuclear(Math.max(0, u2 - 0.02) * 1.48);
      const dDraw2 = -0.26 * Math.exp(-Math.pow((u2 + 0.42) / 0.28, 2.0));
      const wakeEnv2 = smooth01((u2 - 0.24) / 0.42) * fastExpNegNuclear(Math.max(0, u2 - 0.35) * 0.85);
      const wPhi2 = 5.4 * (u2 - 0.22) + 0.45 * Math.sin(5.4 * (u2 - 0.22)) + azSecondary.value * 1.45;
      const shape2 = wall2 * 1.18 + wakeEnv2 * (Math.sin(wPhi2) * 0.42 + Math.sin(wPhi2 * 2.13 + az.value * 2.4) * 0.14) + dDraw2;
      const dShapeDu = (shape2 - shape) / eps;
      radialSlope += wave.amplitude * sector * (-dShapeDu * wave.invWidth);
      if (distance > 0.001) {
        const dSectorDTheta = 0.34 * lobeDeriv;
        const dUDTheta = -0.17 * lobeDeriv;
        angularSlope += wave.amplitude * (dSectorDTheta * shape + sector * dShapeDu * dUDTheta) * invDist;
      }

      load = wave.normalizedAmplitude * sector * clamp(mainWall * 1.15 + Math.max(0, wake) * 0.65, 0, 1.3);

      // Violent whitewater foam along the steep breaking face + lacy trailing wake turbulence
      const faceBreak = clamp((u + 0.28) / 0.32, 0, 1) * clamp(1.0 - (u - 0.16) / 0.46, 0, 1);
      const crestBreak = clamp((shape - 0.28) / 0.52, 0, 1);
      const wakeTurbulence = wakeEnv * clamp(0.45 + 0.55 * (azSecondary.value * 0.6 + Math.abs(wakeChop)), 0, 1) * 0.68;
      const irregularFoam = clamp(0.60 + 0.45 * azSecondary.value + 0.25 * lobe, 0.2, 1.2);
      const localFoam = wave.normalizedAmplitude * sector * Math.max(
        faceBreak * 0.96 * irregularFoam,
        crestBreak * crestBreak * irregularFoam,
        wakeTurbulence
      );
      foam = Math.max(foam, clamp(localFoam, 0, 1));
    }
  }

  return {
    height,
    dx: dispRadial * nx,
    dz: dispRadial * nz,
    slopeX: radialSlope * nx - angularSlope * nz,
    slopeZ: radialSlope * nz + angularSlope * nx,
    foam,
    load,
  };
}

export function accumulateAndClampNuclearWaves(out) {
  const maxH = NUCLEAR_WAVE_CONSTANTS.maxCombinedHeight;
  if (Math.abs(out.height) > maxH * 0.5) {
    out.height = maxH * Math.tanh(out.height / maxH);
  }
  const maxS = NUCLEAR_WAVE_CONSTANTS.maxCombinedSlope;
  const slopeSq = out.slopeX * out.slopeX + out.slopeZ * out.slopeZ;
  if (slopeSq > 0.01) {
    const slopeLen = Math.sqrt(slopeSq);
    const clampedSlope = maxS * Math.tanh(slopeLen / maxS);
    const scale = clampedSlope / slopeLen;
    out.slopeX *= scale;
    out.slopeZ *= scale;
  }
  return out;
}

// ============================================================================
// SeaImpactWaves (mirror of sea_impact_wave.hpp API + cavitation crater & asymmetric breaking rim)
// ============================================================================
export const IMPACT_WAVE_CONSTANTS = Object.freeze({
  capacity: 8,
  lifetime: 6.0,
  speed: 11.0,
  width: 10.0,
  height: 0.95,
});

export class SeaImpactWaves {
  constructor() {
    this.waves = [];
  }

  active() {
    return this.waves.length > 0;
  }

  clear() {
    this.waves.length = 0;
  }

  start(x, z, blastRadius, strengthMultiplier = 1.0) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !(blastRadius > 0)) return;
    const scale = clamp(Math.sqrt(blastRadius / 18.0) * strengthMultiplier, 0.18, 3.6);
    for (const w of this.waves) {
      const dx = x - w.x;
      const dz = z - w.z;
      if (w.age < 0.5 && dx * dx + dz * dz < 100.0) {
        if (scale > w.scale) {
          w.scale = scale;
          w.spatialScale = Math.sqrt(scale);
        }
        return;
      }
    }
    if (this.waves.length >= IMPACT_WAVE_CONSTANTS.capacity) return;
    this.waves.push({
      x,
      z,
      age: 0,
      scale,
      spatialScale: Math.sqrt(scale),
      craterStrength: strengthMultiplier,
    });
  }

  advance(seconds) {
    if (!(seconds > 0) || !Number.isFinite(seconds)) return;
    const next = [];
    for (const w of this.waves) {
      w.age += seconds;
      if (w.age < IMPACT_WAVE_CONSTANTS.lifetime) next.push(w);
    }
    this.waves = next;
  }

  evaluate(x, z) {
    let height = 0;
    let dispX = 0;
    let dispZ = 0;
    let slopeX = 0;
    let slopeZ = 0;
    let foam = 0;
    const { lifetime, speed, width, height: baseH } = IMPACT_WAVE_CONSTANTS;

    for (const wave of this.waves) {
      const dx = x - wave.x;
      const dz = z - wave.z;
      const distance2 = dx * dx + dz * dz;
      const sScale = wave.spatialScale;
      const waveWidth = width * sScale * (1 + 0.38 * (wave.age / lifetime));
      const front = speed * sScale * wave.age;
      const outer = front + waveWidth * 1.45;
      if (distance2 >= outer * outer) continue;

      const distance = Math.sqrt(distance2);
      const nx = distance > 0.001 ? dx / distance : 1;
      const nz = distance > 0.001 ? dz / distance : 0;
      const az = pseudoAzimuthNoise(nx, nz, distance, wave.age * 0.45 + wave.x * 0.11);

      // Fresh dark impact cavitation crater + steep crown rim (dramatic for FocusedJet & Thermobaric!)
      const craterR = Math.max(12.0, waveWidth * 1.45) * (0.85 + 0.35 * smooth01(wave.age / 0.45));
      if (distance < craterR * 1.45) {
        const cLife = smooth01(wave.age / 0.04) * Math.exp(-wave.age / 1.35);
        const cq = distance / Math.max(1, craterR);
        const cAmp = baseH * wave.scale * 2.15 * Math.max(1.0, wave.craterStrength || 1.0) * cLife;
        if (cq < 1.0) {
          const rim = 1 - cq * cq;
          height -= cAmp * rim * rim;
          if (distance > 0.001) {
            const dC = (4 * cq * rim * cAmp) / craterR;
            slopeX += dC * nx;
            slopeZ += dC * nz;
          }
          // Keep cavity center dark water so crater reads cleanly instead of solid white!
          foam = Math.max(foam, clamp(cLife * smoothstep(0.55, 0.96, cq) * 0.65, 0, 0.72));
        }
        // Raised violent splash lip right around the cavity
        const lip = Math.exp(-Math.pow((cq - 0.96) / 0.28, 2.0)) * (0.78 + 0.26 * az.value);
        height += cAmp * 0.56 * lip;
        foam = Math.max(foam, clamp(cLife * lip * 0.92, 0, 0.88));
      }

      // Asymmetric steep-fronted outward breaking ring
      const warpedDist = distance - waveWidth * 0.16 * az.value;
      const u = (front - warpedDist) / Math.max(1, waveWidth);
      if (u > -0.82 && u < 2.2) {
        const radialFalloff = 1 / Math.sqrt(1 + distance / Math.max(5.0, waveWidth));
        const envTime = smooth01(wave.age / 0.18) * smooth01((lifetime - wave.age) / 2.2);
        const sector = clamp(0.75 + 0.35 * az.value, 0.35, 1.35);
        const amp = baseH * 1.65 * wave.scale * radialFalloff * envTime * sector;

        const leadFace = smooth01((u + 0.42) / 0.40);
        const trailBack = fastExpNegNuclear(Math.max(0, u - 0.02) * 1.65);
        const ripple = Math.sin(u * 5.2 + az.value * 1.2) * 0.26 * fastExpNegNuclear(Math.max(0, u) * 0.9);
        const shape = leadFace * trailBack * 1.25 + ripple * smooth01(u + 0.1);
        const hLoc = amp * shape;
        height += hLoc;
        dispX += hLoc * 0.35 * nx;
        dispZ += hLoc * 0.35 * nz;

        const slopeMag = amp * (shape - ripple * 0.5) * 0.65 / Math.max(2.0, waveWidth);
        slopeX += slopeMag * nx * (u < 0 ? -2.2 : 0.9);
        slopeZ += slopeMag * nz * (u < 0 ? -2.2 : 0.9);

        if (shape > 0.16) {
          foam = Math.max(foam, clamp((shape - 0.14) / 0.62 * envTime * sector, 0, 0.95));
        }
      }
    }
    return { height, dx: dispX, dz: dispZ, slopeX, slopeZ, foam };
  }
}

// Single source of truth for combined Gerstner storm ocean + blast wave surface
export function evaluateSeaSurfaceAt(x, z, timeSec, windSpeed, nuclearWaves, impactWaves, useBlastWaves = true) {
  const farDist = Math.abs(x) + Math.abs(z);
  const swellFade = farDist < 780 ? 1.0 : Math.max(0.0, 1.0 - (farDist - 780) / 1450);
  const g = evaluateGerstnerOcean(x, z, timeSec, windSpeed, swellFade);

  let dx = g.dx;
  let dy = g.dy;
  let dz = g.dz;
  let slopeX = g.slopeX;
  let slopeZ = g.slopeZ;
  let foam = g.foam;
  let load = g.steepness * 0.28;
  const steepness = g.steepness;

  if (useBlastWaves && (nuclearWaves.length > 0 || impactWaves.active())) {
    if (nuclearWaves.length > 0) {
      const acc = { height: 0, dx: 0, dz: 0, slopeX: 0, slopeZ: 0, foam: 0, load: 0 };
      for (let k = 0; k < nuclearWaves.length; k++) {
        const s = evaluateSeaNuclearWave(nuclearWaves[k], x, z);
        acc.height += s.height;
        acc.dx += s.dx;
        acc.dz += s.dz;
        acc.slopeX += s.slopeX;
        acc.slopeZ += s.slopeZ;
        if (s.foam > acc.foam) acc.foam = s.foam;
        if (s.load > acc.load) acc.load = s.load;
      }
      accumulateAndClampNuclearWaves(acc);
      dy += acc.height;
      dx += acc.dx * 0.65;
      dz += acc.dz * 0.65;
      slopeX += acc.slopeX;
      slopeZ += acc.slopeZ;
      foam = Math.max(foam, acc.foam);
      load = Math.max(load, acc.load);
    }
    if (impactWaves.active()) {
      const imp = impactWaves.evaluate(x, z);
      dy += imp.height;
      dx += imp.dx * 0.55;
      dz += imp.dz * 0.55;
      slopeX += imp.slopeX;
      slopeZ += imp.slopeZ;
      foam = Math.max(foam, imp.foam);
      load = Math.max(load, clamp(Math.abs(imp.height) / 1.4, 0, 0.95));
    }
  }

  return { dx, dy, dz, slopeX, slopeZ, foam: clamp(foam, 0, 1), load: clamp(load, 0, 1), steepness };
}

export function sampleWaveCrossSection(nuclearWaves, impactWaves, originX, originZ, maxRadius = 260, samples = 96) {
  const out = [];
  for (let i = 0; i <= samples; i++) {
    const r = (i / samples) * maxRadius;
    const px = originX + r;
    const pz = originZ;
    const acc = { height: 0, slopeX: 0, slopeZ: 0, foam: 0, load: 0 };
    for (const nw of nuclearWaves) {
      const s = evaluateSeaNuclearWave(nw, px, pz);
      acc.height += s.height;
      acc.slopeX += s.slopeX;
      acc.slopeZ += s.slopeZ;
      acc.foam = Math.max(acc.foam, s.foam);
      acc.load = Math.max(acc.load, s.load);
    }
    accumulateAndClampNuclearWaves(acc);
    const imp = impactWaves.evaluate(px, pz);
    out.push({ r, height: acc.height + imp.height, foam: Math.max(acc.foam, imp.foam) });
  }
  return out;
}

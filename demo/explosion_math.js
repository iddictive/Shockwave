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

// Single source of truth for combined Gerstner storm ocean + blast wave + wake + splash + pressure-front surface
export function evaluateSeaSurfaceAt(
  x,
  z,
  timeSec,
  windSpeed,
  nuclearWaves,
  impactWaves,
  useBlastWaves = true,
  hullWake = null,
  splashSystem = null,
  pressureFront = null
) {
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

  if (useBlastWaves && (nuclearWaves.length > 0 || impactWaves.active() || (pressureFront && pressureFront.strength > 0.001))) {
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
    if (pressureFront && pressureFront.strength > 0.001) {
      const pr = evaluatePressureWaterResponse(
        pressureFront.x,
        pressureFront.z,
        pressureFront.frontRadius,
        pressureFront.width,
        pressureFront.strength,
        x,
        z
      );
      dy += pr.height;
      slopeX += pr.slopeX;
      slopeZ += pr.slopeZ;
      foam = Math.max(foam, pr.foam);
    }
  }

  if (hullWake && hullWake.speedMps > 0.1) {
    const wk = evaluateKelvinWake(hullWake, x, z, timeSec);
    dy += wk.height;
    slopeX += wk.slopeX;
    slopeZ += wk.slopeZ;
    foam = Math.max(foam, wk.foam);
  }

  if (splashSystem && splashSystem.active()) {
    const sp = splashSystem.evaluate(x, z);
    dy += sp.height;
    slopeX += sp.slopeX;
    slopeZ += sp.slopeZ;
    foam = Math.max(foam, sp.foam);
  }

  return { dx, dy, dz, slopeX, slopeZ, foam: clamp(foam, 0, 1), load: clamp(load, 0, 1), steepness };
}

// ============================================================================
// Corsairs Weather Engine, 8-Lane Coprime Rain Field & Marine Aerosol Optics
// ============================================================================
export function weatherFogDensity(rain = 0, mist = 0) {
  return 0.000005 + 0.00004 * clamp(rain, 0, 1) + 0.000018 * clamp(mist, 0, 1) * (1 - clamp(rain, 0, 1));
}

export function marineAerosol(density) {
  return Number.isFinite(density) && density > 0 ? density * 6.0 : 0.0;
}

export function marineColumn(aerosol, eyeY, endY) {
  const rain = clamp((aerosol - 30e-6) / 240e-6, 0, 1);
  const H = 200.0 + (420.0 - 200.0) * rain;
  const marine = (H * H) / ((H + Math.max(eyeY, 0)) * (H + Math.max(endY, 0)));
  return aerosol * (marine + (1.0 - marine) * (0.40 + 0.35 * rain));
}

export class WeatherEngine {
  constructor() {
    this.coverage = 0.58;
    this.rain = 0.0;
    this.storm = 0.0;
    this.mist = 0.20;
    this.speed = 12.0;
    this.angle = 0.54;
    this.targetRain = 0.0;
    this.targetStorm = 0.0;
    this.targetMist = 0.20;
    this.targetSpeed = 12.0;
    this.clock = 0.0;
  }

  setTargets({ rain = this.targetRain, storm = this.targetStorm, mist = this.targetMist, speed = this.targetSpeed } = {}) {
    this.targetRain = clamp(rain, 0, 1);
    this.targetStorm = clamp(storm, 0, 1);
    this.targetMist = clamp(mist, 0, 1);
    this.targetSpeed = clamp(speed, 0, 40);
  }

  snap(opts = {}) {
    this.setTargets(opts);
    this.rain = this.targetRain;
    this.storm = this.targetStorm;
    this.mist = this.targetMist;
    this.speed = this.targetSpeed;
    this.coverage = clamp(0.45 + Math.max(this.rain, this.storm) * 0.50, 0.2, 1.0);
  }

  advance(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    this.clock += dt;
    const k = 1 - Math.exp(-dt * 2.2);
    this.rain += (this.targetRain - this.rain) * k;
    this.storm += (this.targetStorm - this.storm) * k;
    this.mist += (this.targetMist - this.mist) * k;
    this.speed += (this.targetSpeed - this.speed) * k;
    this.coverage = clamp(0.42 + Math.max(this.rain, this.storm) * 0.55, 0.2, 1.0);
  }

  gustSpeed() {
    const wave = 0.62 * Math.sin(this.clock * 0.42) + 0.38 * Math.sin(this.clock * 1.07);
    const scale = 0.08 + 0.10 * this.storm + 0.05 * this.coverage;
    return clamp(this.speed * (1 + wave * scale), 0.5, 40.0);
  }

  windXZ() {
    const s = this.gustSpeed();
    return [Math.sin(this.angle) * s, Math.cos(this.angle) * s];
  }

  fogDensity() {
    return weatherFogDensity(this.rain, this.mist);
  }

  aerosol() {
    return marineAerosol(this.fogDensity());
  }
}

export const RAIN_LIMIT = 5000;
export const RAIN_SPAN_XZ = Object.freeze([34.0, 53.0, 79.0, 113.0, 41.0, 67.0, 97.0, 131.0]);
export const RAIN_SPAN_Y = Object.freeze([26.0, 38.0, 52.0, 68.0, 30.0, 44.0, 58.0, 76.0]);
export const RAIN_FALL = Object.freeze([17.5, 20.5, 23.5, 19.0, 25.0, 22.0, 18.5, 26.5]);
export const RAIN_DRIFT = Object.freeze([0.58, 0.49, 0.41, 0.53, 0.38, 0.46, 0.55, 0.43]);

function stdRemainder(a, b) {
  const r = a - Math.round(a / b) * b;
  return r;
}

export class RainField {
  constructor() {
    this.phase = Array.from({ length: 8 }, () => [0, 0, 0]);
  }

  advance(dt, wx, wz) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    for (let i = 0; i < 8; i++) {
      const p = this.phase[i];
      p[0] = stdRemainder(p[0] + wx * RAIN_DRIFT[i] * dt, RAIN_SPAN_XZ[i]);
      p[1] = stdRemainder(p[1] - RAIN_FALL[i] * dt, RAIN_SPAN_Y[i]);
      p[2] = stdRemainder(p[2] + wz * RAIN_DRIFT[i] * dt, RAIN_SPAN_XZ[i]);
    }
  }

  packUniforms(eyeX, eyeY, eyeZ, wx, wz, outShifts, outVelocities) {
    for (let i = 0; i < 8; i++) {
      const p = this.phase[i];
      outShifts[i].set(
        stdRemainder((p[0] - eyeX) / RAIN_SPAN_XZ[i], 1.0) + 0.5,
        stdRemainder((p[1] - eyeY) / RAIN_SPAN_Y[i], 1.0) + 0.5,
        stdRemainder((p[2] - eyeZ) / RAIN_SPAN_XZ[i], 1.0) + 0.5,
        RAIN_SPAN_XZ[i]
      );
      outVelocities[i].set(wx * RAIN_DRIFT[i], -RAIN_FALL[i], wz * RAIN_DRIFT[i], RAIN_SPAN_Y[i]);
    }
  }
}

// ============================================================================
// Kelvin V-Wake, Water-Entry Splash Crowns & Shockwave Pressure-Front Water
// ============================================================================
export function evaluateKelvinWake(hull, x, z, timeSec) {
  const speed = clamp(hull.speedMps ?? 9.0, 0, 30);
  if (speed <= 0.1) return { height: 0, slopeX: 0, slopeZ: 0, foam: 0 };

  const heading = hull.headingRad ?? 0;
  const halfLen = hull.halfLength ?? 32.0;
  const halfBeam = hull.halfBeam ?? 6.2;
  const fx = Math.sin(heading), fz = Math.cos(heading);
  const rx = Math.cos(heading), rz = -Math.sin(heading);

  const dx = x - hull.x;
  const dz = z - hull.z;
  const along = dx * fx + dz * fz;
  const across = dx * rx + dz * rz;
  const absAcross = Math.abs(across);

  let foam = 0;
  let height = 0;
  let slopeX = 0;
  let slopeZ = 0;

  const ex = across / Math.max(halfBeam * 1.15, 1.0);
  const ez = along / Math.max(halfLen * 1.06, 1.0);
  const ell = Math.sqrt(ex * ex + ez * ez);
  if (ell > 0.72 && ell < 1.55) {
    const ring = Math.exp(-Math.pow((ell - 1.0) / 0.24, 2.0));
    foam = Math.max(foam, ring * (0.72 + 0.35 * clamp(ez, 0, 1)) * 0.78);
  }

  const aftDist = halfLen * 0.88 - along;
  if (aftDist > 0 && aftDist < 240) {
    const kelvinTan = 0.35355339;
    const armCenter = halfBeam * 0.55 + aftDist * kelvinTan;
    const armWidth = 2.6 + aftDist * 0.072;
    const fade = Math.exp(-aftDist / 135.0) * clamp(speed / 9.0, 0.15, 1.25);
    const armDist = (absAcross - armCenter) / armWidth;
    const armEnv = Math.exp(-armDist * armDist);

    const wavePhase = aftDist * 0.42 - timeSec * (2.6 + speed * 0.22);
    const cuspH = armEnv * (0.36 + 0.28 * Math.cos(wavePhase)) * fade;
    const dCuspAcross = cuspH * (-2.0 * armDist / armWidth) * (across >= 0 ? 1 : -1);

    const sternDist = -halfLen * 0.85 - along;
    let sternFoam = 0;
    if (sternDist > 0 && sternDist < 180) {
      const propW = halfBeam * (0.58 + sternDist * 0.018);
      const propEnv = Math.exp(-Math.pow(absAcross / propW, 2.0));
      sternFoam = propEnv * Math.exp(-sternDist / 95.0) * 0.72 * clamp(speed / 9.0, 0.15, 1.25);
    }

    height = cuspH;
    slopeX = dCuspAcross * rx;
    slopeZ = dCuspAcross * rz;
    foam = Math.max(foam, armEnv * fade * 0.76, sternFoam);
  }

  return { height, slopeX, slopeZ, foam };
}

export class SplashCrownSystem {
  constructor() {
    this.crowns = [];
  }

  clear() {
    this.crowns.length = 0;
  }

  active() {
    return this.crowns.length > 0;
  }

  trigger(x, z, radius = 16.0, strength = 1.0) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const r = clamp(radius, 3.0, 180.0);
    if (this.crowns.length >= 12) this.crowns.shift();
    this.crowns.push({
      x,
      z,
      age: 0,
      lifetime: clamp(1.6 + r * 0.05, 1.8, 4.2),
      radius: clamp(r * 0.68, 5.5, 38.0),
      peakHeight: clamp(Math.sqrt(r) * 1.45 * strength, 2.2, 18.0),
      strength,
    });
  }

  advance(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    this.crowns = this.crowns.filter((c) => {
      c.age += dt;
      return c.age < c.lifetime;
    });
  }

  evaluate(x, z) {
    let height = 0, slopeX = 0, slopeZ = 0, foam = 0;
    for (const c of this.crowns) {
      const dx = x - c.x, dz = z - c.z;
      const t = c.age / c.lifetime;
      const ringR = c.radius * (0.35 + 1.05 * Math.sqrt(t));
      const thick = Math.max(2.2, c.radius * (0.28 + 0.16 * t));
      const maxR = ringR + thick * 2.2;
      if (dx * dx + dz * dz > maxR * maxR) continue;
      const dist = Math.sqrt(dx * dx + dz * dz);
      const inv = dist > 0.001 ? 1 / dist : 0;
      const nx = dist > 0.001 ? dx * inv : 1;
      const nz = dist > 0.001 ? dz * inv : 0;
      const q = (dist - ringR) / thick;
      const envTime = clamp(c.age / 0.08, 0, 1) * Math.pow(1 - t, 1.45);
      const crown = Math.exp(-q * q);
      const h = c.peakHeight * 0.42 * crown * envTime;
      const dH = h * (-2 * q / thick);
      let cavity = 0;
      if (dist < ringR * 0.92) {
        const cq = dist / Math.max(ringR * 0.92, 1.0);
        const rim = 1 - cq * cq;
        cavity = -c.peakHeight * 0.28 * rim * rim * envTime * (1 - t);
      }
      height += h + cavity;
      slopeX += dH * nx;
      slopeZ += dH * nz;
      foam = Math.max(foam, clamp(crown * envTime * 1.15, 0, 1));
    }
    return { height, slopeX, slopeZ, foam };
  }
}

export function evaluatePressureWaterResponse(originX, originZ, frontRadius, width, strength, x, z) {
  if (!(frontRadius > 0.5) || !(width > 0.5) || !(strength > 0.001)) {
    return { height: 0, slopeX: 0, slopeZ: 0, foam: 0 };
  }
  const dx = x - originX, dz = z - originZ;
  const outer = frontRadius + width * 2.2;
  const inner = Math.max(0, frontRadius - width * 2.2);
  const d2 = dx * dx + dz * dz;
  if (d2 > outer * outer || d2 < inner * inner) {
    return { height: 0, slopeX: 0, slopeZ: 0, foam: 0 };
  }
  const dist = Math.sqrt(d2);
  const inv = dist > 0.001 ? 1 / dist : 0;
  const nx = dist > 0.001 ? dx * inv : 1;
  const nz = dist > 0.001 ? dz * inv : 0;
  const q = (dist - frontRadius) / width;
  const dip = -0.85 * Math.exp(-q * q);
  const rimQ = (dist - (frontRadius + width * 0.65)) / (width * 0.6);
  const rim = 0.55 * Math.exp(-rimQ * rimQ);
  const height = (dip + rim) * strength;
  const dH = ((-2 * q / width) * dip + (-2 * rimQ / (width * 0.6)) * rim) * strength;
  return {
    height,
    slopeX: dH * nx,
    slopeZ: dH * nz,
    foam: clamp(Math.exp(-rimQ * rimQ) * strength * 0.65, 0, 0.92),
  };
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

// ============================================================================
// Seeded PRNG (mulberry32) — zero unseeded Math.random() in simulation/VFX
// ============================================================================
export function createSeededRng(seed = 1337) {
  let a = (seed >>> 0) || 1;
  return function nextRandom() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// Land Cratering, Ejecta Curtain, Base Surge, Scorch & Ground Mach Stem
// 1:1 JS port of include/shockwave/land_interaction.hpp
// ============================================================================
export const LAND_CRATER_CAPACITY = 16;

export function surfacePlumePalette(typeId, surface = SurfaceKind.Land) {
  if (surface === SurfaceKind.Air) {
    switch (typeId) {
      case 'nuclear':
        return { sootShadow: [0.020, 0.022, 0.028], sootLit: [0.36, 0.37, 0.40], baseSurgeDust: [0.28, 0.32, 0.38], emberTint: [1.0, 0.56, 0.18], dustVsSteam: 0, baseSurgeGain: 0, debrisGain: 0, debrisHeat: 0, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'incendiary':
        return { sootShadow: [0.012, 0.011, 0.012], sootLit: [0.14, 0.13, 0.13], baseSurgeDust: [0.18, 0.16, 0.15], emberTint: [1.0, 0.42, 0.06], dustVsSteam: 0, baseSurgeGain: 0, debrisGain: 0.15, debrisHeat: 0.90, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'focused':
        return { sootShadow: [0.018, 0.022, 0.030], sootLit: [0.32, 0.36, 0.42], baseSurgeDust: [0.35, 0.62, 0.88], emberTint: [0.42, 0.82, 1.0], dustVsSteam: 0, baseSurgeGain: 0, debrisGain: 0.35, debrisHeat: 1.0, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'cluster':
        return { sootShadow: [0.018, 0.020, 0.024], sootLit: [0.30, 0.31, 0.34], baseSurgeDust: [0.28, 0.30, 0.34], emberTint: [1.0, 0.54, 0.14], dustVsSteam: 0, baseSurgeGain: 0, debrisGain: 0.25, debrisHeat: 0.55, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'thermobaric':
        return { sootShadow: [0.014, 0.015, 0.019], sootLit: [0.24, 0.25, 0.28], baseSurgeDust: [0.26, 0.28, 0.32], emberTint: [1.0, 0.48, 0.10], dustVsSteam: 0, baseSurgeGain: 0, debrisGain: 0.20, debrisHeat: 0.45, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      default:
        return { sootShadow: [0.015, 0.017, 0.021], sootLit: [0.28, 0.29, 0.33], baseSurgeDust: [0.26, 0.28, 0.32], emberTint: [1.0, 0.50, 0.12], dustVsSteam: 0, baseSurgeGain: 0, debrisGain: 0.20, debrisHeat: 0.45, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
    }
  }
  if (surface === SurfaceKind.Sea) {
    switch (typeId) {
      case 'nuclear':
        return { sootShadow: [0.009, 0.011, 0.015], sootLit: [0.14, 0.15, 0.17], baseSurgeDust: [0.38, 0.46, 0.56], emberTint: [1.0, 0.48, 0.08], dustVsSteam: 0, baseSurgeGain: 1.0, debrisGain: 0, debrisHeat: 0, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'incendiary':
        return { sootShadow: [0.008, 0.009, 0.012], sootLit: [0.075, 0.078, 0.088], baseSurgeDust: [0.26, 0.32, 0.38], emberTint: [1.0, 0.38, 0.04], dustVsSteam: 0.08, baseSurgeGain: 0.65, debrisGain: 0, debrisHeat: 0.85, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'focused':
        return { sootShadow: [0.010, 0.014, 0.020], sootLit: [0.24, 0.32, 0.40], baseSurgeDust: [0.56, 0.68, 0.80], emberTint: [0.28, 0.78, 1.0], dustVsSteam: 0, baseSurgeGain: 1.15, debrisGain: 0, debrisHeat: 0.30, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'cluster':
        return { sootShadow: [0.009, 0.011, 0.015], sootLit: [0.12, 0.14, 0.17], baseSurgeDust: [0.42, 0.50, 0.58], emberTint: [1.0, 0.46, 0.08], dustVsSteam: 0.05, baseSurgeGain: 0.85, debrisGain: 0, debrisHeat: 0.25, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      case 'thermobaric':
        return { sootShadow: [0.008, 0.010, 0.014], sootLit: [0.10, 0.11, 0.13], baseSurgeDust: [0.40, 0.48, 0.56], emberTint: [1.0, 0.46, 0.07], dustVsSteam: 0.05, baseSurgeGain: 1.20, debrisGain: 0, debrisHeat: 0.20, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
      default:
        return { sootShadow: [0.008, 0.010, 0.013], sootLit: [0.10, 0.115, 0.135], baseSurgeDust: [0.38, 0.46, 0.54], emberTint: [1.0, 0.48, 0.08], dustVsSteam: 0.05, baseSurgeGain: 0.90, debrisGain: 0, debrisHeat: 0.20, scorchGain: 0, emberDecaySec: 0, craterDepthRatio: 0, rimHeightRatio: 0 };
    }
  }
  switch (typeId) {
    case 'nuclear':
      return { sootShadow: [0.018, 0.014, 0.010], sootLit: [0.26, 0.21, 0.16], baseSurgeDust: [0.36, 0.27, 0.19], emberTint: [1.0, 0.46, 0.09], dustVsSteam: 0.96, baseSurgeGain: 1.35, debrisGain: 1.30, debrisHeat: 0.35, scorchGain: 1.25, emberDecaySec: 14.0, craterDepthRatio: 0.145, rimHeightRatio: 0.078 };
    case 'thermobaric':
      return { sootShadow: [0.016, 0.012, 0.009], sootLit: [0.22, 0.17, 0.125], baseSurgeDust: [0.34, 0.26, 0.18], emberTint: [1.0, 0.44, 0.07], dustVsSteam: 0.88, baseSurgeGain: 1.45, debrisGain: 0.90, debrisHeat: 0.32, scorchGain: 1.15, emberDecaySec: 7.5, craterDepthRatio: 0.085, rimHeightRatio: 0.055 };
    case 'incendiary':
      return { sootShadow: [0.011, 0.009, 0.008], sootLit: [0.115, 0.095, 0.078], baseSurgeDust: [0.24, 0.18, 0.13], emberTint: [1.0, 0.36, 0.03], dustVsSteam: 0.78, baseSurgeGain: 0.92, debrisGain: 0.65, debrisHeat: 0.95, scorchGain: 1.35, emberDecaySec: 18.0, craterDepthRatio: 0.052, rimHeightRatio: 0.032 };
    case 'cluster':
      return { sootShadow: [0.019, 0.015, 0.011], sootLit: [0.29, 0.23, 0.17], baseSurgeDust: [0.39, 0.31, 0.22], emberTint: [1.0, 0.48, 0.09], dustVsSteam: 0.92, baseSurgeGain: 1.05, debrisGain: 1.10, debrisHeat: 0.40, scorchGain: 0.95, emberDecaySec: 4.5, craterDepthRatio: 0.135, rimHeightRatio: 0.072 };
    case 'focused':
      return { sootShadow: [0.018, 0.015, 0.012], sootLit: [0.27, 0.22, 0.175], baseSurgeDust: [0.35, 0.28, 0.20], emberTint: [1.0, 0.62, 0.16], dustVsSteam: 0.85, baseSurgeGain: 0.88, debrisGain: 1.40, debrisHeat: 0.92, scorchGain: 1.20, emberDecaySec: 11.0, craterDepthRatio: 0.240, rimHeightRatio: 0.115 };
    case 'he':
    default:
      return { sootShadow: [0.020, 0.015, 0.011], sootLit: [0.28, 0.22, 0.165], baseSurgeDust: [0.38, 0.29, 0.20], emberTint: [1.0, 0.46, 0.08], dustVsSteam: 0.94, baseSurgeGain: 1.12, debrisGain: 1.25, debrisHeat: 0.38, scorchGain: 1.10, emberDecaySec: 6.0, craterDepthRatio: 0.165, rimHeightRatio: 0.090 };
  }
}

export function evaluateTerrainBaseHeight(x, z) {
  const r = Math.hypot(x, z);
  const padBlend = smooth01((r - 29.0) / (62.0 - 29.0));
  const rangeBlend = smooth01((r - 145.0) / (295.0 - 145.0));

  const broadRoll =
    Math.sin(x * 0.0125 + 0.4) * Math.cos(z * 0.0110 - 0.3) * 3.8 +
    Math.sin(x * 0.024 - z * 0.019 + 1.1) * 1.9;
  const microUnd =
    Math.cos(x * 0.056 + z * 0.044) * 0.48 +
    Math.sin(x * 0.089 - z * 0.072 + 0.7) * 0.26;

  const ang = Math.atan2(z, x);
  const ridgeMask = 0.55 + 0.45 * Math.sin(ang * 3.0 - 0.9 + Math.cos(ang * 2.0) * 0.55);
  const frontOpening = 1.0 - 0.76 * smooth01((Math.sin(ang - 0.55) - 0.05) / (0.85 - 0.05));
  const r1 = 1.0 - Math.abs(Math.sin(x * 0.018 + z * 0.011 + 0.6));
  const r2 = 1.0 - Math.abs(Math.cos(x * 0.036 - z * 0.027 - 0.8));
  const ridge = (r1 * r1 * 34.0 + r2 * r2 * 14.0) * rangeBlend * ridgeMask * frontOpening;

  const roadDist = Math.abs(z + 0.62 * x);
  const roadMask = x < -12.0 && x > -150.0 ? (1.0 - smooth01((roadDist - 4.2) / (11.0 - 4.2))) : 0.0;

  return (broadRoll + microUnd) * padBlend * (1.0 - 0.65 * roadMask) + ridge;
}

export function evaluateTerrainBaseNormal(x, z) {
  const eps = 0.6;
  const hx = evaluateTerrainBaseHeight(x + eps, z) - evaluateTerrainBaseHeight(x - eps, z);
  const hz = evaluateTerrainBaseHeight(x, z + eps) - evaluateTerrainBaseHeight(x, z - eps);
  const sx = -hx / (2.0 * eps);
  const sz = -hz / (2.0 * eps);
  const invLen = 1 / Math.sqrt(sx * sx + 1.0 + sz * sz);
  return { x: sx * invLen, y: invLen, z: sz * invLen };
}

export class LandCraterField {
  constructor() {
    this.craters = Array.from({ length: LAND_CRATER_CAPACITY }, () => ({
      x: 0, y: 0, z: 0,
      apparentRadius: 0, rimRadius: 0, depth: 0, rimHeight: 0,
      scorchRadius: 0, age: 0, emberDecaySec: 6.0,
      scorchStrength: 1.0, emberStrength: 1.0, warheadWireId: 1,
      seed: 0, active: false,
    }));
    this.writeCursor = 0;
  }

  clear() {
    for (const c of this.craters) {
      c.active = false;
      c.apparentRadius = 0;
      c.depth = 0;
      c.age = 0;
    }
    this.writeCursor = 0;
  }

  active() {
    return this.craters.some((c) => c.active);
  }

  activeCount() {
    let n = 0;
    for (const c of this.craters) if (c.active) n++;
    return n;
  }

  static makeRecord(x, y, z, typeId, blastRadiusM, seed = 1.0, scaleOverride = 1.0) {
    const pal = surfacePlumePalette(typeId, SurfaceKind.Land);
    const r = clamp(Number.isFinite(blastRadiusM) ? blastRadiusM : 18.0, 3.0, 260.0);
    const s = clamp(Number.isFinite(scaleOverride) ? scaleOverride : 1.0, 0.25, 3.0);
    const radiusMul = typeId === 'nuclear' ? 0.24
      : typeId === 'thermobaric' ? 0.62
      : typeId === 'focused' ? 0.56
      : typeId === 'incendiary' ? 0.58
      : typeId === 'cluster' ? 0.52
      : 0.72;
    const apparentRadius = clamp(r * radiusMul * s, 3.2, 52.0);
    const maxDepth = typeId === 'nuclear' ? 11.5
      : typeId === 'focused' ? 6.8
      : typeId === 'thermobaric' ? 3.8
      : typeId === 'incendiary' ? 2.2
      : 5.5;
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS.he;
    return {
      x, y, z,
      apparentRadius,
      rimRadius: apparentRadius * 1.48,
      depth: clamp(apparentRadius * pal.craterDepthRatio * 1.65, 0.6, maxDepth),
      rimHeight: clamp(apparentRadius * pal.rimHeightRatio * 1.25, 0.3, maxDepth * 0.45),
      scorchRadius: apparentRadius * (typeId === 'incendiary' ? 2.65 : typeId === 'nuclear' ? 3.0 : 2.15),
      age: 0,
      emberDecaySec: pal.emberDecaySec,
      scorchStrength: pal.scorchGain,
      emberStrength: (typeId === 'incendiary' || typeId === 'focused' || typeId === 'nuclear') ? 1.15 : 0.85,
      warheadWireId: spec.wireId,
      seed,
      active: true,
    };
  }

  add(x, y, z, typeId, blastRadiusM, seed = 1.0, scaleOverride = 1.0) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return -1;
    const next = LandCraterField.makeRecord(x, y, z, typeId, blastRadiusM, seed, scaleOverride);
    for (let i = 0; i < LAND_CRATER_CAPACITY; i++) {
      const c = this.craters[i];
      if (!c.active) continue;
      const dx = c.x - x;
      const dz = c.z - z;
      const mergeDist = 0.25 * Math.min(c.apparentRadius, next.apparentRadius);
      if (dx * dx + dz * dz < mergeDist * mergeDist && c.age < 1.2) {
        if (next.apparentRadius >= c.apparentRadius) {
          this.craters[i] = next;
        } else {
          c.age = 0;
          c.depth = Math.min(12.5, c.depth + next.depth * 0.22);
          c.scorchStrength = Math.min(1.5, c.scorchStrength + 0.15);
        }
        return i;
      }
    }
    const idx = this.writeCursor % LAND_CRATER_CAPACITY;
    this.craters[idx] = next;
    this.writeCursor = (this.writeCursor + 1) % LAND_CRATER_CAPACITY;
    return idx;
  }

  advance(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    for (const c of this.craters) {
      if (c.active) c.age += dt;
    }
  }

  evaluate(x, z) {
    let dy = 0, sx = 0, sz = 0, scorch = 0, rimMask = 0, ember = 0;
    for (const c of this.craters) {
      if (!c.active || c.apparentRadius <= 0.1) continue;
      const dx = x - c.x, dz = z - c.z;
      const maxR = Math.max(c.scorchRadius, c.rimRadius * 1.45);
      const d2 = dx * dx + dz * dz;
      if (d2 >= maxR * maxR) continue;
      const dist = Math.sqrt(d2);
      const nx = dist > 1e-4 ? dx / dist : 1;
      const nz = dist > 1e-4 ? dz / dist : 0;
      const exc = smooth01(c.age / 0.11);
      const theta = Math.atan2(dz, dx);
      const asym = 1.0 + 0.09 * Math.sin(theta * 3.0 + c.seed) + 0.06 * Math.cos(theta * 5.0 - c.seed * 1.7);
      const rApp = c.apparentRadius * asym;
      const q = dist / Math.max(rApp, 0.5);
      let localDy = 0, dDyDr = 0;
      if (q < 1.0) {
        const bowl = 1.0 - q * q;
        localDy -= c.depth * bowl * bowl * exc;
        dDyDr += (c.depth * 4.0 * q * bowl / rApp) * exc;
      }
      const rq = (q - 1.12) / 0.34;
      const rimEnv = Math.exp(-rq * rq);
      localDy += c.rimHeight * rimEnv * exc;
      dDyDr += c.rimHeight * rimEnv * (-2.0 * rq / (0.34 * rApp)) * exc;
      dy += localDy;
      sx += dDyDr * nx;
      sz += dDyDr * nz;
      rimMask = Math.max(rimMask, rimEnv * exc);
      const sq = dist / Math.max(c.scorchRadius * (0.94 + 0.10 * asym), 0.5);
      scorch = Math.max(scorch, clamp((1.0 - smoothstep(0.28, 1.0, sq)) * c.scorchStrength * smoothstep(0.02, 0.18, c.age), 0, 1));
      const cool = Math.exp(-c.age / Math.max(0.5, c.emberDecaySec));
      const eq = dist / Math.max(rApp * 0.92, 0.5);
      ember = Math.max(ember, clamp(Math.exp(-eq * eq * 2.1) * c.emberStrength * cool * smoothstep(0.01, 0.08, c.age), 0, 1));
    }
    return {
      dy: Math.abs(dy) > 8.0 ? -14.5 * Math.tanh(-dy / 14.5) : dy,
      slopeX: sx,
      slopeZ: sz,
      scorch: clamp(scorch, 0, 1),
      rimMask: clamp(rimMask, 0, 1),
      emberHeat: clamp(ember, 0, 1),
    };
  }
}

export function evaluateEjectaCurtainState(typeId, ageSec, blastRadiusM) {
  const age = Math.max(0, Number.isFinite(ageSec) ? ageSec : 0);
  const r = clamp(Number.isFinite(blastRadiusM) ? blastRadiusM : 18.0, 3.0, 260.0);
  const isNuc = typeId === 'nuclear';
  const isJet = typeId === 'focused';
  const isThermo = typeId === 'thermobaric';
  const isInc = typeId === 'incendiary';
  const curtainLife = isNuc ? 4.2 : isJet ? 2.1 : isThermo ? 2.8 : isInc ? 1.8 : 2.5;
  const skirtLife = isNuc ? 8.2 : isThermo ? 7.6 : isInc ? 6.5 : 5.8;
  const uCurt = clamp(age / curtainLife, 0, 1);
  const rise = Math.sin(Math.min(1.0, uCurt * 1.48) * Math.PI * 0.5);
  const slump = Math.pow(1.0 - uCurt, 0.72);
  const baseR = isNuc ? r * 0.24 : r * (isJet ? 0.56 : 0.68);
  const maxH = isNuc ? 46.0 : isJet ? 36.0 : isThermo ? 22.0 : isInc ? 14.0 : 28.0;
  const uSkirt = clamp(age / skirtLife, 0, 1);
  const skirtGrowth = Math.pow(age + 0.05, 0.62);
  return {
    coneAngleRad: isJet ? 0.38 : isNuc ? 0.82 : 0.72,
    sheetRadius: baseR * (0.42 + 1.45 * Math.sqrt(uCurt)),
    sheetHeight: maxH * rise * slump * (isInc ? 0.65 : 1.0),
    curtainAlpha: smoothstep(0.0, 0.06, uCurt) * (1.0 - smoothstep(0.45, 1.0, uCurt)),
    dustSkirtRadius: baseR * (0.65 + (isNuc ? 1.42 : isThermo ? 1.65 : 1.15) * skirtGrowth),
    dustSkirtHeight: (isNuc ? 24.0 : isThermo ? 16.0 : 11.5) * (0.35 + 0.65 * smoothstep(0.0, 0.28, uSkirt)) * (1.0 - 0.35 * uSkirt),
    dustSkirtAlpha: smoothstep(0.03, 0.16, uSkirt) * (1.0 - smoothstep(0.42, 1.0, uSkirt)),
    debrisSpeedMps: isJet ? 68.0 : isNuc ? 58.0 : isThermo ? 38.0 : isInc ? 28.0 : 44.0,
  };
}

export function evaluateGroundMachStem(originX, originZ, frontRadius, width, strength, x, z) {
  if (!(frontRadius > 0.5) || !(width > 0.5) || !(strength > 0.001)) {
    return { dustLift: 0, pressureWall: 0, slopeRadial: 0 };
  }
  const dist = Math.hypot(x - originX, z - originZ);
  const q = (dist - frontRadius) / width;
  if (Math.abs(q) > 3.2) return { dustLift: 0, pressureWall: 0, slopeRadial: 0 };
  const wall = Math.exp(-q * q * 2.4);
  const wakeQ = (dist - (frontRadius - width * 0.65)) / (width * 0.95);
  const wake = dist < frontRadius ? Math.exp(-wakeQ * wakeQ) : Math.exp(-q * q * 4.0);
  return {
    pressureWall: clamp(wall * strength, 0, 1),
    dustLift: clamp(Math.max(wall * 0.85, wake * 0.92) * strength, 0, 1),
    slopeRadial: (-2.0 * q * 2.4 / width) * wall * strength,
  };
}

export function sampleCraterCrossSection(craterField, originX, originZ, maxRadius = 80, samples = 88) {
  const out = [];
  for (let i = 0; i <= samples; i++) {
    const r = (i / samples) * maxRadius;
    const s = craterField.evaluate(originX + r, originZ);
    out.push({ r, height: s.dy, scorch: s.scorch, ember: s.emberHeat });
  }
  return out;
}

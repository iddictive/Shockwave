// Exact JavaScript port of Shockwave C++20 physics & shader parameters
// Mirrors sea_nuclear_wave.hpp, sea_impact_wave.hpp, phonk_warhead.hpp, explosion_profiles.hpp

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
    subtitle: '450 kg TNT unitary warhead · 5-lobe thermal core transitioning to cooling soot column',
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
    subtitle: 'Cascading submunition salvo · coalescing impact wave rings & crisp flak sparks',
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
    subtitle: '750 kg fuel-air overpressure wave · sustained fireball & expanded condensation dome',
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
// SeaNuclearWave (exact mirror of sea_nuclear_wave.hpp)
// ============================================================================
export const NUCLEAR_WAVE_CONSTANTS = Object.freeze({
  speed: 28.0,
  width: 76.0,
  radius: 680.0,
  maxHeight: 14.0,
  maxActiveWaves: 32,
  retirementTime: 2.5,
  maxCombinedHeight: 22.0,
  maxCombinedSlope: 0.55,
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
    const craterDecay = Math.exp(-this.age / (0.55 * scaleRoot));
    this.craterAmplitude = maxHeight * Math.sqrt(scaleRoot) * 0.85 * craterRise * craterDecay;
    this.craterNorm = this.craterAmplitude / maxHeight;

    const effectiveRadius = radius * scaleRoot;
    const progress = clamp(this.front / Math.max(1, effectiveRadius), 0, 1);
    const radialDecay = 1 / (1 + 0.65 * progress + 1.4 * progress * progress);
    const tailFade = smooth01((lifetime - this.age) / (lifetime * 0.35));
    this.normalizedAmplitude = smooth01(this.age / 0.18) * radialDecay * tailFade;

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

    const trainLength = this.sampleWidth * 2.55;
    const leadMargin = this.sampleWidth * 0.76;
    const inner = this.craterAmplitude > 0.05 ? 0 : Math.max(0, this.front - trainLength);
    const outer = Math.max(this.craterRadius, this.front + leadMargin);
    this.innerSquared = inner * inner;
    this.outerSquared = outer * outer;

    const phase = this.age * 0.14 + this.x * 0.037 + this.z * 0.053;
    this.phaseSin = Math.sin(phase);
    this.phaseCos = Math.cos(phase);
  }
}

export function evaluateSeaNuclearWave(wave, x, z) {
  if (!wave.active || (wave.amplitude <= 0 && wave.craterAmplitude <= 0)) {
    return { height: 0, slopeX: 0, slopeZ: 0, foam: 0, load: 0 };
  }
  const dx = x - wave.x;
  const dz = z - wave.z;
  const squared = dx * dx + dz * dz;
  if (squared >= wave.outerSquared || (wave.innerSquared > 0 && squared <= wave.innerSquared)) {
    return { height: 0, slopeX: 0, slopeZ: 0, foam: 0, load: 0 };
  }

  const width = wave.sampleWidth;
  const front = wave.front;
  const distance = Math.sqrt(squared);
  const invDist = distance > 0.001 ? 1 / distance : 0;
  const nx = distance > 0.001 ? dx * invDist : 1;
  const nz = distance > 0.001 ? dz * invDist : 0;

  const cos2 = nx * nx - nz * nz;
  const sin2 = 2 * nx * nz;
  const cos3 = nx * (nx * nx - 3 * nz * nz);
  const sin3 = nz * (3 * nx * nx - nz * nz);
  const lobe = 0.45 * (cos2 * wave.phaseCos - sin2 * wave.phaseSin) +
               0.55 * (cos3 * wave.phaseSin + sin3 * wave.phaseCos);
  const lobeDerivative = -0.9 * (sin2 * wave.phaseCos + cos2 * wave.phaseSin) +
                         1.65 * (-sin3 * wave.phaseSin + cos3 * wave.phaseCos);

  let height = 0;
  let radialSlope = 0;
  let angularSlope = 0;
  let foam = 0;
  let load = 0;

  if (wave.craterAmplitude > 0.01 && distance < wave.craterRadius) {
    const q = distance * wave.invCraterRadius;
    const rim = 1 - q * q;
    const cavity = rim * rim;
    height -= wave.craterAmplitude * cavity;
    if (distance > 0.001) {
      const dCavity = -4 * q * rim * wave.invCraterRadius;
      radialSlope -= wave.craterAmplitude * dCavity;
    }
    foam = Math.max(foam, wave.craterNorm * cavity * 0.9);
  }

  if (wave.amplitude > 0.01) {
    const warp = 0.06 * lobe;
    const warpedDist = distance - width * warp;
    const u = (front - warpedDist) * wave.invWidth;
    if (u > -0.68 && u < 2.45) {
      const center = 0.885;
      const invHalfSpan = 1 / 1.565;
      const q = (u - center) * invHalfSpan;
      const p = Math.max(0, 1 - q * q);
      const env = p * p;
      const dEnvDu = -4 * q * p * invHalfSpan;

      const w = Math.max(0, u);
      const smoothW = w > 0 ? (w * w) / (w + 0.2) : 0;
      const dSmoothW = w > 0 ? (w * (w + 0.4)) / ((w + 0.2) * (w + 0.2)) : 0;
      const phi = 4.9 * (u + 0.26 * smoothW * smoothW) - 0.35;
      const dPhiDu = 4.9 * (1 + 0.52 * smoothW * dSmoothW);
      const decay = fastExpNegNuclear(0.65 * smoothW);
      const dDecayDu = -0.65 * dSmoothW * decay;

      const c = Math.cos(phi);
      const s = Math.sin(phi);
      const shape = env * decay * c;
      const dShapeDu = (dEnvDu * decay + env * dDecayDu) * c - env * decay * s * dPhiDu;

      const sector = 0.86 + 0.14 * lobe;
      height += wave.amplitude * sector * shape;
      radialSlope += wave.amplitude * sector * (-dShapeDu * wave.invWidth);
      if (distance > 0.001) {
        const dSectorDTheta = 0.14 * lobeDerivative;
        const dUDTheta = -0.06 * lobeDerivative;
        angularSlope += wave.amplitude * (dSectorDTheta * shape + sector * dShapeDu * dUDTheta) * invDist;
      }

      load = wave.normalizedAmplitude * sector * Math.max(0, shape);
      const crest = clamp((shape - 0.38) / 0.52, 0, 1);
      if (crest > 0) {
        const broken = clamp(0.65 + 0.35 * (sin3 * wave.phaseCos - cos3 * wave.phaseSin), 0, 1);
        foam = Math.max(foam, wave.normalizedAmplitude * sector * crest * crest * (3 - 2 * crest) * broken);
      }
    }
  }

  return {
    height,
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
// SeaImpactWaves (exact mirror of sea_impact_wave.hpp)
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

  start(x, z, blastRadius) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !(blastRadius > 0)) return;
    // The 18 m conventional blast is the reference; cap large impacts
    // below the nuclear crest while retaining continuous yield variation.
    const scale = clamp(Math.sqrt(blastRadius / 18.0), 0.18, 3.2);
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
    this.waves.push({ x, z, age: 0, scale, spatialScale: Math.sqrt(scale) });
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
    let slopeX = 0;
    let slopeZ = 0;
    const { lifetime, speed, width, height: baseH } = IMPACT_WAVE_CONSTANTS;
    for (const wave of this.waves) {
      const dx = x - wave.x;
      const dz = z - wave.z;
      const distance2 = dx * dx + dz * dz;
      const sScale = wave.spatialScale;
      const waveWidth = width * sScale * (1 + 0.35 * (wave.age / lifetime));
      const front = speed * sScale * wave.age;
      const outer = front + waveWidth;
      const inner = Math.max(0, front - waveWidth);
      if (distance2 >= outer * outer || distance2 <= inner * inner) continue;
      const distance = Math.sqrt(distance2);
      const q = (distance - front) / waveWidth;
      const p = 1 - q * q;
      const radialFalloff = 1 / Math.sqrt(1 + distance / Math.max(4.0, waveWidth));
      const amplitude = baseH * wave.scale * radialFalloff * smooth01(wave.age / 0.35) * smooth01((lifetime - wave.age) / 2.2);
      const t = Math.min(distance / waveWidth, 1);
      const ramp = smooth01(t);
      const rampSlope = (6 * t * (1 - t)) / waveWidth;
      height += amplitude * p * p * p * ramp;
      const slope = (amplitude * (p * p * p * rampSlope - (6 * q * p * p * ramp) / waveWidth)) / Math.max(1e-4, distance);
      slopeX += slope * dx;
      slopeZ += slope * dz;
    }
    return { height, slopeX, slopeZ };
  }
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
    out.push({ r, height: acc.height + imp.height, foam: acc.foam });
  }
  return out;
}

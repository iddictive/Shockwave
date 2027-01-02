// Modular Darkroom Icon-First HUD, Retina 2x Telemetry Charts, Unified Keyboard
// Shortcuts, Accessible Portals & Compilable C++20 Modal Snippets for Shockwave.
// Zero dependency on Three.js or WebGL — strictly communicates via the `api` seam.

import {
  IMPACT_WAVE_CONSTANTS,
  LandCraterField,
  NUCLEAR_WAVE_CONSTANTS,
  clamp,
  evaluateNuclearState,
  smoothstep,
  tandemMain,
  tandemPrecursor,
} from './explosion_math.js?v=23';

const CAM_ORDER = ['overview', 'follow', 'wave'];
const LIGHTING_ORDER = ['day', 'dusk', 'night'];
const OPTICS_ORDER = ['optical', 'flir', 'schlieren'];
const CAM_LABELS = Object.freeze({
  overview: 'Overview',
  follow: 'Plume',
  wave: 'Wave Slice',
});
const CAM_SHORT_LABELS = Object.freeze({
  overview: 'Overview',
  follow: 'Plume',
  wave: 'Wave',
});
const CAM_ICON_SVGS = Object.freeze({
  overview:
    '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M2.5 5.5V3.75C2.5 3.06 3.06 2.5 3.75 2.5H5.5M10.5 2.5H12.25C12.94 2.5 13.5 3.06 13.5 3.75V5.5M13.5 10.5V12.25C13.5 12.94 12.94 13.5 12.25 13.5H10.5M5.5 13.5H3.75C3.06 13.5 2.5 12.94 2.5 12.25V10.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />' +
    '<circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.45" />' +
    '</svg>',
  follow:
    '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M6.4 8.25H4.5C2.5 8.25 2.5 5.1 4.75 4.75C5.3 2.5 10.7 2.5 11.25 4.75C13.5 5.1 13.5 8.25 11.5 8.25H9.6" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />' +
    '<path d="M6.4 8.25V10.75C6.4 12 5.9 12.8 5.2 13.25M9.6 8.25V10.75C9.6 12 10.1 12.8 10.8 13.25M3.25 13.25H12.75" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />' +
    '</svg>',
  wave:
    '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M2 8.75C3.35 8.75 4.1 3.75 5.75 3.75C7.4 3.75 8.15 12.25 9.8 12.25C11.35 12.25 12 6.75 14 6.75" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />' +
    '</svg>',
});

const SURF_TITLES = Object.freeze([
  'Sea surface (G to cycle)',
  'Land surface (G to cycle)',
  'Midair burst (G to cycle)',
]);

const DIGIT_WARHEAD_CODES = Object.freeze([
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
]);

const TIME_SCALE_STEPS = Object.freeze([0.1, 0.25, 0.5, 1.0, 1.5, 2.0]);

const SHORTCUT_COLUMNS = Object.freeze([
  [
    {
      title: 'Free-flight camera',
      items: [
        { desc: 'Fly camera', keys: ['WASD', 'Arrows'] },
        { desc: 'Fly down or up', keys: ['Q', 'E'] },
        { desc: '3× flight boost', keys: ['Shift'] },
        { desc: 'Cycle view', keys: ['V'] },
        { desc: 'Reset camera', keys: ['0', 'Home'] },
      ],
    },
    {
      title: 'Playback & time',
      items: [
        { desc: 'Play or pause', keys: ['Space'] },
        { desc: 'Time scale', keys: ['[', ']'] },
        { desc: 'Step +1 frame', keys: ['.'] },
        { desc: 'Auto-loop', keys: ['L'] },
      ],
    },
  ],
  [
    {
      title: 'Ordnance & range',
      items: [
        { desc: 'Detonate', keys: ['F', 'R'] },
        { desc: 'Clear & rebuild', keys: ['C'] },
        { desc: 'Click-to-detonate', keys: ['T'] },
        { desc: 'Sea, Land, Midair', keys: ['G'] },
        { desc: 'Select warhead', keys: ['1–6'] },
      ],
    },
    {
      title: 'Interface & optics',
      items: [
        { desc: 'Toggle sound', keys: ['M'] },
        { desc: 'Optics (Optical/FLIR/Schlieren)', keys: ['I'] },
        { desc: 'Lighting (Day/Dusk/Night)', keys: ['N'] },
        { desc: 'Hide or restore HUD', keys: ['H'] },
        { desc: 'Parameters', keys: ['P'] },
        { desc: 'C++20 snippet', keys: ['K'] },
        { desc: 'Shortcuts', keys: ['?', 'F1'] },
      ],
    },
  ],
]);

const SHORTCUTS_ICON_SVG =
  '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<rect x="1.75" y="3.5" width="12.5" height="9" rx="1.75" stroke="currentColor" stroke-width="1.35" />' +
  '<path d="M4.25 6.5H5.5M7.35 6.5H8.65M10.5 6.5H11.75M4.75 9.75H11.25" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />' +
  '</svg>';

const CLOSE_ICON_SVG =
  '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M4.25 4.25L11.75 11.75M11.75 4.25L4.25 11.75" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />' +
  '</svg>';

const SHORT_ROLES = Object.freeze({
  thermobaric: '750 kg fuel-air pressure wave',
  he: '450 kg unitary HE, 5-lobe core',
  cluster: 'Cascading submunition salvo',
  incendiary: '280 kg slow thermal burn',
  focused: 'Tandem precursor + Mach lance',
  nuclear: '15 kt mushroom + 14 m sea wave',
});

const WAVE_CHART_W = 185;
const WAVE_CHART_H = 48;
const ENV_CHART_W = 185;
const ENV_CHART_H = 48;

const PAUSE_ICON_SVG =
  '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M5.75 3.75V12.25M10.25 3.75V12.25" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />' +
  '</svg>';

const PLAY_ICON_SVG =
  '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M5.25 3.75L12.25 8L5.25 12.25V3.75Z" fill="currentColor" />' +
  '</svg>';

const AUDIO_OFF_SVG =
  '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M2.75 6.25H5.25L8.75 3.25V12.75L5.25 9.75H2.75V6.25Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />' +
  '<path d="M11 6L14 10M14 6L11 10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />' +
  '</svg>';

const AUDIO_ON_SVG =
  '<svg class="ui-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
  '<path d="M2.75 6.25H5.25L8.75 3.25V12.75L5.25 9.75H2.75V6.25Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />' +
  '<path d="M11 5.6C11.9 6.25 12.4 7.08 12.4 8C12.4 8.92 11.9 9.75 11 10.4M12.75 3.9C14.1 4.95 14.85 6.38 14.85 8C14.85 9.62 14.1 11.05 12.75 12.1" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />' +
  '</svg>';

/**
 * Scales a telemetry canvas backing store to device pixel ratio (capped at 2x)
 * and sets the 2D transform so callers draw cleanly in logical CSS pixels.
 */
export function sizeRetinaCanvas(canvas, cssW, cssH) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(cssW * dpr);
  const h = Math.round(cssH * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/**
 * Single-source-of-truth shock front radius (m) used identically by #hud-shock
 * and the Air Overpressure Δp(r) chart:
 * - Always 0 m when idle, inbound, or expired.
 * - Nuclear uses evaluateNuclearState().pressureFrontM (no 0.42x mismatch).
 * - FocusedJet tracks precursor (0..0.16 s) and tandemMain(age) during main lance (> 10 m).
 */
export function computeShockRadiusM({ active, typeId, surface, age, tier, radius, spec }) {
  if (!active || !Number.isFinite(age) || age <= 0) return 0;

  if (typeId === 'nuclear') {
    const shockLife = spec?.shockMaxSec ?? 8.0;
    if (age > shockLife) return 0;
    const ns = evaluateNuclearState(tier || 1, age, surface ?? 0);
    return Number.isFinite(ns.pressureFrontM) ? Math.max(0, ns.pressureFrontM) : 0;
  }

  const r = Number.isFinite(radius) && radius > 0 ? radius : (spec?.defaultRadiusM ?? 18);
  const vScale = spec?.visualScaleMultiplier ?? 2.5;
  const spdRatio = spec?.shockSpeedRatio ?? 2.15;

  if (typeId === 'focused') {
    const main = tandemMain(age);
    if (main.visible) {
      const mainShockLife = Math.max(spec?.shockMaxSec ?? 0.28, spec?.flameEndSec ?? 0.62);
      if (main.age >= 0 && main.age < mainShockLife) {
        return vScale * r * 0.65 * (0.22 + main.age * spdRatio);
      }
      return 0;
    }
    const pre = tandemPrecursor(age);
    if (pre.visible) {
      return vScale * r * pre.radiusScale * 0.65 * (0.22 + pre.age * spdRatio);
    }
    return 0;
  }

  const shockMax = spec?.shockMaxSec ?? 0.42;
  if (age < shockMax) {
    return vScale * r * 0.65 * (0.22 + age * spdRatio);
  }
  return 0;
}

/**
 * Generates self-contained, 100% compilable C++20 code snippets across all
 * 18 Warhead × Surface combinations against <shockwave/shockwave.hpp>.
 */
export function buildCppSnippet(state, SurfaceKind) {
  const enumMap = {
    he: 'ExplosionKind::HighExplosive',
    cluster: 'ExplosionKind::Cluster',
    incendiary: 'ExplosionKind::Incendiary',
    thermobaric: 'ExplosionKind::Thermobaric',
    focused: 'ExplosionKind::FocusedJet',
    nuclear: 'ExplosionKind::Nuclear',
  };
  const kindEnum = enumMap[state.typeId] || 'ExplosionKind::Thermobaric';
  const tier = Math.max(1, Math.min(10, Math.round(state.tier || 1)));
  const radiusF = Number(state.radius || 18).toFixed(1);
  const waveScaleF = Number(state.waveScale || 1.0).toFixed(1);
  const isNuc = state.typeId === 'nuclear';
  const isFocused = state.typeId === 'focused';
  const surf = state.surface;

  // --- LAND (6 warheads: LandCraterField + ObstacleObb 3D diffraction) ---
  if (surf === SurfaceKind.Land) {
    if (isNuc) {
      const tierRadius = (220.0 * Math.cbrt(tier)).toFixed(1);
      return `#include <shockwave/shockwave.hpp>

inline float evaluateLandNuclear() {
    const float hitX = 0.0f, hitZ = 0.0f, age = 1.0f, dt = 0.016f;
    const float queryX = 64.0f, queryZ = 18.0f;
    const auto nuc = shockwave::evaluateNuclearState(
        ${tier}u, age, shockwave::SurfaceKind::Land); // ${tierRadius}f m

    shockwave::land::LandCraterField craters;
    const float baseY = shockwave::land::evaluateTerrainBaseHeight(hitX, hitZ);
    craters.add(hitX, baseY, hitZ, shockwave::ExplosionKind::Nuclear, nuc.radiusM);
    craters.advance(dt);

    const shockwave::land::ObstacleObb wall{
        28.0f, 3.0f, 8.0f, 0.0f, 1.5f, 3.0f, 12.0f, 0u, 0.48f};
    const auto diff = shockwave::land::evaluateObstacleDiffraction(
        queryX, 2.0f, queryZ, hitX, baseY, hitZ,
        nuc.pressureFrontM, 24.0f, &wall, 1u);
    const auto cr = craters.evaluate(queryX, queryZ);
    const auto ej = shockwave::land::evaluateEjectaCurtainState(
        shockwave::ExplosionKind::Nuclear, age, nuc.radiusM);
    return cr.dy + ej.sheetHeight + diff.transmission;
}`;
    }

    if (isFocused) {
      return `#include <shockwave/shockwave.hpp>

inline float evaluateLandFocusedJet() {
    constexpr auto spec = shockwave::explosionSpec(shockwave::ExplosionKind::FocusedJet);
    const float hitX = 0.0f, hitZ = 0.0f, age = 0.36f, dt = 0.016f;
    const float queryX = 32.0f, queryZ = 10.0f;

    const auto pre = shockwave::tandemPrecursor(age);
    const auto main = shockwave::tandemMain(age);
    const float activeR = main.visible ? ${radiusF}f : ${radiusF}f * pre.radiusScale;
    const float frontR = spec.visualScaleMultiplier * activeR * 0.65f
        * (0.22f + (main.visible ? main.age : pre.age) * spec.shockSpeedRatio);

    shockwave::land::LandCraterField craters;
    const float baseY = shockwave::land::evaluateTerrainBaseHeight(hitX, hitZ);
    craters.add(hitX, baseY, hitZ, shockwave::ExplosionKind::FocusedJet, ${radiusF}f);
    craters.advance(dt);

    const shockwave::land::ObstacleObb wall{
        18.0f, 2.5f, 4.0f, 0.0f, 1.2f, 2.5f, 10.0f, 0u, 0.48f};
    const auto diff = shockwave::land::evaluateObstacleDiffraction(
        queryX, 1.8f, queryZ, hitX, baseY, hitZ, frontR, 8.0f, &wall, 1u);
    const auto cr = craters.evaluate(queryX, queryZ);
    return cr.dy + diff.reflectionBoost + diff.transmission;
}`;
    }

    return `#include <shockwave/shockwave.hpp>

inline float evaluateLandBlast() {
    constexpr auto spec = shockwave::explosionSpec(shockwave::${kindEnum});
    const float hitX = 0.0f, hitZ = 0.0f, age = 0.32f, dt = 0.016f;
    const float queryX = 42.0f, queryZ = 14.0f;
    const float frontR = spec.visualScaleMultiplier * ${radiusF}f * 0.65f
        * (0.22f + age * spec.shockSpeedRatio);

    shockwave::land::LandCraterField craters;
    const float baseY = shockwave::land::evaluateTerrainBaseHeight(hitX, hitZ);
    craters.add(hitX, baseY, hitZ, shockwave::${kindEnum}, ${radiusF}f);
    craters.advance(dt);

    const shockwave::land::ObstacleObb wall{
        24.0f, 2.8f, 6.0f, 0.0f, 1.4f, 2.8f, 11.0f, 0u, 0.48f};
    const auto diff = shockwave::land::evaluateObstacleDiffraction(
        queryX, 1.8f, queryZ, hitX, baseY, hitZ, frontR, 12.0f, &wall, 1u);
    const auto cr = craters.evaluate(queryX, queryZ);
    const auto ej = shockwave::land::evaluateEjectaCurtainState(
        shockwave::${kindEnum}, age, ${radiusF}f);
    const auto mach = shockwave::land::evaluateGroundMachStem(
        hitX, hitZ, frontR, 16.0f, 1.0f, queryX, queryZ);
    return cr.dy + ej.sheetHeight + mach.pressureWall * diff.transmission;
}`;
  }

  // --- MIDAIR / AIR (6 warheads: airburst state + Friedlander overpressure, ZERO ocean waves!) ---
  if (surf === SurfaceKind.Air) {
    if (isNuc) {
      return `#include <shockwave/shockwave.hpp>

inline float evaluateMidairNuclear() {
    const float age = 1.10f;
    const auto nuc = shockwave::evaluateNuclearState(
        ${tier}u, age, shockwave::SurfaceKind::Air);
    constexpr auto pal = shockwave::land::surfacePlumePalette(
        shockwave::ExplosionKind::Nuclear, shockwave::SurfaceKind::Air);

    const float stemH = shockwave::smoke::NuclearCrownSpec::stemHeight(age);
    const float capR = shockwave::smoke::NuclearCrownSpec::capSpread(age);
    const float rQuery = nuc.pressureFrontM * 0.85f;
    const float tau = (nuc.pressureFrontM - rQuery) / (nuc.pressureFrontM * 0.24f);
    const float friedlander = (1.0f - tau) * std::exp(-0.72f * tau);
    return nuc.pressureFrontM + stemH + capR + pal.sootLit.r + friedlander;
}`;
    }

    if (isFocused) {
      return `#include <shockwave/shockwave.hpp>

inline float evaluateMidairFocusedJet() {
    constexpr auto spec = shockwave::explosionSpec(shockwave::ExplosionKind::FocusedJet);
    constexpr auto pal = shockwave::land::surfacePlumePalette(
        shockwave::ExplosionKind::FocusedJet, shockwave::SurfaceKind::Air);
    const float age = 0.36f;

    const auto pre = shockwave::tandemPrecursor(age);
    const auto main = shockwave::tandemMain(age);
    const bool needsShock = shockwave::impactNeedsPressureSnapshot(spec.wireId, age);
    const float shockR = main.visible
        ? spec.visualScaleMultiplier * ${radiusF}f * 0.65f
              * (0.22f + main.age * spec.shockSpeedRatio)
        : 0.0f;
    const auto thermal = shockwave::smoke::evaluateThermalDissipation(
        age, spec.flameEndSec, spec.smokeFadeStartSec, spec.smokeEndSec);
    return (needsShock ? shockR : 0.0f) + (pre.visible ? pre.radiusScale : 0.0f)
        + thermal.density + pal.emberTint.b;
}`;
    }

    return `#include <shockwave/shockwave.hpp>

inline float evaluateMidairAirburst() {
    constexpr auto spec = shockwave::explosionSpec(shockwave::${kindEnum});
    constexpr auto pal = shockwave::land::surfacePlumePalette(
        shockwave::${kindEnum}, shockwave::SurfaceKind::Air);
    const float age = 0.24f;

    const float frontR = age < spec.shockMaxSec
        ? spec.visualScaleMultiplier * ${radiusF}f * 0.65f
              * (0.22f + age * spec.shockSpeedRatio)
        : 0.0f;
    const float tau = 0.35f; // normalized lag behind shock front
    const float friedlander = (1.0f - tau) * std::exp(-0.72f * tau);
    const auto thermal = shockwave::smoke::evaluateThermalDissipation(
        age, spec.flameEndSec, spec.smokeFadeStartSec, spec.smokeEndSec);
    return frontR * friedlander + thermal.thermalTemp + pal.sootLit.r;
}`;
  }

  // --- SEA (6 warheads: ocean nuclear wave train / impact ripples) ---
  if (isNuc) {
    return `#include <shockwave/shockwave.hpp>

inline float evaluateSeaNuclear() {
    const float dt = 0.016f, queryX = 95.0f, queryZ = 24.0f;
    const auto nuc = shockwave::evaluateNuclearState(
        ${tier}u, 1.0f, shockwave::SurfaceKind::Sea);

    SeaNuclearWave wave{};
    wave.x = 0.0f;
    wave.z = 0.0f;
    wave.active = true;
    wave.lengthScale = ${waveScaleF}f;
    wave.Advance(dt);

    const auto sample = EvaluateSeaNuclearWave(wave, queryX, queryZ);
    return nuc.pressureFrontM + sample.height + sample.foam;
}`;
  }

  if (isFocused) {
    return `#include <shockwave/shockwave.hpp>

inline float evaluateSeaFocusedJet() {
    constexpr auto spec = shockwave::explosionSpec(shockwave::ExplosionKind::FocusedJet);
    const float hitX = 0.0f, hitZ = 0.0f, age = 0.36f, dt = 0.016f;
    const float queryX = 28.0f, queryZ = 8.0f;

    const auto pre = shockwave::tandemPrecursor(age);
    const auto main = shockwave::tandemMain(age);
    const bool needsShock = shockwave::impactNeedsPressureSnapshot(spec.wireId, age);

    SeaImpactWaves impacts;
    impacts.Start(hitX, hitZ, ${radiusF}f);
    impacts.Advance(dt);
    const auto ripple = impacts.Evaluate(queryX, queryZ);
    return ripple.height + (needsShock && main.visible ? 1.0f : pre.radiusScale);
}`;
  }

  return `#include <shockwave/shockwave.hpp>

inline float evaluateSeaImpact() {
    constexpr auto spec = shockwave::explosionSpec(shockwave::${kindEnum});
    const float hitX = 0.0f, hitZ = 0.0f, dt = 0.016f;
    const float queryX = 36.0f, queryZ = 12.0f;

    SeaImpactWaves impacts;
    impacts.Start(hitX, hitZ, ${radiusF}f);
    impacts.Advance(dt);

    const auto ripple = impacts.Evaluate(queryX, queryZ);
    return ripple.height + spec.overpressureFactor;
}`;
}

/**
 * Generates self-contained, 100% compilable Combined C++20 snippets bridging
 * <apogee/missiles.hpp> and <shockwave/shockwave.hpp> via <shockwave/apogee_bridge.hpp>.
 */
export function buildCombinedCppSnippet(state, SurfaceKind) {
  const carrierMeta = {
    nuclear: {
      carrier: 'apogee::Type::Oreshnik',
      warhead: 'apogee::warheads::WarheadKind::Nuclear',
      start: '{0.0f, 12.0f, -3200.0f}',
      label: 'Oreshnik (Nuclear)',
    },
    thermobaric: {
      carrier: 'apogee::Type::Kinzhal',
      warhead: 'apogee::warheads::WarheadKind::Thermobaric',
      start: '{-1600.0f, 20.0f, -1400.0f}',
      label: 'Kinzhal (Thermobaric)',
    },
    focused: {
      carrier: 'apogee::Type::Kinzhal',
      warhead: 'apogee::warheads::WarheadKind::Focused',
      start: '{-1200.0f, 15.0f, -900.0f}',
      label: 'Kinzhal (FocusedJet standoff)',
    },
    he: {
      carrier: 'apogee::Type::Kalibr',
      warhead: 'apogee::warheads::WarheadKind::Conventional',
      start: '{-1400.0f, 14.0f, -1800.0f}',
      label: 'Kalibr (HighExplosive)',
    },
    cluster: {
      carrier: 'apogee::Type::Kalibr',
      warhead: 'apogee::warheads::WarheadKind::Cluster',
      start: '{0.0f, 14.0f, -2400.0f}',
      label: 'Kalibr (Cluster)',
    },
    incendiary: {
      carrier: 'apogee::Type::Zircon',
      warhead: 'apogee::warheads::WarheadKind::Conventional',
      start: '{-1500.0f, 12.0f, -1900.0f}',
      label: 'Zircon (Incendiary)',
    },
  };
  const cfg = carrierMeta[state.typeId] || carrierMeta.thermobaric;
  const tier = Math.max(1, Math.min(10, Math.round(state.tier || 1)));
  const isNuc = state.typeId === 'nuclear';
  const surf = state.surface;

  if (surf === SurfaceKind.Land) {
    return `// Build with: cmake -DSHOCKWAVE_WITH_APOGEE=ON ..
#include <shockwave/apogee_bridge.hpp>

inline float evaluateCombinedLandStrike() {
    apogee::FlightVariation var{};
    var.approachSeed = 0x20260417u;

    // ${cfg.label} -> Shockwave Land crater & OBB diffraction
    const auto det = shockwave::detonate(
        ${cfg.carrier},
        ${cfg.warhead},
        apogee::Vec3${cfg.start},
        apogee::Vec3{0.0f, 0.0f, 0.0f},
        shockwave::SurfaceKind::Land,
        ${isNuc ? '1.15f' : '0.32f'}, var, ${tier}u);

    shockwave::land::LandCraterField craters;
    craters.add(det.originX, det.originY, det.originZ,
                det.kind, det.blastRadiusM);
    craters.advance(0.45f);

    const shockwave::ObstacleObb baffle{
        20.0f, 3.0f, 0.0f, 0.0f, 1.0f, 3.0f, 12.0f, 0u, 0.55f};
    const auto diff =
        shockwave::apogee_bridge::evaluateStrikeObstacleDiffraction(
            det, 18.5f, 1.5f, 0.0f, &baffle, 1u);
    const auto cr = craters.evaluate(0.0f, 0.0f);
    return cr.dy + diff.reflectionBoost + diff.transmission;
}`;
  }

  if (surf === SurfaceKind.Air) {
    return `// Build with: cmake -DSHOCKWAVE_WITH_APOGEE=ON ..
#include <shockwave/apogee_bridge.hpp>

inline float evaluateCombinedMidairStrike() {
    apogee::FlightVariation var{};
    var.approachSeed = 0x20260417u;

    // ${cfg.label} -> Shockwave Midair overpressure & thermal
    const auto det = shockwave::detonate(
        ${cfg.carrier},
        ${cfg.warhead},
        apogee::Vec3${cfg.start},
        apogee::Vec3{0.0f, ${isNuc ? '210.0f' : '96.0f'}, 0.0f},
        shockwave::SurfaceKind::Air,
        ${isNuc ? '1.10f' : '0.24f'}, var, ${tier}u);

    const auto thermal = shockwave::smoke::evaluateThermalDissipation(
        det.ageSec, det.spec.flameEndSec,
        det.spec.smokeFadeStartSec, det.spec.smokeEndSec);
    return det.shockFrontRadiusM + det.impactSpeedMps * 0.01f
        + thermal.density;
}`;
  }

  if (isNuc) {
    return `// Build with: cmake -DSHOCKWAVE_WITH_APOGEE=ON ..
#include <shockwave/apogee_bridge.hpp>

inline float evaluateCombinedSeaNuclear() {
    apogee::FlightVariation var{};
    var.approachSeed = 0x20260417u;

    // Oreshnik Stage-2 RV -> Shockwave Sea nuclear wave & cliff wake
    const auto det = shockwave::detonate(
        apogee::Type::Oreshnik,
        apogee::warheads::WarheadKind::Nuclear,
        apogee::Vec3{0.0f, 12.0f, -3200.0f},
        apogee::Vec3{0.0f, 0.0f, 0.0f},
        shockwave::SurfaceKind::Sea,
        1.25f, var, ${tier}u);

    const auto wave =
        shockwave::apogee_bridge::createNuclearSeaWave(det, 1.80f);
    const auto crest = EvaluateSeaNuclearWave(wave, wave.Front(), 0.0f);
    const shockwave::ObstacleObb cliff{
        80.0f, 10.0f, 0.0f, 0.0f, 12.0f, 16.0f, 24.0f, 1u, 0.42f};
    const auto seaDiff =
        shockwave::apogee_bridge::evaluateStrikeSeaDiffraction(
            det, 66.0f, 0.0f, wave.Front(), wave.sampleWidth, &cliff, 1u);
    return crest.height * seaDiff.amplitudeScale + det.blastRadiusM;
}`;
  }

  return `// Build with: cmake -DSHOCKWAVE_WITH_APOGEE=ON ..
#include <shockwave/apogee_bridge.hpp>

inline float evaluateCombinedSeaStrike() {
    apogee::FlightVariation var{};
    var.approachSeed = 0x20260417u;

    // ${cfg.label} -> Shockwave Sea ripples & cliff diffraction
    const auto det = shockwave::detonate(
        ${cfg.carrier},
        ${cfg.warhead},
        apogee::Vec3${cfg.start},
        apogee::Vec3{0.0f, 0.0f, 0.0f},
        shockwave::SurfaceKind::Sea,
        0.30f, var, ${tier}u);

    SeaImpactWaves impacts;
    impacts.Start(det.originX, det.originZ, det.blastRadiusM);
    impacts.Advance(0.65f);

    const shockwave::ObstacleObb cliff{
        80.0f, 10.0f, 0.0f, 0.0f, 12.0f, 16.0f, 24.0f, 1u, 0.42f};
    const auto seaDiff =
        shockwave::apogee_bridge::evaluateStrikeSeaDiffraction(
            det, 66.0f, 0.0f, det.shockFrontRadiusM, 18.0f, &cliff, 1u);
    const auto ripple = impacts.Evaluate(36.0f, 12.0f);
    return ripple.height * seaDiff.amplitudeScale + det.shockFrontRadiusM;
}`;
}

function formatSpeedLabel(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '1.0×';
  const r2 = Math.round(n * 100) / 100;
  return Math.abs(r2 * 10 - Math.round(r2 * 10)) > 1e-3
    ? `${r2.toFixed(2)}×`
    : `${r2.toFixed(1)}×`;
}

function isEditableElement(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable);
}

async function copyTextReliable(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to execCommand copy below.
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.insetInlineStart = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

/**
 * Creates and binds the complete Shockwave HUD controller.
 */
export function createShockwaveHud(api) {
  const {
    state,
    ORDER,
    EXPLOSION_SPECS,
    SurfaceKind,
  } = api;

  const dom = {
    viewport: document.getElementById('viewport'),
    header: document.querySelector('.floating-top-left'),
    topRight: document.querySelector('.floating-top-right'),
    pickerBtn: document.getElementById('type-picker-btn'),
    pickerDot: document.getElementById('type-picker-dot'),
    pickerName: document.getElementById('type-picker-name'),
    typePortalMenu: document.getElementById('type-portal-menu'),
    linksMenuBtn: document.getElementById('links-menu-btn'),
    linksPortalMenu: document.getElementById('links-portal-menu') || document.getElementById('links-menu'),
    portalRoot: document.getElementById('portal-root'),
    speedPill: document.querySelector('.speed-pill'),
    surfBtns: [...document.querySelectorAll('.surf-btn[data-surf]')],
    weatherBtns: [...document.querySelectorAll('.weather-btn')],
    lightingBtns: [...document.querySelectorAll('.lighting-btn')],
    opticsBtns: [...document.querySelectorAll('.optics-btn')],
    salvoBtns: [...document.querySelectorAll('.salvo-btn')],
    camBtns: [...document.querySelectorAll('[data-cam]')],
    audioToggleBtn: document.getElementById('audio-toggle-btn'),
    sensorStrip: document.getElementById('sensor-strip'),
    btnReplay: document.getElementById('btn-replay'),
    btnMobileCam: document.getElementById('btn-mobile-cam'),
    mobileCamIcon: document.getElementById('mobile-cam-icon'),
    mobileCamLabel: document.getElementById('mobile-cam-label'),
    btnPause: document.getElementById('btn-pause'),
    btnClear: document.getElementById('btn-clear'),
    btnMobileAim: document.getElementById('btn-mobile-aim'),
    btnMobileClear: document.getElementById('btn-mobile-clear'),
    btnMobileCpp: document.getElementById('btn-mobile-cpp'),
    mobileSheetBackdrop: document.getElementById('mobile-sheet-backdrop'),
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
    tileWaves: document.getElementById('tile-waves'),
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
    specWspeedLabel: document.getElementById('spec-wspeed-label'),
    specWspeed: document.getElementById('spec-wspeed'),
    hudPhaseDot: document.getElementById('hud-phase-dot'),
    hudPhase: document.getElementById('hud-phase'),
    hudTime: document.getElementById('hud-time'),
    hudTimeCur: document.getElementById('hud-time-cur'),
    hudTimeMax: document.getElementById('hud-time-max'),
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
    chartWaveMax: document.getElementById('chart-wave-max'),
    chartEnv: document.getElementById('chart-env'),
    chartEnvMax: document.getElementById('chart-env-max'),
    cppBackdrop: document.getElementById('cpp-modal-backdrop'),
    cppTitle: document.getElementById('cpp-modal-title'),
    cppBridgeStatus: document.getElementById('cpp-bridge-status'),
    cppTabs: [...document.querySelectorAll('[data-cpp-tab]')],
    cppCode: document.getElementById('cpp-modal-code'),
    btnCppCopy: document.getElementById('btn-cpp-copy'),
    btnCppClose: document.getElementById('btn-cpp-close'),
  };

  const cleanups = [];
  const on = (target, type, fn, opts) => {
    if (!target) return;
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener(type, fn, opts));
  };

  let toastTimer = null;
  let lastTriggerEl = null;
  let lastShortcutsTriggerEl = null;
  let lastMobTokens = ['0.0 s', 'Wave 0 m', '0.00 m'];
  let hoverActive = false;
  let activeCppTab = 'standalone';

  // Inject subtle Shortcuts (?) entry into #links-portal-menu & mount cheatsheet modal in #portal-root
  let btnShortcutsMenu = null;
  let shortcutsBackdrop = null;
  let shortcutsModal = null;
  let btnShortcutsClose = null;
  const injectedNodes = [];

  function mountShortcutsUI() {
    if (dom.linksPortalMenu) {
      let menuItem = document.getElementById('btn-shortcuts-menu');
      if (!menuItem) {
        menuItem = document.createElement('button');
        menuItem.id = 'btn-shortcuts-menu';
        menuItem.className = 'portal-menu-item';
        menuItem.type = 'button';
        menuItem.setAttribute('role', 'menuitem');
        menuItem.innerHTML =
          `<span class="portal-item-main">${SHORTCUTS_ICON_SVG}<span>Shortcuts</span></span>` +
          '<span class="portal-item-role">?</span>';
        dom.linksPortalMenu.appendChild(menuItem);
        injectedNodes.push(menuItem);
      }
      btnShortcutsMenu = menuItem;
    }

    let backdrop = document.getElementById('shortcuts-modal-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'shortcuts-modal-backdrop';
      backdrop.className = 'portal-backdrop';
      backdrop.hidden = true;

      const modal = document.createElement('div');
      modal.className = 'portal-modal shortcuts-modal panel-surface';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'shortcuts-modal-title');
      modal.tabIndex = -1;

      const head = document.createElement('div');
      head.className = 'portal-head';

      const headCopy = document.createElement('div');
      headCopy.className = 'portal-head-copy';
      const subtitle = document.createElement('span');
      subtitle.className = 'modal-subtitle';
      subtitle.textContent = 'EN and RU layouts';
      const title = document.createElement('h2');
      title.id = 'shortcuts-modal-title';
      title.textContent = 'Keyboard shortcuts';
      headCopy.appendChild(subtitle);
      headCopy.appendChild(title);

      const actions = document.createElement('div');
      actions.className = 'portal-actions';
      const closeBtn = document.createElement('button');
      closeBtn.id = 'btn-shortcuts-close';
      closeBtn.className = 'icon-btn icon-only';
      closeBtn.type = 'button';
      closeBtn.title = 'Close (Esc)';
      closeBtn.setAttribute('aria-label', 'Close shortcuts');
      closeBtn.innerHTML = CLOSE_ICON_SVG;
      actions.appendChild(closeBtn);

      head.appendChild(headCopy);
      head.appendChild(actions);
      modal.appendChild(head);

      const grid = document.createElement('div');
      grid.className = 'shortcuts-grid';

      for (const colGroups of SHORTCUT_COLUMNS) {
        const col = document.createElement('div');
        col.className = 'shortcuts-col';
        for (const group of colGroups) {
          const card = document.createElement('div');
          card.className = 'shortcuts-group';

          const groupTitle = document.createElement('div');
          groupTitle.className = 'shortcuts-group-title';
          groupTitle.textContent = group.title;
          card.appendChild(groupTitle);

          const list = document.createElement('ul');
          list.className = 'shortcuts-list';
          for (const item of group.items) {
            const row = document.createElement('li');
            row.className = 'shortcut-row';

            const desc = document.createElement('span');
            desc.className = 'shortcut-desc';
            desc.textContent = item.desc;

            const keysWrap = document.createElement('span');
            keysWrap.className = 'shortcut-keys';
            for (const k of item.keys) {
              const kbd = document.createElement('kbd');
              kbd.className = 'shortcut-key';
              kbd.textContent = k;
              keysWrap.appendChild(kbd);
            }

            row.appendChild(desc);
            row.appendChild(keysWrap);
            list.appendChild(row);
          }

          card.appendChild(list);
          col.appendChild(card);
        }
        grid.appendChild(col);
      }

      modal.appendChild(grid);
      backdrop.appendChild(modal);

      const host = dom.portalRoot || document.body;
      if (dom.toast && dom.toast.parentNode === host) {
        host.insertBefore(backdrop, dom.toast);
      } else {
        host.appendChild(backdrop);
      }
      injectedNodes.push(backdrop);
    }

    shortcutsBackdrop = backdrop;
    shortcutsModal = backdrop.querySelector('.shortcuts-modal');
    btnShortcutsClose = document.getElementById('btn-shortcuts-close');
  }

  function syncHotkeyTooltips() {
    if (dom.btnReplay) dom.btnReplay.title = 'Detonate (F or R)';
    if (dom.btnManual) dom.btnManual.title = 'Toggle click targeting (T or Shift+Click)';
    if (dom.btnMobileAim) dom.btnMobileAim.title = 'Aim strike (T)';
    if (dom.speedPill) dom.speedPill.title = 'Simulation time scale ([ or ])';
    if (dom.ctrlSpeed) dom.ctrlSpeed.step = '0.05';
    if (dom.ctrlMobSpeed) dom.ctrlMobSpeed.step = '0.05';
    if (dom.pickerBtn) dom.pickerBtn.title = 'Warhead model (1–6)';
    if (dom.linksMenuBtn) {
      dom.linksMenuBtn.title = 'Links & Shortcuts (?)';
      dom.linksMenuBtn.setAttribute('aria-label', 'Links and shortcuts');
    }
    for (const b of dom.surfBtns) {
      const idx = Number(b.dataset.surf);
      if (SURF_TITLES[idx]) b.title = SURF_TITLES[idx];
    }
  }

  mountShortcutsUI();
  syncHotkeyTooltips();

  const isMobileViewport = () => window.matchMedia('(max-width: 900px)').matches;
  const isHudHidden = () => document.body.classList.contains('hud-hidden');
  const isModalOpen = () => Boolean(
    (dom.cppBackdrop && !dom.cppBackdrop.hidden) ||
    (shortcutsBackdrop && !shortcutsBackdrop.hidden)
  );

  function showToast(msg) {
    if (!dom.toast) return;
    dom.toast.textContent = msg;
    dom.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.hidden = true;
      toastTimer = null;
    }, 2200);
  }

  function syncCollapseLabel() {
    if (!dom.btnCollapse) return;
    dom.btnCollapse.textContent = isMobileViewport() ? 'Done' : 'Close';
  }

  function syncMobileBackdrop() {
    const mobile = isMobileViewport();
    const sheetOpen = mobile && Boolean(
      (dom.inspector && !dom.inspector.hidden) ||
      (dom.typePortalMenu && !dom.typePortalMenu.hidden)
    );
    if (dom.mobileSheetBackdrop) dom.mobileSheetBackdrop.hidden = !sheetOpen;
    document.body.classList.toggle('mobile-sheet-open', sheetOpen);
  }

  function bindSheetSwipeDismiss(sheetEl, onDismiss) {
    if (!sheetEl) return;
    let startY = 0;
    let tracking = false;
    on(sheetEl, 'touchstart', (e) => {
      if (!isMobileViewport() || e.touches.length !== 1) return;
      if (sheetEl.scrollTop > 2) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.tagName === 'INPUT') return;
      startY = e.touches[0].clientY;
      tracking = true;
    }, { passive: true });
    on(sheetEl, 'touchend', (e) => {
      if (!tracking) return;
      tracking = false;
      const touch = e.changedTouches[0];
      if (!touch) return;
      if (touch.clientY - startY > 56 && sheetEl.scrollTop <= 2) {
        onDismiss();
      }
    }, { passive: true });
  }

  function positionInspector() {
    if (!dom.inspector || dom.inspector.hidden) return;
    const mobile = isMobileViewport();
    dom.inspector.classList.toggle('mobile-open', mobile);
    syncMobileBackdrop();
    if (!mobile) {
      const bottom = dom.topRight ? Math.round(dom.topRight.getBoundingClientRect().bottom) : 56;
      dom.inspector.style.setProperty('--inspector-top', `${bottom + 10}px`);
      dom.inspector.style.maxHeight = `calc(100svh - ${bottom + 88}px)`;
    } else {
      dom.inspector.style.removeProperty('--inspector-top');
      dom.inspector.style.maxHeight = '';
    }
  }

  function setInspectorOpen(open, restoreFocus = false) {
    if (!dom.inspector) return;
    dom.inspector.hidden = !open;
    const mobile = isMobileViewport();
    dom.inspector.classList.toggle('mobile-open', open && mobile);
    syncMobileBackdrop();
    if (dom.btnParams) {
      dom.btnParams.classList.toggle('active', open);
      dom.btnParams.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (open) {
      positionInspector();
    } else {
      dom.inspector.style.removeProperty('--inspector-top');
      dom.inspector.style.maxHeight = '';
      if (restoreFocus && dom.btnParams) dom.btnParams.focus();
    }
  }

  function positionTypeMenu() {
    if (!dom.typePortalMenu || !dom.pickerBtn) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (isMobileViewport()) {
      // Mobile uses native iOS bottom sheet geometry owned cleanly by CSS
      dom.typePortalMenu.style.removeProperty('--popover-top');
      dom.typePortalMenu.style.removeProperty('--popover-left');
      dom.typePortalMenu.style.removeProperty('--popover-right');
      dom.typePortalMenu.style.width = '';
      dom.typePortalMenu.style.maxHeight = '';
      return;
    }
    const rect = dom.pickerBtn.getBoundingClientRect();
    const pad = 12;
    const menuW = Math.min(336, vw - pad * 2);
    const left = Math.max(pad, Math.min(rect.left, vw - menuW - pad));
    const top = Math.round(rect.bottom + 8);
    dom.typePortalMenu.style.width = `${menuW}px`;
    dom.typePortalMenu.style.setProperty('--popover-right', 'auto');
    dom.typePortalMenu.style.setProperty('--popover-left', `${Math.round(left)}px`);
    dom.typePortalMenu.style.setProperty('--popover-top', `${top}px`);
    dom.typePortalMenu.style.maxHeight = `${Math.max(160, vh - top - pad)}px`;
  }

  function closeTypeMenu(restoreFocus = false) {
    if (!dom.typePortalMenu || dom.typePortalMenu.hidden) return;
    dom.typePortalMenu.hidden = true;
    dom.pickerBtn?.setAttribute('aria-expanded', 'false');
    syncMobileBackdrop();
    if (restoreFocus && dom.pickerBtn) dom.pickerBtn.focus();
  }

  function openTypeMenu() {
    if (!dom.typePortalMenu || !dom.pickerBtn) return;
    closeLinksMenu(false);
    if (isMobileViewport()) setInspectorOpen(false, false);
    positionTypeMenu();
    dom.typePortalMenu.hidden = false;
    dom.pickerBtn.setAttribute('aria-expanded', 'true');
    syncMobileBackdrop();
  }

  function positionLinksMenu() {
    if (!dom.linksMenuBtn || !dom.linksPortalMenu) return;
    const vw = window.innerWidth;
    const pad = 12;
    const menuW = Math.min(214, vw - pad * 2);
    if (isMobileViewport()) {
      dom.linksPortalMenu.style.width = '';
      dom.linksPortalMenu.style.removeProperty('--popover-top');
      dom.linksPortalMenu.style.removeProperty('--popover-right');
      dom.linksPortalMenu.style.removeProperty('--popover-left');
      return;
    }
    const rect = dom.linksMenuBtn.getBoundingClientRect();
    const left = Math.max(pad, Math.min(rect.right - menuW, vw - menuW - pad));
    const top = Math.round(rect.bottom + 8);
    dom.linksPortalMenu.style.width = `${menuW}px`;
    dom.linksPortalMenu.style.setProperty('--popover-right', 'auto');
    dom.linksPortalMenu.style.setProperty('--popover-top', `${top}px`);
    dom.linksPortalMenu.style.setProperty('--popover-left', `${Math.round(left)}px`);
  }

  function closeLinksMenu(restoreFocus = false) {
    if (!dom.linksPortalMenu || dom.linksPortalMenu.hidden) return;
    dom.linksPortalMenu.hidden = true;
    dom.linksMenuBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && dom.linksMenuBtn) dom.linksMenuBtn.focus();
  }

  function openLinksMenu() {
    if (!dom.linksPortalMenu || !dom.linksMenuBtn) return;
    closeTypeMenu(false);
    if (isMobileViewport()) setInspectorOpen(false, false);
    positionLinksMenu();
    dom.linksPortalMenu.hidden = false;
    dom.linksMenuBtn.setAttribute('aria-expanded', 'true');
  }

  function syncCppModalContent() {
    const spec = EXPLOSION_SPECS[state.typeId];
    const surfLabel = ['Sea', 'Land', 'Midair'][state.surface] || 'Sea';
    const isCombined = activeCppTab === 'combined';
    if (dom.cppTitle) {
      dom.cppTitle.textContent = isCombined
        ? `Apogee → ${spec ? spec.name : 'Shockwave'} (${surfLabel})`
        : `${spec ? spec.name : 'Shockwave'} (${surfLabel})`;
    }
    if (dom.cppBridgeStatus) {
      const link = typeof api.getCrossLinkStatus === 'function' ? api.getCrossLinkStatus() : null;
      const isLinked = Boolean(link && link.linked);
      const ver = link && link.bridgeVersion ? `v${link.bridgeVersion}` : 'v26';
      dom.cppBridgeStatus.dataset.linked = isLinked ? 'true' : 'false';
      dom.cppBridgeStatus.textContent = isLinked ? `Live bridge: Apogee ${ver}` : 'Offline fallback';
    }
    for (const tab of dom.cppTabs) {
      const active = tab.dataset.cppTab === activeCppTab;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    if (dom.cppCode) {
      dom.cppCode.textContent = isCombined
        ? buildCombinedCppSnippet(state, SurfaceKind)
        : buildCppSnippet(state, SurfaceKind);
    }
  }

  function openCppModal() {
    if (!dom.cppBackdrop) return;
    closeShortcutsModal(false);
    closeTypeMenu(false);
    closeLinksMenu(false);
    if (isMobileViewport()) setInspectorOpen(false, false);
    lastTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : dom.btnCpp;
    syncCppModalContent();
    dom.cppBackdrop.hidden = false;
    dom.btnCppCopy?.focus();
  }

  function closeCppModal(restoreFocus = true) {
    if (!dom.cppBackdrop || dom.cppBackdrop.hidden) return;
    dom.cppBackdrop.hidden = true;
    if (restoreFocus) {
      const target = lastTriggerEl && lastTriggerEl.isConnected ? lastTriggerEl : dom.btnCpp;
      target?.focus();
    }
  }

  function openShortcutsModal(triggerEl) {
    if (!shortcutsBackdrop) return;
    closeCppModal(false);
    closeTypeMenu(false);
    closeLinksMenu(false);
    if (isMobileViewport()) setInspectorOpen(false, false);
    lastShortcutsTriggerEl =
      triggerEl instanceof HTMLElement
        ? triggerEl
        : (document.activeElement instanceof HTMLElement ? document.activeElement : dom.linksMenuBtn);
    shortcutsBackdrop.hidden = false;
    shortcutsModal?.focus({ preventScroll: true });
  }

  function closeShortcutsModal(restoreFocus = true) {
    if (!shortcutsBackdrop || shortcutsBackdrop.hidden) return;
    shortcutsBackdrop.hidden = true;
    if (restoreFocus) {
      const target =
        lastShortcutsTriggerEl && lastShortcutsTriggerEl.isConnected
          ? lastShortcutsTriggerEl
          : dom.linksMenuBtn;
      target?.focus();
    }
  }

  function closeAllOverlays() {
    closeShortcutsModal(false);
    closeCppModal(false);
    closeTypeMenu(false);
    closeLinksMenu(false);
    setInspectorOpen(false, false);
  }

  function setHudHidden(force) {
    const wasHidden = isHudHidden();
    const nextHidden = typeof force === 'boolean' ? force : !wasHidden;
    if (nextHidden === wasHidden) return;
    if (nextHidden) {
      closeAllOverlays();
    }
    if (typeof api.onToggleHudHide === 'function') {
      api.onToggleHudHide(nextHidden);
      if (isHudHidden() !== nextHidden) {
        document.body.classList.toggle('hud-hidden', nextHidden);
      }
    } else {
      document.body.classList.toggle('hud-hidden', nextHidden);
    }
    showToast(nextHidden ? 'HUD hidden — press H or Esc' : 'HUD restored');
  }

  function adjustTimeScale(deltaDir) {
    const dir = deltaDir > 0 ? 1 : -1;
    if (typeof api.onAdjustTimeScale === 'function') {
      api.onAdjustTimeScale(dir);
    } else {
      const cur = Number(state.speed) || 1.0;
      let idx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < TIME_SCALE_STEPS.length; i++) {
        const d = Math.abs(TIME_SCALE_STEPS[i] - cur);
        if (d < bestDist) {
          bestDist = d;
          idx = i;
        }
      }
      const nextIdx = clamp(idx + dir, 0, TIME_SCALE_STEPS.length - 1);
      api.onSetSpeed?.(TIME_SCALE_STEPS[nextIdx]);
    }
    if (isHudHidden()) {
      showToast(`Time scale ${formatSpeedLabel(state.speed)}`);
    }
  }

  function renderTypeButtons() {
    if (!dom.typePortalMenu) return;
    const groups = { Conventional: [], Strategic: [] };
    for (const id of ORDER) {
      const spec = EXPLOSION_SPECS[id];
      if (!spec) continue;
      if (!groups[spec.group]) groups[spec.group] = [];
      groups[spec.group].push(spec);
    }

    dom.typePortalMenu.innerHTML = '';

    const grabHandle = document.createElement('div');
    grabHandle.className = 'sheet-grab-handle mobile-only';
    grabHandle.setAttribute('aria-hidden', 'true');
    grabHandle.innerHTML = '<span></span>';
    dom.typePortalMenu.appendChild(grabHandle);

    const sheetHead = document.createElement('div');
    sheetHead.className = 'sheet-head mobile-only';
    const sheetTitle = document.createElement('span');
    sheetTitle.className = 'sheet-title';
    sheetTitle.textContent = 'Ordnance';
    const sheetDone = document.createElement('button');
    sheetDone.type = 'button';
    sheetDone.className = 'text-btn muted-btn';
    sheetDone.textContent = 'Done';
    sheetDone.addEventListener('click', () => closeTypeMenu(true));
    sheetHead.appendChild(sheetTitle);
    sheetHead.appendChild(sheetDone);
    dom.typePortalMenu.appendChild(sheetHead);

    for (const [groupName, items] of Object.entries(groups)) {
      if (!items.length) continue;
      const grp = document.createElement('div');
      grp.className = 'portal-menu-group';
      const label = document.createElement('div');
      label.className = 'portal-menu-label';
      label.textContent = groupName;
      grp.appendChild(label);

      for (const spec of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', 'option');
        const active = spec.id === state.typeId;
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.className = active ? 'portal-menu-item active' : 'portal-menu-item';
        btn.dataset.type = spec.id;
        btn.innerHTML =
          `<span class="portal-item-main"><span class="dot" style="background:${spec.color}"></span>${spec.name}</span>` +
          `<span class="portal-item-role">${SHORT_ROLES[spec.id] || ''}</span>`;
        btn.addEventListener('click', () => {
          closeTypeMenu(true);
          api.onSelectType?.(spec.id);
        });
        grp.appendChild(btn);
      }
      dom.typePortalMenu.appendChild(grp);
    }
  }

  function setMobMetricsTokens(tokens) {
    if (!dom.mobHudMetrics) return;
    const spans = dom.mobHudMetrics.querySelectorAll('.mob-metric');
    if (spans.length === tokens.length) {
      for (let i = 0; i < tokens.length; i++) {
        if (spans[i].textContent !== tokens[i]) spans[i].textContent = tokens[i];
      }
      return;
    }
    dom.mobHudMetrics.innerHTML = '';
    for (const tok of tokens) {
      const s = document.createElement('span');
      s.className = 'mob-metric';
      s.textContent = tok;
      dom.mobHudMetrics.appendChild(s);
    }
  }

  function updatePauseControl() {
    if (!dom.btnPause) return;
    dom.btnPause.innerHTML = state.paused ? PLAY_ICON_SVG : PAUSE_ICON_SVG;
    const label = state.paused ? 'Resume simulation' : 'Pause simulation';
    dom.btnPause.setAttribute('aria-label', label);
    dom.btnPause.setAttribute('aria-pressed', state.paused ? 'true' : 'false');
    dom.btnPause.title = `${label} (Space)`;
    dom.btnPause.classList.toggle('active', Boolean(state.paused));
  }

  function setAimHover(rangeM, bearingDeg, statusText) {
    if (!dom.aimReadout) return;
    if (typeof rangeM === 'number' && Number.isFinite(rangeM) && typeof bearingDeg === 'number' && Number.isFinite(bearingDeg)) {
      hoverActive = true;
      const r = Math.max(0, Math.round(rangeM));
      const b = String(((Math.round(bearingDeg) % 360) + 360) % 360).padStart(3, '0');
      dom.aimReadout.innerHTML = `<span id="aim-range">${r} m</span> <span id="aim-bearing">${b}°</span>`;
      return;
    }
    hoverActive = false;
    if (typeof statusText === 'string' && statusText.length > 0) {
      dom.aimReadout.textContent = statusText;
      return;
    }
    dom.aimReadout.textContent = state.manualTrigger ? 'Click target' : 'Shift+Click';
  }

  function syncUI() {
    const spec = EXPLOSION_SPECS[state.typeId];
    if (!spec) return;
    const isNuc = state.typeId === 'nuclear';
    const isCluster = state.typeId === 'cluster';
    const isFocused = state.typeId === 'focused';

    if (dom.pickerDot) dom.pickerDot.style.background = spec.color;
    if (dom.pickerName) dom.pickerName.textContent = spec.name;

    if (dom.typePortalMenu) {
      for (const b of dom.typePortalMenu.querySelectorAll('.portal-menu-item')) {
        const active = b.dataset.type === state.typeId;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      }
    }

    for (const b of dom.surfBtns) {
      const active = Number(b.dataset.surf) === state.surface;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    for (const b of dom.weatherBtns) {
      const active = b.dataset.weather === state.weatherPreset;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    for (const b of dom.lightingBtns) {
      const active = b.dataset.lighting === state.lightingMood;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    for (const b of dom.opticsBtns) {
      const active = b.dataset.optics === state.opticsMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    for (const b of dom.salvoBtns) {
      const active = Number(b.dataset.salvo) === Number(state.salvoCount || 1);
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (dom.audioToggleBtn) {
      const soundOn = Boolean(typeof api.isAudioEnabled === 'function' ? api.isAudioEnabled() : state.audioEnabled);
      dom.audioToggleBtn.innerHTML = soundOn ? AUDIO_ON_SVG : AUDIO_OFF_SVG;
      dom.audioToggleBtn.classList.toggle('active', soundOn);
      dom.audioToggleBtn.setAttribute('aria-pressed', soundOn ? 'true' : 'false');
      const label = soundOn ? 'Mute sound' : 'Enable sound';
      dom.audioToggleBtn.setAttribute('aria-label', label);
      dom.audioToggleBtn.title = soundOn ? 'Sound: On (M)' : 'Sound: Off (M)';
    }

    for (const b of dom.camBtns) {
      const camId = b.dataset.cam;
      const active = camId === state.camMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      // Zero redundant title tooltips on the active labeled camera button!
      if (active) {
        b.removeAttribute('title');
      } else {
        b.title = `${CAM_LABELS[camId] || camId} camera (V)`;
      }
    }

    if (dom.btnMobileCam) {
      const activeCam = CAM_ORDER.includes(state.camMode) ? state.camMode : 'overview';
      const shortLabel = CAM_SHORT_LABELS[activeCam] || 'Overview';
      if (dom.mobileCamIcon) dom.mobileCamIcon.innerHTML = CAM_ICON_SVGS[activeCam] || CAM_ICON_SVGS.overview;
      if (dom.mobileCamLabel) dom.mobileCamLabel.textContent = shortLabel;
      dom.btnMobileCam.setAttribute('aria-label', `Camera view: ${shortLabel}. Tap to switch`);
    }

    if (dom.rowTier) dom.rowTier.hidden = !isNuc;
    if (dom.rowWscale) dom.rowWscale.hidden = !isNuc;
    if (dom.rowRadius) dom.rowRadius.hidden = isNuc;
    if (dom.rowCount) dom.rowCount.hidden = !isCluster;
    if (dom.rowAngle) dom.rowAngle.hidden = !isFocused;

    if (dom.ctrlTier) dom.ctrlTier.value = String(state.tier);
    if (dom.valTier) dom.valTier.textContent = `${state.tier}×`;
    if (dom.ctrlWscale) dom.ctrlWscale.value = Number(state.waveScale).toFixed(1);
    if (dom.valWscale) dom.valWscale.textContent = `${Number(state.waveScale).toFixed(1)}×`;
    if (dom.ctrlRadius) dom.ctrlRadius.value = String(state.radius);
    if (dom.valRadius) dom.valRadius.textContent = `${state.radius} m`;
    if (dom.ctrlCount) dom.ctrlCount.value = String(state.subCount);
    if (dom.valCount) dom.valCount.textContent = `${state.subCount}`;
    if (dom.ctrlAngle) dom.ctrlAngle.value = String(state.pitchDeg);
    if (dom.valAngle) dom.valAngle.textContent = `${state.pitchDeg}°`;
    if (dom.ctrlWind) dom.ctrlWind.value = String(state.windSpeed);
    if (dom.valWind) dom.valWind.textContent = `${state.windSpeed} m/s`;
    if (dom.ctrlRain) dom.ctrlRain.value = String(state.rainPct);
    if (dom.valRain) dom.valRain.textContent = `${state.rainPct}%`;
    if (dom.ctrlFog) dom.ctrlFog.value = String(state.fogPct);
    if (dom.valFog) dom.valFog.textContent = `${state.fogPct}%`;
    const speedStr = formatSpeedLabel(state.speed);
    if (dom.ctrlSpeed) dom.ctrlSpeed.value = String(Number(state.speed));
    if (dom.valSpeed) dom.valSpeed.textContent = speedStr;
    if (dom.ctrlMobSpeed) dom.ctrlMobSpeed.value = String(Number(state.speed));
    if (dom.valMobSpeed) dom.valMobSpeed.textContent = speedStr;

    if (dom.tileWaves) dom.tileWaves.hidden = state.surface !== SurfaceKind.Sea;
    if (dom.ctrlWaves) dom.ctrlWaves.checked = Boolean(state.showWaves);
    if (dom.ctrlApproach) dom.ctrlApproach.checked = Boolean(state.showApproach);
    if (dom.ctrlRainLayer) dom.ctrlRainLayer.checked = Boolean(state.showRain);
    if (dom.ctrlWire) dom.ctrlWire.checked = Boolean(state.showWire);
    if (dom.ctrlShock) dom.ctrlShock.checked = Boolean(state.showShock);
    if (dom.ctrlCliff) dom.ctrlCliff.checked = Boolean(state.showCliff);
    if (dom.ctrlAutoLoop) dom.ctrlAutoLoop.checked = Boolean(state.autoLoop);

    if (dom.btnAutoLoop) {
      dom.btnAutoLoop.classList.toggle('active', Boolean(state.autoLoop));
      dom.btnAutoLoop.setAttribute('aria-pressed', state.autoLoop ? 'true' : 'false');
      dom.btnAutoLoop.title = state.autoLoop ? 'Auto-loop: On (L)' : 'Auto-loop: Off (L)';
    }

    if (dom.btnManual) {
      dom.btnManual.classList.toggle('active', Boolean(state.manualTrigger));
      dom.btnManual.setAttribute('aria-pressed', state.manualTrigger ? 'true' : 'false');
    }
    if (dom.btnMobileAim) {
      dom.btnMobileAim.classList.toggle('active', Boolean(state.manualTrigger));
      dom.btnMobileAim.setAttribute('aria-pressed', state.manualTrigger ? 'true' : 'false');
    }
    if (dom.fireLabel) dom.fireLabel.textContent = state.manualTrigger ? 'Aiming' : 'Aim';
    if (dom.viewport) dom.viewport.classList.toggle('aiming', Boolean(state.manualTrigger));
    if (!hoverActive && dom.aimReadout) {
      dom.aimReadout.textContent = state.manualTrigger ? 'Click target' : 'Shift+Click';
    }

    updatePauseControl();

    // Output specification panel (contextual per surface medium)
    if (dom.specLife) dom.specLife.textContent = `${spec.lifetimeSec.toFixed(1)} s`;
    if (dom.specTnt) {
      dom.specTnt.textContent = isNuc ? `${state.tier * 15} kt` : `${spec.tntEquivalentKg} kg`;
    }
    if (dom.specFlame) dom.specFlame.textContent = `${spec.flameEndSec.toFixed(2)} s`;

    if (dom.specWspeedLabel && dom.specWspeed) {
      if (state.surface === SurfaceKind.Land) {
        dom.specWspeedLabel.textContent = 'Crater depth';
        const effR = isNuc ? evaluateNuclearState(state.tier, 0, SurfaceKind.Land).radiusM : state.radius;
        const rec = LandCraterField.makeRecord(0, 0, 0, state.typeId, effR);
        dom.specWspeed.textContent = `-${rec.depth.toFixed(1)} m`;
      } else if (state.surface === SurfaceKind.Air) {
        dom.specWspeedLabel.textContent = 'Shock speed';
        const shockSpeed = isNuc
          ? evaluateNuclearState(state.tier, 1.0, SurfaceKind.Air).visibleShockRadiusM / 8.0
          : spec.visualScaleMultiplier * state.radius * 0.65 * spec.shockSpeedRatio;
        dom.specWspeed.textContent = `${Math.round(shockSpeed)} m/s`;
      } else {
        dom.specWspeedLabel.textContent = 'Wave speed';
        const wSpeed = isNuc
          ? NUCLEAR_WAVE_CONSTANTS.speed * Math.sqrt(state.waveScale)
          : IMPACT_WAVE_CONSTANTS.speed * Math.sqrt(Math.sqrt(state.radius / 18));
        dom.specWspeed.textContent = `${wSpeed.toFixed(1)} m/s`;
      }
    }

    // Refresh open C++20 modal live if user switches warhead/surface via keyboard
    if (dom.cppBackdrop && !dom.cppBackdrop.hidden) {
      syncCppModalContent();
    }
  }

  function drawCharts(snap, shockRadiusM) {
    if (!dom.chartWave || !dom.chartEnv) return;
    const typeId = snap.typeId ?? state.typeId;
    const surface = snap.surface ?? state.surface;
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS[state.typeId];
    const age = Number.isFinite(snap.age) ? snap.age : 0;
    const isNuc = typeId === 'nuclear';

    // --- Chart 1: Wave / Crater / Friedlander Overpressure Δp(r) (flush 1fr × 48px × DPR) ---
    {
      const W = dom.chartWave.clientWidth > 0 ? Math.round(dom.chartWave.clientWidth) : WAVE_CHART_W;
      const H = dom.chartWave.clientHeight > 0 ? Math.round(dom.chartWave.clientHeight) : WAVE_CHART_H;
      const ctx = sizeRetinaCanvas(dom.chartWave, W, H);
      ctx.clearRect(0, 0, W, H);

      if (surface === SurfaceKind.Land) {
        if (dom.chartWaveTitle) dom.chartWaveTitle.textContent = 'Crater profile y(r)';
        const pts = Array.isArray(snap.craterProfile) ? snap.craterProfile : [];
        let maxAbs = 2.0;
        for (const p of pts) {
          if (Math.abs(p.height) > maxAbs) maxAbs = Math.abs(p.height);
        }
        const midY = H * 0.42;
        const scaleY = (H * 0.44) / maxAbs;

        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(W, midY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (pts.length > 1) {
          ctx.beginPath();
          ctx.moveTo(0, midY);
          for (let i = 0; i < pts.length; i++) {
            ctx.lineTo((i / (pts.length - 1)) * W, midY - pts[i].height * scaleY);
          }
          ctx.lineTo(W, midY);
          ctx.closePath();
          ctx.fillStyle = 'rgba(251,146,60,0.18)';
          ctx.fill();

          ctx.beginPath();
          for (let i = 0; i < pts.length; i++) {
            const x = (i / (pts.length - 1)) * W;
            const y = midY - pts[i].height * scaleY;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = '#fb923c';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        if (dom.chartWaveMax) {
          const depthVal = Number.isFinite(snap.craterDepthM) && snap.craterDepthM < 0
            ? snap.craterDepthM
            : -maxAbs;
          dom.chartWaveMax.textContent = `${depthVal.toFixed(1)} m`;
        }
      } else if (surface === SurfaceKind.Air) {
        if (dom.chartWaveTitle) dom.chartWaveTitle.textContent = 'Overpressure Δp(r)';
        const frontR = shockRadiusM;
        const maxR = Math.max(
          Number.isFinite(snap.shockMaxRadiusM) ? snap.shockMaxRadiusM : 0,
          frontR * 1.35,
          isNuc ? 280 : 120
        );
        const zeroY = H * 0.62;
        const posAmp = H * 0.48;
        const negAmp = H * 0.46;

        // Zero-datum baseline separating compression peak & negative suction trough
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(0, zeroY);
        ctx.lineTo(W, zeroY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (frontR > 0.5) {
          const samples = 96;
          const posWidth = Math.max(frontR * 0.24, maxR * 0.11);
          const xs = new Float32Array(samples + 1);
          const ys = new Float32Array(samples + 1);

          for (let i = 0; i <= samples; i++) {
            const r = (i / samples) * maxR;
            let p = 0;
            if (r <= frontR) {
              // Exact Friedlander N-wave: (1 - τ) * exp(-0.72 * τ)
              const tau = (frontR - r) / posWidth;
              p = (1.0 - tau) * Math.exp(-0.72 * tau);
            } else {
              // Steep shock discontinuity ahead of front
              const ahead = (r - frontR) / Math.max(1.5, maxR * 0.012);
              p = Math.exp(-ahead * ahead * 3.5);
            }
            xs[i] = (i / samples) * W;
            ys[i] = p >= 0
              ? zeroY - p * posAmp
              : zeroY - p * negAmp * 1.35;
          }

          // Subtle positive + negative area fill against zero datum
          ctx.beginPath();
          ctx.moveTo(xs[0], zeroY);
          for (let i = 0; i <= samples; i++) ctx.lineTo(xs[i], ys[i]);
          ctx.lineTo(xs[samples], zeroY);
          ctx.closePath();
          ctx.fillStyle = 'rgba(242,242,242,0.13)';
          ctx.fill();

          // Crisp Friedlander N-wave stroke
          ctx.beginPath();
          for (let i = 0; i <= samples; i++) {
            if (i === 0) ctx.moveTo(xs[i], ys[i]);
            else ctx.lineTo(xs[i], ys[i]);
          }
          ctx.strokeStyle = '#e5e5e5';
          ctx.lineWidth = 1.5;
          ctx.stroke();

          // Live shock-front peak marker
          const fx = clamp(frontR / maxR, 0, 1) * W;
          ctx.fillStyle = '#f2f2f2';
          ctx.beginPath();
          ctx.arc(fx, zeroY - posAmp, 2.3, 0, Math.PI * 2);
          ctx.fill();
        }

        // Exact 1:1 parity with #hud-shock!
        if (dom.chartWaveMax) dom.chartWaveMax.textContent = `${Math.round(frontR)} m`;
      } else {
        if (dom.chartWaveTitle) dom.chartWaveTitle.textContent = 'Radial wave h(r)';
        const pts = Array.isArray(snap.waveProfile) ? snap.waveProfile : [];
        let maxAbs = 2.0;
        for (const p of pts) {
          if (Math.abs(p.height) > maxAbs) maxAbs = Math.abs(p.height);
        }
        const midY = H * 0.56;
        const scaleY = (H * 0.40) / maxAbs;

        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(W, midY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (pts.length > 1) {
          ctx.beginPath();
          ctx.moveTo(0, midY);
          for (let i = 0; i < pts.length; i++) {
            ctx.lineTo((i / (pts.length - 1)) * W, midY - pts[i].height * scaleY);
          }
          ctx.lineTo(W, midY);
          ctx.closePath();
          ctx.fillStyle = 'rgba(147,197,253,0.18)';
          ctx.fill();

          ctx.beginPath();
          for (let i = 0; i < pts.length; i++) {
            const x = (i / (pts.length - 1)) * W;
            const y = midY - pts[i].height * scaleY;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = '#93c5fd';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        if (dom.chartWaveMax) dom.chartWaveMax.textContent = `±${maxAbs.toFixed(1)} m`;
      }
    }

    // --- Chart 2: Thermal & Shock Envelope (flush 1fr × 48px × DPR) ---
    {
      const W = dom.chartEnv.clientWidth > 0 ? Math.round(dom.chartEnv.clientWidth) : ENV_CHART_W;
      const H = dom.chartEnv.clientHeight > 0 ? Math.round(dom.chartEnv.clientHeight) : ENV_CHART_H;
      const ctx = sizeRetinaCanvas(dom.chartEnv, W, H);
      ctx.clearRect(0, 0, W, H);

      const T = Math.max(0.1, snap.lifetimeSec ?? spec.lifetimeSec ?? 12.0);
      const N = 64;
      const baseY = H - 5;
      const spanY = H - 12;

      // Quiet baseline
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, baseY);
      ctx.lineTo(W, baseY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Thermal flame curve
      const evalFlame = (t) =>
        smoothstep(0.01, 0.08, t) * (1 - smoothstep(spec.flameEndSec * 0.35, spec.flameEndSec, t));

      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const t = (i / N) * T;
        const x = (i / N) * W;
        const y = baseY - evalFlame(t) * spanY;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#ea6d35';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Shock pressure envelope curve (supports FocusedJet two-stage pulse!)
      const evalShock = (t) => {
        if (typeId === 'focused') {
          const pre = tandemPrecursor(t);
          if (pre.visible) return 0.48 * smoothstep(0.005, 0.03, pre.age) * (1 - pre.age / 0.16);
          const main = tandemMain(t);
          const mainLife = Math.max(spec.shockMaxSec, spec.flameEndSec);
          if (main.visible && main.age <= mainLife) {
            return Math.pow(1 - clamp(main.age / mainLife, 0, 1), 0.7) * smoothstep(0.005, 0.04, main.age);
          }
          return 0;
        }
        if (t > spec.shockMaxSec) return 0;
        const sProg = clamp(t / Math.max(0.1, spec.shockMaxSec), 0, 1);
        return Math.pow(1 - sProg, 0.7) * smoothstep(0.005, 0.04, t);
      };

      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const t = (i / N) * T;
        const x = (i / N) * W;
        const y = baseY - evalShock(t) * spanY;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#d4d4d4';
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Live playhead line + dot on active envelope
      const cx = clamp(age / T, 0, 1) * W;
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, 4);
      ctx.lineTo(cx, baseY);
      ctx.stroke();

      if (snap.active && age > 0) {
        const envVal = Math.max(evalFlame(age), evalShock(age));
        ctx.fillStyle = '#f2f2f2';
        ctx.beginPath();
        ctx.arc(cx, baseY - envVal * spanY, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }

      if (dom.chartEnvMax) {
        dom.chartEnvMax.textContent = isNuc
          ? (shockRadiusM >= 1000
              ? `Shock ${(shockRadiusM / 1000).toFixed(1)} km`
              : `Shock ${Math.round(shockRadiusM)} m`)
          : `${spec.flameEndSec.toFixed(2)} s burn`;
      }
    }
  }

  function updateTelemetry(inputSnap) {
    const snap = inputSnap || api.getTelemetrySnapshot?.() || {};
    const typeId = snap.typeId ?? state.typeId;
    const surface = snap.surface ?? state.surface;
    const spec = EXPLOSION_SPECS[typeId] || EXPLOSION_SPECS[state.typeId];
    const active = Boolean(snap.active);
    const age = active && Number.isFinite(snap.age) ? Math.max(0, snap.age) : 0;
    const lifetimeSec = Number.isFinite(snap.lifetimeSec) ? snap.lifetimeSec : spec.lifetimeSec;
    const phase = snap.phase || (active ? 'Fireball & shock' : snap.inbound ? 'Inbound' : 'Idle');

    // Enforce 0 m in Idle/Inbound; compute FocusedJet/Nuclear/Conventional cleanly from ONE SSOT
    let shockRadiusM = 0;
    if (active && phase !== 'Idle' && phase !== 'Inbound') {
      if (Number.isFinite(snap.shockRadiusM)) {
        shockRadiusM = Math.max(0, snap.shockRadiusM);
      } else {
        shockRadiusM = computeShockRadiusM({
          active,
          typeId,
          surface,
          age,
          tier: snap.tier ?? state.tier,
          radius: snap.radius ?? state.radius,
          spec,
        });
      }
    }

    if (dom.hudPhase) dom.hudPhase.textContent = phase;
    if (dom.hudPhaseDot) {
      let phaseTone = 'idle';
      if (phase === 'Inbound') phaseTone = 'inbound';
      else if (phase === 'Buoyant ascent') phaseTone = 'buoyant';
      else if (phase === 'Dissipating') phaseTone = 'dissipating';
      else if (active && phase !== 'Idle') phaseTone = 'active';
      if (dom.hudPhaseDot.dataset.phase !== phaseTone) {
        dom.hudPhaseDot.dataset.phase = phaseTone;
      }
    }
    if (dom.hudTimeCur && dom.hudTimeMax) {
      dom.hudTimeCur.textContent = age.toFixed(2);
      dom.hudTimeMax.textContent = lifetimeSec.toFixed(2);
    } else if (dom.hudTime) {
      dom.hudTime.textContent = `${age.toFixed(2)} / ${lifetimeSec.toFixed(2)} s`;
    }

    let metricLabel = 'Wave front';
    let heightLabel = 'Peak';
    let frontValText = '0.0 m';
    let heightValText = '0.00 m';
    let mobUnit = 'Wave';
    let mobFrontNum = 0;

    if (surface === SurfaceKind.Land) {
      metricLabel = 'Crater radius';
      const crRadius = Number.isFinite(snap.craterRadiusM) ? snap.craterRadiusM : 0;
      const crDepth = Number.isFinite(snap.craterDepthM) ? snap.craterDepthM : 0;
      const crCount = Number.isFinite(snap.craterCount) ? snap.craterCount : 0;
      heightLabel = crCount > 1 ? `Depth (${crCount})` : 'Crater depth';
      frontValText = `${crRadius.toFixed(1)} m`;
      heightValText = `${crDepth.toFixed(1)} m`;
      mobUnit = 'Crater';
      mobFrontNum = crRadius;
    } else if (surface === SurfaceKind.Air) {
      metricLabel = 'Altitude';
      heightLabel = 'Burst radius';
      const alt = Number.isFinite(snap.altitudeM) ? snap.altitudeM : (typeId === 'nuclear' ? 120 : 78);
      const br = Number.isFinite(snap.burstRadiusM) ? snap.burstRadiusM : (snap.radius ?? state.radius);
      frontValText = `${alt.toFixed(0)} m`;
      heightValText = `${br.toFixed(1)} m`;
      mobUnit = 'Alt';
      mobFrontNum = alt;
    } else {
      const wf = Number.isFinite(snap.waveFrontM) ? snap.waveFrontM : 0;
      const wh = Number.isFinite(snap.waveHeightM) ? snap.waveHeightM : 0;
      frontValText = `${wf.toFixed(1)} m`;
      heightValText = `${wh.toFixed(2)} m`;
      mobUnit = 'Wave';
      mobFrontNum = wf;
    }

    if (dom.hudWfrontLabel) dom.hudWfrontLabel.textContent = metricLabel;
    if (dom.hudHeightLabel) dom.hudHeightLabel.textContent = heightLabel;
    if (dom.hudWfront) dom.hudWfront.textContent = frontValText;
    if (dom.hudHeight) dom.hudHeight.textContent = heightValText;
    if (dom.hudShock) dom.hudShock.textContent = `${Math.round(shockRadiusM)} m`;

    if (dom.mobHudPhase) dom.mobHudPhase.textContent = phase;
    lastMobTokens = [`${age.toFixed(1)} s`, `${mobUnit} ${Math.round(mobFrontNum)} m`, heightValText];
    setMobMetricsTokens(
      state.manualTrigger
        ? ['Tap to strike', `${age.toFixed(1)} s`]
        : lastMobTokens
    );

    if (dom.sensorStrip) {
      const sensors = surface === SurfaceKind.Land && Array.isArray(snap.sensors) ? snap.sensors : null;
      const anyTriggered = Boolean(sensors && sensors.some((s) => s && s.triggered));
      if (anyTriggered) {
        dom.sensorStrip.hidden = false;
        let html = '';
        for (let i = 0; i < sensors.length; i++) {
          const s = sensors[i];
          if (!s) continue;
          const kpaStr = s.triggered && Number.isFinite(s.peakKpa) ? `${Math.round(s.peakKpa)} kPa` : '—';
          const titleAttr = s.sheltered ? ' title="Sheltered behind blast baffle"' : '';
          html += `<span class="sensor-chip${s.sheltered ? ' sheltered' : ''}"${titleAttr}><span class="sensor-chip-name">${s.label}</span><span class="sensor-chip-val">${kpaStr}</span></span>`;
        }
        if (dom.sensorStrip.dataset.lastHtml !== html) {
          dom.sensorStrip.innerHTML = html;
          dom.sensorStrip.dataset.lastHtml = html;
        }
      } else {
        dom.sensorStrip.hidden = true;
      }
    }

    drawCharts({ ...snap, active, age, lifetimeSec, typeId, surface }, shockRadiusM);
  }

  // --- Accessible Menu Arrow-Key Navigation ---
  function handleMenuArrowKeys(menuEl, e) {
    if (!menuEl || menuEl.hidden) return false;
    const items = [...menuEl.querySelectorAll('button, a[href]')].filter((el) => !el.disabled);
    if (!items.length) return false;
    const idx = items.indexOf(document.activeElement);
    const code = e.code;
    if (code === 'ArrowDown' || e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1 + items.length) % items.length].focus();
      return true;
    }
    if (code === 'ArrowUp' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length].focus();
      return true;
    }
    if (code === 'Home' || e.key === 'Home') {
      e.preventDefault();
      items[0].focus();
      return true;
    }
    if (code === 'End' || e.key === 'End') {
      e.preventDefault();
      items[items.length - 1].focus();
      return true;
    }
    return false;
  }

  // --- Focus Trap Inside Open Modals (C++20 & Shortcuts) ---
  function handleModalTabTrap(e) {
    if (e.code !== 'Tab' && e.key !== 'Tab') return false;
    const activeBackdrop =
      shortcutsBackdrop && !shortcutsBackdrop.hidden
        ? shortcutsBackdrop
        : (dom.cppBackdrop && !dom.cppBackdrop.hidden ? dom.cppBackdrop : null);
    if (!activeBackdrop) return false;
    const focusables = [...activeBackdrop.querySelectorAll('button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')];
    if (!focusables.length) return false;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
      return true;
    }
    if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
      return true;
    }
    return false;
  }

  // --- Event Listeners ---
  on(dom.pickerBtn, 'click', (e) => {
    e.stopPropagation();
    if (dom.typePortalMenu?.hidden) openTypeMenu();
    else closeTypeMenu(false);
  });

  on(dom.linksMenuBtn, 'click', (e) => {
    e.stopPropagation();
    if (dom.linksPortalMenu?.hidden) openLinksMenu();
    else closeLinksMenu(false);
  });

  if (dom.linksPortalMenu) {
    for (const link of dom.linksPortalMenu.querySelectorAll('a')) {
      on(link, 'click', () => {
        window.setTimeout(() => closeLinksMenu(false), 0);
      });
    }
  }

  on(document, 'pointerdown', (e) => {
    if (dom.typePortalMenu && !dom.typePortalMenu.hidden &&
        !dom.typePortalMenu.contains(e.target) && !dom.pickerBtn?.contains(e.target)) {
      closeTypeMenu(false);
    }
    if (dom.linksPortalMenu && !dom.linksPortalMenu.hidden &&
        !dom.linksPortalMenu.contains(e.target) && !dom.linksMenuBtn?.contains(e.target)) {
      closeLinksMenu(false);
    }
  });

  for (const b of dom.surfBtns) {
    on(b, 'click', () => {
      api.onSelectSurface?.(Number(b.dataset.surf));
    });
  }

  for (const b of dom.weatherBtns) {
    on(b, 'click', () => {
      api.onSelectWeather?.(b.dataset.weather);
    });
  }

  for (const b of dom.lightingBtns) {
    on(b, 'click', () => {
      api.onSelectLighting?.(b.dataset.lighting);
    });
  }

  for (const b of dom.opticsBtns) {
    on(b, 'click', () => {
      api.onSelectOptics?.(b.dataset.optics);
    });
  }

  for (const b of dom.salvoBtns) {
    on(b, 'click', () => {
      api.onSelectSalvo?.(Number(b.dataset.salvo));
    });
  }

  on(dom.audioToggleBtn, 'click', () => {
    api.onToggleAudio?.();
  });

  for (const b of dom.camBtns) {
    on(b, 'click', () => {
      api.onSelectCamera?.(b.dataset.cam);
    });
  }

  on(dom.btnReplay, 'click', () => api.onDetonate?.());
  on(dom.btnMobileCam, 'click', () => {
    const idx = CAM_ORDER.indexOf(state.camMode);
    const nextCam = CAM_ORDER[(idx + 1) % CAM_ORDER.length];
    api.onSelectCamera?.(nextCam);
  });
  on(dom.btnPause, 'click', () => api.onTogglePause?.());
  on(dom.btnClear, 'click', () => api.onClear?.());
  on(dom.btnMobileClear, 'click', () => {
    setInspectorOpen(false, false);
    api.onClear?.();
  });
  on(dom.btnMobileCpp, 'click', () => {
    setInspectorOpen(false, false);
    openCppModal();
  });
  on(dom.mobileSheetBackdrop, 'click', () => {
    closeTypeMenu(false);
    setInspectorOpen(false, false);
  });
  bindSheetSwipeDismiss(dom.inspector, () => setInspectorOpen(false, false));
  bindSheetSwipeDismiss(dom.typePortalMenu, () => closeTypeMenu(false));

  on(dom.btnParams, 'click', (e) => {
    e.stopPropagation();
    closeTypeMenu(false);
    closeLinksMenu(false);
    setInspectorOpen(Boolean(dom.inspector?.hidden), false);
  });

  on(dom.btnCollapse, 'click', () => setInspectorOpen(false, true));
  on(dom.btnReset, 'click', () => api.onReset?.());

  on(dom.btnCpp, 'click', () => openCppModal());
  on(dom.btnCppClose, 'click', () => closeCppModal(true));
  for (const tab of dom.cppTabs) {
    on(tab, 'click', () => {
      const nextTab = tab.dataset.cppTab === 'combined' ? 'combined' : 'standalone';
      if (nextTab === activeCppTab) return;
      activeCppTab = nextTab;
      syncCppModalContent();
    });
  }
  on(dom.cppBackdrop, 'click', (e) => {
    if (e.target === dom.cppBackdrop) closeCppModal(true);
  });
  on(dom.btnCppCopy, 'click', async () => {
    const ok = await copyTextReliable(dom.cppCode?.textContent || '');
    showToast(ok ? (activeCppTab === 'combined' ? 'Copied Combined C++20 snippet' : 'Copied C++20 snippet') : 'Select code to copy');
  });

  on(btnShortcutsMenu, 'click', () => {
    closeLinksMenu(false);
    openShortcutsModal(dom.linksMenuBtn);
  });
  on(btnShortcutsClose, 'click', () => closeShortcutsModal(true));
  on(shortcutsBackdrop, 'click', (e) => {
    if (e.target === shortcutsBackdrop) closeShortcutsModal(true);
  });

  on(dom.btnManual, 'click', () => api.onToggleAim?.());
  on(dom.btnMobileAim, 'click', () => {
    setInspectorOpen(false, false);
    api.onToggleAim?.();
  });

  on(dom.btnAutoLoop, 'click', () => api.onToggleAutoLoop?.());
  on(dom.ctrlAutoLoop, 'change', () => api.onToggleAutoLoop?.(Boolean(dom.ctrlAutoLoop.checked)));

  on(dom.ctrlSpeed, 'input', () => api.onSetSpeed?.(Number(dom.ctrlSpeed.value)));
  on(dom.ctrlMobSpeed, 'input', () => api.onSetSpeed?.(Number(dom.ctrlMobSpeed.value)));

  const rangeBindings = [
    [dom.ctrlTier, 'tier'],
    [dom.ctrlWscale, 'waveScale'],
    [dom.ctrlRadius, 'radius'],
    [dom.ctrlCount, 'subCount'],
    [dom.ctrlAngle, 'pitchDeg'],
    [dom.ctrlWind, 'windSpeed'],
    [dom.ctrlRain, 'rainPct'],
    [dom.ctrlFog, 'fogPct'],
  ];
  for (const [el, key] of rangeBindings) {
    on(el, 'input', () => api.onParamChange?.(key, Number(el.value)));
  }

  const checkBindings = [
    [dom.ctrlWaves, 'showWaves'],
    [dom.ctrlApproach, 'showApproach'],
    [dom.ctrlRainLayer, 'showRain'],
    [dom.ctrlWire, 'showWire'],
    [dom.ctrlShock, 'showShock'],
    [dom.ctrlCliff, 'showCliff'],
  ];
  for (const [el, key] of checkBindings) {
    on(el, 'change', () => api.onParamChange?.(key, Boolean(el.checked)));
  }

  // --- Layout-Independent (EN/RU e.code) Pro 3D Sandbox Keymap ---
  // KeyW/KeyA/KeyS/KeyD, KeyQ/KeyE, Shift, and Arrow* are reserved for free-flight in app.js!
  on(window, 'keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const code = e.code;

    if (code === 'Escape' || e.key === 'Escape') {
      if (shortcutsBackdrop && !shortcutsBackdrop.hidden) {
        e.preventDefault();
        closeShortcutsModal(true);
        return;
      }
      if (dom.cppBackdrop && !dom.cppBackdrop.hidden) {
        e.preventDefault();
        closeCppModal(true);
        return;
      }
      if (dom.typePortalMenu && !dom.typePortalMenu.hidden) {
        e.preventDefault();
        closeTypeMenu(true);
        return;
      }
      if (dom.linksPortalMenu && !dom.linksPortalMenu.hidden) {
        e.preventDefault();
        closeLinksMenu(true);
        return;
      }
      if (dom.inspector && !dom.inspector.hidden) {
        e.preventDefault();
        setInspectorOpen(false, true);
        return;
      }
      if (isHudHidden()) {
        e.preventDefault();
        setHudHidden(false);
        return;
      }
      if (state.manualTrigger) {
        e.preventDefault();
        api.onToggleAim?.(false);
      }
      return;
    }

    if (handleModalTabTrap(e)) return;
    if (handleMenuArrowKeys(dom.typePortalMenu, e)) return;
    if (handleMenuArrowKeys(dom.linksPortalMenu, e)) return;

    if (isEditableElement(document.activeElement)) return;

    const cppOpen = Boolean(dom.cppBackdrop && !dom.cppBackdrop.hidden);
    const shortcutsOpen = Boolean(shortcutsBackdrop && !shortcutsBackdrop.hidden);

    if (code === 'Slash' || code === 'F1' || e.key === '?') {
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      if (shortcutsOpen) closeShortcutsModal(true);
      else openShortcutsModal();
      return;
    }

    if (code === 'KeyK') {
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      if (cppOpen) closeCppModal(true);
      else openCppModal();
      return;
    }

    if (cppOpen || shortcutsOpen) return;

    // Allow Space to activate open menu option/menuitem instead of pausing
    const menuOpen = Boolean(
      (dom.typePortalMenu && !dom.typePortalMenu.hidden) ||
      (dom.linksPortalMenu && !dom.linksPortalMenu.hidden)
    );
    if (code === 'Space') {
      if (menuOpen) return;
      e.preventDefault();
      if (!e.repeat) api.onTogglePause?.();
      return;
    }

    if (code === 'KeyF' || code === 'KeyR') {
      if (e.repeat) return;
      e.preventDefault();
      api.onDetonate?.();
    } else if (code === 'KeyC') {
      if (e.repeat) return;
      e.preventDefault();
      api.onClear?.();
    } else if (code === 'KeyT') {
      if (e.repeat) return;
      e.preventDefault();
      api.onToggleAim?.();
    } else if (code === 'KeyG') {
      if (e.repeat) return;
      e.preventDefault();
      const nextSurf = ((Number(state.surface) || 0) + 1) % 3;
      api.onSelectSurface?.(nextSurf);
    } else if (code === 'KeyL') {
      if (e.repeat) return;
      e.preventDefault();
      api.onToggleAutoLoop?.();
    } else if (code === 'KeyV') {
      if (e.repeat) return;
      e.preventDefault();
      const idx = CAM_ORDER.indexOf(state.camMode);
      const nextCam = CAM_ORDER[(idx + 1) % CAM_ORDER.length];
      api.onSelectCamera?.(nextCam);
    } else if ((code === 'Digit0' && !e.shiftKey) || code === 'Numpad0' || code === 'Home') {
      if (e.repeat) return;
      e.preventDefault();
      if (typeof api.onResetCamera === 'function') {
        api.onResetCamera();
      } else {
        api.onSelectCamera?.(state.camMode);
      }
    } else if (code === 'BracketLeft' && !e.shiftKey) {
      e.preventDefault();
      adjustTimeScale(-1);
    } else if (code === 'BracketRight' && !e.shiftKey) {
      e.preventDefault();
      adjustTimeScale(1);
    } else if (code === 'Period' && !e.shiftKey) {
      if (state.paused) {
        e.preventDefault();
        api.onStepFrame?.();
      }
    } else if (code === 'KeyM') {
      if (e.repeat) return;
      e.preventDefault();
      api.onToggleAudio?.();
    } else if (code === 'KeyI') {
      if (e.repeat) return;
      e.preventDefault();
      const idx = OPTICS_ORDER.indexOf(state.opticsMode);
      const nextOptics = OPTICS_ORDER[(idx + 1) % OPTICS_ORDER.length];
      api.onSelectOptics?.(nextOptics);
      if (isHudHidden()) {
        showToast(`Optics: ${nextOptics.toUpperCase()}`);
      }
    } else if (code === 'KeyN') {
      if (e.repeat) return;
      e.preventDefault();
      const idx = LIGHTING_ORDER.indexOf(state.lightingMood);
      const nextMood = LIGHTING_ORDER[(idx + 1) % LIGHTING_ORDER.length];
      api.onSelectLighting?.(nextMood);
      if (isHudHidden()) {
        showToast(`Lighting: ${nextMood[0].toUpperCase()}${nextMood.slice(1)}`);
      }
    } else if (code === 'KeyH') {
      if (e.repeat) return;
      e.preventDefault();
      setHudHidden();
    } else if (code === 'KeyP') {
      if (e.repeat) return;
      e.preventDefault();
      closeTypeMenu(false);
      closeLinksMenu(false);
      if (isHudHidden()) setHudHidden(false);
      const willOpen = Boolean(dom.inspector?.hidden);
      setInspectorOpen(willOpen, !willOpen);
    } else if (!e.shiftKey) {
      const digitIdx = DIGIT_WARHEAD_CODES.indexOf(code);
      if (digitIdx !== -1 && ORDER[digitIdx]) {
        if (e.repeat) return;
        e.preventDefault();
        closeTypeMenu(false);
        api.onSelectType?.(ORDER[digitIdx]);
      }
    }
  });

  on(window, 'resize', () => {
    syncCollapseLabel();
    if (dom.inspector && !dom.inspector.hidden) {
      positionInspector();
    }
    if (dom.typePortalMenu && !dom.typePortalMenu.hidden) positionTypeMenu();
    if (dom.linksPortalMenu && !dom.linksPortalMenu.hidden) positionLinksMenu();
    syncMobileBackdrop();
    if (dom.chartWave) sizeRetinaCanvas(dom.chartWave, WAVE_CHART_W, WAVE_CHART_H);
    if (dom.chartEnv) sizeRetinaCanvas(dom.chartEnv, ENV_CHART_W, ENV_CHART_H);
  });

  // Initial sizing & setup
  syncCollapseLabel();
  if (dom.chartWave) sizeRetinaCanvas(dom.chartWave, WAVE_CHART_W, WAVE_CHART_H);
  if (dom.chartEnv) sizeRetinaCanvas(dom.chartEnv, ENV_CHART_W, ENV_CHART_H);
  renderTypeButtons();
  syncUI();

  function dispose() {
    if (toastTimer) clearTimeout(toastTimer);
    for (const fn of cleanups) fn();
    cleanups.length = 0;
    for (const node of injectedNodes) node.remove();
    injectedNodes.length = 0;
  }

  return {
    renderTypeButtons,
    syncUI,
    updateTelemetry,
    setAimHover,
    closeAllOverlays,
    isModalOpen,
    isHudHidden,
    openShortcutsModal,
    closeShortcutsModal,
    dispose,
  };
}

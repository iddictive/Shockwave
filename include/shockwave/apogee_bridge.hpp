#pragma once

// Optional header-only C++20 cross-repo bridge: iddictive/Apogee -> iddictive/Shockwave.
// Maps apogee::Type, apogee::warheads::WarheadKind, and terminal missile flight kinematics
// (position, finite-difference velocity, duration) directly into Shockwave blast detonation,
// nuclear/impact wave trains, land cratering, and unified 3D OBB spatial diffraction.
//
// Zero circular build dependency: Shockwave stays 100% standalone unless built with
// -DSHOCKWAVE_WITH_APOGEE=ON (or when a consumer explicitly includes both libraries).

#include <shockwave/shockwave.hpp>
#include <apogee/missiles.hpp>

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace shockwave::apogee_bridge
{

struct TerminalFlightState
{
    apogee::Type missileType = apogee::Type::Kalibr;
    apogee::warheads::WarheadKind warhead = apogee::warheads::WarheadKind::Conventional;
    apogee::Vec3 position{0.0f, 0.0f, 0.0f};
    apogee::Vec3 velocity{0.0f, -1.0f, 0.0f};
    apogee::Vec3 incomingDir{0.0f, -1.0f, 0.0f};
    float speedMps = 0.0f;
    float durationSec = 0.0f;
    uint32_t nuclearTier = 1u;
};

struct DetonationOutcome
{
    ExplosionKind kind = ExplosionKind::HighExplosive;
    ExplosionSpec spec = explosionSpec(ExplosionKind::HighExplosive);
    SurfaceKind surface = SurfaceKind::Sea;
    apogee::Type carrierType = apogee::Type::Kalibr;
    apogee::warheads::WarheadKind sourceWarhead = apogee::warheads::WarheadKind::Conventional;
    bool kineticAirburst = false;

    float originX = 0.0f;
    float originY = 0.0f;
    float originZ = 0.0f;
    float incomingDirX = 0.0f;
    float incomingDirY = -1.0f;
    float incomingDirZ = 0.0f;
    float impactSpeedMps = 0.0f;
    float flightDurationSec = 0.0f;

    float ageSec = 0.0f;
    float lifetimeSec = 12.0f;
    float blastRadiusM = 18.0f;
    float visualRadiusM = 29.25f;
    float shockFrontRadiusM = 0.0f;
    float shockBandWidthM = 6.0f;
    float shockStrength = 0.0f;
    NuclearExplosionState nuclearState{};
};

[[nodiscard]] constexpr ExplosionKind mapApogeeWarhead(apogee::warheads::WarheadKind kind) noexcept
{
    switch (kind) {
    case apogee::warheads::WarheadKind::Conventional:
        return ExplosionKind::HighExplosive;
    case apogee::warheads::WarheadKind::Nuclear:
        return ExplosionKind::Nuclear;
    case apogee::warheads::WarheadKind::Cluster:
        return ExplosionKind::Cluster;
    case apogee::warheads::WarheadKind::Thermobaric:
        return ExplosionKind::Thermobaric;
    case apogee::warheads::WarheadKind::Focused:
        return ExplosionKind::FocusedJet;
    case apogee::warheads::WarheadKind::Kinetic:
        return ExplosionKind::HighExplosive;
    }
    return ExplosionKind::HighExplosive;
}

[[nodiscard]] constexpr apogee::Type defaultApogeeCarrier(ExplosionKind kind) noexcept
{
    switch (kind) {
    case ExplosionKind::Nuclear:
        return apogee::Type::Oreshnik;
    case ExplosionKind::Thermobaric:
    case ExplosionKind::FocusedJet:
    case ExplosionKind::FocusedContact:
        return apogee::Type::Kinzhal;
    case ExplosionKind::Incendiary:
        return apogee::Type::Zircon;
    case ExplosionKind::HighExplosive:
    case ExplosionKind::Cluster:
    default:
        return apogee::Type::Kalibr;
    }
}

[[nodiscard]] inline TerminalFlightState sampleTerminalFlight(
    apogee::Type missileType,
    apogee::warheads::WarheadKind warhead,
    apogee::Vec3 start,
    apogee::Vec3 target,
    apogee::FlightVariation variation = {},
    uint32_t nuclearTier = 1u) noexcept
{
    TerminalFlightState out{};
    out.missileType = missileType;
    out.warhead = warhead;
    out.nuclearTier = std::clamp(nuclearTier, 1u, 10u);

    const float dur = apogee::duration(missileType, start, target, variation);
    out.durationSec = std::isfinite(dur) && dur > 0.0f ? dur : 0.1f;

    const apogee::Vec3 pEnd = apogee::position(missileType, start, target, 1.0f, out.durationSec, variation);
    const float dtStep = std::clamp(out.durationSec * 0.0025f, 1e-4f, 0.02f);
    const float tPrev = std::clamp(1.0f - dtStep / out.durationSec, 0.0f, 0.9999f);
    const apogee::Vec3 pPrev = apogee::position(missileType, start, target, tPrev, out.durationSec, variation);
    const float elapsedDt = std::max(1e-5f, (1.0f - tPrev) * out.durationSec);

    out.position = pEnd;
    out.velocity = (pEnd - pPrev) * (1.0f / elapsedDt);
    out.speedMps = apogee::magnitude(out.velocity);
    if (std::isfinite(out.speedMps) && out.speedMps > 1e-4f) {
        out.incomingDir = out.velocity * (1.0f / out.speedMps);
    } else {
        out.incomingDir = {0.0f, -1.0f, 0.0f};
    }
    return out;
}

[[nodiscard]] inline DetonationOutcome detonateFromTerminalState(
    const TerminalFlightState &state,
    SurfaceKind surface,
    float ageSec = 0.25f) noexcept
{
    DetonationOutcome out{};
    out.kind = mapApogeeWarhead(state.warhead);
    out.spec = explosionSpec(out.kind);
    out.surface = surface;
    out.carrierType = state.missileType;
    out.sourceWarhead = state.warhead;
    out.kineticAirburst = (state.warhead == apogee::warheads::WarheadKind::Kinetic);

    out.originX = std::isfinite(state.position.x) ? state.position.x : 0.0f;
    out.originY = std::isfinite(state.position.y) ? state.position.y : 0.0f;
    out.originZ = std::isfinite(state.position.z) ? state.position.z : 0.0f;

    const float dirMag = apogee::magnitude(state.incomingDir);
    if (std::isfinite(dirMag) && dirMag > 1e-5f) {
        out.incomingDirX = state.incomingDir.x / dirMag;
        out.incomingDirY = state.incomingDir.y / dirMag;
        out.incomingDirZ = state.incomingDir.z / dirMag;
    }
    out.impactSpeedMps = std::isfinite(state.speedMps) ? std::max(0.0f, state.speedMps) : 0.0f;
    out.flightDurationSec = std::isfinite(state.durationSec) ? std::max(0.0f, state.durationSec) : 0.0f;

    const float safeAge = std::isfinite(ageSec) ? std::max(0.0f, ageSec) : 0.0f;
    out.ageSec = safeAge;
    out.lifetimeSec = out.kineticAirburst ? 4.8f : explosionLifetimeSeconds(out.spec.wireId);

    if (out.kind == ExplosionKind::Nuclear) {
        out.nuclearState = evaluateNuclearState(state.nuclearTier, safeAge, surface);
        out.blastRadiusM = out.nuclearState.radiusM;
        out.visualRadiusM = out.nuclearState.radiusM * 0.48f;
        out.shockFrontRadiusM = out.nuclearState.pressureFrontM * 0.42f;
        out.shockBandWidthM = out.nuclearState.bandWidthM;
        out.shockStrength = out.nuclearState.refractionWeight;
        return out;
    }

    // Hopkinson-Cranz cube-root radius scaling using Apogee carrier mass / warhead tuning
    const float carrierScale =
        (state.missileType == apogee::Type::Oreshnik) ? 1.32f
        : (state.missileType == apogee::Type::Shtorm) ? 1.12f
        : out.kineticAirburst ? 0.85f
        : 1.0f;

    out.blastRadiusM = cubeRootBlastRadius(
        out.spec.defaultRadiusM,
        out.spec.tntEquivalentKg,
        out.spec.tntEquivalentKg,
        out.spec.overpressureFactor) * carrierScale;
    out.visualRadiusM = out.blastRadiusM * out.spec.visualScaleMultiplier * 0.65f;

    const float effectiveAge = (out.kind == ExplosionKind::FocusedJet)
        ? std::max(0.0f, tandemMain(safeAge).age)
        : safeAge;
    const float frontSpeed = (out.kind == ExplosionKind::Thermobaric) ? 2.75f
        : (out.kind == ExplosionKind::FocusedJet) ? 2.65f
        : out.kineticAirburst ? 2.95f
        : 2.25f;
    const float pLife = (out.kind == ExplosionKind::Thermobaric) ? 1.35f
        : out.kineticAirburst ? 1.15f
        : (out.kind == ExplosionKind::Cluster) ? 0.75f
        : 0.95f;
    const float frontNorm = 0.26f + effectiveAge * frontSpeed;
    out.shockFrontRadiusM = (effectiveAge > 0.0f || out.kind != ExplosionKind::FocusedJet)
        ? frontNorm * out.visualRadiusM
        : 0.0f;
    out.shockBandWidthM = ((out.kind == ExplosionKind::Thermobaric ? 0.11f : 0.085f) + 0.04f * frontNorm) *
                          out.visualRadiusM;
    out.shockStrength = (effectiveAge > 0.0f && effectiveAge < pLife)
        ? std::clamp(1.0f - effectiveAge / pLife, 0.0f, 1.0f)
        : 0.0f;
    return out;
}

[[nodiscard]] inline DetonationOutcome detonateApogeeStrike(
    apogee::Type missileType,
    apogee::warheads::WarheadKind warhead,
    apogee::Vec3 start,
    apogee::Vec3 target,
    SurfaceKind surface,
    float ageSec = 0.25f,
    apogee::FlightVariation variation = {},
    uint32_t nuclearTier = 1u) noexcept
{
    const TerminalFlightState terminal = sampleTerminalFlight(
        missileType, warhead, start, target, variation, nuclearTier);
    return detonateFromTerminalState(terminal, surface, ageSec);
}

[[nodiscard]] inline DiffractionSample evaluateStrikeObstacleDiffraction(
    const DetonationOutcome &det,
    float px, float py, float pz,
    const ObstacleObb *obs, std::size_t count) noexcept
{
    return evaluateObstacleDiffraction(
        px, py, pz,
        det.originX, det.originY, det.originZ,
        det.shockFrontRadiusM, det.shockBandWidthM,
        obs, count);
}

[[nodiscard]] inline SeaWaveDiffractionSample evaluateStrikeSeaDiffraction(
    const DetonationOutcome &det,
    float px, float pz,
    float waveFrontR, float waveWidth,
    const ObstacleObb *obs, std::size_t count) noexcept
{
    return sea::evaluateSeaWaveDiffraction(
        px, pz,
        det.originX, det.originZ,
        waveFrontR, waveWidth,
        obs, count);
}

[[nodiscard]] inline SeaNuclearWave createNuclearSeaWave(const DetonationOutcome &det, float advanceSec = 0.0f) noexcept
{
    SeaNuclearWave wave{};
    wave.x = det.originX;
    wave.z = det.originZ;
    wave.active = (det.kind == ExplosionKind::Nuclear && det.surface == SurfaceKind::Sea);
    wave.lengthScale = std::clamp(std::cbrtf(float(std::max(1u, det.nuclearState.tier))), 0.75f, 2.5f);
    if (wave.active && std::isfinite(advanceSec) && advanceSec > 0.0f) {
        wave.Advance(advanceSec);
    }
    return wave;
}

} // namespace shockwave::apogee_bridge

namespace shockwave
{
using apogee_bridge::TerminalFlightState;
using apogee_bridge::DetonationOutcome;
using apogee_bridge::mapApogeeWarhead;
using apogee_bridge::defaultApogeeCarrier;
using apogee_bridge::sampleTerminalFlight;

[[nodiscard]] inline DetonationOutcome detonate(
    const TerminalFlightState &state,
    SurfaceKind surface,
    float ageSec = 0.25f) noexcept
{
    return apogee_bridge::detonateFromTerminalState(state, surface, ageSec);
}

[[nodiscard]] inline DetonationOutcome detonate(
    apogee::Type missileType,
    apogee::warheads::WarheadKind warhead,
    apogee::Vec3 start,
    apogee::Vec3 target,
    SurfaceKind surface,
    float ageSec = 0.25f,
    apogee::FlightVariation variation = {},
    uint32_t nuclearTier = 1u) noexcept
{
    return apogee_bridge::detonateApogeeStrike(
        missileType, warhead, start, target, surface, ageSec, variation, nuclearTier);
}
} // namespace shockwave

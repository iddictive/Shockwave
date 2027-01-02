#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include "focused_contact_art.hpp"
#include "phonk_warhead.hpp"

namespace shockwave
{
enum class SurfaceKind : uint32_t {
    Sea = 0,
    Land = 1,
    Air = 2,
};

enum class ExplosionKind : uint32_t {
    HighExplosive = 1,
    Cluster = 2,
    Incendiary = 4,
    Thermobaric = 6,
    FocusedJet = 7,
    FocusedContact = storm::focused_contact_art::style,
    Nuclear = 100,
};

enum class WaveCoupling : uint8_t {
    None = 0,
    ImpactRipple = 1,
    NuclearWaveTrain = 2,
};

struct ExplosionSpec
{
    ExplosionKind kind = ExplosionKind::HighExplosive;
    uint32_t wireId = 1;
    const char *codeName = "he";
    const char *displayName = "High Explosive";
    float lifetimeSec = 12.0f;
    float flameEndSec = 0.84f;
    float smokeFadeStartSec = 4.6f;
    float smokeEndSec = 11.4f;
    float shockMaxSec = 0.42f;
    float shockSpeedRatio = 2.15f;
    float visualScaleMultiplier = 2.5f;
    float defaultRadiusM = 18.0f;
    float tntEquivalentKg = 450.0f;
    float overpressureFactor = 1.0f;
    WaveCoupling waveCoupling = WaveCoupling::ImpactRipple;
    float smokeStartSec = 0.0f;
    float defaultMidairAltitudeM = 78.0f;
};

[[nodiscard]] constexpr ExplosionSpec explosionSpec(ExplosionKind kind) noexcept
{
    switch (kind) {
    case ExplosionKind::HighExplosive:
        return {ExplosionKind::HighExplosive, 1u, "he", "High Explosive",
                12.0f, 0.84f, 4.6f, 11.4f, 0.42f, 2.15f, 2.5f, 18.0f, 450.0f, 1.0f, WaveCoupling::ImpactRipple,
                0.05f, 78.0f};
    case ExplosionKind::Cluster:
        return {ExplosionKind::Cluster, 2u, "cluster", "Cluster Submunition",
                8.5f, 0.56f, 2.8f, 8.1f, 0.34f, 2.15f, 2.0f, 15.0f, 18.0f, 1.0f, WaveCoupling::ImpactRipple,
                0.04f, 78.0f};
    case ExplosionKind::Incendiary:
        return {ExplosionKind::Incendiary, 4u, "incendiary", "Incendiary / Thermal",
                16.5f, 2.45f, 7.2f, 15.8f, 0.38f, 2.15f, 2.5f, 15.4f, 280.0f, 0.88f, WaveCoupling::ImpactRipple,
                0.06f, 78.0f};
    case ExplosionKind::Thermobaric:
        return {ExplosionKind::Thermobaric, storm::ship::phonk::thermobaricWarhead, "thermobaric", "Thermobaric Fuel-Air",
                14.0f, 1.35f, 5.8f, 13.4f, 0.56f, 2.85f, 3.2f, 27.3f, 750.0f, 1.28f, WaveCoupling::ImpactRipple,
                0.08f, 78.0f};
    case ExplosionKind::FocusedJet:
        return {ExplosionKind::FocusedJet, storm::ship::phonk::tandemWarhead, "focused_jet", "Tandem Shaped-Charge Jet",
                12.0f, 0.62f, 3.2f, 8.2f, 0.28f, 2.85f, 2.6f, 14.0f, 160.0f, 1.30f, WaveCoupling::ImpactRipple,
                0.05f, 78.0f};
    case ExplosionKind::FocusedContact:
        return {ExplosionKind::FocusedContact, storm::focused_contact_art::style, "focused_contact", "Focused Contact Glint",
                storm::focused_contact_art::lifetime, storm::focused_contact_art::lifetime, 0.0f, 0.0f, 0.0f, 0.0f,
                1.0f, storm::focused_contact_art::extent, 0.0f, 1.0f, WaveCoupling::None,
                0.0f, 78.0f};
    case ExplosionKind::Nuclear:
        return {ExplosionKind::Nuclear, 100u, "nuclear", "Nuclear Detonation",
                9.0f, 4.2f, 6.0f, 9.0f, 8.0f, 1.0f, 1.0f, 220.0f, 15000000.0f, 1.0f, WaveCoupling::NuclearWaveTrain,
                0.0f, 120.0f};
    }
    return explosionSpec(ExplosionKind::HighExplosive);
}

[[nodiscard]] constexpr float explosionLifetimeSeconds(uint32_t warheadWireId) noexcept
{
    if (warheadWireId == storm::focused_contact_art::style) return storm::focused_contact_art::lifetime;
    if (warheadWireId == 2u) return 8.5f;
    if (warheadWireId == 4u) return 16.5f;
    if (warheadWireId == storm::ship::phonk::thermobaricWarhead) return 14.0f;
    if (warheadWireId == storm::ship::phonk::tandemWarhead) return 12.0f;
    if (warheadWireId == 100u) return 9.0f;
    return 12.0f;
}

// Hopkinson-Cranz cube-root blast scaling normalized against a 450 kg TNT HE reference charge.
[[nodiscard]] inline float cubeRootBlastRadius(float baseRadiusM, float tntEquivalentKg, float referenceKg = 450.0f,
                                               float overpressureFactor = 1.0f) noexcept
{
    if (!std::isfinite(baseRadiusM) || baseRadiusM <= 0.0f) return 0.0f;
    if (!std::isfinite(tntEquivalentKg) || tntEquivalentKg <= 0.0f) return 0.0f;
    if (!std::isfinite(referenceKg) || referenceKg <= 0.0f) return baseRadiusM;
    if (!std::isfinite(overpressureFactor)) overpressureFactor = 1.0f;
    const float cubeScale = std::cbrtf(tntEquivalentKg / referenceKg);
    return baseRadiusM * cubeScale * std::max(0.1f, overpressureFactor);
}

struct NuclearExplosionState
{
    uint32_t tier = 1;
    float radiusM = 220.0f;
    float fireRadiusM = 200.0f;
    float effectRadiusM = 600.0f;
    float visibleShockRadiusM = 2500.0f;
    float pressureFrontM = 0.0f;
    float refractionWeight = 0.0f;
    float stemRiseRatio = 0.0f;
    float capRadiusRatio = 0.0f;
    float bandWidthM = 8.0f;
    float opticsLifeSec = 8.0f;
};

// Evaluates nuclear blast geometry and atmospheric shockwave progression aligned with phonkNuclearMSL.
[[nodiscard]] inline NuclearExplosionState evaluateNuclearState(uint32_t tier, float ageSeconds,
                                                                SurfaceKind surface = SurfaceKind::Sea) noexcept
{
    tier = std::clamp(tier, 1u, 10u);
    const float t = float(tier);
    const float cubeScale = std::cbrtf(t);
    const float age = std::max(0.0f, std::isfinite(ageSeconds) ? ageSeconds : 0.0f);

    constexpr float refractLife = 1.80f;
    constexpr float fullPressureLife = 8.0f;
    const float opticsLife = surface == SurfaceKind::Land ? 5.5f : fullPressureLife;

    NuclearExplosionState out{};
    out.tier = tier;
    out.radiusM = 220.0f * cubeScale;
    out.fireRadiusM = 200.0f * cubeScale;
    out.effectRadiusM = 600.0f * std::pow(t, 0.45f);
    out.visibleShockRadiusM = 2500.0f * std::pow(t, 0.35f);
    out.pressureFrontM = out.visibleShockRadiusM * std::clamp(age / fullPressureLife, 0.0f, 1.0f);
    out.refractionWeight = age < refractLife ? std::clamp((refractLife - age) / 0.70f, 0.0f, 1.0f) : 0.0f;
    if (age >= opticsLife) out.refractionWeight = 0.0f;

    const float u = std::clamp(age / 9.0f, 0.0f, 1.0f);
    const float rise = 1.0f - std::pow(1.0f - u, 1.8f);
    out.stemRiseRatio = 0.25f + 2.35f * rise;
    out.capRadiusRatio = 0.38f + 0.95f * std::sqrt(std::min(1.0f, u * 2.2f));
    out.bandWidthM = 8.0f + std::min(age, 8.0f) * 2.5f;
    out.opticsLifeSec = opticsLife;
    return out;
}
} // namespace shockwave

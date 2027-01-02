#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include "explosion_profiles.hpp"
#include "smoke_plume.hpp"

namespace shockwave {

namespace land {

[[nodiscard]] inline float smooth01(float edge0, float edge1, float x) noexcept
{
    if (!std::isfinite(edge0) || !std::isfinite(edge1) || !std::isfinite(x)) return 0.0f;
    const float denom = edge1 - edge0;
    if (std::fabs(denom) < 1e-6f) return x >= edge1 ? 1.0f : 0.0f;
    const float t = std::clamp((x - edge0) / denom, 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}

[[nodiscard]] inline float clamp01(float v) noexcept
{
    return std::clamp(std::isfinite(v) ? v : 0.0f, 0.0f, 1.0f);
}

struct PlumeSurfacePalette
{
    smoke::RGB sootShadow{};
    smoke::RGB sootLit{};
    smoke::RGB baseSurgeDust{};
    smoke::RGB emberTint{};
    float dustVsSteam = 0.0f;   // 0 = pure marine steam/mist, 1 = dense earthen dust
    float baseSurgeGain = 1.0f; // multiplier on radial ground-hugging base surge
    float debrisGain = 1.0f;    // ejecta rock/clod multiplier
    float debrisHeat = 0.0f;    // incandescent slag fraction [0..1]
    float scorchGain = 1.0f;    // persistent ground charring multiplier
    float emberDecaySec = 4.0f; // cooling floor glow decay time constant
    float craterDepthRatio = 0.14f;
    float rimHeightRatio = 0.08f;
};

// Single source of truth for per-warhead × per-surface visual & physical coupling.
// Mirrored 1:1 in demo/explosion_math.js and Metal/WebGL2 shaders.
constexpr PlumeSurfacePalette surfacePlumePalette(ExplosionKind kind, SurfaceKind surface)
{
    if (surface == SurfaceKind::Air) {
        switch (kind) {
        case ExplosionKind::Nuclear:
            return {{0.020f, 0.022f, 0.028f}, {0.36f, 0.37f, 0.40f}, {0.28f, 0.32f, 0.38f}, {1.0f, 0.56f, 0.18f},
                    0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::Incendiary:
            return {{0.012f, 0.011f, 0.012f}, {0.14f, 0.13f, 0.13f}, {0.18f, 0.16f, 0.15f}, {1.0f, 0.42f, 0.06f},
                    0.0f, 0.0f, 0.15f, 0.90f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::FocusedJet:
            return {{0.018f, 0.022f, 0.030f}, {0.32f, 0.36f, 0.42f}, {0.35f, 0.62f, 0.88f}, {0.42f, 0.82f, 1.0f},
                    0.0f, 0.0f, 0.35f, 1.0f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::Cluster:
            return {{0.018f, 0.020f, 0.024f}, {0.30f, 0.31f, 0.34f}, {0.28f, 0.30f, 0.34f}, {1.0f, 0.54f, 0.14f},
                    0.0f, 0.0f, 0.25f, 0.55f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::Thermobaric:
            return {{0.014f, 0.015f, 0.019f}, {0.24f, 0.25f, 0.28f}, {0.26f, 0.28f, 0.32f}, {1.0f, 0.48f, 0.10f},
                    0.0f, 0.0f, 0.20f, 0.45f, 0.0f, 0.0f, 0.0f, 0.0f};
        default:
            return {{0.015f, 0.017f, 0.021f}, {0.28f, 0.29f, 0.33f}, {0.26f, 0.28f, 0.32f}, {1.0f, 0.50f, 0.12f},
                    0.0f, 0.0f, 0.20f, 0.45f, 0.0f, 0.0f, 0.0f, 0.0f};
        }
    }

    if (surface == SurfaceKind::Sea) {
        switch (kind) {
        case ExplosionKind::Nuclear:
            return {{0.009f, 0.011f, 0.015f}, {0.14f, 0.15f, 0.17f}, {0.38f, 0.46f, 0.56f}, {1.0f, 0.48f, 0.08f},
                    0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::Incendiary:
            return {{0.008f, 0.009f, 0.012f}, {0.075f, 0.078f, 0.088f}, {0.26f, 0.32f, 0.38f}, {1.0f, 0.38f, 0.04f},
                    0.08f, 0.65f, 0.0f, 0.85f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::FocusedJet:
            return {{0.010f, 0.014f, 0.020f}, {0.24f, 0.32f, 0.40f}, {0.56f, 0.68f, 0.80f}, {0.28f, 0.78f, 1.0f},
                    0.0f, 1.15f, 0.0f, 0.30f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::Cluster:
            return {{0.009f, 0.011f, 0.015f}, {0.12f, 0.14f, 0.17f}, {0.42f, 0.50f, 0.58f}, {1.0f, 0.46f, 0.08f},
                    0.05f, 0.85f, 0.0f, 0.25f, 0.0f, 0.0f, 0.0f, 0.0f};
        case ExplosionKind::Thermobaric:
            return {{0.008f, 0.010f, 0.014f}, {0.10f, 0.11f, 0.13f}, {0.40f, 0.48f, 0.56f}, {1.0f, 0.46f, 0.07f},
                    0.05f, 1.20f, 0.0f, 0.20f, 0.0f, 0.0f, 0.0f, 0.0f};
        default:
            return {{0.008f, 0.010f, 0.013f}, {0.10f, 0.115f, 0.135f}, {0.38f, 0.46f, 0.54f}, {1.0f, 0.48f, 0.08f},
                    0.05f, 0.90f, 0.0f, 0.20f, 0.0f, 0.0f, 0.0f, 0.0f};
        }
    }

    // SurfaceKind::Land — calibrated soil/basalt/ochre base surge, ejecta, cratering, and scorch/embers
    switch (kind) {
    case ExplosionKind::Nuclear:
        return {{0.018f, 0.014f, 0.010f}, {0.26f, 0.21f, 0.16f}, {0.36f, 0.27f, 0.19f}, {1.0f, 0.46f, 0.09f},
                0.96f, 1.35f, 1.30f, 0.35f, 1.25f, 14.0f, 0.145f, 0.078f};
    case ExplosionKind::Thermobaric:
        return {{0.016f, 0.012f, 0.009f}, {0.22f, 0.17f, 0.125f}, {0.34f, 0.26f, 0.18f}, {1.0f, 0.44f, 0.07f},
                0.88f, 1.45f, 0.90f, 0.32f, 1.15f, 7.5f, 0.085f, 0.055f};
    case ExplosionKind::Incendiary:
        return {{0.011f, 0.009f, 0.008f}, {0.115f, 0.095f, 0.078f}, {0.24f, 0.18f, 0.13f}, {1.0f, 0.36f, 0.03f},
                0.78f, 0.92f, 0.65f, 0.95f, 1.35f, 18.0f, 0.052f, 0.032f};
    case ExplosionKind::Cluster:
        return {{0.019f, 0.015f, 0.011f}, {0.29f, 0.23f, 0.17f}, {0.39f, 0.31f, 0.22f}, {1.0f, 0.48f, 0.09f},
                0.92f, 1.05f, 1.10f, 0.40f, 0.95f, 4.5f, 0.135f, 0.072f};
    case ExplosionKind::FocusedJet:
        return {{0.018f, 0.015f, 0.012f}, {0.27f, 0.22f, 0.175f}, {0.35f, 0.28f, 0.20f}, {1.0f, 0.62f, 0.16f},
                0.85f, 0.88f, 1.40f, 0.92f, 1.20f, 11.0f, 0.240f, 0.115f};
    case ExplosionKind::HighExplosive:
    default:
        return {{0.020f, 0.015f, 0.011f}, {0.28f, 0.22f, 0.165f}, {0.38f, 0.29f, 0.20f}, {1.0f, 0.46f, 0.08f},
                0.94f, 1.12f, 1.25f, 0.38f, 1.10f, 6.0f, 0.165f, 0.090f};
    }
}

// Analytical proving-range terrain heightfield centered at (0, 0, 0).
// Flat concrete pad inside r <= 29m, gentle rolling loess/basalt plain to r = 185m,
// smooth C-infinity perimeter volcanic ridges rising beyond r = 145m with far low-pass taper.
[[nodiscard]] inline float evaluateTerrainBaseHeight(float x, float z) noexcept
{
    if (!std::isfinite(x) || !std::isfinite(z)) return 0.0f;
    const float r = std::hypot(x, z);
    const float padBlend = smooth01(29.0f, 62.0f, r);
    const float rangeBlend = smooth01(145.0f, 295.0f, r);
    const float farLowPass = 1.0f - 0.35f * smooth01(320.0f, 580.0f, r);

    const float broadRoll =
        std::sin(x * 0.0125f + 0.4f) * std::cos(z * 0.0110f - 0.3f) * 3.8f +
        std::sin(x * 0.024f - z * 0.019f + 1.1f) * 1.9f;
    const float microUnd =
        (std::cos(x * 0.056f + z * 0.044f) * 0.48f +
         std::sin(x * 0.089f - z * 0.072f + 0.7f) * 0.26f) * farLowPass;

    // Slight bowl-shaped coastal proving valley with smooth C-infinity basalt ridge crestlines
    const float ang = std::atan2(z, x);
    const float ridgeMask = 0.55f + 0.45f * std::sin(ang * 3.0f - 0.9f + std::cos(ang * 2.0f) * 0.55f);
    // Lower sea-facing corridor toward +X/+Z front camera so camera sightlines never clip ridges
    const float frontOpening = 1.0f - 0.76f * smooth01(0.05f, 0.85f, std::sin(ang - 0.55f));
    const float s1 = std::sin(x * 0.018f + z * 0.011f + 0.6f);
    const float s2 = std::cos(x * 0.036f - z * 0.027f - 0.8f);
    const float r1 = 1.0f - std::sqrt(s1 * s1 + 0.05f);
    const float r2 = 1.0f - std::sqrt(s2 * s2 + 0.05f);
    const float ridge = (r1 * r1 * 34.0f + r2 * r2 * 14.0f * farLowPass) * rangeBlend * ridgeMask * frontOpening;

    // Subtle straight gravel access track flattening along -X -> bunker side
    const float roadDist = std::fabs(z + 0.62f * x);
    const float roadMask = (x < -12.0f && x > -150.0f) ? (1.0f - smooth01(4.2f, 11.0f, roadDist)) : 0.0f;

    const float plain = (broadRoll + microUnd) * padBlend * (1.0f - 0.65f * roadMask);
    return plain + ridge;
}

inline void evaluateTerrainBaseNormal(float x, float z, float &nx, float &ny, float &nz) noexcept
{
    if (!std::isfinite(x) || !std::isfinite(z)) {
        nx = 0.0f;
        ny = 1.0f;
        nz = 0.0f;
        return;
    }
    constexpr float eps = 0.6f;
    const float hx = evaluateTerrainBaseHeight(x + eps, z) - evaluateTerrainBaseHeight(x - eps, z);
    const float hz = evaluateTerrainBaseHeight(x, z + eps) - evaluateTerrainBaseHeight(x, z - eps);
    const float sx = -hx / (2.0f * eps);
    const float sz = -hz / (2.0f * eps);
    const float invLen = 1.0f / std::sqrt(sx * sx + 1.0f + sz * sz);
    nx = sx * invLen;
    ny = invLen;
    nz = sz * invLen;
}

struct LandCraterRecord
{
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;
    float apparentRadius = 0.0f;
    float rimRadius = 0.0f;
    float depth = 0.0f;
    float rimHeight = 0.0f;
    float scorchRadius = 0.0f;
    float age = 0.0f;
    float emberDecaySec = 6.0f;
    float scorchStrength = 1.0f;
    float emberStrength = 1.0f;
    uint32_t warheadWireId = 1u;
    float seed = 0.0f;
    bool active = false;
};

struct LandCraterSample
{
    float dy = 0.0f;
    float slopeX = 0.0f;
    float slopeZ = 0.0f;
    float scorch = 0.0f;
    float rimMask = 0.0f;
    float emberHeat = 0.0f;
};

// Fixed-capacity persistent ground crater & scorch ring buffer (matches WebGL2 UBO/uniform array cap = 16).
class LandCraterField
{
  public:
    static constexpr size_t capacity = 16;

    std::array<LandCraterRecord, capacity> craters{};
    size_t writeCursor = 0;

    void clear()
    {
        for (auto &c : craters) c = LandCraterRecord{};
        writeCursor = 0;
    }

    bool active() const
    {
        for (const auto &c : craters) {
            if (c.active) return true;
        }
        return false;
    }

    size_t activeCount() const
    {
        size_t n = 0;
        for (const auto &c : craters) n += c.active ? 1u : 0u;
        return n;
    }

    // Maxwell-Z inspired apparent crater scaling normalized across all 6 warhead profiles.
    [[nodiscard]] static LandCraterRecord makeRecord(float x, float y, float z, ExplosionKind kind,
                                                     float blastRadiusM, float seed = 1.0f,
                                                     float scaleOverride = 1.0f) noexcept
    {
        LandCraterRecord rec{};
        const auto pal = surfacePlumePalette(kind, SurfaceKind::Land);
        const float r = std::clamp(std::isfinite(blastRadiusM) ? blastRadiusM : 18.0f, 3.0f, 260.0f);
        const float s = std::clamp(std::isfinite(scaleOverride) ? scaleOverride : 1.0f, 0.25f, 3.0f);

        // Keep nuclear craters dramatic yet proportioned inside the 900 m proving range
        const float radiusMul = kind == ExplosionKind::Nuclear ? 0.24f
                              : kind == ExplosionKind::Thermobaric ? 0.62f
                              : kind == ExplosionKind::FocusedJet ? 0.56f
                              : kind == ExplosionKind::Incendiary ? 0.58f
                              : kind == ExplosionKind::Cluster ? 0.52f
                              : 0.72f;
        const float apparentR = std::clamp(r * radiusMul * s, 3.2f, 52.0f);
        const float maxDepth = kind == ExplosionKind::Nuclear ? 11.5f
                             : kind == ExplosionKind::FocusedJet ? 6.8f
                             : kind == ExplosionKind::Thermobaric ? 3.8f
                             : kind == ExplosionKind::Incendiary ? 2.2f
                             : 5.5f;

        rec.x = std::isfinite(x) ? x : 0.0f;
        rec.y = std::isfinite(y) ? y : 0.0f;
        rec.z = std::isfinite(z) ? z : 0.0f;
        rec.apparentRadius = apparentR;
        rec.rimRadius = apparentR * 1.48f;
        rec.depth = std::clamp(apparentR * pal.craterDepthRatio * 1.65f, 0.6f, maxDepth);
        rec.rimHeight = std::clamp(apparentR * pal.rimHeightRatio * 1.25f, 0.3f, maxDepth * 0.45f);
        rec.scorchRadius = apparentR * (kind == ExplosionKind::Incendiary ? 2.65f : kind == ExplosionKind::Nuclear ? 3.0f : 2.15f);
        rec.age = 0.0f;
        rec.emberDecaySec = pal.emberDecaySec;
        rec.scorchStrength = pal.scorchGain;
        rec.emberStrength = (kind == ExplosionKind::Incendiary || kind == ExplosionKind::FocusedJet || kind == ExplosionKind::Nuclear) ? 1.15f : 0.85f;
        rec.warheadWireId = explosionSpec(kind).wireId;
        rec.seed = std::isfinite(seed) ? seed : 1.0f;
        rec.active = true;
        return rec;
    }

    size_t add(float x, float y, float z, ExplosionKind kind, float blastRadiusM, float seed = 1.0f, float scaleOverride = 1.0f) noexcept
    {
        if (!std::isfinite(x) || !std::isfinite(z)) return capacity;
        const float safeY = std::isfinite(y) ? y : 0.0f;
        const float safeSeed = std::isfinite(seed) ? seed : 1.0f;
        const auto next = makeRecord(x, safeY, z, kind, blastRadiusM, safeSeed, scaleOverride);

        // Coalesce near-identical overlapping blasts within 25% of radius to preserve ring capacity
        for (size_t i = 0; i < capacity; ++i) {
            auto &c = craters[i];
            if (!c.active) continue;
            const float dx = c.x - x;
            const float dz = c.z - z;
            const float mergeDist = 0.25f * std::min(c.apparentRadius, next.apparentRadius);
            if (dx * dx + dz * dz < mergeDist * mergeDist && c.age < 1.2f) {
                if (next.apparentRadius >= c.apparentRadius) {
                    c = next;
                } else {
                    c.age = 0.0f;
                    c.depth = std::min(12.5f, c.depth + next.depth * 0.22f);
                    c.scorchStrength = std::min(1.5f, c.scorchStrength + 0.15f);
                }
                return i;
            }
        }

        const size_t idx = writeCursor % capacity;
        craters[idx] = next;
        writeCursor = (writeCursor + 1u) % capacity;
        return idx;
    }

    void advance(float dt)
    {
        if (!(dt > 0.0f) || !std::isfinite(dt)) return;
        for (auto &c : craters) {
            if (c.active) c.age += dt;
        }
    }

    [[nodiscard]] LandCraterSample evaluate(float x, float z) const noexcept
    {
        LandCraterSample out{};
        if (!std::isfinite(x) || !std::isfinite(z)) return out;
        float dy = 0.0f;
        float sx = 0.0f;
        float sz = 0.0f;
        float scorch = 0.0f;
        float rimMask = 0.0f;
        float ember = 0.0f;

        for (const auto &c : craters) {
            if (!c.active || c.apparentRadius <= 0.1f) continue;
            const float dx = x - c.x;
            const float dz = z - c.z;
            const float maxR = std::max(c.scorchRadius, c.rimRadius * 1.45f);
            const float d2 = dx * dx + dz * dz;
            if (d2 >= maxR * maxR) continue;

            const float dist = std::sqrt(d2);
            const float nx = dist > 1e-4f ? dx / dist : 1.0f;
            const float nz = dist > 1e-4f ? dz / dist : 0.0f;
            const float exc = smooth01(0.0f, 0.11f, c.age); // rapid excavation opening

            // Azimuthal irregularity so craters never look like smooth stamped circles
            const float theta = std::atan2(dz, dx);
            const float asym = 1.0f + 0.09f * std::sin(theta * 3.0f + c.seed) + 0.06f * std::cos(theta * 5.0f - c.seed * 1.7f);
            const float dAsymDTheta = 0.27f * std::cos(theta * 3.0f + c.seed) - 0.30f * std::sin(theta * 5.0f - c.seed * 1.7f);
            const float rApp = c.apparentRadius * asym;
            const bool clampedR = rApp < 0.5f;
            const float safeRApp = clampedR ? 0.5f : rApp;
            const float q = dist / safeRApp;

            // Parabolic excavation bowl (q < 1.0) + smooth overturned ejecta rim blanket (q ~ 1.12)
            float localDy = 0.0f;
            float dDyDq = 0.0f;
            if (q < 1.0f) {
                const float bowl = 1.0f - q * q;
                const float bowlShape = bowl * bowl;
                localDy -= c.depth * bowlShape * exc;
                dDyDq += (c.depth * 4.0f * q * bowl) * exc;
            }
            const float rimCenter = 1.12f;
            const float rimW = 0.34f;
            const float rq = (q - rimCenter) / rimW;
            const float rimEnv = std::exp(-rq * rq);
            localDy += c.rimHeight * rimEnv * exc;
            dDyDq += c.rimHeight * rimEnv * (-2.0f * rq / rimW) * exc;

            const float dDyDr = dDyDq / safeRApp;
            const float dDyDThetaOverR = (!clampedR && dist > 1e-4f)
                ? (-dDyDr * (dAsymDTheta / asym))
                : 0.0f;

            dy += localDy;
            sx += dDyDr * nx - dDyDThetaOverR * nz;
            sz += dDyDr * nz + dDyDThetaOverR * nx;
            rimMask = std::max(rimMask, rimEnv * exc);

            const float sq = dist / std::max(c.scorchRadius * (0.94f + 0.10f * asym), 0.5f);
            const float scorchFalloff = (1.0f - smooth01(0.28f, 1.0f, sq)) * c.scorchStrength * smooth01(0.02f, 0.18f, c.age);
            scorch = std::max(scorch, clamp01(scorchFalloff));

            const float cool = std::exp(-c.age / std::max(0.5f, c.emberDecaySec));
            const float eq = dist / std::max(rApp * 0.92f, 0.5f);
            const float heatCore = std::exp(-eq * eq * 2.1f) * c.emberStrength * cool * smooth01(0.01f, 0.08f, c.age);
            ember = std::max(ember, clamp01(heatCore));
        }

        // C1-smooth saturation above |dy| = 8.0m toward asymptote 14.5m so stacked craters
        // never jump discontinuously or punch through infinite depth.
        constexpr float kSatStart = 8.0f;
        constexpr float kSatMax = 14.5f;
        constexpr float kSatSpan = kSatMax - kSatStart;
        float satScale = 1.0f;
        if (std::fabs(dy) > kSatStart) {
            const float excess = std::fabs(dy) - kSatStart;
            const float u = excess / kSatSpan;
            const float th = std::tanh(u);
            const float ch = std::cosh(std::min(u, 6.0f));
            satScale = 1.0f / (ch * ch);
            dy = (dy < 0.0f ? -1.0f : 1.0f) * (kSatStart + kSatSpan * th);
        }
        out.dy = dy;
        out.slopeX = sx * satScale;
        out.slopeZ = sz * satScale;
        out.scorch = clamp01(scorch);
        out.rimMask = clamp01(rimMask);
        out.emberHeat = clamp01(ember);
        return out;
    }
};

struct TerrainSurfaceSample
{
    float height = 0.0f;
    float nx = 0.0f;
    float ny = 1.0f;
    float nz = 0.0f;
    float scorch = 0.0f;
    float rimMask = 0.0f;
    float emberHeat = 0.0f;
};

[[nodiscard]] inline TerrainSurfaceSample evaluateTerrainWithCraters(
    float x, float z, const LandCraterField &field) noexcept
{
    TerrainSurfaceSample out{};
    if (!std::isfinite(x) || !std::isfinite(z)) return out;
    constexpr float eps = 0.6f;
    const float baseH = evaluateTerrainBaseHeight(x, z);
    const float baseSx = (evaluateTerrainBaseHeight(x + eps, z) - evaluateTerrainBaseHeight(x - eps, z)) / (2.0f * eps);
    const float baseSz = (evaluateTerrainBaseHeight(x, z + eps) - evaluateTerrainBaseHeight(x, z - eps)) / (2.0f * eps);
    const LandCraterSample cs = field.evaluate(x, z);
    out.height = baseH + cs.dy;
    const float sx = baseSx + cs.slopeX;
    const float sz = baseSz + cs.slopeZ;
    const float invLen = 1.0f / std::sqrt(sx * sx + 1.0f + sz * sz);
    out.nx = -sx * invLen;
    out.ny = invLen;
    out.nz = -sz * invLen;
    out.scorch = cs.scorch;
    out.rimMask = cs.rimMask;
    out.emberHeat = cs.emberHeat;
    return out;
}

struct CraterCrossSectionPoint
{
    float radiusM = 0.0f;
    float heightM = 0.0f;
    float scorch = 0.0f;
    float rimMask = 0.0f;
};

inline void sampleCraterCrossSection(const LandCraterField &field,
                                     float originX, float originZ,
                                     float dirX, float dirZ,
                                     float maxRadiusM,
                                     CraterCrossSectionPoint *out,
                                     std::size_t count) noexcept
{
    if (!out || count == 0u) return;
    const float dirLen = (std::isfinite(dirX) && std::isfinite(dirZ)) ? std::hypot(dirX, dirZ) : 0.0f;
    const float ux = (std::isfinite(dirLen) && dirLen > 1e-6f) ? (dirX / dirLen) : 1.0f;
    const float uz = (std::isfinite(dirLen) && dirLen > 1e-6f) ? (dirZ / dirLen) : 0.0f;
    const float span = (std::isfinite(maxRadiusM) && maxRadiusM > 0.0f) ? maxRadiusM : 0.0f;
    const float ox = std::isfinite(originX) ? originX : 0.0f;
    const float oz = std::isfinite(originZ) ? originZ : 0.0f;
    for (std::size_t i = 0; i < count; ++i) {
        const float u = count > 1u ? float(i) / float(count - 1u) : 0.0f;
        const float r = span * u;
        const LandCraterSample s = field.evaluate(ox + ux * r, oz + uz * r);
        out[i] = {r, s.dy, s.scorch, s.rimMask};
    }
}

template <std::size_t N>
inline void sampleCraterCrossSection(const LandCraterField &field,
                                     float originX, float originZ,
                                     float dirX, float dirZ,
                                     float maxRadiusM,
                                     std::array<CraterCrossSectionPoint, N> &out) noexcept
{
    sampleCraterCrossSection(field, originX, originZ, dirX, dirZ, maxRadiusM, out.data(), N);
}

struct EjectaCurtainState
{
    float coneAngleRad = 0.78f;
    float sheetHeight = 0.0f;
    float sheetRadius = 0.0f;
    float curtainAlpha = 0.0f;
    float dustSkirtRadius = 0.0f;
    float dustSkirtHeight = 0.0f;
    float dustSkirtAlpha = 0.0f;
    float debrisSpeedMps = 0.0f;
};

// Ballistic ejecta curtain + gravity-current base surge envelope shared by WebGL2 & C++20 sims.
inline EjectaCurtainState evaluateEjectaCurtainState(ExplosionKind kind, float ageSec, float blastRadiusM)
{
    EjectaCurtainState out{};
    const float age = std::max(0.0f, std::isfinite(ageSec) ? ageSec : 0.0f);
    const float r = std::clamp(std::isfinite(blastRadiusM) ? blastRadiusM : 18.0f, 3.0f, 260.0f);
    const bool isNuc = kind == ExplosionKind::Nuclear;
    const bool isJet = kind == ExplosionKind::FocusedJet;
    const bool isThermo = kind == ExplosionKind::Thermobaric;
    const bool isInc = kind == ExplosionKind::Incendiary;

    const float curtainLife = isNuc ? 4.2f : isJet ? 2.1f : isThermo ? 2.8f : isInc ? 1.8f : 2.5f;
    const float skirtLife = isNuc ? 8.2f : isThermo ? 7.6f : isInc ? 6.5f : 5.8f;

    const float uCurt = clamp01(age / curtainLife);
    // Asymmetric ballistic rise & gravity slump (Maxwell-Z ~45° for soil/rock, steeper for shaped charge)
    const float rise = std::sin(std::min(1.0f, uCurt * 1.48f) * 1.5707963f);
    const float slump = std::pow(1.0f - uCurt, 0.72f);

    const float baseR = isNuc ? r * 0.24f : r * (isJet ? 0.56f : 0.68f);
    const float maxH = isNuc ? 46.0f : isJet ? 36.0f : isThermo ? 22.0f : isInc ? 14.0f : 28.0f;

    out.coneAngleRad = isJet ? 0.38f : isNuc ? 0.82f : 0.72f;
    out.sheetRadius = baseR * (0.42f + 1.45f * std::sqrt(uCurt));
    out.sheetHeight = maxH * rise * slump * (isInc ? 0.65f : 1.0f);
    out.curtainAlpha = smooth01(0.0f, 0.06f, uCurt) * (1.0f - smooth01(0.45f, 1.0f, uCurt));

    // Gravity-driven ground base surge (density current hugs the surface and outruns the crater lip)
    const float uSkirt = clamp01(age / skirtLife);
    const float skirtGrowth = std::pow(age + 0.05f, 0.62f);
    out.dustSkirtRadius = baseR * (0.65f + (isNuc ? 1.42f : isThermo ? 1.65f : 1.15f) * skirtGrowth);
    out.dustSkirtHeight = (isNuc ? 24.0f : isThermo ? 16.0f : 11.5f) * (0.35f + 0.65f * smooth01(0.0f, 0.28f, uSkirt)) * (1.0f - 0.35f * uSkirt);
    out.dustSkirtAlpha = smooth01(0.03f, 0.16f, uSkirt) * (1.0f - smooth01(0.42f, 1.0f, uSkirt));
    out.debrisSpeedMps = isJet ? 68.0f : isNuc ? 58.0f : isThermo ? 38.0f : isInc ? 28.0f : 44.0f;
    return out;
}

struct GroundMachStemSample
{
    float dustLift = 0.0f;
    float pressureWall = 0.0f;
    float slopeRadial = 0.0f;
};

// Triple-point Mach stem shock front sweeping horizontally across dry terrain.
[[nodiscard]] inline GroundMachStemSample evaluateGroundMachStem(float originX, float originZ, float frontRadius,
                                                                 float width, float strength, float x, float z) noexcept
{
    GroundMachStemSample out{};
    if (!std::isfinite(originX) || !std::isfinite(originZ) || !std::isfinite(frontRadius) ||
        !std::isfinite(width) || !std::isfinite(strength) || !std::isfinite(x) || !std::isfinite(z)) {
        return out;
    }
    if (!(frontRadius > 0.5f) || !(width > 0.5f) || !(strength > 0.001f)) return out;
    const float dx = x - originX;
    const float dz = z - originZ;
    const float dist = std::hypot(dx, dz);
    const float q = (dist - frontRadius) / width;
    if (std::fabs(q) > 3.2f) return out;

    // Steep leading compression jump + trailing rolling dust wake behind the shock front
    const float wall = std::exp(-q * q * 2.4f);
    const float wakeQ = (dist - (frontRadius - width * 0.65f)) / (width * 0.95f);
    const float wake = dist < frontRadius ? std::exp(-wakeQ * wakeQ) : std::exp(-q * q * 4.0f);
    out.pressureWall = clamp01(wall * strength);
    out.dustLift = clamp01(std::max(wall * 0.85f, wake * 0.92f) * strength);
    out.slopeRadial = (-2.0f * q * 2.4f / width) * wall * strength;
    return out;
}

} // namespace land

// Unified 3D Oriented Bounding Box (OBB) spatial blast diffraction contract shared across C++20, Metal, and WebGL2.
struct ObstacleObb {
    float cx = 0.f, cy = 0.f, cz = 0.f, yaw = 0.f;
    float hx = 1.f, hy = 1.f, hz = 1.f;
    uint32_t kind = 0u; // 0=concrete/steel structure, 1=rock/cliff, 2=ship hull
    float restitution = 0.48f;
};

struct DiffractionSample {
    float lagMeters = 0.f;       // Huygens shortest detour path lag (> 0 in lee shadow)
    float transmission = 1.f;    // Fresnel-Kirchhoff attenuation [0.20..1.0]
    float reflectionBoost = 0.f; // Windward Mach reflection boost [0.0..1.6] -> 1.0 + boost = 1.8x..2.6x
    float shadowMask = 0.f;      // Radial blast-light geometric occlusion [0..1]
    float signedDist = 1e4f;     // Nearest OBB surface SDF (m, <0 inside solid)
    float nx = 0.f, ny = 1.f, nz = 0.f; // Nearest OBB outward normal
};

[[nodiscard]] inline DiffractionSample evaluateObstacleDiffraction(
    float px, float py, float pz,
    float ox, float oy, float oz,
    float frontR, float frontWidth,
    const ObstacleObb *obs, std::size_t count) noexcept
{
    DiffractionSample out{};
    if (!obs || count == 0u) return out;
    if (!std::isfinite(px) || !std::isfinite(py) || !std::isfinite(pz) ||
        !std::isfinite(ox) || !std::isfinite(oy) || !std::isfinite(oz)) {
        return out;
    }

    const float safeFrontR = (std::isfinite(frontR) && frontR > 0.0f) ? frontR : 0.0f;
    const float safeFrontW = (std::isfinite(frontWidth) && frontWidth > 0.5f) ? frontWidth : 1.5f;
    const float directDist = std::sqrt((px - ox) * (px - ox) + (py - oy) * (py - oy) + (pz - oz) * (pz - oz));

    for (std::size_t i = 0; i < count; ++i) {
        const ObstacleObb &o = obs[i];
        if (!std::isfinite(o.cx) || !std::isfinite(o.cy) || !std::isfinite(o.cz) || !std::isfinite(o.yaw) ||
            !std::isfinite(o.hx) || !std::isfinite(o.hy) || !std::isfinite(o.hz) ||
            !(o.hx > 1e-3f) || !(o.hy > 1e-3f) || !(o.hz > 1e-3f)) {
            continue;
        }

        const float cy = std::cos(o.yaw);
        const float sy = std::sin(o.yaw);

        // World -> local OBB frame via R_y(-yaw)
        const float rpx = px - o.cx, rpy = py - o.cy, rpz = pz - o.cz;
        const float rox = ox - o.cx, roy = oy - o.cy, roz = oz - o.cz;
        const float pLx = cy * rpx - sy * rpz;
        const float pLy = rpy;
        const float pLz = sy * rpx + cy * rpz;
        const float oLx = cy * rox - sy * roz;
        const float oLy = roy;
        const float oLz = sy * rox + cy * roz;

        // Exact 3D box SDF + outward normal in local frame
        const float qx = std::fabs(pLx) - o.hx;
        const float qy = std::fabs(pLy) - o.hy;
        const float qz = std::fabs(pLz) - o.hz;
        const float oxPos = std::max(qx, 0.0f);
        const float oyPos = std::max(qy, 0.0f);
        const float ozPos = std::max(qz, 0.0f);
        const float outsideDist = std::sqrt(oxPos * oxPos + oyPos * oyPos + ozPos * ozPos);
        const float insideDist = std::min(std::max({qx, qy, qz}), 0.0f);
        const float sd = outsideDist + insideDist;

        float nLx = 0.0f, nLy = 1.0f, nLz = 0.0f;
        if (outsideDist > 1e-6f) {
            const float inv = 1.0f / outsideDist;
            nLx = (pLx >= 0.0f ? 1.0f : -1.0f) * oxPos * inv;
            nLy = (pLy >= 0.0f ? 1.0f : -1.0f) * oyPos * inv;
            nLz = (pLz >= 0.0f ? 1.0f : -1.0f) * ozPos * inv;
        } else if (qx >= qy && qx >= qz) {
            nLx = pLx >= 0.0f ? 1.0f : -1.0f;
            nLy = 0.0f;
            nLz = 0.0f;
        } else if (qy >= qz) {
            nLx = 0.0f;
            nLy = pLy >= 0.0f ? 1.0f : -1.0f;
            nLz = 0.0f;
        } else {
            nLx = 0.0f;
            nLy = 0.0f;
            nLz = pLz >= 0.0f ? 1.0f : -1.0f;
        }

        // Rotate local normal back to world frame via R_y(+yaw)
        if (sd < out.signedDist) {
            out.signedDist = sd;
            out.nx = cy * nLx + sy * nLz;
            out.ny = nLy;
            out.nz = -sy * nLx + cy * nLz;
        }

        // Exact ray-slab intersection of segment oL -> pL against [-h, +h]
        const float dLx = pLx - oLx;
        const float dLy = pLy - oLy;
        const float dLz = pLz - oLz;
        float tEnter = -1e9f;
        float tExit = 1e9f;
        bool slabHit = true;
        const auto testSlab = [&](float oA, float dA, float hA) noexcept {
            if (std::fabs(dA) < 1e-6f) {
                if (oA < -hA || oA > hA) slabHit = false;
                return;
            }
            const float invD = 1.0f / dA;
            float t0 = (-hA - oA) * invD;
            float t1 = (hA - oA) * invD;
            if (t0 > t1) std::swap(t0, t1);
            tEnter = std::max(tEnter, t0);
            tExit = std::min(tExit, t1);
        };
        testSlab(oLx, dLx, o.hx);
        if (slabHit) testSlab(oLy, dLy, o.hy);
        if (slabHit) testSlab(oLz, dLz, o.hz);

        const bool occluded = slabHit && (tEnter < tExit) && (tExit > 1e-4f) && (tEnter < 1.0f - 1e-4f);

        if (sd <= 0.0f) {
            // Query point is inside solid obstacle
            out.shadowMask = 1.0f;
            out.transmission = std::min(out.transmission, 0.20f);
            continue;
        }

        if (occluded && tEnter > 0.0f && tExit < 1.0f) {
            // Leeward acoustic shadow + exact 3D Huygens shortest creeping-wave detour
            out.shadowMask = 1.0f;
            float bestDetour = 1e9f;

            // Horizontal side-wall detours (-X, +X, -Z, +Z) validated to stay outside the box
            const float dyTotal = pLy - oLy;
            const auto trySideX = [&](float wallX) noexcept {
                const bool oClear = (wallX < 0.0f ? (oLx <= wallX) : (oLx >= wallX)) || (std::fabs(oLz) >= o.hz);
                const bool pClear = (wallX < 0.0f ? (pLx <= wallX) : (pLx >= wallX)) || (std::fabs(pLz) >= o.hz);
                if (!oClear || !pClear) return;
                const float z1 = std::clamp(oLz, -o.hz, o.hz);
                const float z2 = std::clamp(pLz, -o.hz, o.hz);
                const float l1 = std::hypot(wallX - oLx, z1 - oLz);
                const float l2 = std::fabs(z2 - z1);
                const float l3 = std::hypot(pLx - wallX, pLz - z2);
                bestDetour = std::min(bestDetour, std::hypot(l1 + l2 + l3, dyTotal));
            };
            const auto trySideZ = [&](float wallZ) noexcept {
                const bool oClear = (wallZ < 0.0f ? (oLz <= wallZ) : (oLz >= wallZ)) || (std::fabs(oLx) >= o.hx);
                const bool pClear = (wallZ < 0.0f ? (pLz <= wallZ) : (pLz >= wallZ)) || (std::fabs(pLx) >= o.hx);
                if (!oClear || !pClear) return;
                const float x1 = std::clamp(oLx, -o.hx, o.hx);
                const float x2 = std::clamp(pLx, -o.hx, o.hx);
                const float l1 = std::hypot(x1 - oLx, wallZ - oLz);
                const float l2 = std::fabs(x2 - x1);
                const float l3 = std::hypot(pLx - x2, pLz - wallZ);
                bestDetour = std::min(bestDetour, std::hypot(l1 + l2 + l3, dyTotal));
            };
            trySideX(-o.hx);
            trySideX(o.hx);
            trySideZ(-o.hz);
            trySideZ(o.hz);

            // Roof creeping-wave detour over y = +hy along the vertical blast-query plane
            const float horizDist = std::hypot(dLx, dLz);
            const float rEnter = std::clamp(tEnter, 0.0f, 1.0f) * horizDist;
            const float rExit = std::clamp(tExit, 0.0f, 1.0f) * horizDist;
            float roofDetour = 0.0f;
            if (oLy >= o.hy) {
                roofDetour = std::hypot(rExit, o.hy - oLy) + std::hypot(horizDist - rExit, pLy - o.hy);
            } else if (pLy >= o.hy) {
                roofDetour = std::hypot(rEnter, o.hy - oLy) + std::hypot(horizDist - rEnter, pLy - o.hy);
            } else {
                roofDetour = std::hypot(rEnter, o.hy - oLy) +
                             std::max(0.0f, rExit - rEnter) +
                             std::hypot(horizDist - rExit, pLy - o.hy);
            }
            bestDetour = std::min(bestDetour, roofDetour);

            const float lag = std::max(0.0f, bestDetour - directDist);
            const float tDiff = std::clamp(
                1.0f / (1.0f + 1.85f * std::sqrt(lag / std::max(safeFrontW, 1.5f))),
                0.20f, 1.0f);
            out.lagMeters = std::max(out.lagMeters, lag);
            out.transmission = std::min(out.transmission, tDiff);
        } else if (!occluded && sd <= 1.35f * safeFrontW) {
            // Windward Mach reflection off blast-facing surface (1.8x..2.6x pressure amplification)
            const float fLx = std::clamp(pLx, -o.hx, o.hx);
            const float fLy = std::clamp(pLy, -o.hy, o.hy);
            const float fLz = std::clamp(pLz, -o.hz, o.hz);
            const float toBx = oLx - fLx;
            const float toBy = oLy - fLy;
            const float toBz = oLz - fLz;
            const float toBLen = std::sqrt(toBx * toBx + toBy * toBy + toBz * toBz);
            if (toBLen > 1e-4f) {
                const float cosInc = (nLx * toBx + nLy * toBy + nLz * toBz) / toBLen;
                if (cosInc > 0.05f) {
                    const float rRefl = toBLen + sd;
                    const float proxEnv = 1.0f - land::smooth01(0.25f * safeFrontW, 1.35f * safeFrontW, sd);
                    const float bandSigma = std::max(safeFrontW * 0.85f, 1.0f);
                    const float reflBand = safeFrontR > 1e-3f
                        ? std::exp(-0.5f * ((rRefl - safeFrontR) / bandSigma) * ((rRefl - safeFrontR) / bandSigma))
                        : 1.0f;
                    const float machNorm = std::clamp(1.0f - land::smooth01(0.0f, 180.0f, rRefl) * 0.75f, 0.0f, 1.0f);
                    const float mBoost = std::pow(cosInc, 1.4f) * (0.85f + 0.75f * machNorm) * proxEnv * reflBand;
                    out.reflectionBoost = std::max(out.reflectionBoost, std::clamp(mBoost, 0.0f, 1.6f));
                }
            }
        }
    }

    if (out.shadowMask > 0.5f) {
        out.reflectionBoost = 0.0f;
    }
    return out;
}

// Portable 3D position/vector and obstacle alias shared by BLEVE & Friedlander pressure probes.
struct Vec3 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;
};

using BlastObstacle = ObstacleObb;

struct BleveTriggerResult {
    bool triggered = false;
    float arrivalSec = 0.0f;
    float secondaryDetonationSec = 0.0f;
    float secondaryYieldScale = 0.0f;
};

// Evaluates causal shock arrival & pressurized fuel-tank BLEVE chain-reaction cookoff.
// Matches Shockwave proving-range FUEL-01 rupture threshold (45 kPa) and 0.45 s delayed fireball.
[[nodiscard]] inline BleveTriggerResult evaluateBleveChainReaction(
    Vec3 tankPos,
    Vec3 blastOrigin,
    float peakOverpressureKpa,
    float shockSpeedMps,
    float ruptureThresholdKpa = 45.0f,
    float cookoffDelaySec = 0.45f) noexcept
{
    BleveTriggerResult out{};
    if (!std::isfinite(tankPos.x) || !std::isfinite(tankPos.y) || !std::isfinite(tankPos.z) ||
        !std::isfinite(blastOrigin.x) || !std::isfinite(blastOrigin.y) || !std::isfinite(blastOrigin.z) ||
        !std::isfinite(peakOverpressureKpa) || !std::isfinite(shockSpeedMps) ||
        !std::isfinite(ruptureThresholdKpa) || !std::isfinite(cookoffDelaySec)) {
        return out;
    }
    if (!(ruptureThresholdKpa > 0.0f) || peakOverpressureKpa < 0.0f) {
        return out;
    }

    const float dx = tankPos.x - blastOrigin.x;
    const float dy = tankPos.y - blastOrigin.y;
    const float dz = tankPos.z - blastOrigin.z;
    const float dist3d = std::sqrt(dx * dx + dy * dy + dz * dz);
    if (!std::isfinite(dist3d)) {
        return out;
    }

    const float safeSpeed = std::max(shockSpeedMps, 25.0f);
    out.arrivalSec = dist3d / safeSpeed;

    if (peakOverpressureKpa >= ruptureThresholdKpa) {
        const float safeDelay = std::max(0.0f, cookoffDelaySec);
        const float overRatio = peakOverpressureKpa / ruptureThresholdKpa;
        const float excess = std::max(0.0f, overRatio - 1.0f);
        out.triggered = true;
        out.secondaryDetonationSec = out.arrivalSec + safeDelay;
        out.secondaryYieldScale = std::clamp(
            0.85f + 0.30f * std::tanh(0.45f * excess) + 0.20f * (std::min(excess, 3.0f) / 3.0f),
            0.85f, 1.35f);
    }
    return out;
}

struct PressureSensorReading {
    float distanceM = 0.0f;
    float incidentPeakKpa = 0.0f;
    float peakKpa = 0.0f;
    float arrivalSec = 0.0f;
    float transmission = 1.0f;
    float reflectionBoost = 0.0f;
    float lagMeters = 0.0f;
    bool sheltered = false;
};

// Evaluates Friedlander/Sadovsky peak overpressure and causal arrival time at a pressure probe
// coupled with exact 3D OBB acoustic shadow diffraction & windward Mach reflection.
[[nodiscard]] inline PressureSensorReading evaluatePressureSensor(
    Vec3 sensorPos,
    Vec3 blastOrigin,
    float blastYieldScale,
    const BlastObstacle *obstacles,
    std::size_t obsCount) noexcept
{
    PressureSensorReading out{};
    if (!std::isfinite(sensorPos.x) || !std::isfinite(sensorPos.y) || !std::isfinite(sensorPos.z) ||
        !std::isfinite(blastOrigin.x) || !std::isfinite(blastOrigin.y) || !std::isfinite(blastOrigin.z) ||
        !std::isfinite(blastYieldScale) || !(blastYieldScale > 0.0f)) {
        return out;
    }

    const float dx = sensorPos.x - blastOrigin.x;
    const float dy = sensorPos.y - blastOrigin.y;
    const float dz = sensorPos.z - blastOrigin.z;
    const float dist3d = std::sqrt(dx * dx + dy * dy + dz * dz);
    if (!std::isfinite(dist3d)) {
        return out;
    }
    out.distanceM = dist3d;

    // Hopkinson-Cranz cube-root scaled distance normalized to reference 450 kg HE charge (L0 = 6.0 m)
    constexpr float kReferenceLengthM = 6.0f;
    const float safeYield = std::clamp(blastYieldScale, 1.0e-3f, 1.0e6f);
    const float lScale = std::max(1.5f, kReferenceLengthM * std::cbrtf(safeYield));
    const float effDist = std::max(dist3d, 2.4f);
    const float zScaled = effDist / lScale;
    const float z2 = zScaled * zScaled;
    const float z3 = z2 * zScaled;
    const float farAtten = std::exp(-zScaled * 0.036f);
    const float incidentKpa = ((85.0f / zScaled) + (310.0f / z2) + (880.0f / z3)) * farAtten;
    out.incidentPeakKpa = incidentKpa;

    // Exact 3D OBB spatial diffraction (leeward Huygens shadow & windward Mach reflection)
    const float frontWidth = std::max(4.0f, lScale * 1.10f);
    const DiffractionSample diff = (obstacles != nullptr && obsCount > 0u)
        ? evaluateObstacleDiffraction(
            sensorPos.x, sensorPos.y, sensorPos.z,
            blastOrigin.x, blastOrigin.y, blastOrigin.z,
            dist3d, frontWidth, obstacles, obsCount)
        : DiffractionSample{};

    out.sheltered = (diff.shadowMask > 0.5f);
    out.transmission = diff.transmission;
    out.reflectionBoost = out.sheltered ? 0.0f : diff.reflectionBoost;
    out.lagMeters = diff.lagMeters;
    out.peakKpa = out.sheltered
        ? (incidentKpa * diff.transmission)
        : (incidentKpa * (1.0f + diff.reflectionBoost));

    // Rankine-Hugoniot shock Mach propagation speed + Huygens detour path lag
    constexpr float kAmbientSoundMps = 340.3f;
    constexpr float kAmbientPressureKpa = 101.325f;
    const float machFront = std::sqrt(1.0f + (6.0f / 7.0f) * (incidentKpa / kAmbientPressureKpa));
    const float meanShockSpeed = kAmbientSoundMps * (0.5f * (1.0f + machFront));
    out.arrivalSec = (dist3d + diff.lagMeters) / std::max(meanShockSpeed, kAmbientSoundMps);
    return out;
}

// Multi-sensor Friedlander kPa probe array evaluation (zero dynamic allocation).
inline void evaluatePressureSensorArray(
    const Vec3 *sensorPositions,
    std::size_t sensorCount,
    Vec3 blastOrigin,
    float blastYieldScale,
    const BlastObstacle *obstacles,
    std::size_t obsCount,
    PressureSensorReading *outReadings) noexcept
{
    if (!sensorPositions || !outReadings || sensorCount == 0u) return;
    for (std::size_t i = 0u; i < sensorCount; ++i) {
        outReadings[i] = evaluatePressureSensor(
            sensorPositions[i], blastOrigin, blastYieldScale, obstacles, obsCount);
    }
}

template <std::size_t N>
[[nodiscard]] inline std::array<PressureSensorReading, N> evaluatePressureSensorArray(
    const std::array<Vec3, N> &sensorPositions,
    Vec3 blastOrigin,
    float blastYieldScale,
    const BlastObstacle *obstacles,
    std::size_t obsCount) noexcept
{
    std::array<PressureSensorReading, N> out{};
    evaluatePressureSensorArray(
        sensorPositions.data(), N, blastOrigin, blastYieldScale, obstacles, obsCount, out.data());
    return out;
}

namespace land {
using shockwave::ObstacleObb;
using shockwave::BlastObstacle;
using shockwave::DiffractionSample;
using shockwave::evaluateObstacleDiffraction;
using shockwave::Vec3;
using shockwave::BleveTriggerResult;
using shockwave::evaluateBleveChainReaction;
using shockwave::PressureSensorReading;
using shockwave::evaluatePressureSensor;
using shockwave::evaluatePressureSensorArray;
} // namespace land

} // namespace shockwave

#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include "explosion_profiles.hpp"
#include "smoke_plume.hpp"

namespace shockwave {

namespace land {

inline float smooth01(float edge0, float edge1, float x)
{
    const float denom = edge1 - edge0;
    if (std::fabs(denom) < 1e-6f) return x >= edge1 ? 1.0f : 0.0f;
    const float t = std::clamp((x - edge0) / denom, 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}

inline float clamp01(float v)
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
// Flat concrete pad inside r <= 32m, gentle rolling loess/basalt plain to r = 185m,
// dramatic perimeter volcanic ridges rising beyond r = 210m.
inline float evaluateTerrainBaseHeight(float x, float z)
{
    const float r = std::hypot(x, z);
    const float padBlend = smooth01(29.0f, 62.0f, r);
    const float rangeBlend = smooth01(145.0f, 295.0f, r);

    const float broadRoll =
        std::sin(x * 0.0125f + 0.4f) * std::cos(z * 0.0110f - 0.3f) * 3.8f +
        std::sin(x * 0.024f - z * 0.019f + 1.1f) * 1.9f;
    const float microUnd =
        std::cos(x * 0.056f + z * 0.044f) * 0.48f +
        std::sin(x * 0.089f - z * 0.072f + 0.7f) * 0.26f;

    // Slight bowl-shaped coastal proving valley with sculpted basalt ridge crestlines in background
    const float ang = std::atan2(z, x);
    const float ridgeMask = 0.55f + 0.45f * std::sin(ang * 3.0f - 0.9f + std::cos(ang * 2.0f) * 0.55f);
    // Lower sea-facing corridor toward +X/+Z front camera so camera sightlines never clip ridges
    const float frontOpening = 1.0f - 0.76f * smooth01(0.05f, 0.85f, std::sin(ang - 0.55f));
    const float r1 = 1.0f - std::fabs(std::sin(x * 0.018f + z * 0.011f + 0.6f));
    const float r2 = 1.0f - std::fabs(std::cos(x * 0.036f - z * 0.027f - 0.8f));
    const float ridge = (r1 * r1 * 34.0f + r2 * r2 * 14.0f) * rangeBlend * ridgeMask * frontOpening;

    // Subtle straight gravel access track flattening along -X -> bunker side
    const float roadDist = std::fabs(z + 0.62f * x);
    const float roadMask = (x < -12.0f && x > -150.0f) ? (1.0f - smooth01(4.2f, 11.0f, roadDist)) : 0.0f;

    const float plain = (broadRoll + microUnd) * padBlend * (1.0f - 0.65f * roadMask);
    return plain + ridge;
}

inline void evaluateTerrainBaseNormal(float x, float z, float &nx, float &ny, float &nz)
{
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
    static LandCraterRecord makeRecord(float x, float y, float z, ExplosionKind kind,
                                       float blastRadiusM, float seed = 1.0f, float scaleOverride = 1.0f)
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

        rec.x = x;
        rec.y = y;
        rec.z = z;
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
        rec.seed = seed;
        rec.active = true;
        return rec;
    }

    size_t add(float x, float y, float z, ExplosionKind kind, float blastRadiusM, float seed = 1.0f, float scaleOverride = 1.0f)
    {
        if (!std::isfinite(x) || !std::isfinite(z)) return capacity;
        const auto next = makeRecord(x, y, z, kind, blastRadiusM, seed, scaleOverride);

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

    LandCraterSample evaluate(float x, float z) const
    {
        LandCraterSample out{};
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
            const float rApp = c.apparentRadius * asym;
            const float q = dist / std::max(rApp, 0.5f);

            // Parabolic excavation bowl (q < 1.0) + smooth overturned ejecta rim blanket (q ~ 1.12)
            float localDy = 0.0f;
            float dDyDr = 0.0f;
            if (q < 1.0f) {
                const float bowl = 1.0f - q * q;
                const float bowlShape = bowl * bowl;
                localDy -= c.depth * bowlShape * exc;
                dDyDr += (c.depth * 4.0f * q * bowl / rApp) * exc;
            }
            const float rimCenter = 1.12f;
            const float rimW = 0.34f;
            const float rq = (q - rimCenter) / rimW;
            const float rimEnv = std::exp(-rq * rq);
            localDy += c.rimHeight * rimEnv * exc;
            dDyDr += c.rimHeight * rimEnv * (-2.0f * rq / (rimW * rApp)) * exc;

            dy += localDy;
            sx += dDyDr * nx;
            sz += dDyDr * nz;
            rimMask = std::max(rimMask, rimEnv * exc);

            const float sq = dist / std::max(c.scorchRadius * (0.94f + 0.10f * asym), 0.5f);
            const float scorchFalloff = (1.0f - smooth01(0.28f, 1.0f, sq)) * c.scorchStrength * smooth01(0.02f, 0.18f, c.age);
            scorch = std::max(scorch, clamp01(scorchFalloff));

            const float cool = std::exp(-c.age / std::max(0.5f, c.emberDecaySec));
            const float eq = dist / std::max(rApp * 0.92f, 0.5f);
            const float heatCore = std::exp(-eq * eq * 2.1f) * c.emberStrength * cool * smooth01(0.01f, 0.08f, c.age);
            ember = std::max(ember, clamp01(heatCore));
        }

        // Smooth saturation so stacked craters never punch through infinite negative depth
        out.dy = std::fabs(dy) > 8.0f ? -14.5f * std::tanh(-dy / 14.5f) : dy;
        out.slopeX = sx;
        out.slopeZ = sz;
        out.scorch = clamp01(scorch);
        out.rimMask = clamp01(rimMask);
        out.emberHeat = clamp01(ember);
        return out;
    }
};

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
inline GroundMachStemSample evaluateGroundMachStem(float originX, float originZ, float frontRadius,
                                                   float width, float strength, float x, float z)
{
    GroundMachStemSample out{};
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

} // namespace shockwave

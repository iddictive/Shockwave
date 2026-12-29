#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace shockwave::smoke {

struct RGB {
    float r = 0.0f;
    float g = 0.0f;
    float b = 0.0f;
};

struct Vec3 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;
};

// Matches the verified WebGL2/Metal nuclear mushroom crown raymarcher contract
// (104 steps over a 64^3 periodic noise lattice, ceiling hi.y = 4.40, IGN jitter).
struct NuclearCrownSpec {
    static constexpr uint32_t raymarchSteps = 104;
    static constexpr uint32_t noiseGridSize = 64;
    static constexpr uint32_t sunShadowTaps = 3;

    static constexpr Vec3 boxMin{-1.95f, -0.06f, -1.95f};
    static constexpr Vec3 boxMax{1.95f, 4.40f, 1.95f};

    static constexpr float crownHeightBase = 0.18f;
    static constexpr float crownHeightGrowth = 0.56f;
    static constexpr float torusBlend = 0.22f;
    static constexpr float edgeWidthMin = 0.068f;
    static constexpr float edgeWidthMax = 0.118f;
    static constexpr float stepOpacityGain = 3.85f;
    static constexpr float coreBounceDecay = 1.80f;
    static constexpr float disperseStartSec = 5.4f;
    static constexpr float disperseEndSec = 8.95f;
    static constexpr float maxLifetimeSec = 9.0f;

    static float capSpread(float ageSec) {
        const float growth = 1.0f - std::exp(-std::max(0.0f, ageSec) * 1.65f);
        return 0.16f + growth * 0.98f;
    }

    static float stemHeight(float ageSec) {
        return 0.24f + 2.08f * (1.0f - std::exp(-std::max(0.0f, ageSec) * 0.48f));
    }

    static float crownTopNorm(float ageSec) {
        const float growth = 1.0f - std::exp(-std::max(0.0f, ageSec) * 1.65f);
        return stemHeight(ageSec) + crownHeightBase + growth * crownHeightGrowth;
    }

    static bool fitsCeiling(float ageSec) {
        return crownTopNorm(ageSec) < boxMax.y;
    }
};

// Metadata for the cluster-impact surface smoke flow volume (decoupled from compressed asset blob).
struct SmokeFlowDescriptor {
    uint64_t keyDigest = 0xa65e46359990ed90ULL;
    size_t unpackedBytes = 163840;
    float baseLiftRate = 0.28f;
    float lateralSpreadRate = 0.62f;
    float dragCoeff = 0.85f;
    float buoyancyGain = 1.15f;
    float sootShadowLuma = 0.011f;
    float sootLitLuma = 0.145f;
};

struct BlackbodySootSample {
    float density = 0.0f;
    float thermalTemp = 0.0f;
    float riseRatio = 0.0f;
    float disperse = 0.0f;
    RGB emission{};
};

inline float smooth01(float edge0, float edge1, float x) {
    const float t = std::clamp((x - edge0) / (edge1 - edge0), 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}

// Physically inspired blackbody ramp: dark crimson -> fiery orange -> molten amber -> white-gold HDR.
inline RGB evaluateBlackbodyRamp(float temp) {
    const float t = std::clamp(temp, 0.0f, 2.2f);
    const auto mixRGB = [](RGB a, RGB b, float w) -> RGB {
        return {a.r + (b.r - a.r) * w, a.g + (b.g - a.g) * w, a.b + (b.b - a.b) * w};
    };
    const RGB darkCrimson{1.15f, 0.055f, 0.004f};
    const RGB fieryOrange{3.45f, 0.68f, 0.024f};
    const RGB moltenAmber{4.95f, 1.95f, 0.24f};
    const RGB whiteGold{7.20f, 5.15f, 2.65f};

    RGB col = mixRGB(darkCrimson, fieryOrange, smooth01(0.08f, 0.46f, t));
    col = mixRGB(col, moltenAmber, smooth01(0.42f, 0.92f, t));
    col = mixRGB(col, whiteGold, smooth01(0.88f, 1.65f, t));
    return col;
}

// Unified blackbody-to-soot cooling curve and buoyant plume dissipation.
inline BlackbodySootSample evaluateThermalDissipation(float ageSec, float flameEndSec,
                                                       float smokeFadeStartSec, float smokeEndSec) {
    BlackbodySootSample out{};
    const float age = std::max(0.0f, std::isfinite(ageSec) ? ageSec : 0.0f);
    const float burnIn = smooth01(0.005f, 0.05f, age);
    const float burnOut = 1.0f - smooth01(flameEndSec * 0.42f, flameEndSec, age);
    const float lightLife = burnIn * burnOut;
    const float ashIn = smooth01(0.05f, 0.24f, age);
    const float ashOut = 1.0f - smooth01(smokeFadeStartSec, smokeEndSec, age);

    out.disperse = ashOut;
    out.density = ashIn * std::pow(std::max(0.0f, ashOut), 1.55f);
    out.thermalTemp = lightLife * 2.2f * std::exp(-age * 0.25f / std::max(flameEndSec, 0.25f));
    out.riseRatio = smooth01(0.06f, std::max(smokeEndSec * 0.72f, 0.5f), age);
    if (out.thermalTemp > 0.12f) {
        const RGB raw = evaluateBlackbodyRamp(out.thermalTemp);
        const float w = smooth01(0.12f, 0.96f, out.thermalTemp);
        out.emission = {raw.r * w, raw.g * w, raw.b * w};
    }
    return out;
}

} // namespace shockwave::smoke

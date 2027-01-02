#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace shockwave::rain {

// Eight interleaved populations with coprime spans and varied fall speeds so rain
// never forms a repeating lattice, plus top-down roof occlusion uniform packing.
struct Lane {
    float shift[4]{};
    float velocity[4]{};
};

struct Draw {
    Lane lanes[8]{};
    float sky[4]{};
    float sun[4]{};
    float towardSun[4]{};
    float roofBounds[4]{}; // x = centerX, y = centerZ, z = 1/coverage, w = topY
    float roofEye[4]{};    // xyz = camera world pos, w = depthEnvelope (0 = no roof map)
};
static_assert(sizeof(Draw) == 336);

struct Field {
    static constexpr uint32_t limit = 5000;
    static constexpr float spanXZ[8] = {34.0f, 53.0f, 79.0f, 113.0f, 41.0f, 67.0f, 97.0f, 131.0f};
    static constexpr float spanY[8] = {26.0f, 38.0f, 52.0f, 68.0f, 30.0f, 44.0f, 58.0f, 76.0f};
    static constexpr float fall[8] = {17.5f, 20.5f, 23.5f, 19.0f, 25.0f, 22.0f, 18.5f, 26.5f};
    static constexpr float drift[8] = {0.58f, 0.49f, 0.41f, 0.53f, 0.38f, 0.46f, 0.55f, 0.43f};

    std::array<std::array<double, 3>, 8> phase{};

    [[nodiscard]] static float wind(float speed) noexcept {
        return std::isfinite(speed) ? std::clamp(speed, 0.0f, 42.0f) : 0.0f;
    }

    void advance(uint32_t ms, float wx, float wz) noexcept {
        const double safeWx = std::isfinite(wx) ? double(std::clamp(wx, -42.0f, 42.0f)) : 0.0;
        const double safeWz = std::isfinite(wz) ? double(std::clamp(wz, -42.0f, 42.0f)) : 0.0;
        const double dt = double(ms) * 0.001;
        for (unsigned i = 0; i < 8; ++i) {
            auto &p = phase[i];
            p[0] = std::remainder(p[0] + safeWx * drift[i] * dt, double(spanXZ[i]));
            p[1] = std::remainder(p[1] - fall[i] * dt, double(spanY[i]));
            p[2] = std::remainder(p[2] + safeWz * drift[i] * dt, double(spanXZ[i]));
        }
    }

    [[nodiscard]] Draw draw(float x, float y, float z, float wx, float wz) const noexcept {
        const float safeX = std::isfinite(x) ? x : 0.0f;
        const float safeY = std::isfinite(y) ? y : 0.0f;
        const float safeZ = std::isfinite(z) ? z : 0.0f;
        const float safeWx = std::isfinite(wx) ? std::clamp(wx, -42.0f, 42.0f) : 0.0f;
        const float safeWz = std::isfinite(wz) ? std::clamp(wz, -42.0f, 42.0f) : 0.0f;
        Draw d{};
        for (unsigned i = 0; i < 8; ++i) {
            const auto &p = phase[i];
            d.lanes[i] = {
                {float(std::remainder((p[0] - safeX) / spanXZ[i], 1.0) + 0.5),
                 float(std::remainder((p[1] - safeY) / spanY[i], 1.0) + 0.5),
                 float(std::remainder((p[2] - safeZ) / spanXZ[i], 1.0) + 0.5),
                 spanXZ[i]},
                {safeWx * drift[i], -fall[i], safeWz * drift[i], spanY[i]}
            };
        }
        d.roofEye[0] = safeX;
        d.roofEye[1] = safeY;
        d.roofEye[2] = safeZ;
        return d;
    }
};

inline void setRoofOcclusion(Draw &d, float centerX, float centerZ,
                             float coverageM, float topY, float depthEnvelope) noexcept {
    const float safeCx = std::isfinite(centerX) ? centerX : 0.0f;
    const float safeCz = std::isfinite(centerZ) ? centerZ : 0.0f;
    const float safeCov = (std::isfinite(coverageM) && coverageM > 1e-3f) ? coverageM : 0.0f;
    const float safeTopY = std::isfinite(topY) ? topY : 0.0f;
    const float safeEnv = (std::isfinite(depthEnvelope) && depthEnvelope > 0.0f && safeCov > 0.0f)
        ? depthEnvelope : 0.0f;
    d.roofBounds[0] = safeCx;
    d.roofBounds[1] = safeCz;
    d.roofBounds[2] = safeCov > 0.0f ? (1.0f / safeCov) : 0.0f;
    d.roofBounds[3] = safeTopY;
    d.roofEye[3] = safeEnv;
}

} // namespace shockwave::rain

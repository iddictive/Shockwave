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

    static float wind(float speed) {
        return std::isfinite(speed) ? std::clamp(speed, 0.0f, 42.0f) : 0.0f;
    }

    void advance(uint32_t ms, float wx, float wz) {
        const double dt = double(ms) * 0.001;
        for (unsigned i = 0; i < 8; ++i) {
            auto &p = phase[i];
            p[0] = std::remainder(p[0] + wx * drift[i] * dt, double(spanXZ[i]));
            p[1] = std::remainder(p[1] - fall[i] * dt, double(spanY[i]));
            p[2] = std::remainder(p[2] + wz * drift[i] * dt, double(spanXZ[i]));
        }
    }

    Draw draw(float x, float y, float z, float wx, float wz) const {
        Draw d{};
        for (unsigned i = 0; i < 8; ++i) {
            const auto &p = phase[i];
            d.lanes[i] = {
                {float(std::remainder((p[0] - x) / spanXZ[i], 1.0) + 0.5),
                 float(std::remainder((p[1] - y) / spanY[i], 1.0) + 0.5),
                 float(std::remainder((p[2] - z) / spanXZ[i], 1.0) + 0.5),
                 spanXZ[i]},
                {wx * drift[i], -fall[i], wz * drift[i], spanY[i]}
            };
        }
        d.roofEye[0] = x;
        d.roofEye[1] = y;
        d.roofEye[2] = z;
        return d;
    }
};

} // namespace shockwave::rain

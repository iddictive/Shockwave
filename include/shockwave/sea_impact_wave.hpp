#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>

// A small, short-lived displacement of the existing sea surface. No particles,
// foam, allocation, or nuclear-wave state is involved.
class SeaImpactWaves
{
  public:
    static constexpr std::size_t capacity = 8;
    static constexpr float lifetime = 6.f;
    static constexpr float speed = 11.f;
    static constexpr float width = 10.f;
    static constexpr float height = 0.95f;

    struct Sample { float height = 0.f, slopeX = 0.f, slopeZ = 0.f, foam = 0.f; };

  private:
    struct Wave { float x = 0.f, z = 0.f, age = 0.f, scale = 1.f, spatialScale = 1.f; };
    std::array<Wave, capacity> waves{};
    std::size_t count = 0;
    float minX = 0.f, maxX = 0.f, minZ = 0.f, maxZ = 0.f;

    void Bounds() noexcept
    {
        if (!count) return;
        const float firstRadius = (speed * lifetime + width * 1.35f) * waves[0].spatialScale;
        minX = waves[0].x - firstRadius; maxX = waves[0].x + firstRadius;
        minZ = waves[0].z - firstRadius; maxZ = waves[0].z + firstRadius;
        for (std::size_t i = 1; i < count; ++i) {
            const float r = (speed * lifetime + width * 1.35f) * waves[i].spatialScale;
            minX = std::min(minX, waves[i].x - r); maxX = std::max(maxX, waves[i].x + r);
            minZ = std::min(minZ, waves[i].z - r); maxZ = std::max(maxZ, waves[i].z + r);
        }
    }
    [[nodiscard]] static float Smooth(float t) noexcept
    {
        t = std::isfinite(t) ? std::clamp(t, 0.f, 1.f) : 0.f;
        return t * t * (3.f - 2.f * t);
    }

  public:
    [[nodiscard]] bool Active() const noexcept { return count != 0; }
    [[nodiscard]] float HeightBound() const noexcept {
        float bound = 0.f;
        for (std::size_t i = 0; i < count; ++i) bound += height * waves[i].scale;
        return bound;
    }
    void Clear() noexcept { count = 0; }

    // Near-simultaneous, nearby cluster hits share an existing impulse. When
    // full, retain current waves to avoid popping and ignore excess hits.
    void Start(float x, float z, float blastRadius, float strengthMultiplier = 1.0f) noexcept
    {
        if (!std::isfinite(x) || !std::isfinite(z) || !std::isfinite(blastRadius) || blastRadius <= 0.f) return;
        const float mult = std::clamp(std::isfinite(strengthMultiplier) ? strengthMultiplier : 1.0f, 0.25f, 3.0f);
        // The 18 m conventional blast is the reference; cap large impacts
        // below the nuclear crest while retaining continuous yield variation.
        const float scale = std::clamp(std::sqrt(blastRadius / 18.f) * mult, .18f, 3.2f);
        for (std::size_t i = 0; i < count; ++i) {
            const float dx = x - waves[i].x, dz = z - waves[i].z;
            if (waves[i].age < .5f && dx * dx + dz * dz < 100.f) {
                if (scale > waves[i].scale) {
                    waves[i].scale = scale;
                    waves[i].spatialScale = std::sqrt(scale);
                    Bounds();
                }
                return;
            }
        }
        if (count == capacity) return;
        waves[count++] = {x, z, 0.f, scale, std::sqrt(scale)};
        Bounds();
    }

    void Advance(float seconds) noexcept
    {
        if (!(seconds > 0.f) || !std::isfinite(seconds)) return;
        std::size_t out = 0;
        for (std::size_t i = 0; i < count; ++i) {
            waves[i].age += seconds;
            if (waves[i].age < lifetime) waves[out++] = waves[i];
        }
        if (out != count) { count = out; Bounds(); }
    }

    [[nodiscard]] Sample Evaluate(float x, float z) const noexcept
    {
        Sample result;
        if (!count || !std::isfinite(x) || !std::isfinite(z) ||
            x < minX || x > maxX || z < minZ || z > maxZ) return result;
        for (std::size_t i = 0; i < count; ++i) {
            const auto &wave = waves[i];
            const float dx = x - wave.x, dz = z - wave.z;
            const float distance2 = dx * dx + dz * dz;
            const float spatialScale = wave.spatialScale;
            const float waveWidth = width * spatialScale * (1.f + 0.35f * (wave.age / lifetime));
            const float front = speed * spatialScale * wave.age;
            const float outer = front + waveWidth;
            const float inner = std::max(0.f, front - waveWidth);
            if (distance2 >= outer * outer || distance2 <= inner * inner) continue;
            const float distance = std::sqrt(distance2);
            const float q = (distance - front) / waveWidth;
            const float p = 1.f - q * q;
            const float radialFalloff = 1.f / std::sqrt(1.f + distance / std::max(4.f, waveWidth));
            const float envTime = Smooth(wave.age / .35f) * Smooth((lifetime - wave.age) / 2.2f);
            const float amplitude = height * wave.scale * radialFalloff * envTime;
            const float t = std::min(distance / waveWidth, 1.f);
            const float ramp = Smooth(t);
            const float rampSlope = 6.f * t * (1.f - t) / waveWidth;
            const float crest = p * p * p * ramp;
            result.height += amplitude * crest;
            if (distance > 1e-4f) {
                const float slope = amplitude * (p * p * p * rampSlope - 6.f * q * p * p * ramp / waveWidth) / distance;
                result.slopeX += slope * dx;
                result.slopeZ += slope * dz;
            }
            const float waveFoam = std::clamp(
                crest * Smooth(wave.age / .22f) * Smooth((lifetime - wave.age) / 2.2f) *
                    std::clamp(wave.scale * 0.72f, 0.15f, 1.0f),
                0.f, 0.95f);
            result.foam = std::max(result.foam, waveFoam);
        }
        return result;
    }
};

namespace shockwave {
using ::SeaImpactWaves;
} // namespace shockwave

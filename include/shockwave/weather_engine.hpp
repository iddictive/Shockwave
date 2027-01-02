#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace shockwave::weather {

// Meteorology follows elapsed calendar hours, independently of the hour of day.
// Wind speed uses knots/game-units consistent with coastal storm simulations (0..40).
struct Conditions {
    float coverage = 0.45f;
    float rain = 0.0f;
    float speed = 10.0f;
    float angle = 0.0f;
    float storm = 0.0f;
    float mist = 0.0f;

    [[nodiscard]] float fogDensity() const noexcept {
        const float safeRain = std::isfinite(rain) ? std::clamp(rain, 0.0f, 1.0f) : 0.0f;
        const float safeMist = std::isfinite(mist) ? std::clamp(mist, 0.0f, 1.0f) : 0.0f;
        return 0.000005f + 0.00004f * safeRain + 0.000018f * safeMist * (1.0f - safeRain);
    }
};

struct Front {
    uint32_t id = 0;
    float x = 0.0f;
    float z = 0.0f;
    float radius = 0.0f;
    float coverage = 0.0f;
    float rain = 0.0f;
    float storm = 0.0f;
    float windAngle = 0.0f;
    float age = 0.0f;
    float mist = 0.0f;
    float windBoost = 0.0f;
    bool tropicalWaveCorridor = false;
};

struct OrographicProfile {
    float windwardUplift = 0.0f;
    float leeShelter = 0.0f;
    float bayMistRetention = 0.0f;
};

[[nodiscard]] inline OrographicProfile evaluateOrography(float x, float z, float windX, float windZ,
                                                         float worldSpan = 2300.0f) noexcept {
    OrographicProfile out{};
    if (!std::isfinite(x) || !std::isfinite(z)) return out;
    const float safeSpan = std::isfinite(worldSpan) ? worldSpan : 2300.0f;
    const float scale = std::clamp(safeSpan / 2300.0f, 0.65f, 1.45f);
    const float nx = x / scale;
    const float nz = z / scale;
    const float safeWX = std::isfinite(windX) ? windX : 0.0f;
    const float safeWZ = std::isfinite(windZ) ? windZ : 0.0f;
    const float wMag = std::sqrt(safeWX * safeWX + safeWZ * safeWZ);
    const float wx = wMag > 1.0e-4f ? (safeWX / wMag) : -0.85f;
    const float wz = wMag > 1.0e-4f ? (safeWZ / wMag) : 0.52f;
    const auto s01 = [](float v) {
        const float t = std::clamp(v, 0.0f, 1.0f);
        return t * t * (3.0f - 2.0f * t);
    };

    // High-relief coastal cordillera ridges in canonical [-1150..+1150] basin space.
    struct Ridge {
        float cx, cz, radius, elevation;
    };
    static constexpr Ridge ridges[] = {
        {-360.0f, 815.0f, 210.0f, 0.90f},
        {-635.0f, 868.0f, 185.0f, 0.72f},
        {95.0f, 608.0f, 235.0f, 1.00f},
        {-295.0f, -128.0f, 175.0f, 0.86f},
        {506.0f, 461.0f, 165.0f, 0.78f},
        {535.0f, -35.0f, 145.0f, 0.82f},
        {783.0f, -257.0f, 135.0f, 0.86f},
        {539.0f, -386.0f, 145.0f, 0.84f},
        {585.0f, -935.0f, 285.0f, 0.95f},
        {-190.0f, -885.0f, 275.0f, 0.92f},
        {-835.0f, -180.0f, 290.0f, 0.88f},
    };
    for (const auto &r : ridges) {
        const float ox = (nx - r.cx) / r.radius;
        const float oz = (nz - r.cz) / r.radius;
        const float d2 = ox * ox + oz * oz;
        if (d2 >= 1.35f) continue;
        const float env = s01(1.16f - std::sqrt(d2));
        // (wx, wz) points downwind: windward slope has along < 0, leeward shadow has along > 0.
        const float along = ox * wx + oz * wz;
        if (along < 0.08f) {
            const float slope = s01((-along + 0.08f) / 0.62f);
            out.windwardUplift = std::max(out.windwardUplift, r.elevation * env * slope);
        }
        if (along > 0.04f) {
            const float shadow = s01((along - 0.04f) / 0.62f);
            out.leeShelter = std::max(out.leeShelter, r.elevation * env * shadow);
        }
    }

    // Sheltered leeward bays, lagoons, and enclosed humid basins.
    struct ShelteredBay {
        float bx, bz, radius, openX, openZ, mistWeight;
    };
    static constexpr ShelteredBay bays[] = {
        {-935.0f, 215.0f, 175.0f, 0.95f, 0.15f, 0.95f},
        {155.0f, -895.0f, 165.0f, 0.20f, 0.98f, 1.00f},
        {472.0f, -55.0f, 115.0f, -0.94f, -0.34f, 0.88f},
        {10.0f, 612.0f, 130.0f, -0.96f, 0.28f, 0.86f},
        {-355.0f, 765.0f, 120.0f, 0.00f, -1.00f, 0.78f},
        {-365.0f, -935.0f, 135.0f, 0.30f, 0.95f, 0.82f},
    };
    for (const auto &b : bays) {
        const float dx = (nx - b.bx) / b.radius;
        const float dz = (nz - b.bz) / b.radius;
        const float d2 = dx * dx + dz * dz;
        if (d2 >= 1.0f) continue;
        const float kernel = s01(1.0f - d2);
        // Direct onshore wind flushes calm pockets; cross-shore or offshore flow retains mist.
        const float onshoreFlush = std::clamp(-(wx * b.openX + wz * b.openZ), 0.0f, 1.0f);
        const float enclosure = 1.0f - 0.45f * onshoreFlush;
        out.bayMistRetention = std::max(out.bayMistRetention, b.mistWeight * kernel * enclosure);
        out.leeShelter = std::max(out.leeShelter, 0.68f * b.mistWeight * kernel * enclosure);
    }
    return out;
}

struct Engine {
    double calendarHours = 0.0;
    float mapX = 0.0f;
    float mapZ = 0.0f;
    uint32_t climateSeed = 1;
    float worldSizeX = 2000.0f;
    float worldSizeZ = 2000.0f;
    static constexpr unsigned frontCount = 12;
    static constexpr double cohortHours = 16.0;

    uint32_t seed = 1;
    Conditions from{};
    Conditions to{};
    Conditions current{};
    float elapsed = 0.0f;
    float duration = 300.0f;
    float requestRemaining = 0.0f;
    float lightningRemaining = 15.0f;
    float requestedRain = 0.0f;
    float requestedStorm = 0.0f;
    float requestedWind = 0.0f;
    float seaWind = 10.0f;
    float swellEnergy = 0.0f;
    bool locked = false;
    bool requestedWaterspout = false;
    bool waterspoutEmitted = false;
    unsigned month = 1;

    [[nodiscard]] static double calendar(int year, unsigned m, unsigned day, float hour) noexcept {
        constexpr unsigned before[] = {0, 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334};
        const double safeHour = std::isfinite(hour) ? double(hour) : 0.0;
        return (double(year) * 365.0 + before[std::clamp(m, 1u, 12u)] + std::max(day, 1u) - 1.0) * 24.0 + safeHour;
    }

    void setWorldSize(float x, float z) {
        if (std::isfinite(x) && std::isfinite(z) && x > 0.0f && z > 0.0f) {
            worldSizeX = x;
            worldSizeZ = z;
        }
    }

    bool front(unsigned index, Front &out) const {
        if (index >= frontCount || !std::isfinite(calendarHours)) return false;
        const double cohortClock = calendarHours / cohortHours;
        const auto birth = static_cast<int64_t>(std::floor(cohortClock)) - index;
        const float age = static_cast<float>(cohortClock - double(birth));
        const uint32_t id = static_cast<uint32_t>(birth);
        const auto value = [this, id](uint32_t channel) {
            uint32_t h = id ^ climateSeed ^ (channel * 0x9e3779b9u);
            h ^= h >> 16;
            h *= 0x7feb352du;
            h ^= h >> 15;
            h *= 0x846ca68bu;
            h ^= h >> 16;
            return float(h >> 8) / 16777216.0f;
        };

        const float growth = smooth(age / 1.5f);
        const float decay = smooth((12.0f - age) / 3.0f);
        const float life = growth * decay;

        double yearHour = std::fmod(double(birth) * cohortHours, 365.0 * 24.0);
        if (yearHour < 0.0) yearHour += 365.0 * 24.0;
        const bool wetSeason = yearHour >= 120.0 * 24.0 && yearHour < 334.0 * 24.0;
        const bool tropicalSeason = yearHour >= 151.0 * 24.0 && yearHour < 334.0 * 24.0;
        const bool peakStormSeason = yearHour >= 212.0 * 24.0 && yearHour < 304.0 * 24.0;
        const bool corridor = tropicalSeason && value(14) < (peakStormSeason ? 0.56f : 0.34f);

        const float spanScale = std::min(worldSizeX, worldSizeZ) / 2000.0f;
        const float direction = corridor
            ? (-1.24f + 0.30f * (value(1) - 0.5f))
            : (0.35f + 0.70f * value(1));
        const float drift = (corridor ? (118.0f + 56.0f * value(2)) : (80.0f + 80.0f * value(2))) * spanScale;
        const float travel = (age - 6.0f) * drift;

        out.id = id;
        out.age = age * static_cast<float>(cohortHours);
        out.windAngle = direction;
        out.tropicalWaveCorridor = corridor;

        const float midX = corridor ? ((-0.05f + 0.24f * (value(3) - 0.5f)) * worldSizeX)
                                    : ((value(3) - 0.5f) * worldSizeX);
        const float midZ = corridor ? ((0.04f + 0.30f * (value(4) - 0.5f)) * worldSizeZ)
                                    : ((value(4) - 0.5f) * worldSizeZ);
        out.x = midX + std::sin(direction) * travel;
        out.z = midZ + std::cos(direction) * travel;
        out.radius = std::min(worldSizeX, worldSizeZ) * (corridor ? (0.20f + 0.15f * value(5))
                                                                  : (0.18f + 0.14f * value(5)));
        out.coverage = (0.48f + 0.50f * value(6)) * life;

        const float moistureChance = corridor ? (peakStormSeason ? 0.84f : 0.72f)
                                              : (wetSeason ? 0.68f : 0.45f);
        const float moisture = value(7) < moistureChance
            ? ((corridor ? 0.48f : 0.32f) + (corridor ? 0.52f : 0.68f) * value(8))
            : 0.0f;

        const float showerPhase = std::fmod(out.age + 24.0f * value(9), 24.0f);
        const float rawShower = smooth(showerPhase / 2.0f) * smooth((12.0f - showerPhase) / 2.5f);
        const float shower = corridor ? std::max(0.42f * life, rawShower) : rawShower;
        out.rain = moisture * life * shower;

        const float instability = value(11);
        const float stormGate = corridor ? (peakStormSeason ? 0.44f : 0.50f) : 0.52f;
        out.storm = (instability > stormGate)
            ? smooth((moisture - 0.38f) / 0.30f) * smooth((instability - stormGate) / 0.28f) * life * shower
            : 0.0f;
        out.mist = smooth((value(10) - 0.52f) / 0.48f) * life;

        const float tradeRidge = (moisture <= 0.0f && value(12) > 0.45f) ? (5.0f + 8.0f * value(13)) * life : 0.0f;
        const float stormSurge = corridor ? (6.5f * out.storm) : 0.0f;
        const float frontGradient = (4.5f + 8.0f * out.coverage + stormSurge) * life * (moisture > 0.0f ? 1.0f : 0.50f);
        out.windBoost = std::max(tradeRidge, frontGradient);
        return true;
    }

    [[nodiscard]] Conditions sample(float x, float z) const noexcept {
        const auto safeClamp = [](float v, float lo, float hi, float fallback) noexcept {
            return std::clamp(std::isfinite(v) ? v : fallback, lo, hi);
        };
        Conditions cur{};
        cur.coverage = safeClamp(current.coverage, 0.0f, 1.0f, 0.45f);
        cur.rain = safeClamp(current.rain, 0.0f, 1.0f, 0.0f);
        cur.speed = safeClamp(current.speed, 0.5f, 40.0f, 10.0f);
        cur.angle = std::isfinite(current.angle) ? current.angle : 0.0f;
        cur.storm = safeClamp(current.storm, 0.0f, 1.0f, 0.0f);
        cur.mist = safeClamp(current.mist, 0.0f, 1.0f, 0.0f);
        Conditions c = cur;
        if (!std::isfinite(x) || !std::isfinite(z) || !std::isfinite(calendarHours)) return c;
        float cloud = 0.08f + 0.12f * cur.coverage;
        float rain = 0.0f;
        float storm = 0.0f;
        float mist = 0.0f;
        float windBoost = 0.0f;
        float windX = 0.15f * std::sin(cur.angle);
        float windZ = 0.15f * std::cos(cur.angle);
        float eyeCalm = 0.0f;

        for (unsigned i = 0; i < frontCount; ++i) {
            Front f;
            if (!front(i, f)) continue;
            const float dx = (x - f.x) / f.radius;
            const float dz = (z - f.z) / f.radius;
            const float dist2 = dx * dx + dz * dz;
            const float kernel = smooth(1.0f - dist2);
            const float cover = f.coverage * kernel;
            cloud = 1.0f - (1.0f - cloud) * (1.0f - cover);
            rain = 1.0f - (1.0f - rain) * (1.0f - f.rain * kernel * kernel);
            storm = std::max(storm, f.storm * kernel * kernel);
            mist = 1.0f - (1.0f - mist) * (1.0f - f.mist * kernel);
            windBoost = std::max(windBoost, f.windBoost * kernel);
            windX += cover * std::sin(f.windAngle);
            windZ += cover * std::cos(f.windAngle);

            // Cyclonic CCW tangential wind + ~18-deg inflow around deep convective storm cores.
            if (f.storm >= 0.35f && dist2 > 1.0e-6f && dist2 < 1.35f) {
                const float r = std::sqrt(dist2);
                const float eyewall = smooth(r / 0.18f) * smooth((1.16f - r) / 0.52f);
                const float swirl = f.storm * eyewall * 1.65f;
                windX += swirl * ((-dz - 0.32f * dx) / r);
                windZ += swirl * ((dx - 0.32f * dz) / r);
                windBoost = std::max(windBoost, f.windBoost * eyewall * (1.0f + 0.35f * f.storm));
                if (f.storm >= 0.65f && r < 0.14f) {
                    eyeCalm = std::max(eyeCalm, (1.0f - smooth(r / 0.14f)) * smooth((f.storm - 0.65f) / 0.25f));
                }
            }
        }

        const auto oro = evaluateOrography(x, z, windX, windZ, std::min(worldSizeX, worldSizeZ));
        if (oro.windwardUplift > 0.0f) {
            cloud = std::clamp(cloud + oro.windwardUplift * (0.10f + 0.18f * cloud), 0.0f, 1.0f);
            if (cloud > 0.28f) {
                rain = std::clamp(rain + oro.windwardUplift * (0.11f * std::max(0.0f, cloud - 0.28f) + 0.24f * rain),
                                  0.0f, 1.0f);
            }
        }
        if (oro.leeShelter > 0.0f || oro.bayMistRetention > 0.0f) {
            const float stormOverride = 1.0f - 0.70f * std::clamp(storm, 0.0f, 1.0f);
            rain *= 1.0f - 0.24f * oro.leeShelter * stormOverride;
            cloud *= 1.0f - 0.12f * oro.leeShelter * stormOverride;
            mist = std::clamp(mist + (0.28f * oro.bayMistRetention + 0.14f * oro.leeShelter) * stormOverride, 0.0f, 1.0f);
        }
        if (eyeCalm > 0.0f) {
            rain *= 1.0f - 0.45f * eyeCalm;
        }

        const float requestBlend = locked ? 1.0f : std::clamp(requestRemaining / 12.0f, 0.0f, 1.0f);
        c.coverage = cloud + (cur.coverage - cloud) * requestBlend;
        c.rain = 1.0f - (1.0f - cur.rain) * (1.0f - rain * (1.0f - requestBlend));
        c.storm = std::max(cur.storm, storm * (1.0f - requestBlend));
        c.mist = mist * (1.0f - requestBlend) + cur.mist * requestBlend;

        const float leeWindDamp = 1.0f - 0.18f * oro.leeShelter * (1.0f - 0.60f * std::clamp(storm, 0.0f, 1.0f)) * (1.0f - requestBlend);
        const float eyeWindDamp = 1.0f - 0.42f * eyeCalm * (1.0f - requestBlend);
        const float baseSpeed = (cur.speed + (windBoost * 0.65f + 16.0f * storm) * (1.0f - requestBlend)) * leeWindDamp * eyeWindDamp;

        // Deterministic multi-period gusting keeps rain slant and wave chop alive.
        const double gustClock = calendarHours * 350.0;
        const float phaseA = static_cast<float>(std::fmod(gustClock * 0.085 + double(x) * 0.004 + double(climateSeed & 255u) * 0.13, 6.28318530718));
        const float phaseB = static_cast<float>(std::fmod(gustClock * 0.213 - double(z) * 0.005 + double((climateSeed >> 8) & 255u) * 0.17, 6.28318530718));
        const float gustWave = 0.62f * std::sin(phaseA) + 0.38f * std::sin(phaseB);
        const float gustScale = (0.08f + 0.10f * c.storm + 0.05f * c.coverage) * (locked && requestedWind <= 0.01f ? 0.0f : 1.0f);
        c.speed = std::clamp(baseSpeed * (1.0f + gustWave * gustScale), 0.5f, 40.0f);

        const float direction = std::atan2(windX, windZ);
        c.angle = direction + std::remainder(cur.angle - direction, 6.2831853f) * requestBlend + gustWave * (0.055f + 0.05f * c.storm);
        return c;
    }

    [[nodiscard]] Conditions local() const noexcept { return sample(mapX, mapZ); }

    float random() noexcept {
        if (seed == 0u) seed = 1u;
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        return float(seed >> 8) / 16777216.0f;
    }

    void nextFront() {
        from = current;
        elapsed = 0.0f;
        duration = 240.0f + random() * 480.0f;
        to.coverage = 0.18f + random() * 0.80f;
        to.rain = 0.0f;
        to.storm = 0.0f;
        to.speed = 3.0f + random() * 17.5f;
        to.angle = current.angle + (random() - 0.5f) * 1.4f;
    }

    void initialize(uint32_t value, unsigned season) {
        seed = value ? value : 1;
        climateSeed = seed;
        month = season;
        current.angle = random() * 6.2831853f;
        current.speed = 7.0f + random() * 8.0f;
        seaWind = current.speed;
        swellEnergy = std::clamp((seaWind - 8.0f) / 20.0f, 0.0f, 1.0f);
        from = to = current;
        nextFront();
    }

    float seaWindState() const { return seaWind; }
    float seaSwellState() const { return swellEnergy; }

    void request(float rain, float storm, float wind, float seconds, bool waterspout, bool lock) noexcept {
        const float safeRain = std::isfinite(rain) ? std::clamp(rain, 0.0f, 1.0f) : 0.0f;
        const float safeStorm = std::isfinite(storm) ? std::clamp(storm, 0.0f, 1.0f) : 0.0f;
        const float safeWind = std::isfinite(wind) ? std::clamp(wind, 0.0f, 40.0f) : 10.0f;
        const float safeSec = std::isfinite(seconds) ? seconds : 0.0f;
        const bool snap = safeSec < 0.0f;
        requestedRain = safeRain;
        requestedStorm = safeStorm;
        requestedWind = safeWind;
        requestRemaining = snap ? 0.0f : std::max(0.0f, safeSec);
        locked = lock;
        requestedWaterspout = waterspout;
        waterspoutEmitted = false;
        if (snap) {
            current.rain = requestedRain;
            current.storm = requestedStorm;
            current.speed = requestedWind;
            current.coverage = (requestedStorm > 0.0f || requestedRain > 0.0f)
                ? std::clamp(0.55f + std::max(requestedRain, requestedStorm) * 0.42f, 0.0f, 1.0f)
                : 0.30f;
            seaWind = requestedWind;
            swellEnergy = std::max(requestedStorm, std::clamp((requestedWind - 8.0f) / 20.0f, 0.0f, 1.0f));
            from = to = current;
        }
    }

    void release() noexcept {
        locked = false;
        requestRemaining = 0.0f;
        requestedWaterspout = false;
    }

    void advanceFront(float hours) noexcept {
        if (!std::isfinite(hours) || hours == 0.0f) return;
        const float clampedHours = std::clamp(hours, -240.0f, 240.0f);
        if (!std::isfinite(calendarHours)) calendarHours = 0.0;
        calendarHours += double(clampedHours);
        if (!std::isfinite(elapsed) || elapsed < 0.0f) elapsed = 0.0f;
        if (!std::isfinite(duration) || duration < 1.0f) duration = 300.0f;
        elapsed += std::abs(clampedHours) * 180.0f;
        unsigned guard = 0;
        while (elapsed >= duration && guard < 256u) {
            const float remainder = elapsed - duration;
            nextFront();
            elapsed = remainder;
            ++guard;
        }
        if (elapsed >= duration) elapsed = std::fmod(elapsed, std::max(duration, 1.0f));
    }

    void advanceHours(float hours) noexcept {
        if (!std::isfinite(hours) || hours <= 0.0f) return;
        const float clampedHours = std::min(hours, 240.0f);
        if (!std::isfinite(calendarHours)) calendarHours = 0.0;
        calendarHours += double(clampedHours);
        double remaining = double(clampedHours) * 350.0;
        while (remaining > 0.0) {
            const float step = static_cast<float>(std::min(remaining, 1.0));
            updateStep(step);
            remaining -= step;
        }
    }

    bool lightning() {
        const auto c = local();
        if (c.rain < 0.35f || c.storm < 0.15f || lightningRemaining > 0.0f) return false;
        lightningRemaining = 4.0f + random() * 16.0f;
        return true;
    }

    bool waterspout() {
        if (!requestedWaterspout || waterspoutEmitted || current.storm < 0.5f) return false;
        waterspoutEmitted = true;
        return true;
    }

    template <class Attributes>
    void save(Attributes *a) const {
        if (!a) return;
        a->SetAttributeUseDword("version", 1);
        a->SetAttributeUseDword("seed", seed);
        a->SetAttributeUseDword("climateSeed", climateSeed);
        a->SetAttributeUseFloat("worldSizeX", worldSizeX);
        a->SetAttributeUseFloat("worldSizeZ", worldSizeZ);
        a->SetAttributeUseDword("month", month);
        a->SetAttributeUseFloat("elapsed", elapsed);
        a->SetAttributeUseFloat("duration", duration);
        a->SetAttributeUseFloat("remaining", requestRemaining);
        a->SetAttributeUseFloat("lightning", lightningRemaining);
        a->SetAttributeUseFloat("rain", requestedRain);
        a->SetAttributeUseFloat("storm", requestedStorm);
        a->SetAttributeUseFloat("wind", requestedWind);
        a->SetAttributeUseFloat("seaWind", seaWind);
        a->SetAttributeUseFloat("swellEnergy", swellEnergy);
        a->SetAttributeUseDword("locked", locked);
        a->SetAttributeUseDword("waterspout", requestedWaterspout);
        a->SetAttributeUseDword("emitted", waterspoutEmitted);
        saveConditions(a->VerifyAttributeClass("from"), from);
        saveConditions(a->VerifyAttributeClass("to"), to);
        saveConditions(a->VerifyAttributeClass("current"), current);
    }

    template <class Attributes>
    bool load(Attributes *a) {
        if (!a || a->GetAttributeAsDword("version") != 1) return false;
        seed = a->GetAttributeAsDword("seed", 1);
        if (!seed) seed = 1;
        climateSeed = a->GetAttributeAsDword("climateSeed", seed);
        if (!climateSeed) climateSeed = seed;
        setWorldSize(a->GetAttributeAsFloat("worldSizeX", 2000.0f), a->GetAttributeAsFloat("worldSizeZ", 2000.0f));
        month = a->GetAttributeAsDword("month", 1);
        const auto finiteOr = [](float v, float def) noexcept { return std::isfinite(v) ? v : def; };
        elapsed = std::max(0.0f, finiteOr(a->GetAttributeAsFloat("elapsed"), 0.0f));
        duration = std::max(1.0f, finiteOr(a->GetAttributeAsFloat("duration", 300.0f), 300.0f));
        requestRemaining = std::max(0.0f, finiteOr(a->GetAttributeAsFloat("remaining"), 0.0f));
        lightningRemaining = std::max(0.0f, finiteOr(a->GetAttributeAsFloat("lightning", 15.0f), 15.0f));
        requestedRain = std::clamp(finiteOr(a->GetAttributeAsFloat("rain"), 0.0f), 0.0f, 1.0f);
        requestedStorm = std::clamp(finiteOr(a->GetAttributeAsFloat("storm"), 0.0f), 0.0f, 1.0f);
        requestedWind = std::clamp(finiteOr(a->GetAttributeAsFloat("wind"), 0.0f), 0.0f, 40.0f);
        locked = a->GetAttributeAsDword("locked") != 0;
        requestedWaterspout = a->GetAttributeAsDword("waterspout") != 0;
        waterspoutEmitted = a->GetAttributeAsDword("emitted") != 0;
        from = loadConditions(a->GetAttributeClass("from"));
        to = loadConditions(a->GetAttributeClass("to"));
        current = loadConditions(a->GetAttributeClass("current"));
        seaWind = std::clamp(finiteOr(a->GetAttributeAsFloat("seaWind", current.speed), current.speed), 0.5f, 40.0f);
        swellEnergy = std::clamp(
            finiteOr(a->GetAttributeAsFloat("swellEnergy", std::max(current.storm, std::clamp((seaWind - 8.0f) / 20.0f, 0.0f, 1.0f))), 0.0f),
            0.0f, 1.0f);
        return true;
    }

  private:
    static float smooth(float value) {
        const float t = std::clamp(value, 0.0f, 1.0f);
        return t * t * (3.0f - 2.0f * t);
    }

    void updateStep(float dt) {
        elapsed += dt;
        if (elapsed >= duration) {
            const float remainder = elapsed - duration;
            nextFront();
            elapsed = remainder;
        }
        const float t = std::clamp(elapsed / duration, 0.0f, 1.0f);
        const float blend = t * t * (3.0f - 2.0f * t);
        Conditions target{};
        target.coverage = from.coverage + (to.coverage - from.coverage) * blend;
        target.rain = 0.0f;
        target.speed = from.speed + (to.speed - from.speed) * blend;
        target.angle = from.angle + std::remainder(to.angle - from.angle, 6.2831853f) * blend;
        target.storm = 0.0f;
        if (locked || requestRemaining > 0.0f) {
            target.rain = requestedRain;
            target.storm = requestedStorm;
            target.speed = requestedWind;
            target.coverage = std::max(target.coverage, 0.55f + requestedRain * 0.42f);
            if (!locked) requestRemaining = std::max(0.0f, requestRemaining - dt);
        }
        if (!locked && requestRemaining <= 0.0f) requestedWaterspout = false;
        const float a = 1.0f - std::exp(-dt / 12.0f);
        current.coverage += (target.coverage - current.coverage) * a;
        current.rain += (target.rain - current.rain) * a;
        current.speed += (target.speed - current.speed) * a;
        current.angle += std::remainder(target.angle - current.angle, 6.2831853f) * a;
        current.storm += (target.storm - current.storm) * a;

        const auto c = local();
        const float windTau = c.speed > seaWind ? 18.0f : 70.0f;
        seaWind += (c.speed - seaWind) * (1.0f - std::exp(-dt / windTau));
        const float swellTarget = std::clamp(std::max(c.storm, (c.speed - 8.0f) / 20.0f), 0.0f, 1.0f);
        const float swellTau = swellTarget > swellEnergy ? 28.0f : 140.0f;
        swellEnergy += (swellTarget - swellEnergy) * (1.0f - std::exp(-dt / swellTau));
    }

    template <class Attributes>
    static void saveConditions(Attributes *a, const Conditions &c) {
        if (!a) return;
        a->SetAttributeUseFloat("coverage", c.coverage);
        a->SetAttributeUseFloat("rain", c.rain);
        a->SetAttributeUseFloat("speed", c.speed);
        a->SetAttributeUseFloat("angle", c.angle);
        a->SetAttributeUseFloat("storm", c.storm);
        a->SetAttributeUseFloat("mist", c.mist);
    }

    template <class Attributes>
    static Conditions loadConditions(Attributes *a) {
        if (!a) return {};
        return {a->GetAttributeAsFloat("coverage", 0.45f), a->GetAttributeAsFloat("rain"),
                a->GetAttributeAsFloat("speed", 10.0f), a->GetAttributeAsFloat("angle"),
                a->GetAttributeAsFloat("storm"), a->GetAttributeAsFloat("mist", 0.0f)};
    }
};

} // namespace shockwave::weather

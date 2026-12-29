#pragma once

#include "weather_engine.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace shockwave::atmosphere {

struct Vec2 {
    float x = 0.0f;
    float y = 0.0f;
};

struct Vec3 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;

    Vec3 operator+(const Vec3 &o) const { return {x + o.x, y + o.y, z + o.z}; }
    Vec3 operator-(const Vec3 &o) const { return {x - o.x, y - o.y, z - o.z}; }
    Vec3 operator*(float s) const { return {x * s, y * s, z * s}; }
    Vec3 operator*(const Vec3 &o) const { return {x * o.x, y * o.y, z * o.z}; }
};

struct Vec4 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;
    float w = 0.0f;
};

inline Vec3 maxVec3(const Vec3 &a, float lo) {
    return {std::max(a.x, lo), std::max(a.y, lo), std::max(a.z, lo)};
}

inline Vec3 clampVec3(const Vec3 &a, float lo, float hi) {
    return {std::clamp(a.x, lo, hi), std::clamp(a.y, lo, hi), std::clamp(a.z, lo, hi)};
}

inline Vec3 normalizeVec3(const Vec3 &v) {
    const float len2 = v.x * v.x + v.y * v.y + v.z * v.z;
    if (!(len2 > 1.0e-12f)) return {0.0f, 1.0f, 0.0f};
    const float inv = 1.0f / std::sqrt(len2);
    return {v.x * inv, v.y * inv, v.z * inv};
}

// Rayleigh sea-level molecular extinction (m^-1) for RGB channels.
inline constexpr Vec3 molecularExtinction() {
    return {5.8e-6f, 13.5e-6f, 33.1e-6f};
}

// Native weather density spans 5e-6 (clear) to 45e-6 (rain). At 10 km the green
// channel transmits ~65% (clear) and ~6% (heavy rain) respectively.
inline float marineAerosol(float density) {
    return (std::isfinite(density) && density > 0.0f) ? density * 6.0f : 0.0f;
}

// Mean sea-spray aerosol extinction along a view segment with (1 + h/H)^-2 scale height.
// Rain mixes droplets higher into the marine boundary layer.
inline float marineColumn(float aerosol, float eyeY, float endY) {
    const float rain = std::clamp((aerosol - 30.0e-6f) / 240.0e-6f, 0.0f, 1.0f);
    const float scaleH = 200.0f + (420.0f - 200.0f) * rain;
    const float marine = (scaleH * scaleH) / ((scaleH + std::max(eyeY, 0.0f)) * (scaleH + std::max(endY, 0.0f)));
    const float mixedWeight = 0.40f + (0.75f - 0.40f) * rain;
    return aerosol * (marine + (1.0f - marine) * mixedWeight);
}

// Spectral RGB transmission through Rayleigh air + marine aerosol column.
inline Vec3 spectralTransmission(float distanceM, float aerosol, float eyeY, float endY,
                                 bool squaredFalloff = false) {
    if (!(distanceM > 0.0f) || !std::isfinite(distanceM)) return {1.0f, 1.0f, 1.0f};
    const float col = marineColumn(std::max(0.0f, aerosol), eyeY, endY);
    const Vec3 mol = molecularExtinction();
    const Vec3 tau = {(mol.x + col) * distanceM, (mol.y + col) * distanceM, (mol.z + col) * distanceM};
    if (squaredFalloff) {
        return {std::exp(-tau.x * tau.x), std::exp(-tau.y * tau.y), std::exp(-tau.z * tau.z)};
    }
    return {std::exp(-tau.x), std::exp(-tau.y), std::exp(-tau.z)};
}

// Linear-light aerial perspective blend in gamma or linear scene space.
inline Vec3 throughAir(const Vec3 &color, const Vec3 &air, const Vec3 &transmission,
                       bool gammaTransport = true) {
    if (gammaTransport) {
        const auto mixSqrt = [](float c, float a, float t) {
            const float val = a * a + (c * c - a * a) * std::clamp(t, 0.0f, 1.0f);
            return std::sqrt(std::max(val, 0.0f));
        };
        return {mixSqrt(color.x, air.x, transmission.x),
                mixSqrt(color.y, air.y, transmission.y),
                mixSqrt(color.z, air.z, transmission.z)};
    }
    const auto lerp = [](float a, float b, float t) { return a + (b - a) * std::clamp(t, 0.0f, 1.0f); };
    return {lerp(air.x, color.x, transmission.x),
            lerp(air.y, color.y, transmission.y),
            lerp(air.z, color.z, transmission.z)};
}

// First-order spherical harmonic Lambert irradiance, already divided by pi.
inline Vec3 skyIrradiance(const Vec3 &normal, const std::array<Vec4, 4> &sh) {
    return maxVec3({
        sh[0].x + sh[1].x * normal.x + sh[2].x * normal.y + sh[3].x * normal.z,
        sh[0].y + sh[1].y * normal.x + sh[2].y * normal.y + sh[3].y * normal.z,
        sh[0].z + sh[1].z * normal.x + sh[2].z * normal.y + sh[3].z * normal.z,
    }, 0.0f);
}

// Preserve baked black ambient colors while lifting untagged zero-ambient geometry to diffuse.
inline Vec3 skyReflectance(const Vec3 &ambient, const Vec3 &diffuse, bool fromColor,
                           const std::array<Vec4, 4> &sh) {
    if (sh[0].w > 0.0f && !fromColor && ambient.x == 0.0f && ambient.y == 0.0f && ambient.z == 0.0f) {
        return diffuse;
    }
    return ambient;
}

inline float wrapSkyHour(float hour) {
    if (!std::isfinite(hour)) return 12.0f;
    hour = std::fmod(hour, 24.0f);
    return hour < 0.0f ? hour + 24.0f : hour;
}

inline float finiteSkyClamp(float value, float fallback, float low, float high) {
    return std::clamp(std::isfinite(value) ? value : fallback, low, high);
}

inline Vec3 sunDirection(float hour) {
    constexpr float tau = 6.2831853071795864769f;
    const float angle = (wrapSkyHour(hour) - 6.0f) * (tau / 24.0f);
    return normalizeVec3({std::cos(angle) * 0.32f, std::sin(angle), std::cos(angle) * 0.9474f});
}

inline Vec2 advanceCloudPhase(Vec2 phase, float windAngleRadians, float windSpeed, float deltaSeconds) {
    const float angle = std::isfinite(windAngleRadians) ? windAngleRadians : 0.0f;
    const float speed = finiteSkyClamp(windSpeed, 0.0f, 0.0f, 40.0f);
    const float dt = std::max(0.0f, std::isfinite(deltaSeconds) ? deltaSeconds : 0.0f);
    return {phase.x + std::cos(angle) * speed * dt, phase.y + std::sin(angle) * speed * dt};
}

struct DynamicSkyTemporal {
    float coverage = 0.38f;
    float density = 0.55f;

    void update(float targetCoverage, float targetDensity, float deltaSeconds) {
        const float dt = finiteSkyClamp(deltaSeconds, 0.0f, 0.0f, 0.1f);
        const auto approach = [dt](float current, float target) {
            target = finiteSkyClamp(target, current, 0.0f, 1.0f);
            // Storm fronts build visibly faster than clear weather recovers.
            const float timeConstant = target > current ? 4.0f : 8.0f;
            const float alpha = 1.0f - std::exp(-dt / timeConstant);
            return current + (target - current) * alpha;
        };
        coverage = approach(coverage, targetCoverage);
        density = approach(density, targetDensity);
    }
};

// Analytic twilight/storm sky irradiance SH bands derived from sun elevation and weather state.
inline std::array<Vec4, 4> evaluateSkyIrradianceSH(const Vec3 &sunDir, const weather::Conditions &cond) {
    const Vec3 sun = normalizeVec3(sunDir);
    const float day = std::clamp((sun.y + 0.08f) / 0.38f, 0.0f, 1.0f);
    const float twilight = std::exp(-std::pow((sun.y - 0.05f) / 0.14f, 2.0f));
    const float stormDamp = 1.0f - 0.55f * std::clamp(cond.storm, 0.0f, 1.0f);
    const float rainDamp = 1.0f - 0.32f * std::clamp(cond.rain, 0.0f, 1.0f);
    const float overcast = std::clamp(cond.coverage, 0.0f, 1.0f);

    const float lum = (0.08f + 0.82f * day) * stormDamp * rainDamp;
    const Vec3 base = {
        lum * (0.28f + 0.22f * twilight + 0.10f * overcast),
        lum * (0.34f + 0.08f * twilight + 0.12f * overcast),
        lum * (0.46f - 0.08f * twilight + 0.14f * overcast),
    };
    const float dirGain = (1.0f - 0.65f * overcast) * lum * 0.35f;
    return {{
        {base.x, base.y, base.z, 1.0f},
        {sun.x * dirGain, sun.x * dirGain * 0.9f, sun.x * dirGain * 0.8f, 0.0f},
        {0.18f * lum, 0.22f * lum, 0.28f * lum, 0.0f},
        {sun.z * dirGain, sun.z * dirGain * 0.9f, sun.z * dirGain * 0.8f, 0.0f},
    }};
}

// Distance fog parameters directly coupled to weather::Conditions.
struct FogState {
    float fogDensity = 0.000005f;
    float aerosolExtinction = 0.000030f;
    float rainFactor = 0.0f;
    float stormFactor = 0.0f;
    Vec3 horizonColor{0.068f, 0.098f, 0.138f};
};

inline FogState fromWeather(const weather::Conditions &cond, float visibilityScale = 1.0f) {
    const float scale = std::clamp(std::isfinite(visibilityScale) ? visibilityScale : 1.0f, 0.1f, 10.0f);
    const float baseDens = cond.fogDensity() * scale;
    const float aerosol = marineAerosol(baseDens);
    const float storm = std::clamp(cond.storm, 0.0f, 1.0f);
    const float rain = std::clamp(cond.rain, 0.0f, 1.0f);
    const float mist = std::clamp(cond.mist, 0.0f, 1.0f);
    const float dim = 1.0f - 0.38f * storm - 0.18f * rain;
    const Vec3 horizon = clampVec3({
        (0.068f + 0.055f * mist + 0.025f * rain) * dim,
        (0.098f + 0.062f * mist + 0.030f * rain) * dim,
        (0.138f + 0.068f * mist + 0.032f * rain) * dim,
    }, 0.01f, 0.85f);
    return {baseDens, aerosol, rain, storm, horizon};
}

} // namespace shockwave::atmosphere

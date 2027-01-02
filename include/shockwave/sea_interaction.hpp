#pragma once

#include "land_interaction.hpp"
#include "sea_impact_wave.hpp"
#include "sea_nuclear_wave.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace shockwave::sea {

using shockwave::ObstacleObb;
using shockwave::DiffractionSample;
using shockwave::evaluateObstacleDiffraction;

struct Vec3 {
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;
};

// Portable water-entry / blast-splash parameters decoupled from game-engine entity types.
struct BlastSplashParams {
    Vec3 impact{};
    float radius = 14.0f;
    float bombMultiplier = 24.0f;
    uint32_t damageWarhead = 1u;
    int32_t owner = -1;
    uint32_t epoch = 0;
    bool allowOwner = true;
    bool interceptedEvent = true;
    bool cumulative = false;
    bool kinetic = false;
    bool thermobaric = false;
    bool heavyShove = false;
    bool allowIgnite = false;
    bool unsplitClusterHE = false;
    bool isCluster = false;
    uint64_t directHitId = 0;
    Vec3 incomingStepAxis{};
};

struct SeaSurfaceSample {
    float dx = 0.0f;
    float dy = 0.0f;
    float dz = 0.0f;
    float slopeX = 0.0f;
    float slopeZ = 0.0f;
    float foam = 0.0f;
    float load = 0.0f;
    float steepness = 0.0f;
    float wakeFoam = 0.0f;
    float splashFoam = 0.0f;
    float pressureFoam = 0.0f;

    [[nodiscard]] Vec3 normal() const noexcept {
        if (!std::isfinite(slopeX) || !std::isfinite(slopeZ)) return {0.0f, 1.0f, 0.0f};
        const float nx = -slopeX;
        const float ny = 1.0f;
        const float nz = -slopeZ;
        const float inv = 1.0f / std::sqrt(nx * nx + ny * ny + nz * nz);
        return {nx * inv, ny * inv, nz * inv};
    }
};

// 8-wave incommensurate wind-fan trochoidal Gerstner storm spectrum with Jacobian crest compression foam.
struct GerstnerWave {
    float nx = 0.0f;
    float nz = 0.0f;
    float k = 0.0f;
    float omega = 0.0f;
    float amp = 0.0f;
    float qi = 0.0f;
    float phase = 0.0f;
};

inline const std::array<GerstnerWave, 8> &defaultGerstnerSpectrum() {
    static const std::array<GerstnerWave, 8> waves = [] {
        struct Spec {
            float dx, dz, lambda, amp, q, phase;
        };
        static constexpr Spec specs[8] = {
            {0.5878f, 0.8090f, 134.7f, 0.86f, 0.42f, 0.41f},
            {0.3173f, 0.9483f,  97.3f, 0.62f, 0.44f, 2.17f},
            {0.8090f, 0.5878f,  71.9f, 0.48f, 0.45f, 4.39f},
            {0.0262f, 0.9997f,  53.6f, 0.34f, 0.44f, 1.63f},
            {0.9426f, 0.3338f,  40.9f, 0.26f, 0.42f, 5.28f},
            {0.4617f, 0.8870f,  31.3f, 0.19f, 0.38f, 3.47f},
            {-0.4384f, 0.8988f, 23.9f, 0.13f, 0.34f, 0.94f},
            {0.7254f, 0.6884f,  18.3f, 0.09f, 0.30f, 2.83f},
        };
        constexpr float g = 9.81f;
        constexpr float twoPi = 6.2831853071795864769f;
        std::array<GerstnerWave, 8> out{};
        for (size_t i = 0; i < 8; ++i) {
            const float len = std::hypot(specs[i].dx, specs[i].dz);
            const float nx = specs[i].dx / len;
            const float nz = specs[i].dz / len;
            const float k = twoPi / specs[i].lambda;
            const float omega = 0.58f * std::sqrt(g * k);
            out[i] = {nx, nz, k, omega, specs[i].amp,
                      specs[i].q / (k * specs[i].amp * 8.0f * 0.55f), specs[i].phase};
        }
        return out;
    }();
    return waves;
}

[[nodiscard]] inline SeaSurfaceSample evaluateGerstnerOcean(float x, float z, float timeSec,
                                                            float windSpeed = 12.0f, float fade = 1.0f) noexcept {
    SeaSurfaceSample out{};
    if (!std::isfinite(x) || !std::isfinite(z) || !std::isfinite(timeSec) ||
        !std::isfinite(windSpeed) || !std::isfinite(fade) || fade <= 0.001f) return out;
    const auto s01 = [](float edge0, float edge1, float v) noexcept {
        const float t = std::clamp((v - edge0) / (edge1 - edge0), 0.0f, 1.0f);
        return t * t * (3.0f - 2.0f * t);
    };

    const float windNorm = std::clamp(windSpeed / 12.0f, 0.35f, 2.0f);
    const float ampScale = (0.72f + 0.38f * windNorm) * fade;
    const float speedScale = 0.85f + 0.22f * windNorm;

    float dXdx = 1.0f, dXdz = 0.0f, dZdz = 1.0f;
    float dYdx = 0.0f, dYdz = 0.0f;
    float crestSum = 0.0f;

    const auto &waves = defaultGerstnerSpectrum();
    for (const auto &w : waves) {
        const float amp = w.amp * ampScale;
        const float q = std::min(w.qi * 0.65f, 0.85f / (w.k * std::max(amp, 0.05f) * 8.0f * 0.42f));
        const float phase = w.k * (w.nx * x + w.nz * z) - w.omega * speedScale * timeSec + w.phase;
        const float c = std::cos(phase);
        const float s = std::sin(phase);
        const float qA = q * amp;
        const float wA = w.k * amp;

        out.dx += qA * w.nx * c;
        out.dz += qA * w.nz * c;
        out.dy += amp * s;

        const float sTerm = q * wA * s;
        dXdx -= w.nx * w.nx * sTerm;
        dXdz -= w.nx * w.nz * sTerm;
        dZdz -= w.nz * w.nz * sTerm;

        const float cTerm = wA * c;
        dYdx += w.nx * cTerm;
        dYdz += w.nz * cTerm;

        if (s > 0.35f) crestSum += (s - 0.35f) * amp;
    }

    const float jacobian = dXdx * dZdz - dXdz * dXdz;
    const float compression = std::clamp((0.92f - jacobian) * 1.45f, 0.0f, 1.0f);
    out.steepness = std::clamp(crestSum * 0.62f + compression * 0.72f, 0.0f, 1.0f);
    const float invJac = 1.0f / std::max(0.45f, jacobian);
    out.slopeX = std::clamp(dYdx * invJac * 0.82f, -1.1f, 1.1f);
    out.slopeZ = std::clamp(dYdz * invJac * 0.82f, -1.1f, 1.1f);
    out.foam = std::clamp(s01(0.32f, 0.78f, compression + crestSum * 0.28f) * fade * (0.45f + 0.55f * windNorm),
                          0.0f, 0.88f);
    out.load = out.steepness * 0.28f;
    return out;
}

// Ship hull waterline contact foam collar + Kelvin V-wake (sin(theta) = 1/3 => ~19.47 deg half-angle).
struct HullWakeSource {
    float x = 0.0f;
    float z = 0.0f;
    float headingRad = 0.0f;
    float halfLength = 32.0f;
    float halfBeam = 6.2f;
    float speedMps = 9.0f;
};

struct WakeSample {
    float height = 0.0f;
    float slopeX = 0.0f;
    float slopeZ = 0.0f;
    float foam = 0.0f;
};

[[nodiscard]] inline WakeSample evaluateKelvinWake(const HullWakeSource &hull, float x, float z, float timeSec) noexcept {
    WakeSample out{};
    if (!std::isfinite(hull.x) || !std::isfinite(hull.z) || !std::isfinite(hull.headingRad) ||
        !std::isfinite(hull.halfLength) || !std::isfinite(hull.halfBeam) || !std::isfinite(hull.speedMps) ||
        !std::isfinite(x) || !std::isfinite(z) || !std::isfinite(timeSec)) {
        return out;
    }
    const float speed = std::clamp(hull.speedMps, 0.0f, 30.0f);
    if (speed <= 0.1f) return out;

    const float fx = std::sin(hull.headingRad);
    const float fz = std::cos(hull.headingRad);
    const float rx = std::cos(hull.headingRad);
    const float rz = -std::sin(hull.headingRad);

    const float dx = x - hull.x;
    const float dz = z - hull.z;
    const float along = dx * fx + dz * fz; // + = ahead of midships, - = astern
    const float across = dx * rx + dz * rz;
    const float absAcross = std::abs(across);

    // 1. Waterline contact collar hugging the elliptical hull contour.
    const float ex = across / std::max(hull.halfBeam * 1.15f, 1.0f);
    const float ez = along / std::max(hull.halfLength * 1.06f, 1.0f);
    const float ell = std::sqrt(ex * ex + ez * ez);
    if (ell > 0.72f && ell < 1.55f) {
        const float ring = std::exp(-std::pow((ell - 1.0f) / 0.24f, 2.0f));
        const float bowBias = 0.72f + 0.35f * std::clamp(ez, 0.0f, 1.0f);
        out.foam = std::max(out.foam, ring * bowBias * 0.78f);
    }

    // 2. Classic Kelvin V-wake arms trailing from bow and stern (half-angle ~19.47 deg, tan ~= 0.35355).
    const float aftDist = hull.halfLength * 0.88f - along;
    if (aftDist > 0.0f && aftDist < 240.0f) {
        constexpr float kelvinTan = 0.35355339f; // tan(asin(1/3))
        const float armCenter = hull.halfBeam * 0.55f + aftDist * kelvinTan;
        const float armWidth = 2.6f + aftDist * 0.072f;
        const float fade = std::exp(-aftDist / 135.0f) * std::clamp(speed / 9.0f, 0.15f, 1.25f);
        const float armDist = (absAcross - armCenter) / armWidth;
        const float armEnv = std::exp(-armDist * armDist);

        const float wavePhase = aftDist * 0.42f - timeSec * (2.6f + speed * 0.22f);
        const float cuspH = armEnv * (0.36f + 0.28f * std::cos(wavePhase)) * fade;
        const float dCuspAcross = cuspH * (-2.0f * armDist / armWidth) * (across >= 0.0f ? 1.0f : -1.0f);

        // Turbulent bubbly propeller wash inside the V directly astern.
        const float sternDist = -hull.halfLength * 0.85f - along;
        float sternFoam = 0.0f;
        if (sternDist > 0.0f && sternDist < 180.0f) {
            const float propW = hull.halfBeam * (0.58f + sternDist * 0.018f);
            const float propEnv = std::exp(-std::pow(absAcross / propW, 2.0f));
            sternFoam = propEnv * std::exp(-sternDist / 95.0f) * 0.72f * std::clamp(speed / 9.0f, 0.15f, 1.25f);
        }

        out.height = cuspH;
        out.slopeX = dCuspAcross * rx;
        out.slopeZ = dCuspAcross * rz;
        out.foam = std::max({out.foam, armEnv * fade * 0.76f, sternFoam});
    }
    return out;
}

// Allocation-free water-entry splash crown ring buffer driven by BlastSplashParams.
struct SplashCrown {
    float x = 0.0f;
    float z = 0.0f;
    float age = 0.0f;
    float lifetime = 2.4f;
    float radius = 12.0f;
    float peakHeight = 4.5f;
    float strength = 1.0f;
    bool active = false;
};

struct SplashCrownSample {
    float height = 0.0f;
    float slopeX = 0.0f;
    float slopeZ = 0.0f;
    float foam = 0.0f;
    float sprayDensity = 0.0f;
};

class SplashCrownSystem {
    static constexpr size_t capacity = 12;
    std::array<SplashCrown, capacity> crowns{};

  public:
    void clear() {
        for (auto &c : crowns) c.active = false;
    }

    void trigger(const BlastSplashParams &params) noexcept {
        if (!std::isfinite(params.impact.x) || !std::isfinite(params.impact.z)) return;
        size_t slot = 0;
        float oldestAge = -1.0f;
        for (size_t i = 0; i < capacity; ++i) {
            if (!crowns[i].active) {
                slot = i;
                break;
            }
            if (crowns[i].age > oldestAge) {
                oldestAge = crowns[i].age;
                slot = i;
            }
        }
        const float rawR = std::isfinite(params.radius) ? params.radius : 14.0f;
        const float r = std::clamp(rawR, 3.0f, 180.0f);
        const float mult = params.cumulative ? 1.55f : (params.thermobaric ? 1.35f : (params.kinetic ? 1.15f : 1.0f));
        crowns[slot] = {
            params.impact.x,
            params.impact.z,
            0.0f,
            std::clamp(1.6f + r * 0.05f, 1.8f, 4.2f),
            std::clamp(r * 0.68f, 5.5f, 38.0f),
            std::clamp(std::sqrt(r) * 1.45f * mult, 2.2f, 18.0f),
            mult,
            true,
        };
    }

    void advance(float seconds) noexcept {
        if (!(seconds > 0.0f) || !std::isfinite(seconds)) return;
        for (auto &c : crowns) {
            if (!c.active) continue;
            c.age += seconds;
            if (c.age >= c.lifetime) c.active = false;
        }
    }

    [[nodiscard]] bool active() const noexcept {
        for (const auto &c : crowns) {
            if (c.active) return true;
        }
        return false;
    }

    [[nodiscard]] SplashCrownSample evaluate(float x, float z) const noexcept {
        SplashCrownSample out{};
        if (!std::isfinite(x) || !std::isfinite(z)) return out;
        for (const auto &c : crowns) {
            if (!c.active) continue;
            const float dx = x - c.x;
            const float dz = z - c.z;
            const float t = c.age / c.lifetime;
            const float ringR = c.radius * (0.35f + 1.05f * std::sqrt(t));
            const float thick = std::max(2.2f, c.radius * (0.28f + 0.16f * t));
            const float maxR = ringR + thick * 2.2f;
            if (dx * dx + dz * dz > maxR * maxR) continue;

            const float dist = std::sqrt(dx * dx + dz * dz);
            const float inv = dist > 0.001f ? 1.0f / dist : 0.0f;
            const float nx = dist > 0.001f ? dx * inv : 1.0f;
            const float nz = dist > 0.001f ? dz * inv : 0.0f;

            const float q = (dist - ringR) / thick;
            const float envTime = std::clamp(c.age / 0.08f, 0.0f, 1.0f) * std::pow(1.0f - t, 1.45f);
            const float crown = std::exp(-q * q);
            const float h = c.peakHeight * 0.42f * crown * envTime;
            const float dH = h * (-2.0f * q / thick);

            // Inner depression right as object punches through waterline.
            float cavity = 0.0f;
            if (dist < ringR * 0.92f) {
                const float cq = dist / std::max(ringR * 0.92f, 1.0f);
                const float rim = 1.0f - cq * cq;
                cavity = -c.peakHeight * 0.28f * rim * rim * envTime * (1.0f - t);
            }

            out.height += h + cavity;
            out.slopeX += dH * nx;
            out.slopeZ += dH * nz;
            out.foam = std::max(out.foam, std::clamp(crown * envTime * 1.15f, 0.0f, 1.0f));
            out.sprayDensity = std::max(out.sprayDensity, crown * envTime * c.strength);
        }
        return out;
    }
};

// Shockwave pressure-front water depression and capillary spray rim where the Mach dome skims sea level.
struct PressureWaterResponse {
    float height = 0.0f;
    float slopeX = 0.0f;
    float slopeZ = 0.0f;
    float foam = 0.0f;
};

[[nodiscard]] inline PressureWaterResponse evaluatePressureWaterResponse(float originX, float originZ,
                                                                         float frontRadius, float width,
                                                                         float strength, float x, float z) noexcept {
    PressureWaterResponse out{};
    if (!std::isfinite(originX) || !std::isfinite(originZ) || !std::isfinite(frontRadius) ||
        !std::isfinite(width) || !std::isfinite(strength) || !std::isfinite(x) || !std::isfinite(z)) {
        return out;
    }
    if (!(frontRadius > 0.5f) || !(width > 0.5f) || !(strength > 0.001f)) return out;
    const float dx = x - originX;
    const float dz = z - originZ;
    const float outer = frontRadius + width * 2.2f;
    const float inner = std::max(0.0f, frontRadius - width * 2.2f);
    const float d2 = dx * dx + dz * dz;
    if (d2 > outer * outer || d2 < inner * inner) return out;

    const float dist = std::sqrt(d2);
    const float inv = dist > 0.001f ? 1.0f / dist : 0.0f;
    const float nx = dist > 0.001f ? dx * inv : 1.0f;
    const float nz = dist > 0.001f ? dz * inv : 0.0f;

    const float q = (dist - frontRadius) / width;
    const float dip = -0.85f * std::exp(-q * q);
    const float rimQ = (dist - (frontRadius + width * 0.65f)) / (width * 0.6f);
    const float rim = 0.55f * std::exp(-rimQ * rimQ);
    out.height = (dip + rim) * strength;
    const float dH = ((-2.0f * q / width) * dip + (-2.0f * rimQ / (width * 0.6f)) * rim) * strength;
    out.slopeX = dH * nx;
    out.slopeZ = dH * nz;
    out.foam = std::clamp(std::exp(-rimQ * rimQ) * strength * 0.65f, 0.0f, 0.92f);
    return out;
}

// Unified sea surface field combining Gerstner swells, Kelvin wake, splash crowns,
// blast waves (nuclear + conventional impact), and shockwave pressure-front skim response.
struct PressureFrontInput {
    float x = 0.0f;
    float z = 0.0f;
    float frontRadius = 0.0f;
    float width = 18.0f;
    float strength = 0.0f;
};

template <class NuclearRange>
[[nodiscard]] inline SeaSurfaceSample evaluateUnifiedSeaSurface(float x, float z, float timeSec, float windSpeed,
                                                                const NuclearRange &nuclearWaves,
                                                                const SeaImpactWaves &impactWaves,
                                                                const HullWakeSource *hullWake,
                                                                const SplashCrownSystem *splashes,
                                                                const PressureFrontInput *pressure,
                                                                bool useBlastWaves = true) noexcept {
    if (!std::isfinite(x) || !std::isfinite(z)) return {};
    const float farDist = std::abs(x) + std::abs(z);
    const float swellFade = farDist < 780.0f ? 1.0f : std::max(0.0f, 1.0f - (farDist - 780.0f) / 1450.0f);
    SeaSurfaceSample s = evaluateGerstnerOcean(x, z, timeSec, windSpeed, swellFade);

    if (useBlastWaves) {
        const auto nuc = shockwave::EvaluateSeaNuclearWaveField(nuclearWaves, x, z);
        s.dx += nuc.dx;
        s.dz += nuc.dz;
        s.dy += nuc.height;
        s.slopeX += nuc.slopeX;
        s.slopeZ += nuc.slopeZ;
        s.foam = std::max(s.foam, nuc.foam);
        s.load = std::max(s.load, nuc.load);

        if (impactWaves.Active()) {
            const auto imp = impactWaves.Evaluate(x, z);
            s.dy += imp.height;
            s.slopeX += imp.slopeX;
            s.slopeZ += imp.slopeZ;
            s.foam = std::max(s.foam, imp.foam);
            s.load = std::max(s.load, std::clamp(std::abs(imp.height) / 1.4f, 0.0f, 0.95f));
        }

        if (pressure && pressure->strength > 0.001f) {
            const auto p = evaluatePressureWaterResponse(pressure->x, pressure->z,
                                                         pressure->frontRadius, pressure->width,
                                                         pressure->strength, x, z);
            s.dy += p.height;
            s.slopeX += p.slopeX;
            s.slopeZ += p.slopeZ;
            s.pressureFoam = std::max(s.pressureFoam, p.foam);
            s.foam = std::max(s.foam, p.foam);
        }
    }

    if (hullWake) {
        const auto w = evaluateKelvinWake(*hullWake, x, z, timeSec);
        s.dy += w.height;
        s.slopeX += w.slopeX;
        s.slopeZ += w.slopeZ;
        s.wakeFoam = std::max(s.wakeFoam, w.foam);
        s.foam = std::max(s.foam, w.foam);
    }

    if (splashes && splashes->active()) {
        const auto sp = splashes->evaluate(x, z);
        s.dy += sp.height;
        s.slopeX += sp.slopeX;
        s.slopeZ += sp.slopeZ;
        s.splashFoam = std::max(s.splashFoam, sp.foam);
        s.foam = std::max(s.foam, sp.foam);
    }

    s.foam = std::clamp(s.foam, 0.0f, 1.0f);
    s.load = std::clamp(s.load, 0.0f, 1.0f);
    return s;
}

struct BuoyancyPose {
    float heaveY = 0.0f;
    float pitchRad = 0.0f;
    float rollRad = 0.0f;
    float avgFoam = 0.0f;
    float maxLoad = 0.0f;
};

template <class SamplerFn>
[[nodiscard]] inline BuoyancyPose sampleHullBuoyancy(SamplerFn &&sampleAt, float x, float z, float headingRad,
                                                     float halfLength = 22.0f, float halfBeam = 6.0f,
                                                     float draftOffset = -0.15f) {
    BuoyancyPose pose{};
    if (!std::isfinite(x) || !std::isfinite(z) || !std::isfinite(headingRad)) return pose;
    const float safeHL = (std::isfinite(halfLength) && halfLength > 0.5f) ? halfLength : 22.0f;
    const float safeHB = (std::isfinite(halfBeam) && halfBeam > 0.5f) ? halfBeam : 6.0f;
    const float safeDraft = std::isfinite(draftOffset) ? draftOffset : -0.15f;
    const float fx = std::sin(headingRad);
    const float fz = std::cos(headingRad);
    const float rx = std::cos(headingRad);
    const float rz = -std::sin(headingRad);

    const SeaSurfaceSample mid = sampleAt(x, z);
    const SeaSurfaceSample bow = sampleAt(x + fx * safeHL, z + fz * safeHL);
    const SeaSurfaceSample stern = sampleAt(x - fx * safeHL, z - fz * safeHL);
    const SeaSurfaceSample port = sampleAt(x - rx * safeHB, z - rz * safeHB);
    const SeaSurfaceSample stbd = sampleAt(x + rx * safeHB, z + rz * safeHB);

    pose.heaveY = (mid.dy * 2.0f + bow.dy + stern.dy + port.dy + stbd.dy) / 6.0f + safeDraft;
    pose.pitchRad = std::clamp(-std::atan2(bow.dy - stern.dy, safeHL * 2.0f) * 0.92f, -0.34f, 0.34f);
    pose.rollRad = std::clamp(std::atan2(port.dy - stbd.dy, safeHB * 2.0f) * 0.68f, -0.32f, 0.32f);
    pose.avgFoam = (mid.foam * 2.0f + bow.foam + stern.foam + port.foam + stbd.foam) / 6.0f;
    pose.maxLoad = std::max({mid.load, bow.load, stern.load, port.load, stbd.load});
    return pose;
}

// Sea wave reflection off basalt cliffs (up to 1.8x wave height + breaking surf spray)
// and lateral Huygens diffraction / leeward calm wake behind cliffs & ship hulls.
struct SeaWaveDiffractionSample {
    float amplitudeScale = 1.0f;   // 1.0 unobstructed, ~1.8 windward cliff reflection, 0.30..0.92 leeward wake->reconnection
    float lagMeters = 0.0f;        // Horizontal wrap detour lag (r_eff = r + lagMeters)
    float surfBoost = 0.0f;        // Windward cliff breaking-spray collar amplification [0..1.8]
    float wakeShelter = 0.0f;      // Leeward calm wake shelter factor [0..1]
    float reflectionHeight = 0.0f; // Added reflected amplitude fraction [0..0.80]
};

[[nodiscard]] inline SeaWaveDiffractionSample evaluateSeaWaveDiffraction(
    float px, float pz,
    float ox, float oz,
    float waveFrontR, float waveWidth,
    const ObstacleObb *obs, std::size_t count) noexcept
{
    SeaWaveDiffractionSample out{};
    if (!obs || count == 0u) return out;
    if (!std::isfinite(px) || !std::isfinite(pz) || !std::isfinite(ox) || !std::isfinite(oz)) return out;

    const float safeFrontR = (std::isfinite(waveFrontR) && waveFrontR > 0.0f) ? waveFrontR : 0.0f;
    const float safeW = (std::isfinite(waveWidth) && waveWidth > 1.0f) ? waveWidth : 12.0f;
    const float directDist = std::hypot(px - ox, pz - oz);

    bool insideSolid = false;
    bool anyOccluded = false;
    float minAtten = 1.0f;

    for (std::size_t i = 0; i < count; ++i) {
        const ObstacleObb &o = obs[i];
        if (!std::isfinite(o.cx) || !std::isfinite(o.cy) || !std::isfinite(o.cz) || !std::isfinite(o.yaw) ||
            !std::isfinite(o.hx) || !std::isfinite(o.hy) || !std::isfinite(o.hz) ||
            !(o.hx > 1e-3f) || !(o.hy > 1e-3f) || !(o.hz > 1e-3f)) {
            continue;
        }
        // Only obstacles intersecting the sea surface diffract water waves.
        if (o.cy - o.hy > 2.0f || o.cy + o.hy < -8.0f) continue;

        const float cy = std::cos(o.yaw);
        const float sy = std::sin(o.yaw);
        const float rpx = px - o.cx, rpz = pz - o.cz;
        const float rox = ox - o.cx, roz = oz - o.cz;
        const float pLx = cy * rpx - sy * rpz;
        const float pLz = sy * rpx + cy * rpz;
        const float oLx = cy * rox - sy * roz;
        const float oLz = sy * rox + cy * roz;

        // 2D horizontal OBB SDF + outward normal
        const float qx = std::fabs(pLx) - o.hx;
        const float qz = std::fabs(pLz) - o.hz;
        const float oxPos = std::max(qx, 0.0f);
        const float ozPos = std::max(qz, 0.0f);
        const float outsideDist = std::hypot(oxPos, ozPos);
        const float insideDist = std::min(std::max(qx, qz), 0.0f);
        const float sd2d = outsideDist + insideDist;

        if (sd2d <= 0.0f) {
            insideSolid = true;
            continue;
        }

        float nLx = 0.0f, nLz = 1.0f;
        if (outsideDist > 1e-6f) {
            const float inv = 1.0f / outsideDist;
            nLx = (pLx >= 0.0f ? 1.0f : -1.0f) * oxPos * inv;
            nLz = (pLz >= 0.0f ? 1.0f : -1.0f) * ozPos * inv;
        } else if (qx >= qz) {
            nLx = pLx >= 0.0f ? 1.0f : -1.0f;
            nLz = 0.0f;
        } else {
            nLx = 0.0f;
            nLz = pLz >= 0.0f ? 1.0f : -1.0f;
        }

        // 2D horizontal slab intersection of segment oL -> pL against [-hx, hx] x [-hz, hz]
        const float dLx = pLx - oLx;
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
        if (slabHit) testSlab(oLz, dLz, o.hz);

        const bool occluded = slabHit && (tEnter < tExit) && (tExit > 1e-4f) && (tEnter < 1.0f - 1e-4f);

        if (occluded && tEnter > 0.0f && tExit < 1.0f) {
            anyOccluded = true;
            float bestDetour = 1e9f;
            const auto trySideX = [&](float wallX) noexcept {
                const bool oClear = (wallX < 0.0f ? (oLx <= wallX) : (oLx >= wallX)) || (std::fabs(oLz) >= o.hz);
                const bool pClear = (wallX < 0.0f ? (pLx <= wallX) : (pLx >= wallX)) || (std::fabs(pLz) >= o.hz);
                if (!oClear || !pClear) return;
                const float z1 = std::clamp(oLz, -o.hz, o.hz);
                const float z2 = std::clamp(pLz, -o.hz, o.hz);
                const float len = std::hypot(wallX - oLx, z1 - oLz) +
                                  std::fabs(z2 - z1) +
                                  std::hypot(pLx - wallX, pLz - z2);
                bestDetour = std::min(bestDetour, len);
            };
            const auto trySideZ = [&](float wallZ) noexcept {
                const bool oClear = (wallZ < 0.0f ? (oLz <= wallZ) : (oLz >= wallZ)) || (std::fabs(oLx) >= o.hx);
                const bool pClear = (wallZ < 0.0f ? (pLz <= wallZ) : (pLz >= wallZ)) || (std::fabs(pLx) >= o.hx);
                if (!oClear || !pClear) return;
                const float x1 = std::clamp(oLx, -o.hx, o.hx);
                const float x2 = std::clamp(pLx, -o.hx, o.hx);
                const float len = std::hypot(x1 - oLx, wallZ - oLz) +
                                  std::fabs(x2 - x1) +
                                  std::hypot(pLx - x2, pLz - wallZ);
                bestDetour = std::min(bestDetour, len);
            };
            trySideX(-o.hx);
            trySideX(o.hx);
            trySideZ(-o.hz);
            trySideZ(o.hz);

            const float lag = bestDetour < 1e8f ? std::max(0.0f, bestDetour - directDist) : 0.0f;
            const float behindDist = std::max(0.0f, (1.0f - tExit) * directDist);
            const float invD = directDist > 1e-4f ? (1.0f / directDist) : 0.0f;
            const float dirNx = dLx * invD;
            const float dirNz = dLz * invD;
            const float obsWidth = 2.0f * (std::fabs(dirNz) * o.hx + std::fabs(dirNx) * o.hz);

            const float diffTrans = 1.0f / (1.0f + 1.55f * std::sqrt(lag / std::max(safeW, 4.0f)));
            const float wakeRecover = land::smooth01(0.0f, std::max(obsWidth * 3.0f, 18.0f), behindDist);
            const float minShadow = (o.kind == 1u) ? 0.30f : 0.38f;
            const float atten = std::clamp(diffTrans * (0.68f + 0.32f * wakeRecover), minShadow, 0.92f);

            out.lagMeters = std::max(out.lagMeters, lag);
            minAtten = std::min(minAtten, atten);
        } else if (!occluded && sd2d <= 1.45f * safeW) {
            const float fLx = std::clamp(pLx, -o.hx, o.hx);
            const float fLz = std::clamp(pLz, -o.hz, o.hz);
            const float toBx = oLx - fLx;
            const float toBz = oLz - fLz;
            const float toBLen = std::hypot(toBx, toBz);
            if (toBLen > 1e-4f) {
                const float cosInc = (nLx * toBx + nLz * toBz) / toBLen;
                if (cosInc > 0.05f) {
                    const float baseRefl = (o.kind == 1u) ? 0.80f : 0.55f;
                    const float rRefl = toBLen + sd2d;
                    const float proxEnv = 1.0f - land::smooth01(0.25f * safeW, 1.45f * safeW, sd2d);
                    const float bandSigma = std::max(safeW * 0.90f, 1.0f);
                    const float band = safeFrontR > 1e-3f
                        ? std::exp(-0.5f * ((rRefl - safeFrontR) / bandSigma) * ((rRefl - safeFrontR) / bandSigma))
                        : 1.0f;
                    const float refl = baseRefl * std::pow(cosInc, 1.2f) * proxEnv * band;
                    out.reflectionHeight = std::max(out.reflectionHeight, refl);
                    out.surfBoost = std::max(out.surfBoost, std::clamp(refl * (o.kind == 1u ? 2.25f : 1.35f), 0.0f, 1.8f));
                }
            }
        }
    }

    if (insideSolid) {
        out.amplitudeScale = 0.0f;
        out.wakeShelter = 1.0f;
        out.reflectionHeight = 0.0f;
        out.surfBoost = 0.0f;
    } else if (anyOccluded) {
        out.amplitudeScale = minAtten;
        out.wakeShelter = land::clamp01(1.0f - minAtten);
        out.reflectionHeight = 0.0f;
        out.surfBoost = 0.0f;
    } else {
        out.amplitudeScale = 1.0f + out.reflectionHeight;
    }
    return out;
}

} // namespace shockwave::sea

namespace shockwave {
using sea::SeaWaveDiffractionSample;
using sea::evaluateSeaWaveDiffraction;
} // namespace shockwave

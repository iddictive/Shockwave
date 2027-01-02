#pragma once

#include <algorithm>
#include <cmath>

// Blast-generated surface wave train (initial cavity + dispersive radial wave packet);
// both the sea mesh and ship buoyancy sample this clock.
struct SeaNuclearWave
{
    static constexpr float speed = 28.f, width = 76.f, radius = 680.f;
    static constexpr float maxHeight = 14.f;
    static constexpr unsigned maxActiveWaves = 32;
    static constexpr float retirementTime = 2.5f;
    float x = 0.f, z = 0.f, age = 0.f, amplitude = 0.f;
    bool active = false;
    float lengthScale = 1.f;
    float normalizedAmplitude = 0.f;
    float retirementRemaining = 0.f;
    bool retiring = false;
    float front = 0.f, sampleWidth = width, innerSquared = 0.f, outerSquared = width * width;
    float phaseSin = 0.f, phaseCos = 1.f;
    float craterAmplitude = 0.f, craterRadius = width;
    float invWidth = 1.f / width, invCraterRadius = 1.f / width, craterNorm = 0.f;

    [[nodiscard]] float SafeLengthScale() const noexcept
    {
        return std::clamp(std::isfinite(lengthScale) ? lengthScale : 1.f, 0.25f, 10.f);
    }
    [[nodiscard]] float Front() const noexcept { return std::isfinite(front) ? front : 0.f; }
    [[nodiscard]] float Lifetime() const noexcept { return radius * std::sqrt(SafeLengthScale()) / speed; }
    [[nodiscard]] bool IntersectsBox(float minX, float minZ, float maxX, float maxZ) const noexcept
    {
        if (!active || (amplitude <= 0.f && craterAmplitude <= 0.f)) return false;
        if (!std::isfinite(x) || !std::isfinite(z) || !std::isfinite(minX) || !std::isfinite(minZ) ||
            !std::isfinite(maxX) || !std::isfinite(maxZ)) return false;
        const float loX = std::min(minX, maxX), hiX = std::max(minX, maxX);
        const float loZ = std::min(minZ, maxZ), hiZ = std::max(minZ, maxZ);
        const float nearX = std::clamp(x, loX, hiX);
        const float nearZ = std::clamp(z, loZ, hiZ);
        const float nDx = nearX - x, nDz = nearZ - z;
        if (nDx * nDx + nDz * nDz >= outerSquared) return false;
        if (innerSquared > 0.f) {
            const float fDx = std::max(std::abs(x - loX), std::abs(x - hiX));
            const float fDz = std::max(std::abs(z - loZ), std::abs(z - hiZ));
            if (fDx * fDx + fDz * fDz <= innerSquared) return false;
        }
        return true;
    }
    void Advance(float seconds) noexcept
    {
        if (!active || !(seconds > 0.f) || !std::isfinite(seconds)) return;
        if (!std::isfinite(x) || !std::isfinite(z)) {
            active = false;
            amplitude = craterAmplitude = normalizedAmplitude = 0.f;
            return;
        }
        if (!std::isfinite(age) || age < 0.f) age = 0.f;
        age += seconds;
        const float safeScale = SafeLengthScale();
        lengthScale = safeScale;
        const float lifetime = Lifetime();
        if (age >= lifetime) { active = false; amplitude = craterAmplitude = normalizedAmplitude = 0.f; return; }
        const float scaleRoot = std::sqrt(safeScale);
        sampleWidth = width * safeScale;
        invWidth = 1.f / std::max(1.f, sampleWidth);
        front = age * speed * scaleRoot;
        craterRadius = sampleWidth * .85f;
        invCraterRadius = 1.f / std::max(1.f, craterRadius);

        const auto smooth = [](float t) noexcept {
            t = std::isfinite(t) ? std::clamp(t, 0.f, 1.f) : 0.f;
            return t * t * (3.f - 2.f * t);
        };

        // Initial cavity forms immediately on impact and rebounds within ~1.6s.
        const float craterRise = smooth(age / .12f);
        const float craterDecay = std::exp(-age / (.55f * scaleRoot));
        craterAmplitude = maxHeight * std::sqrt(scaleRoot) * .85f * craterRise * craterDecay;
        craterNorm = craterAmplitude / maxHeight;

        // Wave train envelope: rises immediately at the crater rim (no 10s delay),
        // then attenuates radially with dispersion and smoothly retires at lifetime end.
        const float effectiveRadius = radius * scaleRoot;
        const float progress = std::clamp(front / std::max(1.f, effectiveRadius), 0.f, 1.f);
        const float radialDecay = 1.f / (1.f + .65f * progress + 1.4f * progress * progress);
        const float tailFade = smooth((lifetime - age) / (lifetime * .35f));
        normalizedAmplitude = smooth(age / .18f) * radialDecay * tailFade;
        if (retiring) {
            if (!std::isfinite(retirementRemaining)) retirementRemaining = 0.f;
            retirementRemaining = std::max(0.f, retirementRemaining - seconds);
            if (retirementRemaining <= 0.f) { active = false; amplitude = craterAmplitude = normalizedAmplitude = 0.f; return; }
            const float retireFade = smooth(retirementRemaining / retirementTime);
            normalizedAmplitude *= retireFade;
            craterAmplitude *= retireFade;
            craterNorm *= retireFade;
        }
        amplitude = maxHeight * std::sqrt(scaleRoot) * normalizedAmplitude;

        // Bound the active radial annulus; keep inner = 0 while the central cavity is active.
        const float trainLength = sampleWidth * 2.55f;
        const float leadMargin = sampleWidth * .76f;
        const float inner = craterAmplitude > .05f ? 0.f : std::max(0.f, front - trainLength);
        const float outer = std::max(craterRadius, front + leadMargin);
        innerSquared = inner * inner;
        outerSquared = outer * outer;

        const float phase = age * .14f + x * .037f + z * .053f;
        phaseSin = std::sin(phase);
        phaseCos = std::cos(phase);
    }
};

struct SeaNuclearWaveSample
{
    float height = 0.f, slopeX = 0.f, slopeZ = 0.f, foam = 0.f, load = 0.f;
    float dx = 0.f, dz = 0.f;
};

namespace detail {
inline float fastExpNegNuclear(float x) noexcept
{
    if (x <= 0.f) return 1.f;
    if (x >= 12.f) return 0.f;
    // Padé / rational exponential: accurate to ~0.2% across [0, 2], strictly monotone to 0.
    const float t = 1.f + x * (0.25f + x * (0.03125f + x * 0.0026f));
    const float t2 = t * t;
    return 1.f / (t2 * t2);
}

inline void fastSinCosNuclear(float angle, float &outSin, float &outCos) noexcept
{
    constexpr float invTwoPi = 0.159154943f;
    constexpr float twoPi = 6.283185307f;
    constexpr float halfPi = 1.570796327f;
    float q = angle * invTwoPi;
    q -= std::round(q);
    float x = q * twoPi;
    bool flipCos = false;
    if (x > halfPi) { x = 3.141592654f - x; flipCos = true; }
    else if (x < -halfPi) { x = -3.141592654f - x; flipCos = true; }
    const float x2 = x * x;
    outSin = x * (1.f + x2 * (-0.16666667f + x2 * (0.00833333f - x2 * 0.00019841f)));
    const float c = 1.f + x2 * (-0.5f + x2 * (0.04166667f - x2 * 0.00138889f));
    outCos = flipCos ? -c : c;
}
}

[[nodiscard]] inline SeaNuclearWaveSample EvaluateSeaNuclearWave(const SeaNuclearWave &wave, float x, float z) noexcept
{
    if (!wave.active || !std::isfinite(x) || !std::isfinite(z) ||
        !std::isfinite(wave.x) || !std::isfinite(wave.z) ||
        !std::isfinite(wave.sampleWidth) || wave.sampleWidth <= 0.f ||
        (wave.amplitude <= 0.f && wave.craterAmplitude <= 0.f)) return {};
    const float dx = x - wave.x, dz = z - wave.z;
    const float squared = dx * dx + dz * dz;
    if (!std::isfinite(squared) || squared >= wave.outerSquared ||
        (wave.innerSquared > 0.f && squared <= wave.innerSquared)) return {};

    const float width = wave.sampleWidth;
    const float front = wave.Front();
    const float distance = std::sqrt(squared);
    const float invDist = distance > .001f ? 1.f / distance : 0.f;
    const float nx = distance > .001f ? dx * invDist : 1.f;
    const float nz = distance > .001f ? dz * invDist : 0.f;

    // Subtle per-blast azimuthal irregularity instead of a fixed 3-petal pattern.
    const float cos2 = nx * nx - nz * nz, sin2 = 2.f * nx * nz;
    const float cos3 = nx * (nx * nx - 3.f * nz * nz);
    const float sin3 = nz * (3.f * nx * nx - nz * nz);
    const float lobe = .45f * (cos2 * wave.phaseCos - sin2 * wave.phaseSin) +
                       .55f * (cos3 * wave.phaseSin + sin3 * wave.phaseCos);
    const float lobeDerivative = -.9f * (sin2 * wave.phaseCos + cos2 * wave.phaseSin) +
                                 1.65f * (-sin3 * wave.phaseSin + cos3 * wave.phaseCos);

    float height = 0.f;
    float radialSlope = 0.f;
    float angularSlope = 0.f;
    float foam = 0.f;
    float load = 0.f;

    // 1. Central blast cavity (immediate depression + boiling foam at ground zero)
    if (wave.craterAmplitude > .01f && distance < wave.craterRadius) {
        const float q = distance * wave.invCraterRadius;
        const float rim = 1.f - q * q;
        const float cavity = rim * rim;
        height -= wave.craterAmplitude * cavity;
        if (distance > .001f) {
            const float dCavity = -4.f * q * rim * wave.invCraterRadius;
            radialSlope -= wave.craterAmplitude * dCavity;
        }
        foam = std::max(foam, wave.craterNorm * cavity * .9f);
    }

    // 2. Dispersive radial wave packet: leading crest + trailing shorter crests & troughs
    if (wave.amplitude > .01f) {
        const float warp = .06f * lobe;
        const float warpedDist = distance - width * warp;
        const float u = (front - warpedDist) * wave.invWidth; // u=0 at front, u>0 behind front
        if (u > -.68f && u < 2.45f) {
            // Smooth compact packet window over [-0.68, 2.45]
            constexpr float center = .885f, invHalfSpan = 1.f / 1.565f;
            const float q = (u - center) * invHalfSpan;
            const float p = std::max(0.f, 1.f - q * q);
            const float env = p * p;
            const float dEnvDu = -4.f * q * p * invHalfSpan;

            // Dispersive chirp: leading crest is longest, trailing crests compress and decay
            const float w = std::max(0.f, u);
            const float smoothW = w > 0.f ? (w * w) / (w + .2f) : 0.f;
            const float dSmoothW = w > 0.f ? (w * (w + .4f)) / ((w + .2f) * (w + .2f)) : 0.f;
            const float phi = 4.9f * (u + .26f * smoothW * smoothW) - .35f;
            const float dPhiDu = 4.9f * (1.f + .52f * smoothW * dSmoothW);
            const float decay = detail::fastExpNegNuclear(.65f * smoothW);
            const float dDecayDu = -.65f * dSmoothW * decay;

            float c = 0.f, s = 0.f;
            detail::fastSinCosNuclear(phi, s, c);
            const float shape = env * decay * c;
            const float dShapeDu = (dEnvDu * decay + env * dDecayDu) * c - env * decay * s * dPhiDu;

            const float sector = .86f + .14f * lobe;
            height += wave.amplitude * sector * shape;

            // du/dr = -invWidth, du/dtheta = warp_theta
            const float dShapeDr = -dShapeDu * wave.invWidth;
            radialSlope += wave.amplitude * sector * dShapeDr;
            if (distance > .001f) {
                const float dSectorDTheta = .14f * lobeDerivative;
                const float dUDTheta = -.06f * lobeDerivative;
                angularSlope += wave.amplitude * (dSectorDTheta * shape + sector * dShapeDu * dUDTheta) * invDist;
            }

            load = wave.normalizedAmplitude * sector * std::max(0.f, shape);
            const float crest = std::clamp((shape - .38f) / .52f, 0.f, 1.f);
            if (crest > 0.f) {
                const float broken = std::clamp(.65f + .35f * (sin3 * wave.phaseCos - cos3 * wave.phaseSin), 0.f, 1.f);
                foam = std::max(foam, wave.normalizedAmplitude * sector * crest * crest * (3.f - 2.f * crest) * broken);
            }
        }
    }

    const float crestPush = height > 0.f ? height * 0.22f : 0.f;
    return {height, radialSlope * nx - angularSlope * nz,
            radialSlope * nz + angularSlope * nx, foam, load,
            crestPush * nx, crestPush * nz};
}

namespace shockwave
{
using ::SeaNuclearWave;
using ::SeaNuclearWaveSample;
using ::EvaluateSeaNuclearWave;

inline void AccumulateAndClampNuclearWaves(SeaNuclearWaveSample &result) noexcept
{
    constexpr float maxCombinedHeight = 22.f;
    if (std::abs(result.height) > maxCombinedHeight * 0.5f)
        result.height = maxCombinedHeight * std::tanh(result.height / maxCombinedHeight);
    constexpr float maxCombinedSlope = 0.55f;
    const float slopeSq = result.slopeX * result.slopeX + result.slopeZ * result.slopeZ;
    if (slopeSq > 0.01f) {
        const float slopeLen = std::sqrt(slopeSq);
        const float clampedSlope = maxCombinedSlope * std::tanh(slopeLen / maxCombinedSlope);
        const float scale = clampedSlope / slopeLen;
        result.slopeX *= scale;
        result.slopeZ *= scale;
    }
    constexpr float maxCombinedPush = 6.0f;
    const float pushSq = result.dx * result.dx + result.dz * result.dz;
    if (pushSq > 1.0f) {
        const float pushLen = std::sqrt(pushSq);
        const float clampedPush = maxCombinedPush * std::tanh(pushLen / maxCombinedPush);
        const float scale = clampedPush / pushLen;
        result.dx *= scale;
        result.dz *= scale;
    }
}

template <class Range>
[[nodiscard]] inline SeaNuclearWaveSample EvaluateSeaNuclearWaveField(const Range &waves, float x, float z) noexcept
{
    SeaNuclearWaveSample result;
    if (!std::isfinite(x) || !std::isfinite(z)) return result;
    for (const auto &wave : waves) {
        if (!wave.active) continue;
        const auto sample = EvaluateSeaNuclearWave(wave, x, z);
        result.height += sample.height;
        result.slopeX += sample.slopeX;
        result.slopeZ += sample.slopeZ;
        result.foam = std::max(result.foam, sample.foam);
        result.load = std::max(result.load, sample.load);
        result.dx += sample.dx;
        result.dz += sample.dz;
    }
    AccumulateAndClampNuclearWaves(result);
    return result;
}
} // namespace shockwave

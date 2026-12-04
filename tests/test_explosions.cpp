#include <ballistic_explosions/explosions.hpp>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <vector>

namespace {

void testNuclearWaveKinematicsAndSlopes()
{
    SeaNuclearWave wave{};
    wave.x = 25.0f;
    wave.z = -15.0f;
    wave.active = true;
    wave.lengthScale = 1.44f; // sqrt = 1.2 -> speed scaled by 1.2

    // Step across peak early crater cavitation (t=0.12s) + propagating radial train
    wave.Advance(0.12f);
    assert(wave.active);
    assert(wave.craterAmplitude > 8.0f);
    const auto centerSample = EvaluateSeaNuclearWave(wave, wave.x, wave.z);
    assert(centerSample.height < -4.0f);
    assert(centerSample.foam > 0.5f);

    // Advance into clear dispersive wave train regime
    wave.Advance(2.88f); // total age = 3.0s
    const float expectedFront = 3.0f * SeaNuclearWave::speed * std::sqrt(wave.lengthScale);
    assert(std::fabs(wave.Front() - expectedFront) < 1e-3f);
    assert(wave.IntersectsBox(wave.x - expectedFront - 5.0f, wave.z - 5.0f,
                              wave.x + expectedFront + 5.0f, wave.z + 5.0f));

    // Verify analytical slopes match central finite differences around active packet
    constexpr float eps = 0.05f;
    for (float angle : {0.0f, 0.7f, 1.9f, 3.8f}) {
        const float dist = wave.Front() - 12.0f;
        const float px = wave.x + std::cos(angle) * dist;
        const float pz = wave.z + std::sin(angle) * dist;
        const auto s = EvaluateSeaNuclearWave(wave, px, pz);
        const auto sxPlus = EvaluateSeaNuclearWave(wave, px + eps, pz);
        const auto sxMinus = EvaluateSeaNuclearWave(wave, px - eps, pz);
        const auto szPlus = EvaluateSeaNuclearWave(wave, px, pz + eps);
        const auto szMinus = EvaluateSeaNuclearWave(wave, px, pz - eps);
        const float fdX = (sxPlus.height - sxMinus.height) / (2.0f * eps);
        const float fdZ = (szPlus.height - szMinus.height) / (2.0f * eps);
        assert(std::isfinite(s.height) && std::isfinite(s.slopeX) && std::isfinite(s.slopeZ));
        assert(std::fabs(s.slopeX - fdX) < 0.03f);
        assert(std::fabs(s.slopeZ - fdZ) < 0.03f);
    }

    // Advance past total lifetime -> cleanly deactivated
    wave.Advance(wave.Lifetime());
    assert(!wave.active);
    const auto expired = EvaluateSeaNuclearWave(wave, wave.x, wave.z);
    assert(expired.height == 0.0f && expired.foam == 0.0f);
}

void testNuclearWaveAccumulatorSaturation()
{
    std::vector<SeaNuclearWave> waves;
    for (int i = 0; i < 8; ++i) {
        SeaNuclearWave w{};
        w.x = float(i) * 4.0f;
        w.z = 0.0f;
        w.active = true;
        w.lengthScale = 2.0f;
        w.Advance(1.5f);
        waves.push_back(w);
    }
    const auto combined = ballistic_explosions::EvaluateSeaNuclearWaveField(waves, 10.0f, 0.0f);
    assert(std::isfinite(combined.height));
    assert(std::fabs(combined.height) <= 22.0f + 1e-4f);
    const float slopeMag = std::hypot(combined.slopeX, combined.slopeZ);
    assert(slopeMag <= 0.55f + 1e-4f);
}

void testImpactWaveRingAndSlopes()
{
    SeaImpactWaves impacts;
    assert(!impacts.Active());
    // Capacity is 8; hits beyond capacity are ignored gracefully, and close simultaneous hits coalesce
    impacts.Start(0.0f, 0.0f, 18.0f);
    impacts.Start(3.0f, 0.0f, 36.0f); // within 10 m and < 0.5 s -> coalesces and upgrades scale
    for (int i = 1; i < 12; ++i) {
        impacts.Start(float(i) * 100.0f, 0.0f, 18.0f);
    }
    assert(impacts.Active());
    assert(impacts.HeightBound() > 0.0f);

    impacts.Advance(1.2f);
    // Wave #0 was coalesced with 36m radius -> scale = sqrt(2), spatialScale = 2^(1/4)
    const float r7 = 1.2f * 13.0f; // waves at x=100..700 use r=18m -> spatialScale=1
    const auto sample = impacts.Evaluate(700.0f + r7, 0.0f);
    assert(sample.height > 0.25f);
    constexpr float eps = 0.02f;
    const float hPlus = impacts.Evaluate(700.0f + r7 + eps, 0.0f).height;
    const float hMinus = impacts.Evaluate(700.0f + r7 - eps, 0.0f).height;
    assert(std::fabs(sample.slopeX - (hPlus - hMinus) / (2.0f * eps)) < 0.02f);

    // Wave #8 (x=800) exceeded capacity=8 and was safely ignored without popping #0
    const auto ignored = impacts.Evaluate(800.0f + r7, 0.0f);
    assert(ignored.height == 0.0f);

    impacts.Advance(9.0f);
    assert(!impacts.Active());
}

void testWarheadPhasesAndExplosionSpecs()
{
    using namespace storm::ship::phonk;
    assert(impactNeedsPressureSnapshot(1u, 0.40f));
    assert(!impactNeedsPressureSnapshot(1u, 0.80f));
    assert(impactNeedsPressureSnapshot(thermobaricWarhead, 0.50f));
    assert(impactNeedsPressureSnapshot(tandemWarhead, 0.70f));  // 0.62 + 0.22 = 0.84 window
    assert(!impactNeedsPressureSnapshot(tandemWarhead, 0.90f));

    const auto pEarly = tandemPrecursor(0.05f);
    const auto mEarly = tandemMain(0.05f);
    assert(pEarly.visible && std::fabs(pEarly.radiusScale - 0.28f) < 1e-4f && !mEarly.visible);

    const auto pGap = tandemPrecursor(0.18f);
    const auto mGap = tandemMain(0.18f);
    assert(!pGap.visible && !mGap.visible);

    const auto pLate = tandemPrecursor(0.25f);
    const auto mLate = tandemMain(0.25f);
    assert(!pLate.visible && mLate.visible && std::fabs(mLate.radiusScale - 1.0f) < 1e-4f);

    using namespace ballistic_explosions;
    for (ExplosionKind k : {ExplosionKind::HighExplosive, ExplosionKind::Cluster, ExplosionKind::Incendiary,
                            ExplosionKind::Thermobaric, ExplosionKind::FocusedJet,
                            ExplosionKind::FocusedContact, ExplosionKind::Nuclear}) {
        const auto spec = explosionSpec(k);
        assert(spec.lifetimeSec > 0.0f);
        assert(spec.defaultRadiusM > 0.0f);
        if (k != ExplosionKind::Nuclear && k != ExplosionKind::FocusedJet) {
            assert(std::fabs(explosionLifetimeSeconds(spec.wireId) - spec.lifetimeSec) < 1e-4f);
        }
    }

    float prevRadius = 0.0f;
    float prevShock = 0.0f;
    for (uint32_t tier = 1; tier <= 10; ++tier) {
        const auto s = evaluateNuclearState(tier, 1.0f, SurfaceKind::Sea);
        assert(s.radiusM > prevRadius);
        assert(s.visibleShockRadiusM > prevShock);
        assert(s.refractionWeight > 0.5f);
        prevRadius = s.radiusM;
        prevShock = s.visibleShockRadiusM;
    }
    assert(cubeRootBlastRadius(18.0f, 750.0f, 450.0f, 1.28f) > 25.0f);
}

} // namespace

int main()
{
    testNuclearWaveKinematicsAndSlopes();
    testNuclearWaveAccumulatorSaturation();
    testImpactWaveRingAndSlopes();
    testWarheadPhasesAndExplosionSpecs();
    std::printf("All ballistic_explosions tests passed.\n");
    return 0;
}

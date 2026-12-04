#include <ballistic_explosions/explosions.hpp>
#include <cstdio>

int main()
{
    using namespace ballistic_explosions;

    // 1. Nuclear detonation state & radial blast wave train on ocean water
    const auto nuc = evaluateNuclearState(3, 1.25f, SurfaceKind::Sea);
    SeaNuclearWave wave{};
    wave.x = 0.0f;
    wave.z = 0.0f;
    wave.active = true;
    wave.lengthScale = 1.0f;
    wave.Advance(1.25f);

    const auto sample = EvaluateSeaNuclearWave(wave, wave.Front(), 0.0f);
    std::printf("Nuclear tier=3 at t=1.25s: fireball=%.1fm shockFront=%.1fm waveFront=%.1fm crest=%.2fm foam=%.2f\n",
                nuc.radiusM, nuc.pressureFrontM, wave.Front(), sample.height, sample.foam);

    // 2. Conventional / thermobaric impact wave ring buffer
    const float blastRadius = explosionSpec(ExplosionKind::Thermobaric).defaultRadiusM;
    const float scale = std::sqrt(blastRadius / 18.0f);
    const float spatialScale = std::sqrt(scale);
    SeaImpactWaves impacts;
    impacts.Start(120.0f, -45.0f, blastRadius);
    impacts.Advance(1.5f);
    const auto ripple = impacts.Evaluate(120.0f + 1.5f * 13.0f * spatialScale, -45.0f);
    std::printf("Thermobaric impact wave at t=1.50s: height=%.2fm slopeX=%.4f\n",
                ripple.height, ripple.slopeX);

    // 3. Tandem cumulative jet phasing
    const auto precursor = storm::ship::phonk::tandemPrecursor(0.10f);
    const auto mainJet = storm::ship::phonk::tandemMain(0.24f);
    std::printf("Tandem precursor(0.10s)=%d main(0.24s)=%d snapshotNeeded=%d\n",
                int(precursor.visible), int(mainJet.visible),
                int(storm::ship::phonk::impactNeedsPressureSnapshot(storm::ship::phonk::tandemWarhead, 0.24f)));
    return 0;
}

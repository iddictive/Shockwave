#include <shockwave/shockwave.hpp>
#include <array>
#include <cmath>
#include <cstdio>

int main()
{
    using namespace shockwave;

    // 1. Nuclear detonation state & radial blast wave train on ocean water
    const auto nuc = evaluateNuclearState(3, 1.25f, SurfaceKind::Sea);
    SeaNuclearWave wave{};
    wave.x = 0.0f;
    wave.z = 0.0f;
    wave.active = true;
    wave.lengthScale = 1.0f;
    wave.Advance(1.25f);

    const auto sample = EvaluateSeaNuclearWave(wave, wave.Front(), 0.0f);
    std::printf("Nuclear tier=3 at t=1.25s: fireball=%.1fm shockFront=%.1fm band=%.1fm waveFront=%.1fm crest=%.2fm foam=%.2f\n",
                nuc.radiusM, nuc.pressureFrontM, nuc.bandWidthM, wave.Front(), sample.height, sample.foam);

    // 2. Conventional / thermobaric impact wave ring buffer (using exact SeaImpactWaves::speed = 11.0f)
    const float blastRadius = explosionSpec(ExplosionKind::Thermobaric).defaultRadiusM;
    const float scale = std::sqrt(blastRadius / 18.0f);
    const float spatialScale = std::sqrt(scale);
    SeaImpactWaves impacts;
    impacts.Start(120.0f, -45.0f, blastRadius);
    impacts.Advance(1.5f);
    const auto ripple = impacts.Evaluate(120.0f + 1.5f * SeaImpactWaves::speed * spatialScale, -45.0f);
    std::printf("Thermobaric impact wave at t=1.50s: height=%.2fm slopeX=%.4f foam=%.2f\n",
                ripple.height, ripple.slopeX, ripple.foam);

    // 3. Tandem shaped-charge phasing
    const auto precursor = tandemPrecursor(0.10f);
    const auto mainJet = tandemMain(0.24f);
    std::printf("Tandem precursor(0.10s)=%d main(0.24s)=%d snapshotNeeded=%d\n",
                int(precursor.visible), int(mainJet.visible),
                int(impactNeedsPressureSnapshot(tandemWarhead, 0.24f)));

    // 4. Land cratering, ejecta curtain, ground Mach stem & 3D OBB diffraction
    land::LandCraterField craters;
    craters.add(0.0f, 0.0f, 0.0f, ExplosionKind::HighExplosive, 18.0f, 1.7f);
    craters.advance(0.45f);
    const auto terrain = land::evaluateTerrainWithCraters(0.0f, 0.0f, craters);
    const auto ejecta = land::evaluateEjectaCurtainState(ExplosionKind::HighExplosive, 0.45f, 18.0f);
    const auto mach = land::evaluateGroundMachStem(0.0f, 0.0f, 32.0f, 7.5f, 1.0f, 32.0f, 0.0f);
    const ObstacleObb baffleWall{20.0f, 3.0f, 0.0f, 0.0f, 1.0f, 3.0f, 12.0f, 0u, 0.55f};
    const auto windward = evaluateObstacleDiffraction(18.5f, 1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 19.5f, 8.0f, &baffleWall, 1);
    const auto leeward = evaluateObstacleDiffraction(22.5f, 1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 25.0f, 8.0f, &baffleWall, 1);
    std::printf("Land crater=%.2fm ejectaH=%.1fm machWall=%.2f baffleWindward=%.2fx leeLag=%.2fm leeTrans=%.2f\n",
                terrain.height, ejecta.sheetHeight, mach.pressureWall,
                1.0f + windward.reflectionBoost, leeward.lagMeters, leeward.transmission);

    // 5. Unified sea surface, 5-point ship buoyancy & coastal cliff wave diffraction
    const std::array<SeaNuclearWave, 1> activeNuc{wave};
    const sea::HullWakeSource hull{45.0f, 0.0f, 0.2f, 32.0f, 6.2f, 9.5f};
    const auto pose = sea::sampleHullBuoyancy(
        [&](float qx, float qz) {
            return sea::evaluateUnifiedSeaSurface(qx, qz, 1.25f, 14.0f, activeNuc, impacts, &hull, nullptr, nullptr, true);
        },
        hull.x, hull.z, hull.headingRad);
    const ObstacleObb basaltCliff{60.0f, 10.0f, 0.0f, 0.0f, 12.0f, 16.0f, 24.0f, 1u, 0.42f};
    const auto cliffRefl = sea::evaluateSeaWaveDiffraction(47.5f, 0.0f, 0.0f, 0.0f, 48.5f, 40.0f, &basaltCliff, 1);
    const auto cliffWake = sea::evaluateSeaWaveDiffraction(76.0f, 0.0f, 0.0f, 0.0f, 80.0f, 40.0f, &basaltCliff, 1);
    std::printf("Unified sea buoyancy: heave=%.2fm pitch=%.3frad cliffRefl=%.2fx cliffWake=%.2fx\n",
                pose.heaveY, pose.pitchRad, cliffRefl.amplitudeScale, cliffWake.amplitudeScale);

    // 6. Weather engine, spectral atmospheric transmission & rain field
    weather::Engine weatherEngine;
    weatherEngine.initialize(42u, 8u);
    weatherEngine.request(0.75f, 0.55f, 20.0f, -1.0f, false, false);
    const auto cond = weatherEngine.local();
    const auto fog = atmosphere::fromWeather(cond);
    const auto trans = atmosphere::spectralTransmission(5000.0f, fog.aerosolExtinction, 12.0f, 12.0f);
    rain::Field rainField;
    rainField.advance(250u, std::sin(cond.angle) * cond.speed, std::cos(cond.angle) * cond.speed);
    auto rainDraw = rainField.draw(0.0f, 12.0f, 0.0f, std::sin(cond.angle) * cond.speed, std::cos(cond.angle) * cond.speed);
    rain::setRoofOcclusion(rainDraw, 0.0f, 0.0f, 256.0f, 28.0f, 40.0f);
    std::printf("Weather storm=%.2f wind=%.1f greenTrans5km=%.2f rainRoofEnv=%.1f\n",
                cond.storm, cond.speed, trans.y, rainDraw.roofEye[3]);
    return 0;
}

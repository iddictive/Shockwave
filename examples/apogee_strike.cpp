#include <shockwave/apogee_bridge.hpp>

#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace
{
void check(bool cond, const char *expr)
{
    if (!cond) {
        std::fprintf(stderr, "SHOCKWAVE_APOGEE_BRIDGE CHECK FAILED: %s\n", expr);
        std::exit(1);
    }
}
} // namespace

int main()
{
    using namespace shockwave;
    using apogee::FlightVariation;
    using apogee::Type;
    using apogee::Vec3;
    using apogee::warheads::WarheadKind;

    // 1. Verify exact WarheadKind -> ExplosionKind mapping table
    check(mapApogeeWarhead(WarheadKind::Conventional) == ExplosionKind::HighExplosive, "Conventional -> HighExplosive");
    check(mapApogeeWarhead(WarheadKind::Nuclear) == ExplosionKind::Nuclear, "Nuclear -> Nuclear");
    check(mapApogeeWarhead(WarheadKind::Cluster) == ExplosionKind::Cluster, "Cluster -> Cluster");
    check(mapApogeeWarhead(WarheadKind::Thermobaric) == ExplosionKind::Thermobaric, "Thermobaric -> Thermobaric");
    check(mapApogeeWarhead(WarheadKind::Focused) == ExplosionKind::FocusedJet, "Focused -> FocusedJet");
    check(mapApogeeWarhead(WarheadKind::Kinetic) == ExplosionKind::HighExplosive, "Kinetic -> HighExplosive");

    FlightVariation var{};
    var.approachSeed = 0x20260417u;

    // 2. Oreshnik Nuclear (Tier 3) Sea Strike -> SeaNuclearWave + Basalt Cliff Sea-Wave Diffraction
    const DetonationOutcome oreshnikNuc = detonate(
        Type::Oreshnik, WarheadKind::Nuclear,
        Vec3{0.0f, 12.0f, -5000.0f}, Vec3{0.0f, 0.0f, 0.0f},
        SurfaceKind::Sea, 1.25f, var, 3u);
    check(oreshnikNuc.kind == ExplosionKind::Nuclear, "Oreshnik mapped to Nuclear");
    check(oreshnikNuc.flightDurationSec > 4.0f, "Oreshnik duration finite & > 4s");
    check(oreshnikNuc.impactSpeedMps > 1200.0f, "Oreshnik hypersonic terminal dive");
    check(oreshnikNuc.incomingDirY < -0.5f, "Oreshnik steep downward plunge");

    const SeaNuclearWave nucWave = apogee_bridge::createNuclearSeaWave(oreshnikNuc, 1.80f);
    const auto crest = EvaluateSeaNuclearWave(nucWave, nucWave.Front(), 0.0f);
    const ObstacleObb basaltCliff{80.0f, 10.0f, 0.0f, 0.0f, 12.0f, 16.0f, 24.0f, 1u, 0.42f};
    const auto cliffWindward = apogee_bridge::evaluateStrikeSeaDiffraction(
        oreshnikNuc, 66.0f, 0.0f, 67.0f, nucWave.sampleWidth, &basaltCliff, 1u);
    const auto cliffLeeward = apogee_bridge::evaluateStrikeSeaDiffraction(
        oreshnikNuc, 96.0f, 0.0f, 100.0f, nucWave.sampleWidth, &basaltCliff, 1u);

    check(std::isfinite(crest.height) && crest.height > 1.0f, "Nuclear sea wave crest positive");
    check(cliffWindward.amplitudeScale > 1.15f, "Basalt cliff windward reflection amplified");
    check(cliffLeeward.amplitudeScale < 0.85f && cliffLeeward.lagMeters > 1.0f, "Basalt cliff leeward diffraction wake");

    std::printf("[Oreshnik + Nuclear Tier 3 @ Sea] dur=%.2fs vImp=%.0fm/s diveY=%.2f radius=%.1fm waveFront=%.1fm crest=%.2fm cliffRefl=%.2fx cliffWake=%.2fx\n",
                double(oreshnikNuc.flightDurationSec), double(oreshnikNuc.impactSpeedMps),
                double(oreshnikNuc.incomingDirY), double(oreshnikNuc.blastRadiusM),
                double(nucWave.Front()), double(crest.height),
                double(cliffWindward.amplitudeScale), double(cliffLeeward.amplitudeScale));

    // 3. Kinzhal Thermobaric Land Strike -> Proving Range Crater + 3D OBB Baffle Wall Diffraction
    const DetonationOutcome kinzhalThermo = detonate(
        Type::Kinzhal, WarheadKind::Thermobaric,
        Vec3{-1600.0f, 20.0f, -1400.0f}, Vec3{0.0f, 0.0f, 0.0f},
        SurfaceKind::Land, 0.32f, var);
    check(kinzhalThermo.kind == ExplosionKind::Thermobaric, "Kinzhal Thermobaric mapped");
    check(kinzhalThermo.shockFrontRadiusM > 20.0f && kinzhalThermo.shockStrength > 0.2f, "Thermobaric shock active");

    land::LandCraterField craters;
    craters.add(kinzhalThermo.originX, kinzhalThermo.originY, kinzhalThermo.originZ,
                kinzhalThermo.kind, kinzhalThermo.blastRadiusM, 7.0f);
    craters.advance(0.45f);
    const auto terrainAtZero = land::evaluateTerrainWithCraters(0.0f, 0.0f, craters);
    check(terrainAtZero.height < -0.4f, "Thermobaric land crater excavated");

    const ObstacleObb baffleWall{20.0f, 3.0f, 0.0f, 0.0f, 1.0f, 3.0f, 12.0f, 0u, 0.55f};
    DetonationOutcome probeThermo = kinzhalThermo;
    probeThermo.shockFrontRadiusM = 19.5f;
    probeThermo.shockBandWidthM = 8.0f;
    const auto windward = apogee_bridge::evaluateStrikeObstacleDiffraction(
        probeThermo, 18.5f, 1.0f, 0.0f, &baffleWall, 1u);
    probeThermo.shockFrontRadiusM = 25.0f;
    const auto leeward = apogee_bridge::evaluateStrikeObstacleDiffraction(
        probeThermo, 22.5f, 1.0f, 0.0f, &baffleWall, 1u);

    check(windward.reflectionBoost > 0.5f, "Windward Mach reflection boost > 0.5");
    check(leeward.shadowMask > 0.5f && leeward.lagMeters > 1.0f && leeward.transmission < 0.75f,
          "Leeward Huygens creeping-wave lag and acoustic shadow");

    std::printf("[Kinzhal + Thermobaric @ Land] dur=%.2fs vImp=%.0fm/s crater=%.2fm baffleMach=%.2fx leeLag=%.2fm leeTrans=%.2f\n",
                double(kinzhalThermo.flightDurationSec), double(kinzhalThermo.impactSpeedMps),
                double(terrainAtZero.height), double(1.0f + windward.reflectionBoost),
                double(leeward.lagMeters), double(leeward.transmission));

    // 4. Kinzhal Focused Shaped-Charge -> Tandem Precursor + Main Plasma Lance Delay
    const DetonationOutcome kinzhalFocused = detonate(
        Type::Kinzhal, WarheadKind::Focused,
        Vec3{-1200.0f, 15.0f, -900.0f}, Vec3{0.0f, 0.0f, 0.0f},
        SurfaceKind::Land, 0.30f, var);
    check(kinzhalFocused.kind == ExplosionKind::FocusedJet, "Focused mapped to FocusedJet");
    check(tandemMain(0.30f).visible && kinzhalFocused.shockFrontRadiusM > 5.0f, "Tandem main jet active at 0.30s");

    // 5. Kalibr Cluster & Patriot PAC-3 Kinetic H2K Airburst
    const DetonationOutcome kalibrCluster = detonate(
        Type::Kalibr, WarheadKind::Cluster,
        Vec3{0.0f, 14.0f, -2400.0f}, Vec3{0.0f, 0.0f, 0.0f},
        SurfaceKind::Land, 0.25f, var);
    check(kalibrCluster.kind == ExplosionKind::Cluster, "Kalibr Cluster mapped");

    const DetonationOutcome patriotH2K = detonate(
        Type::Patriot, WarheadKind::Kinetic,
        Vec3{0.0f, 12.0f, 0.0f}, Vec3{420.0f, 380.0f, -640.0f},
        SurfaceKind::Air, 0.18f, var);
    check(patriotH2K.kind == ExplosionKind::HighExplosive && patriotH2K.kineticAirburst,
          "Patriot Kinetic H2K mapped to HighExplosive airburst");
    check(patriotH2K.lifetimeSec < 6.0f && patriotH2K.shockStrength > 0.5f, "H2K airburst crisp lifetime & shock");

    std::printf("[Patriot PAC-3 H2K @ Air] dur=%.2fs vImp=%.0fm/s shockR=%.1fm life=%.1fs\n",
                double(patriotH2K.flightDurationSec), double(patriotH2K.impactSpeedMps),
                double(patriotH2K.shockFrontRadiusM), double(patriotH2K.lifetimeSec));
    std::printf("ALL SHOCKWAVE <-> APOGEE C++20 BRIDGE CHECKS PASSED.\n");
    return 0;
}

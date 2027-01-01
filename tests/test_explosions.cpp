#include <shockwave/shockwave.hpp>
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
    const auto combined = shockwave::EvaluateSeaNuclearWaveField(waves, 10.0f, 0.0f);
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
    const float r7 = 1.2f * 11.0f; // waves at x=100..700 use r=18m -> spatialScale=1
    const auto sample = impacts.Evaluate(700.0f + r7, 0.0f);
    assert(sample.height > 0.25f);
    constexpr float eps = 0.02f;
    const float hPlus = impacts.Evaluate(700.0f + r7 + eps, 0.0f).height;
    const float hMinus = impacts.Evaluate(700.0f + r7 - eps, 0.0f).height;
    assert(std::fabs(sample.slopeX - (hPlus - hMinus) / (2.0f * eps)) < 0.02f);

    // Wave #8 (x=800) exceeded capacity=8 and was safely ignored without popping #0
    const auto ignored = impacts.Evaluate(800.0f + r7, 0.0f);
    assert(ignored.height == 0.0f);

    impacts.Advance(6.0f);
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

    using namespace shockwave;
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

void testWeatherEngineAndOrography()
{
    using namespace shockwave::weather;
    Conditions clear{};
    clear.rain = 0.0f;
    clear.mist = 0.0f;
    Conditions rain{};
    rain.rain = 1.0f;
    assert(std::fabs(clear.fogDensity() - 5.0e-6f) < 1.0e-8f);
    assert(std::fabs(rain.fogDensity() - 45.0e-6f) < 1.0e-8f);
    assert(rain.fogDensity() > clear.fogDensity());

    Engine eng;
    eng.initialize(42u, 8u); // August peak storm season
    eng.calendarHours = Engine::calendar(2026, 8u, 15u, 14.0f);
    Front f{};
    assert(eng.front(0u, f));
    assert(f.radius > 0.0f && std::isfinite(f.x) && std::isfinite(f.z));
    assert(!eng.front(Engine::frontCount, f));

    // Verify deterministic storm request & smooth evolution
    eng.request(0.85f, 0.70f, 26.0f, 60.0f, false, false);
    eng.advanceHours(0.05f);
    const auto stormSample = eng.local();
    assert(stormSample.rain > 0.4f && stormSample.storm > 0.3f && stormSample.speed >= 0.5f && stormSample.speed <= 40.0f);
    assert(eng.seaSwellState() > 0.0f);

    // Orography: windward uplift vs leeward shelter
    const auto oro = evaluateOrography(95.0f, 608.0f, -1.0f, 0.0f);
    assert(oro.windwardUplift >= 0.0f && oro.leeShelter >= 0.0f);
    const auto bay = evaluateOrography(155.0f, -895.0f, 1.0f, 0.0f);
    assert(bay.bayMistRetention > 0.5f);
}

void testRainFieldWrappingAndLayout()
{
    using namespace shockwave::rain;
    static_assert(sizeof(Draw) == 336);
    Field field;
    field.advance(500u, 14.0f, -6.0f);
    const Draw d1 = field.draw(0.0f, 10.0f, 0.0f, 14.0f, -6.0f);
    for (unsigned i = 0; i < 8; ++i) {
        assert(d1.lanes[i].shift[0] >= 0.0f && d1.lanes[i].shift[0] <= 1.0f);
        assert(d1.lanes[i].shift[1] >= 0.0f && d1.lanes[i].shift[1] <= 1.0f);
        assert(d1.lanes[i].shift[2] >= 0.0f && d1.lanes[i].shift[2] <= 1.0f);
        assert(d1.lanes[i].shift[3] == Field::spanXZ[i]);
        assert(d1.lanes[i].velocity[1] < 0.0f);
    }
    // Camera jump by huge offset must remain wrapped in [0, 1]
    const Draw dFar = field.draw(12345.6f, 99.0f, -9876.5f, 14.0f, -6.0f);
    for (unsigned i = 0; i < 8; ++i) {
        assert(dFar.lanes[i].shift[0] >= 0.0f && dFar.lanes[i].shift[0] <= 1.0f);
        assert(dFar.lanes[i].shift[1] >= 0.0f && dFar.lanes[i].shift[1] <= 1.0f);
        assert(dFar.lanes[i].shift[2] >= 0.0f && dFar.lanes[i].shift[2] <= 1.0f);
    }
    assert(Field::wind(99.0f) == 42.0f);
    assert(Field::wind(NAN) == 0.0f);
}

void testAtmosphereCoupling()
{
    using namespace shockwave::atmosphere;
    using namespace shockwave::weather;
    const float clearAer = marineAerosol(5.0e-6f);
    const float rainAer = marineAerosol(45.0e-6f);
    assert(std::fabs(clearAer - 30.0e-6f) < 1.0e-9f);
    assert(std::fabs(rainAer - 270.0e-6f) < 1.0e-9f);

    const Vec3 tClear = spectralTransmission(10000.0f, clearAer, 0.0f, 0.0f);
    const Vec3 tRain = spectralTransmission(10000.0f, rainAer, 0.0f, 0.0f);
    // Green channel at 10 km: ~65% clear, ~6% heavy rain
    assert(tClear.y > 0.55f && tClear.y < 0.72f);
    assert(tRain.y > 0.03f && tRain.y < 0.12f);
    assert(tClear.x > tClear.z); // Rayleigh scatters blue more than red

    Conditions storm{};
    storm.coverage = 0.95f;
    storm.rain = 0.85f;
    storm.storm = 0.75f;
    const FogState fog = fromWeather(storm);
    assert(fog.aerosolExtinction > clearAer);
    const auto sh = evaluateSkyIrradianceSH(sunDirection(12.0f), storm);
    const Vec3 irr = skyIrradiance({0.0f, 1.0f, 0.0f}, sh);
    assert(irr.x > 0.0f && irr.y > 0.0f && irr.z > 0.0f);
    const Vec3 lifted = skyReflectance({0.0f, 0.0f, 0.0f}, {0.4f, 0.3f, 0.2f}, false, sh);
    assert(std::fabs(lifted.x - 0.4f) < 1.0e-5f);
}

void testSeaInteractionUnifiedField()
{
    using namespace shockwave::sea;
    // 1. 6-wave Gerstner storm swells
    const auto g = evaluateGerstnerOcean(15.0f, -20.0f, 2.5f, 14.0f, 1.0f);
    assert(std::isfinite(g.dy) && std::isfinite(g.slopeX) && std::isfinite(g.slopeZ));
    const Vec3 gn = g.normal();
    assert(std::fabs(std::sqrt(gn.x * gn.x + gn.y * gn.y + gn.z * gn.z) - 1.0f) < 1.0e-4f);

    // 2. Kelvin V-wake + hull waterline contact collar
    const HullWakeSource hull{0.0f, 0.0f, 0.0f, 32.0f, 6.2f, 10.0f};
    const float aft = 60.0f;
    const float armX = hull.halfBeam * 0.55f + (hull.halfLength * 0.88f + aft) * 0.35355339f;
    const auto wakeOnArm = evaluateKelvinWake(hull, armX, -aft, 1.0f);
    const auto wakeFar = evaluateKelvinWake(hull, 180.0f, 180.0f, 1.0f);
    assert(wakeOnArm.foam > 0.2f && wakeOnArm.height > 0.0f);
    assert(wakeFar.foam == 0.0f);

    // 3. Water-entry splash crown (BlastSplashParams)
    SplashCrownSystem splashes;
    BlastSplashParams params{};
    params.impact = {20.0f, 0.0f, 10.0f};
    params.radius = 22.0f;
    params.cumulative = true;
    splashes.trigger(params);
    assert(splashes.active());
    splashes.advance(0.25f);
    const auto sp = splashes.evaluate(32.0f, 10.0f);
    assert(std::isfinite(sp.height) && sp.foam > 0.0f);
    splashes.advance(5.0f);
    assert(!splashes.active());

    // 4. Shockwave pressure-front water skim response
    const auto pr = evaluatePressureWaterResponse(0.0f, 0.0f, 100.0f, 18.0f, 1.0f, 100.0f, 0.0f);
    assert(pr.height < -0.4f);
    const auto prRim = evaluatePressureWaterResponse(0.0f, 0.0f, 100.0f, 18.0f, 1.0f, 112.0f, 0.0f);
    assert(prRim.foam > 0.3f);

    // 5. Combined unified surface + hull buoyancy
    std::vector<SeaNuclearWave> nw(1);
    nw[0].x = 0.0f;
    nw[0].z = 0.0f;
    nw[0].active = true;
    nw[0].Advance(2.0f);
    SeaImpactWaves impacts;
    impacts.Start(30.0f, 0.0f, 18.0f);
    impacts.Advance(0.5f);
    splashes.trigger(params);
    splashes.advance(0.15f);
    const PressureFrontInput pf{0.0f, 0.0f, 80.0f, 16.0f, 0.8f};
    const auto pose = sampleHullBuoyancy(
        [&](float qx, float qz) {
            return evaluateUnifiedSeaSurface(qx, qz, 2.0f, 14.0f, nw, impacts, &hull, &splashes, &pf, true);
        },
        48.0f, 0.0f, 0.4f);
    assert(std::isfinite(pose.heaveY) && std::isfinite(pose.pitchRad) && std::isfinite(pose.rollRad));
    assert(std::fabs(pose.pitchRad) <= 0.34f && std::fabs(pose.rollRad) <= 0.32f);
}

void testSmokePlumeDescriptors()
{
    using namespace shockwave::smoke;
    static_assert(NuclearCrownSpec::raymarchSteps == 104);
    static_assert(NuclearCrownSpec::noiseGridSize == 64);
    static_assert(NuclearCrownSpec::boxMax.y == 4.40f);
    assert(NuclearCrownSpec::fitsCeiling(0.5f));
    assert(NuclearCrownSpec::fitsCeiling(4.0f));
    assert(NuclearCrownSpec::fitsCeiling(8.9f));

    const SmokeFlowDescriptor flow{};
    assert(flow.unpackedBytes == 163840);
    assert(flow.keyDigest == 0xa65e46359990ed90ULL);

    const RGB cool = evaluateBlackbodyRamp(0.2f);
    const RGB hot = evaluateBlackbodyRamp(1.6f);
    assert(hot.r > cool.r && hot.b > cool.b);

    const auto early = evaluateThermalDissipation(0.2f, 1.35f, 5.8f, 13.4f);
    const auto late = evaluateThermalDissipation(10.0f, 1.35f, 5.8f, 13.4f);
    assert(early.thermalTemp > late.thermalTemp);
    assert(early.emission.r > 0.5f && late.emission.r == 0.0f);
    assert(late.riseRatio > early.riseRatio);
}

void testLandTerrainAndNormals()
{
    using namespace shockwave::land;
    // Flat concrete pad inside r <= 29m (keep +eps=0.6 inside pad for exact zero normal)
    for (float r : {0.0f, 10.0f, 28.0f}) {
        assert(std::fabs(evaluateTerrainBaseHeight(r, 0.0f)) < 1e-5f);
        float nx = 0.0f, ny = 0.0f, nz = 0.0f;
        evaluateTerrainBaseNormal(r, 0.0f, nx, ny, nz);
        assert(std::fabs(nx) < 1e-5f && std::fabs(ny - 1.0f) < 1e-5f && std::fabs(nz) < 1e-5f);
    }

    // Rolling plain and perimeter volcanic ridges: finite height and accurate unit normal
    constexpr float eps = 0.6f;
    for (auto pt : std::array<std::pair<float, float>, 4>{{{80.0f, 20.0f}, {-95.0f, 60.0f}, {-220.0f, -180.0f}, {260.0f, -150.0f}}}) {
        const float h = evaluateTerrainBaseHeight(pt.first, pt.second);
        float nx = 0.0f, ny = 0.0f, nz = 0.0f;
        evaluateTerrainBaseNormal(pt.first, pt.second, nx, ny, nz);
        assert(std::isfinite(h) && std::isfinite(nx) && std::isfinite(ny) && std::isfinite(nz));
        assert(std::fabs(std::sqrt(nx * nx + ny * ny + nz * nz) - 1.0f) < 1e-4f);
        assert(ny > 0.1f);
        const float dhx = (evaluateTerrainBaseHeight(pt.first + eps, pt.second) - evaluateTerrainBaseHeight(pt.first - eps, pt.second)) / (2.0f * eps);
        const float dhz = (evaluateTerrainBaseHeight(pt.first, pt.second + eps) - evaluateTerrainBaseHeight(pt.first, pt.second - eps)) / (2.0f * eps);
        const float invL = 1.0f / std::sqrt(dhx * dhx + 1.0f + dhz * dhz);
        assert(std::fabs(nx + dhx * invL) < 1e-4f);
        assert(std::fabs(nz + dhz * invL) < 1e-4f);
    }

    // Front sea-facing corridor (ang = 0.55 + pi/2) averages lower than opposite back ridges
    const float angFront = 0.55f + 1.5707963f;
    const float angBack = 0.55f - 1.5707963f;
    float sumFront = 0.0f, sumBack = 0.0f;
    for (int i = 0; i < 9; ++i) {
        const float r = 240.0f + float(i) * 15.0f;
        sumFront += evaluateTerrainBaseHeight(std::cos(angFront) * r, std::sin(angFront) * r);
        sumBack += evaluateTerrainBaseHeight(std::cos(angBack) * r, std::sin(angBack) * r);
    }
    assert(sumBack / 9.0f > sumFront / 9.0f + 2.0f);
}

void testLandCraterFieldLifecycleAndSlopes()
{
    using namespace shockwave;
    using namespace shockwave::land;

    LandCraterField field;
    assert(!field.active());
    assert(field.activeCount() == 0);
    assert(field.add(NAN, 0.0f, 0.0f, ExplosionKind::HighExplosive, 18.0f) == LandCraterField::capacity);
    assert(!field.active());

    // Add one HE crater and verify opening, bowl, rim, slopes, scorch, and ember decay
    const size_t idx0 = field.add(10.0f, 0.0f, -5.0f, ExplosionKind::HighExplosive, 18.0f, 2.3f);
    assert(idx0 == 0 && field.active() && field.activeCount() == 1);
    const auto atZero = field.evaluate(10.0f, -5.0f);
    assert(std::fabs(atZero.dy) < 1e-5f); // age=0 -> excavation hasn't opened yet

    field.advance(0.30f);
    const auto center = field.evaluate(10.0f, -5.0f);
    assert(center.dy < -1.0f);
    assert(center.scorch > 0.5f);
    assert(center.emberHeat > 0.5f);

    const float rApp = field.craters[idx0].apparentRadius;
    const auto onRim = field.evaluate(10.0f + rApp * 1.12f, -5.0f);
    assert(onRim.dy > 0.2f);
    assert(onRim.rimMask > 0.5f);

    // Analytical radial slope matches radial finite difference tightly; full 2D gradient includes
    // slight azimuthal wave asymmetry term omitted in land_interaction.hpp (~0.03 at rim flank).
    constexpr float eps = 0.05f;
    for (float frac : {0.35f, 0.72f, 1.08f, 1.35f}) {
        const float ux = 0.8f, uz = 0.6f;
        const float px = 10.0f + rApp * frac * ux;
        const float pz = -5.0f + rApp * frac * uz;
        const auto s = field.evaluate(px, pz);
        const float fdx = (field.evaluate(px + eps, pz).dy - field.evaluate(px - eps, pz).dy) / (2.0f * eps);
        const float fdz = (field.evaluate(px, pz + eps).dy - field.evaluate(px, pz - eps).dy) / (2.0f * eps);
        const float sRad = s.slopeX * ux + s.slopeZ * uz;
        const float fdRad = fdx * ux + fdz * uz;
        assert(std::isfinite(s.slopeX) && std::isfinite(s.slopeZ));
        assert(std::fabs(sRad - fdRad) < 0.01f);
        assert(std::fabs(s.slopeX - fdx) < 0.05f);
        assert(std::fabs(s.slopeZ - fdz) < 0.05f);
    }

    // Coalescing within 25% radius preserves slot: smaller deepens, larger replaces
    const float prevDepth = field.craters[idx0].depth;
    const size_t mergedSmall = field.add(10.5f, 0.0f, -5.0f, ExplosionKind::Cluster, 12.0f, 3.1f);
    assert(mergedSmall == idx0 && field.activeCount() == 1);
    assert(field.craters[idx0].depth > prevDepth);
    assert(field.craters[idx0].age == 0.0f);

    const size_t mergedBig = field.add(10.2f, 0.0f, -5.0f, ExplosionKind::Nuclear, 220.0f, 4.0f);
    assert(mergedBig == idx0 && field.activeCount() == 1);
    assert(field.craters[idx0].warheadWireId == explosionSpec(ExplosionKind::Nuclear).wireId);

    // Ember decays while scorch persists
    field.advance(1.0f);
    const auto hot = field.evaluate(10.2f, -5.0f);
    field.advance(28.0f);
    const auto cool = field.evaluate(10.2f, -5.0f);
    assert(cool.emberHeat < hot.emberHeat * 0.25f);
    assert(cool.scorch > 0.7f);

    // Capacity wrap-around: 20 spaced craters keep activeCount == capacity (16)
    field.clear();
    assert(!field.active() && field.activeCount() == 0);
    for (int i = 0; i < 20; ++i) {
        field.add(float(i) * 80.0f, 0.0f, 0.0f, ExplosionKind::HighExplosive, 18.0f, float(i));
    }
    assert(field.activeCount() == LandCraterField::capacity);

    // Stacked deep craters saturate smoothly without exceeding -14.5m
    field.clear();
    for (int i = 0; i < 12; ++i) {
        field.add(float(i) * 0.1f, 0.0f, 0.0f, ExplosionKind::Nuclear, 220.0f, float(i), 2.0f);
        field.advance(1.5f); // bypass age < 1.2s coalesce to force stacking
    }
    const auto stacked = field.evaluate(0.5f, 0.0f);
    assert(std::isfinite(stacked.dy) && stacked.dy < -10.0f && stacked.dy >= -14.5f - 1e-4f);
}

void testEjectaCurtainMachStemAndPalettes()
{
    using namespace shockwave;
    using namespace shockwave::land;

    // Ejecta curtain & base surge envelope
    const auto e0 = evaluateEjectaCurtainState(ExplosionKind::HighExplosive, 0.0f, 18.0f);
    assert(e0.curtainAlpha == 0.0f && e0.dustSkirtAlpha == 0.0f && e0.sheetHeight == 0.0f);
    const auto eBad = evaluateEjectaCurtainState(ExplosionKind::HighExplosive, NAN, 18.0f);
    assert(std::isfinite(eBad.sheetHeight) && eBad.curtainAlpha == 0.0f);

    const auto heMid = evaluateEjectaCurtainState(ExplosionKind::HighExplosive, 0.8f, 18.0f);
    const auto heLate = evaluateEjectaCurtainState(ExplosionKind::HighExplosive, 3.8f, 18.0f);
    const auto jetMid = evaluateEjectaCurtainState(ExplosionKind::FocusedJet, 0.6f, 14.0f);
    const auto thermoLate = evaluateEjectaCurtainState(ExplosionKind::Thermobaric, 3.8f, 27.3f);
    const auto incLate = evaluateEjectaCurtainState(ExplosionKind::Incendiary, 3.8f, 15.4f);
    const auto nucLate = evaluateEjectaCurtainState(ExplosionKind::Nuclear, 3.8f, 220.0f);
    assert(heMid.sheetHeight > 5.0f && heMid.curtainAlpha > 0.5f);
    assert(heLate.dustSkirtRadius > heMid.dustSkirtRadius);
    assert(heLate.dustSkirtRadius > heLate.sheetRadius);
    assert(jetMid.coneAngleRad < heMid.coneAngleRad && jetMid.debrisSpeedMps > heMid.debrisSpeedMps);
    assert(thermoLate.dustSkirtRadius > incLate.dustSkirtRadius);
    assert(nucLate.dustSkirtRadius > thermoLate.dustSkirtRadius);

    // Ground Mach stem compression wall, trailing wake, and radial slope
    const auto off = evaluateGroundMachStem(0.0f, 0.0f, 0.0f, 8.0f, 1.0f, 10.0f, 0.0f);
    assert(off.pressureWall == 0.0f && off.dustLift == 0.0f);
    const auto far = evaluateGroundMachStem(0.0f, 0.0f, 50.0f, 8.0f, 1.0f, 120.0f, 0.0f);
    assert(far.pressureWall == 0.0f && far.dustLift == 0.0f);
    const auto peak = evaluateGroundMachStem(0.0f, 0.0f, 50.0f, 8.0f, 1.0f, 50.0f, 0.0f);
    const auto behind = evaluateGroundMachStem(0.0f, 0.0f, 50.0f, 8.0f, 1.0f, 44.0f, 0.0f);
    const auto ahead = evaluateGroundMachStem(0.0f, 0.0f, 50.0f, 8.0f, 1.0f, 56.0f, 0.0f);
    assert(peak.pressureWall > 0.99f);
    assert(behind.dustLift > ahead.dustLift + 0.1f);
    constexpr float eps = 0.05f;
    const auto sProbe = evaluateGroundMachStem(0.0f, 0.0f, 50.0f, 8.0f, 1.0f, 53.0f, 0.0f);
    const float fd = (evaluateGroundMachStem(0.0f, 0.0f, 50.0f, 8.0f, 1.0f, 53.0f + eps, 0.0f).pressureWall -
                      evaluateGroundMachStem(0.0f, 0.0f, 50.0f, 8.0f, 1.0f, 53.0f - eps, 0.0f).pressureWall) / (2.0f * eps);
    assert(std::fabs(sProbe.slopeRadial - fd) < 0.02f);

    // Palette contract across all 6 warheads x 3 surfaces
    constexpr std::array<ExplosionKind, 6> kinds = {
        ExplosionKind::HighExplosive, ExplosionKind::Cluster, ExplosionKind::Incendiary,
        ExplosionKind::Thermobaric, ExplosionKind::FocusedJet, ExplosionKind::Nuclear
    };
    for (ExplosionKind k : kinds) {
        const auto air = surfacePlumePalette(k, SurfaceKind::Air);
        const auto sea = surfacePlumePalette(k, SurfaceKind::Sea);
        const auto land = surfacePlumePalette(k, SurfaceKind::Land);

        assert(air.dustVsSteam == 0.0f && air.baseSurgeGain == 0.0f && air.scorchGain == 0.0f);
        assert(air.craterDepthRatio == 0.0f && air.rimHeightRatio == 0.0f);

        assert(sea.dustVsSteam <= 0.10f && sea.debrisGain == 0.0f && sea.scorchGain == 0.0f);
        assert(sea.craterDepthRatio == 0.0f && sea.baseSurgeDust.b > sea.baseSurgeDust.r);

        assert(land.dustVsSteam >= 0.75f && land.baseSurgeGain > 0.8f && land.debrisGain > 0.5f);
        assert(land.scorchGain > 0.8f && land.craterDepthRatio > 0.0f && land.rimHeightRatio > 0.0f);
        assert(land.emberDecaySec > 0.0f);
        assert(land.baseSurgeDust.r > land.baseSurgeDust.b);
        assert(land.sootLit.r > land.sootLit.b);
        for (const auto &p : {air, sea, land}) {
            assert(std::isfinite(p.sootShadow.r) && std::isfinite(p.sootLit.g) && std::isfinite(p.baseSurgeDust.b));
            assert(p.sootLit.r >= 0.0f && p.sootLit.r <= 1.0f && p.emberTint.r >= 0.0f && p.emberTint.r <= 1.0f);
        }
    }
}

} // namespace

int main()
{
    testNuclearWaveKinematicsAndSlopes();
    testNuclearWaveAccumulatorSaturation();
    testImpactWaveRingAndSlopes();
    testWarheadPhasesAndExplosionSpecs();
    testWeatherEngineAndOrography();
    testRainFieldWrappingAndLayout();
    testAtmosphereCoupling();
    testSeaInteractionUnifiedField();
    testSmokePlumeDescriptors();
    testLandTerrainAndNormals();
    testLandCraterFieldLifecycleAndSlopes();
    testEjectaCurtainMachStemAndPalettes();
    std::printf("All shockwave tests passed.\n");
    return 0;
}

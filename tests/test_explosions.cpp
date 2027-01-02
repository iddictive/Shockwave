#include <shockwave/shockwave.hpp>
#include <array>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <limits>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace {

struct MockAttributes {
    std::map<std::string, uint32_t> dwords;
    std::map<std::string, float> floats;
    std::map<std::string, std::unique_ptr<MockAttributes>> children;

    void SetAttributeUseDword(const char *k, uint32_t v) { dwords[k] = v; }
    void SetAttributeUseFloat(const char *k, float v) { floats[k] = v; }

    uint32_t GetAttributeAsDword(const char *k, uint32_t def = 0u) const {
        const auto it = dwords.find(k);
        return it != dwords.end() ? it->second : def;
    }

    float GetAttributeAsFloat(const char *k, float def = 0.0f) const {
        const auto it = floats.find(k);
        return it != floats.end() ? it->second : def;
    }

    MockAttributes *VerifyAttributeClass(const char *k) {
        auto &ptr = children[k];
        if (!ptr) ptr = std::make_unique<MockAttributes>();
        return ptr.get();
    }

    const MockAttributes *GetAttributeClass(const char *k) const {
        const auto it = children.find(k);
        return it != children.end() ? it->second.get() : nullptr;
    }
};

void testNuclearWaveKinematicsAndSlopes()
{
    shockwave::SeaNuclearWave wave{};
    wave.x = 25.0f;
    wave.z = -15.0f;
    wave.active = true;
    wave.lengthScale = 1.44f; // sqrt = 1.2 -> speed scaled by 1.2

    // Step across peak early crater cavitation (t=0.12s) + propagating radial train
    wave.Advance(0.12f);
    assert(wave.active);
    assert(wave.craterAmplitude > 8.0f);
    const auto centerSample = shockwave::EvaluateSeaNuclearWave(wave, wave.x, wave.z);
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
        assert(std::isfinite(s.dx) && std::isfinite(s.dz));
        assert(std::fabs(s.slopeX - fdX) < 0.03f);
        assert(std::fabs(s.slopeZ - fdZ) < 0.03f);
    }

    // Retiring decay smoothly zeros amplitude and deactivates after retirementTime
    SeaNuclearWave retiringWave = wave;
    retiringWave.retiring = true;
    retiringWave.retirementRemaining = SeaNuclearWave::retirementTime;
    const float ampBeforeRetire = retiringWave.amplitude;
    retiringWave.Advance(1.0f);
    assert(retiringWave.active && retiringWave.amplitude < ampBeforeRetire * 0.75f);
    retiringWave.Advance(2.0f);
    assert(!retiringWave.active && retiringWave.amplitude == 0.0f);

    // Advance past total lifetime -> cleanly deactivated
    wave.Advance(wave.Lifetime());
    assert(!wave.active);
    const auto expired = EvaluateSeaNuclearWave(wave, wave.x, wave.z);
    assert(expired.height == 0.0f && expired.foam == 0.0f && expired.dx == 0.0f && expired.dz == 0.0f);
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
    assert(std::isfinite(combined.height) && std::isfinite(combined.dx) && std::isfinite(combined.dz));
    assert(std::fabs(combined.height) <= 22.0f + 1e-4f);
    const float slopeMag = std::hypot(combined.slopeX, combined.slopeZ);
    assert(slopeMag <= 0.55f + 1e-4f);
}

void testImpactWaveRingAndSlopes()
{
    static_assert(shockwave::SeaImpactWaves::capacity == 8);
    static_assert(shockwave::SeaImpactWaves::speed == 11.0f);
    static_assert(shockwave::SeaImpactWaves::lifetime == 6.0f);

    shockwave::SeaImpactWaves impacts;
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
    const float r7 = 1.2f * SeaImpactWaves::speed; // waves at x=100..700 use r=18m -> spatialScale=1
    const auto sample = impacts.Evaluate(700.0f + r7, 0.0f);
    assert(sample.height > 0.25f);
    assert(sample.foam > 0.0f && sample.foam <= 0.95f);
    constexpr float eps = 0.02f;
    const float hPlus = impacts.Evaluate(700.0f + r7 + eps, 0.0f).height;
    const float hMinus = impacts.Evaluate(700.0f + r7 - eps, 0.0f).height;
    assert(std::fabs(sample.slopeX - (hPlus - hMinus) / (2.0f * eps)) < 0.02f);

    // Zero-distance guard never divides by zero
    SeaImpactWaves originWave;
    originWave.Start(0.0f, 0.0f, 18.0f);
    originWave.Advance(0.05f);
    const auto atOrigin = originWave.Evaluate(0.0f, 0.0f);
    assert(std::isfinite(atOrigin.height) && std::isfinite(atOrigin.slopeX) && std::isfinite(atOrigin.slopeZ));

    // strengthMultiplier scales wave height cleanly
    SeaImpactWaves weakW, strongW;
    weakW.Start(0.0f, 0.0f, 18.0f, 0.5f);
    strongW.Start(0.0f, 0.0f, 18.0f, 2.0f);
    weakW.Advance(1.0f);
    strongW.Advance(1.0f);
    const float hWeak = weakW.Evaluate(SeaImpactWaves::speed * std::sqrt(0.5f), 0.0f).height;
    const float hStrong = strongW.Evaluate(SeaImpactWaves::speed * std::sqrt(2.0f), 0.0f).height;
    assert(hStrong > hWeak * 2.0f);

    // Wave #8 (x=800) exceeded capacity=8 and was safely ignored without popping #0
    const auto ignored = impacts.Evaluate(800.0f + r7, 0.0f);
    assert(ignored.height == 0.0f);

    impacts.Advance(6.0f);
    assert(!impacts.Active());
}

void testFocusedContactArt()
{
    static_assert(shockwave::focused_contact_art::style == storm::focused_contact_art::style);
    static_assert(shockwave::focused_contact_art::style == 11u);
    static_assert(shockwave::focused_contact_art::lifetime == 0.22f);
    static_assert(shockwave::focused_contact_art::extent == 11.0f);

    assert(shockwave::focused_contact_art::drawFlightMesh(false, 0u));
    assert(shockwave::focused_contact_art::drawFlightMesh(false, 3u));
    assert(shockwave::focused_contact_art::drawFlightMesh(true, 0u));
    assert(!shockwave::focused_contact_art::drawFlightMesh(true, 1u));

    assert(!shockwave::focused_contact_art::useCue(false, false, true, false, false, 0u));
    assert(!shockwave::focused_contact_art::useCue(true, true, true, false, false, 0u));
    assert(shockwave::focused_contact_art::useCue(true, false, true, false, false, 0u));
    assert(!shockwave::focused_contact_art::useCue(true, false, true, true, false, 0u));
    assert(!shockwave::focused_contact_art::useCue(true, false, false, false, false, 0u));
    assert(shockwave::focused_contact_art::useCue(true, false, false, true, true, 0u));
    assert(!shockwave::focused_contact_art::useCue(true, false, true, false, true, 1u));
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
    static_assert(explosionLifetimeSeconds(100u) == 9.0f);
    static_assert(explosionLifetimeSeconds(7u) == 12.0f);
    static_assert(explosionSpec(ExplosionKind::Nuclear).defaultMidairAltitudeM == 120.0f);
    static_assert(explosionSpec(ExplosionKind::HighExplosive).defaultMidairAltitudeM == 78.0f);

    for (ExplosionKind k : {ExplosionKind::HighExplosive, ExplosionKind::Cluster, ExplosionKind::Incendiary,
                            ExplosionKind::Thermobaric, ExplosionKind::FocusedJet,
                            ExplosionKind::FocusedContact, ExplosionKind::Nuclear}) {
        const auto spec = explosionSpec(k);
        assert(spec.lifetimeSec > 0.0f);
        assert(spec.defaultRadiusM > 0.0f);
        assert(spec.smokeStartSec >= 0.0f);
        assert(spec.defaultMidairAltitudeM >= 78.0f);
        assert(std::fabs(explosionLifetimeSeconds(spec.wireId) - spec.lifetimeSec) < 1e-4f);
    }

    float prevRadius = 0.0f;
    float prevShock = 0.0f;
    for (uint32_t tier = 1; tier <= 10; ++tier) {
        const auto sSea = evaluateNuclearState(tier, 1.0f, SurfaceKind::Sea);
        const auto sLand = evaluateNuclearState(tier, 1.0f, SurfaceKind::Land);
        assert(sSea.radiusM > prevRadius);
        assert(sSea.visibleShockRadiusM > prevShock);
        assert(sSea.refractionWeight > 0.5f);
        assert(std::fabs(sSea.bandWidthM - 10.5f) < 1e-4f);
        assert(std::fabs(sSea.opticsLifeSec - 8.0f) < 1e-4f);
        assert(std::fabs(sLand.opticsLifeSec - 5.5f) < 1e-4f);
        prevRadius = sSea.radiusM;
        prevShock = sSea.visibleShockRadiusM;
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

    // Save/load round-trip must persist Conditions::mist on from, to, and current
    eng.from.mist = 0.33f;
    eng.to.mist = 0.61f;
    eng.current.mist = 0.78f;
    MockAttributes saved;
    eng.save(&saved);
    Engine restored;
    assert(restored.load(&saved));
    assert(std::fabs(restored.from.mist - 0.33f) < 1e-5f);
    assert(std::fabs(restored.to.mist - 0.61f) < 1e-5f);
    assert(std::fabs(restored.current.mist - 0.78f) < 1e-5f);
    assert(restored.seed == eng.seed && restored.climateSeed == eng.climateSeed);

    // Huge hours must be bounded and remain finite without hanging
    restored.advanceFront(1.0e9f);
    restored.advanceHours(1.0e9f);
    const auto bounded = restored.local();
    assert(std::isfinite(bounded.coverage) && std::isfinite(bounded.speed) && std::isfinite(bounded.mist));

    // Zero seed must self-heal inside random()
    restored.seed = 0u;
    const float r0 = restored.random();
    const float r1 = restored.random();
    assert(restored.seed != 0u && std::isfinite(r0) && std::isfinite(r1) && r0 != r1);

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
    Draw d1 = field.draw(0.0f, 10.0f, 0.0f, 14.0f, -6.0f);
    for (unsigned i = 0; i < 8; ++i) {
        assert(d1.lanes[i].shift[0] >= 0.0f && d1.lanes[i].shift[0] <= 1.0f);
        assert(d1.lanes[i].shift[1] >= 0.0f && d1.lanes[i].shift[1] <= 1.0f);
        assert(d1.lanes[i].shift[2] >= 0.0f && d1.lanes[i].shift[2] <= 1.0f);
        assert(d1.lanes[i].shift[3] == Field::spanXZ[i]);
        assert(d1.lanes[i].velocity[1] < 0.0f);
    }
    setRoofOcclusion(d1, 12.0f, -8.0f, 200.0f, 24.0f, 35.0f);
    assert(std::fabs(d1.roofBounds[0] - 12.0f) < 1e-5f);
    assert(std::fabs(d1.roofBounds[1] + 8.0f) < 1e-5f);
    assert(std::fabs(d1.roofBounds[2] - 0.005f) < 1e-6f);
    assert(std::fabs(d1.roofBounds[3] - 24.0f) < 1e-5f);
    assert(std::fabs(d1.roofEye[3] - 35.0f) < 1e-5f);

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

    // 5. Combined unified surface + 5-point center-weighted hull buoyancy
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

    // Verify 5-point center-weighted buoyancy gives midship weight 2/6
    const auto weighted = sampleHullBuoyancy(
        [](float qx, float qz) {
            SeaSurfaceSample s{};
            s.dy = (std::fabs(qx) < 1e-3f && std::fabs(qz) < 1e-3f) ? 3.0f : 0.0f;
            return s;
        },
        0.0f, 0.0f, 0.0f, 22.0f, 6.0f, 0.0f);
    assert(std::fabs(weighted.heaveY - 1.0f) < 1e-5f);
}

void testSeaWaveDiffraction()
{
    using namespace shockwave;
    using namespace shockwave::sea;

    const ObstacleObb cliff{60.0f, 10.0f, 0.0f, 0.0f, 12.0f, 16.0f, 24.0f, 1u, 0.42f};
    // Windward face of basalt cliff: ~1.8x wave height amplification + breaking surf boost
    const auto windward = evaluateSeaWaveDiffraction(47.5f, 0.0f, 0.0f, 0.0f, 48.5f, 40.0f, &cliff, 1);
    assert(windward.amplitudeScale >= 1.70f && windward.amplitudeScale <= 1.85f);
    assert(windward.surfBoost > 1.2f && windward.lagMeters == 0.0f && windward.wakeShelter == 0.0f);

    // Immediate leeward wake behind cliff: attenuated 0.30..0.55x + significant lateral detour lag
    const auto nearWake = evaluateSeaWaveDiffraction(76.0f, 0.0f, 0.0f, 0.0f, 80.0f, 40.0f, &cliff, 1);
    assert(nearWake.amplitudeScale >= 0.28f && nearWake.amplitudeScale <= 0.56f);
    assert(nearWake.lagMeters > 10.0f && nearWake.wakeShelter > 0.40f);

    // Far downstream behind cliff: wave bends inward & reconnects smoothly
    const auto farWake = evaluateSeaWaveDiffraction(260.0f, 0.0f, 0.0f, 0.0f, 260.0f, 40.0f, &cliff, 1);
    assert(farWake.amplitudeScale > nearWake.amplitudeScale + 0.15f);
    assert(farWake.lagMeters < nearWake.lagMeters);

    // Unobstructed open sea to the side of the headland
    const auto openSea = evaluateSeaWaveDiffraction(60.0f, 80.0f, 0.0f, 0.0f, 100.0f, 40.0f, &cliff, 1);
    assert(std::fabs(openSea.amplitudeScale - 1.0f) < 1e-4f && openSea.lagMeters == 0.0f);

    // Inside solid cliff rock -> zero wave amplitude
    const auto inside = evaluateSeaWaveDiffraction(60.0f, 0.0f, 0.0f, 0.0f, 60.0f, 40.0f, &cliff, 1);
    assert(inside.amplitudeScale == 0.0f && inside.wakeShelter == 1.0f);

    // Ship hull OBB leeward shelter
    const ObstacleObb hull{45.0f, 1.5f, 0.0f, 0.35f, 6.2f, 5.5f, 41.0f, 2u, 0.68f};
    const auto hullLee = evaluateSeaWaveDiffraction(62.0f, 0.0f, 0.0f, 0.0f, 65.0f, 32.0f, &hull, 1);
    assert(hullLee.amplitudeScale < 0.85f && hullLee.lagMeters > 0.0f && hullLee.wakeShelter > 0.15f);
}

void testSmokePlumeDescriptors()
{
    using namespace shockwave::smoke;
    static_assert(NuclearCrownSpec::raymarchSteps == 96);
    static_assert(NuclearCrownSpec::metalRaymarchSteps == 72);
    static_assert(NuclearCrownSpec::noiseGridSize == 64);
    static_assert(NuclearCrownSpec::sunShadowTaps == 2);
    static_assert(NuclearCrownSpec::boxMax.y == 6.40f);
    static_assert(NuclearCrownSpec::disperseStartSec == 5.0f);
    static_assert(NuclearCrownSpec::disperseEndSec == 9.5f);
    static_assert(NuclearCrownSpec::maxLifetimeSec == 9.8f);

    // Verify locked stratified Nuclear climb parity
    const float h1 = NuclearCrownSpec::stemHeight(1.0f);
    const float expectedH1 = 0.24f + 0.92f * std::pow(1.0f, 0.62f) / (1.0f + 0.12f * 1.0f);
    assert(std::fabs(h1 - expectedH1) < 1e-5f);
    const float h4 = NuclearCrownSpec::stemHeight(4.0f);
    const float expectedH4 = 0.24f + 0.92f * std::pow(4.0f, 0.62f) / (1.0f + 0.12f * 4.0f);
    assert(std::fabs(h4 - expectedH4) < 1e-5f);
    assert(h4 > h1 && NuclearCrownSpec::capSpread(4.0f) > NuclearCrownSpec::capSpread(1.0f));

    assert(NuclearCrownSpec::fitsCeiling(0.5f));
    assert(NuclearCrownSpec::fitsCeiling(4.0f));
    assert(NuclearCrownSpec::fitsCeiling(9.8f));

    // smooth01 zero-denom safety
    assert(smooth01(1.0f, 1.0f, 0.5f) == 0.0f);
    assert(smooth01(1.0f, 1.0f, 1.5f) == 1.0f);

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

    // Rolling plain and smooth C-infinity perimeter volcanic ridges: finite height and accurate unit normal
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

    // Verify C-infinity ridge crest smoothness where sin(x*0.018 + z*0.011 + 0.6) == 0 (no C0 cusp!)
    // Solve x*0.018 + (-240)*0.011 + 0.6 = 0 => x = 113.3333f
    const float cx = (240.0f * 0.011f - 0.6f) / 0.018f;
    const float cz = -240.0f;
    constexpr float hStep = 0.05f;
    const float dLeft = (evaluateTerrainBaseHeight(cx, cz) - evaluateTerrainBaseHeight(cx - hStep, cz)) / hStep;
    const float dRight = (evaluateTerrainBaseHeight(cx + hStep, cz) - evaluateTerrainBaseHeight(cx, cz)) / hStep;
    assert(std::fabs(dRight - dLeft) < 0.05f); // C0 abs cusp would have a large discontinuous slope jump!

    // Front sea-facing corridor (ang = 0.55 + pi/2) averages lower than opposite back ridges
    const float angFront = 0.55f + 1.5707963f;
    const float angBack = 0.55f - 1.5707963f;
    float sumFront = 0.0f, sumBack = 0.0f;
    for (int i = 0; i < 9; ++i) {
        const float r = 240.0f + float(i) * 15.0f;
        sumFront += evaluateTerrainBaseHeight(std::cos(angFront) * r, std::sin(angFront) * r);
        sumBack += evaluateTerrainBaseHeight(std::cos(angBack) * r, std::sin(angBack) * r);
    }
    assert(sumBack / 9.0f > sumFront / 9.0f + 1.5f);
    assert(sumBack > sumFront * 1.8f);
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

    // Exact 2D azimuthal + radial gradient must match central finite differences < 0.005 everywhere!
    constexpr float eps = 0.02f;
    for (float angle : {0.0f, 0.6435f, 1.35f, 2.41f, 4.12f}) {
        const float ux = std::cos(angle), uz = std::sin(angle);
        for (float frac : {0.35f, 0.72f, 1.08f, 1.35f}) {
            const float px = 10.0f + rApp * frac * ux;
            const float pz = -5.0f + rApp * frac * uz;
            const auto s = field.evaluate(px, pz);
            const float fdx = (field.evaluate(px + eps, pz).dy - field.evaluate(px - eps, pz).dy) / (2.0f * eps);
            const float fdz = (field.evaluate(px, pz + eps).dy - field.evaluate(px, pz - eps).dy) / (2.0f * eps);
            assert(std::isfinite(s.slopeX) && std::isfinite(s.slopeZ));
            assert(std::fabs(s.slopeX - fdx) < 0.005f);
            assert(std::fabs(s.slopeZ - fdz) < 0.005f);
        }
    }

    // Unified terrain + crater query & cross-section helper
    const auto surf = evaluateTerrainWithCraters(10.0f, -5.0f, field);
    assert(std::isfinite(surf.height) && surf.height < -1.0f && surf.ny > 0.5f);
    std::array<CraterCrossSectionPoint, 9> xsec{};
    sampleCraterCrossSection(field, 10.0f, -5.0f, 1.0f, 0.0f, rApp * 1.5f, xsec);
    assert(xsec[0].heightM < -1.0f && xsec[8].radiusM > rApp);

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

    // C1-smooth saturation across |dy| = 8.0m and exact sech^2 gradient match (< 0.005)
    field.clear();
    for (int i = 0; i < 4; ++i) {
        field.add(float(i) * 0.1f, 0.0f, 0.0f, ExplosionKind::Nuclear, 220.0f, 1.0f, 1.4f);
        field.advance(1.5f); // bypass age < 1.2s coalesce to force stacking past -8.0m
    }
    // Sweep radially across the |dy| == 8.0m threshold verifying zero jump & exact C1 2D gradient
    float prevDy = field.evaluate(0.0f, 0.0f).dy;
    assert(prevDy < -10.0f && prevDy >= -14.5f - 1e-4f);
    bool crossedThreshold = false;
    for (int step = 1; step <= 200; ++step) {
        const float px = float(step) * 0.25f;
        const float pz = float(step) * 0.10f;
        const auto s = field.evaluate(px, pz);
        assert(std::fabs(s.dy - prevDy) < 0.6f); // no 0.72m C0 jump!
        if (prevDy < -8.0f && s.dy > -8.0f) crossedThreshold = true;
        prevDy = s.dy;
        if (step % 10 == 0) {
            const float fdx = (field.evaluate(px + eps, pz).dy - field.evaluate(px - eps, pz).dy) / (2.0f * eps);
            const float fdz = (field.evaluate(px, pz + eps).dy - field.evaluate(px, pz - eps).dy) / (2.0f * eps);
            assert(std::fabs(s.slopeX - fdx) < 0.005f);
            assert(std::fabs(s.slopeZ - fdz) < 0.005f);
        }
    }
    assert(crossedThreshold);
}

void testObstacleDiffraction3D()
{
    using namespace shockwave;

    // Concrete blast baffle wall centered at (20, 3, 0), 2m thick (hx=1), 6m tall (hy=3), 24m wide (hz=12)
    const ObstacleObb wall{20.0f, 3.0f, 0.0f, 0.0f, 1.0f, 3.0f, 12.0f, 0u, 0.55f};
    const float ox = 0.0f, oy = 1.0f, oz = 0.0f;

    // 1. Windward Mach reflection right in front of wall at shock arrival: 1.8x..2.6x pressure!
    const auto windward = evaluateObstacleDiffraction(18.5f, 1.0f, 0.0f, ox, oy, oz, 19.5f, 8.0f, &wall, 1);
    const float windwardPressure = 1.0f + windward.reflectionBoost;
    assert(windwardPressure >= 1.8f && windwardPressure <= 2.6f);
    assert(windward.lagMeters == 0.0f && windward.transmission == 1.0f && windward.shadowMask == 0.0f);
    assert(std::fabs(windward.signedDist - 0.5f) < 1e-4f);
    assert(windward.nx < -0.99f); // outward normal points back toward blast (-X)

    // 2. Immediate leeward acoustic shadow pocket: significant lag (>0) & strong attenuation (<0.6)
    const auto leeNear = evaluateObstacleDiffraction(22.0f, 1.0f, 0.0f, ox, oy, oz, 24.0f, 8.0f, &wall, 1);
    assert(leeNear.shadowMask == 1.0f && leeNear.reflectionBoost == 0.0f);
    assert(leeNear.lagMeters > 2.0f);
    assert(leeNear.transmission >= 0.20f && leeNear.transmission < 0.60f);

    // 3. Downstream Huygens reconnection: lag shrinks and transmission recovers behind the baffle
    const auto leeFar = evaluateObstacleDiffraction(85.0f, 1.0f, 0.0f, ox, oy, oz, 86.0f, 8.0f, &wall, 1);
    assert(leeFar.shadowMask == 1.0f);
    assert(leeFar.lagMeters > 0.0f && leeFar.lagMeters < leeNear.lagMeters);
    assert(leeFar.transmission > leeNear.transmission + 0.12f);

    // 4. Unobstructed lateral flank outside wall end (z = 16 > 12)
    const auto flank = evaluateObstacleDiffraction(22.0f, 1.0f, 16.0f, ox, oy, oz, 27.0f, 8.0f, &wall, 1);
    assert(flank.shadowMask == 0.0f && flank.lagMeters == 0.0f && flank.transmission == 1.0f);

    // 5. Point inside solid wall -> negative SDF, shadowed, heavily attenuated
    const auto inside = evaluateObstacleDiffraction(20.0f, 3.0f, 0.0f, ox, oy, oz, 20.0f, 8.0f, &wall, 1);
    assert(inside.signedDist < 0.0f && inside.shadowMask == 1.0f && inside.transmission <= 0.25f);

    // 6. Rigid-rotation invariance under arbitrary yaw
    const float yaw = 0.73f;
    const float cy = std::cos(yaw), sy = std::sin(yaw);
    const auto rotXZ = [&](float x, float z, float &rx, float &rz) {
        rx = cy * x + sy * z;
        rz = -sy * x + cy * z;
    };
    float rcx = 0.f, rcz = 0.f, rpx = 0.f, rpz = 0.f, rwx = 0.f, rwz = 0.f;
    rotXZ(20.0f, 0.0f, rcx, rcz);
    rotXZ(22.0f, 0.0f, rpx, rpz);
    rotXZ(18.5f, 0.0f, rwx, rwz);
    const ObstacleObb rotWall{rcx, 3.0f, rcz, yaw, 1.0f, 3.0f, 12.0f, 0u, 0.55f};
    const auto rotLee = evaluateObstacleDiffraction(rpx, 1.0f, rpz, 0.0f, 1.0f, 0.0f, 24.0f, 8.0f, &rotWall, 1);
    const auto rotWind = evaluateObstacleDiffraction(rwx, 1.0f, rwz, 0.0f, 1.0f, 0.0f, 19.5f, 8.0f, &rotWall, 1);
    assert(std::fabs(rotLee.lagMeters - leeNear.lagMeters) < 1e-4f);
    assert(std::fabs(rotLee.transmission - leeNear.transmission) < 1e-4f);
    assert(std::fabs(rotWind.reflectionBoost - windward.reflectionBoost) < 1e-4f);
    assert(std::fabs(rotWind.signedDist - windward.signedDist) < 1e-4f);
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

void testBleveChainReactionAndPressureSensors()
{
    using namespace shockwave;

    // 1. BLEVE chain-reaction threshold, causal arrival timing, cookoff delay & yield scaling
    {
        const Vec3 blastOrigin{0.0f, 1.0f, 0.0f};
        const Vec3 fuelTankPos{24.0f, 1.0f, 0.0f}; // 24 m standoff
        constexpr float shockSpeed = 480.0f;

        // Just below 45 kPa rupture threshold -> tank holds, zero secondary detonation
        const auto below = evaluateBleveChainReaction(fuelTankPos, blastOrigin, 44.9f, shockSpeed);
        assert(!below.triggered);
        assert(std::fabs(below.arrivalSec - (24.0f / shockSpeed)) < 1e-4f);
        assert(below.secondaryDetonationSec == 0.0f);
        assert(below.secondaryYieldScale == 0.0f);

        // At 45 kPa threshold -> ruptures and detonates exactly 0.45 s after shock arrival
        const auto atThresh = evaluateBleveChainReaction(fuelTankPos, blastOrigin, 45.0f, shockSpeed);
        assert(atThresh.triggered);
        assert(std::fabs(atThresh.arrivalSec - (24.0f / shockSpeed)) < 1e-4f);
        assert(std::fabs(atThresh.secondaryDetonationSec - (atThresh.arrivalSec + 0.45f)) < 1e-4f);
        assert(atThresh.secondaryYieldScale >= 0.85f && atThresh.secondaryYieldScale <= 1.35f);

        // Higher overpressure -> strictly stronger secondary BLEVE yield scale, bounded cleanly
        const auto severe = evaluateBleveChainReaction(fuelTankPos, blastOrigin, 160.0f, shockSpeed, 45.0f, 0.45f);
        assert(severe.triggered);
        assert(severe.secondaryYieldScale > atThresh.secondaryYieldScale + 0.15f);
        assert(severe.secondaryYieldScale <= 1.35f + 1e-5f);
        assert(std::fabs(severe.secondaryDetonationSec - (severe.arrivalSec + 0.45f)) < 1e-4f);
    }

    // 2. Sheltered vs unobstructed Friedlander pressure sensors at EQUAL distance behind concrete blast baffle!
    {
        const Vec3 blastOrigin{0.0f, 1.0f, 0.0f};
        // Proving-range concrete blast baffle wall at x = 20 m (2 m thick, 6 m tall, 24 m wide)
        const BlastObstacle baffleWall{20.0f, 3.0f, 0.0f, 0.0f, 1.0f, 3.0f, 12.0f, 0u, 0.55f};

        // Sensor A directly behind the concrete blast baffle at R = 25 m
        const Vec3 shelteredPos{25.0f, 1.0f, 0.0f};
        // Sensor B unobstructed at the EXACT SAME distance R = 25 m
        const Vec3 unobstructedPos{0.0f, 1.0f, 25.0f};
        // Sensor C on windward blast-facing side right in front of the concrete baffle
        const Vec3 windwardPos{18.5f, 1.0f, 0.0f};

        const auto sheltered = evaluatePressureSensor(shelteredPos, blastOrigin, 1.0f, &baffleWall, 1u);
        const auto unobstructed = evaluatePressureSensor(unobstructedPos, blastOrigin, 1.0f, &baffleWall, 1u);
        const auto windward = evaluatePressureSensor(windwardPos, blastOrigin, 1.0f, &baffleWall, 1u);

        assert(std::fabs(sheltered.distanceM - 25.0f) < 1e-4f);
        assert(std::fabs(unobstructed.distanceM - 25.0f) < 1e-4f);
        assert(std::fabs(sheltered.incidentPeakKpa - unobstructed.incidentPeakKpa) < 1e-3f);
        assert(sheltered.sheltered);
        assert(!unobstructed.sheltered);
        assert(!windward.sheltered);

        // Sheltered sensor behind concrete baffle must measure significantly lower peakKpa and later arrival!
        assert(sheltered.peakKpa > 5.0f && unobstructed.peakKpa > 35.0f);
        assert(sheltered.peakKpa < unobstructed.peakKpa * 0.65f);
        assert(sheltered.transmission >= 0.20f && sheltered.transmission < 0.65f);
        assert(sheltered.lagMeters > 1.5f && unobstructed.lagMeters == 0.0f);
        assert(sheltered.arrivalSec > unobstructed.arrivalSec + 0.003f);

        // Windward sensor in front of baffle measures Mach reflection amplification (> 1.7x incident)
        assert(windward.reflectionBoost > 0.7f);
        assert(windward.peakKpa > windward.incidentPeakKpa * 1.7f);

        // Verify baffle protection prevents secondary BLEVE cookoff on a sheltered fuel tank vs exposed tank!
        const Vec3 exposedTank{0.0f, 1.0f, 24.0f};
        const Vec3 shelteredTank{24.0f, 1.0f, 0.0f};
        const auto exposedRead = evaluatePressureSensor(exposedTank, blastOrigin, 1.0f, &baffleWall, 1u);
        const auto shelteredRead = evaluatePressureSensor(shelteredTank, blastOrigin, 1.0f, &baffleWall, 1u);
        const auto exposedBleve = evaluateBleveChainReaction(exposedTank, blastOrigin, exposedRead.peakKpa, 480.0f);
        const auto shelteredBleve = evaluateBleveChainReaction(shelteredTank, blastOrigin, shelteredRead.peakKpa, 480.0f);
        assert(exposedRead.peakKpa >= 45.0f && exposedBleve.triggered);
        assert(shelteredRead.sheltered && shelteredRead.peakKpa < 30.0f && !shelteredBleve.triggered);

        // 3. Multi-sensor 4-post Friedlander probe array (25 / 50 / 90 / 140 m) + Hopkinson-Cranz yield scaling
        const std::array<Vec3, 4> openPosts = {{
            {0.0f, 1.0f, 25.0f},
            {0.0f, 1.0f, 50.0f},
            {0.0f, 1.0f, 90.0f},
            {0.0f, 1.0f, 140.0f},
        }};
        const auto readings = evaluatePressureSensorArray(openPosts, blastOrigin, 1.0f, &baffleWall, 1u);
        for (std::size_t i = 0u; i < readings.size(); ++i) {
            assert(!readings[i].sheltered);
            assert(readings[i].peakKpa > 0.5f && readings[i].arrivalSec > 0.0f);
            if (i > 0u) {
                assert(readings[i].peakKpa < readings[i - 1u].peakKpa);
                assert(readings[i].arrivalSec > readings[i - 1u].arrivalSec);
            }
        }

        // Hopkinson-Cranz cube-root invariance: 8x yield at 50 m == 1x yield at 25 m (Z = R / W^(1/3))
        const auto scaled8xAt50m = evaluatePressureSensor({0.0f, 1.0f, 50.0f}, blastOrigin, 8.0f, nullptr, 0u);
        assert(std::fabs(scaled8xAt50m.peakKpa - readings[0].peakKpa) < 1e-2f);

        std::printf("  BLEVE & Sensors -> open25m=%.1fkPa(t=%.3fs) sheltered25m=%.1fkPa(t=%.3fs,T=%.2f) windward=%.1fkPa | exposedBleve=%d shelteredBleve=%d\n",
                    double(unobstructed.peakKpa), double(unobstructed.arrivalSec),
                    double(sheltered.peakKpa), double(sheltered.arrivalSec), double(sheltered.transmission),
                    double(windward.peakKpa), int(exposedBleve.triggered), int(shelteredBleve.triggered));
    }
}

void testNaNInfFuzzAllHeaders()
{
    using namespace shockwave;
    const float kNan = std::numeric_limits<float>::quiet_NaN();
    const float kInf = std::numeric_limits<float>::infinity();
    const std::array<float, 6> nasty = {kNan, kInf, -kInf, 0.0f, -0.0f, -1.0e6f};

    for (float v : nasty) {
        // explosion_profiles.hpp & phonk_warhead.hpp
        assert(std::isfinite(cubeRootBlastRadius(v, v, v, v)));
        assert(std::isfinite(cubeRootBlastRadius(18.0f, 450.0f, 450.0f, v)));
        const auto ns = evaluateNuclearState(0u, v, SurfaceKind::Land);
        assert(std::isfinite(ns.radiusM) && std::isfinite(ns.pressureFrontM) && std::isfinite(ns.bandWidthM));
        const auto tp = tandemPrecursor(v);
        const auto tm = tandemMain(v);
        assert(std::isfinite(tp.age) && std::isfinite(tm.age));
        (void)impactNeedsPressureSnapshot(tandemWarhead, v);

        // smoke_plume.hpp
        assert(std::isfinite(smoke::NuclearCrownSpec::stemHeight(v)));
        assert(std::isfinite(smoke::NuclearCrownSpec::capSpread(v)));
        assert(std::isfinite(smoke::NuclearCrownSpec::crownTopNorm(v)));
        assert(std::isfinite(smoke::smooth01(v, v, v)));
        const auto bb = smoke::evaluateBlackbodyRamp(v);
        assert(std::isfinite(bb.r) && std::isfinite(bb.g) && std::isfinite(bb.b));
        const auto td = smoke::evaluateThermalDissipation(v, v, v, v);
        assert(std::isfinite(td.density) && std::isfinite(td.thermalTemp) && std::isfinite(td.emission.r));

        // land_interaction.hpp
        assert(std::isfinite(land::evaluateTerrainBaseHeight(v, v)));
        float nx = 0.f, ny = 0.f, nz = 0.f;
        land::evaluateTerrainBaseNormal(v, v, nx, ny, nz);
        assert(std::isfinite(nx) && std::isfinite(ny) && std::isfinite(nz));
        land::LandCraterField cf;
        (void)cf.add(v, v, v, ExplosionKind::HighExplosive, v, v, v);
        cf.advance(v);
        const auto cs = cf.evaluate(v, v);
        assert(std::isfinite(cs.dy) && std::isfinite(cs.slopeX) && std::isfinite(cs.slopeZ));
        const auto ts = land::evaluateTerrainWithCraters(v, v, cf);
        assert(std::isfinite(ts.height) && std::isfinite(ts.nx) && std::isfinite(ts.ny));
        const auto gm = land::evaluateGroundMachStem(v, v, v, v, v, v, v);
        assert(std::isfinite(gm.dustLift) && std::isfinite(gm.pressureWall) && std::isfinite(gm.slopeRadial));
        const ObstacleObb badObs{v, v, v, v, v, v, v, 0u, v};
        const auto df = evaluateObstacleDiffraction(v, v, v, 0.f, 0.f, 0.f, v, v, &badObs, 1);
        assert(std::isfinite(df.lagMeters) && std::isfinite(df.transmission) && std::isfinite(df.reflectionBoost));
        const auto bl = evaluateBleveChainReaction({v, v, v}, {0.f, 0.f, 0.f}, v, v, v, v);
        assert(std::isfinite(bl.arrivalSec) && std::isfinite(bl.secondaryDetonationSec) && std::isfinite(bl.secondaryYieldScale));
        const auto ps = evaluatePressureSensor({v, v, v}, {0.f, 0.f, 0.f}, v, &badObs, 1u);
        assert(std::isfinite(ps.distanceM) && std::isfinite(ps.peakKpa) && std::isfinite(ps.arrivalSec) && std::isfinite(ps.transmission));

        // sea_impact_wave.hpp & sea_nuclear_wave.hpp
        SeaImpactWaves siw;
        siw.Start(v, v, v, v);
        siw.Advance(v);
        const auto sis = siw.Evaluate(v, v);
        assert(std::isfinite(sis.height) && std::isfinite(sis.slopeX) && std::isfinite(sis.foam));

        SeaNuclearWave snw{};
        snw.active = true;
        snw.x = v;
        snw.z = v;
        snw.lengthScale = v;
        assert(std::isfinite(snw.Lifetime()));
        snw.Advance(v);
        const auto sns = EvaluateSeaNuclearWave(snw, v, v);
        assert(std::isfinite(sns.height) && std::isfinite(sns.slopeX) && std::isfinite(sns.dx));
        (void)snw.IntersectsBox(v, v, v, v);

        // sea_interaction.hpp
        const auto ger = sea::evaluateGerstnerOcean(v, v, v, v, v);
        assert(std::isfinite(ger.dy) && std::isfinite(ger.slopeX) && std::isfinite(ger.foam));
        const sea::HullWakeSource badHull{v, v, v, v, v, v};
        const auto kw = sea::evaluateKelvinWake(badHull, v, v, v);
        assert(std::isfinite(kw.height) && std::isfinite(kw.foam));
        sea::SplashCrownSystem scs;
        sea::BlastSplashParams bsp{};
        bsp.impact = {v, v, v};
        bsp.radius = v;
        scs.trigger(bsp);
        scs.advance(v);
        const auto scsS = scs.evaluate(v, v);
        assert(std::isfinite(scsS.height) && std::isfinite(scsS.foam));
        const auto pwr = sea::evaluatePressureWaterResponse(v, v, v, v, v, v, v);
        assert(std::isfinite(pwr.height) && std::isfinite(pwr.foam));
        const auto swd = sea::evaluateSeaWaveDiffraction(v, v, 0.f, 0.f, v, v, &badObs, 1);
        assert(std::isfinite(swd.amplitudeScale) && std::isfinite(swd.lagMeters) && std::isfinite(swd.surfBoost));
        const auto bp = sea::sampleHullBuoyancy(
            [&](float qx, float qz) { return sea::evaluateGerstnerOcean(qx, qz, 1.0f); },
            v, v, v, v, v, v);
        assert(std::isfinite(bp.heaveY) && std::isfinite(bp.pitchRad) && std::isfinite(bp.rollRad));

        // atmosphere.hpp
        assert(std::isfinite(atmosphere::marineAerosol(v)));
        assert(std::isfinite(atmosphere::marineColumn(v, v, v)));
        assert(std::isfinite(atmosphere::marineColumn(30.0e-6f, kNan, 0.0f)));
        const auto tr = atmosphere::spectralTransmission(1000.0f, 30.0e-6f, v, v);
        assert(std::isfinite(tr.x) && std::isfinite(tr.y) && std::isfinite(tr.z));
        const auto ta = atmosphere::throughAir({v, v, v}, {v, v, v}, {v, v, v});
        assert(std::isfinite(ta.x) && std::isfinite(ta.y) && std::isfinite(ta.z));
        weather::Conditions badCond{v, v, v, v, v, v};
        assert(std::isfinite(badCond.fogDensity()));
        const auto sh = atmosphere::evaluateSkyIrradianceSH({v, v, v}, badCond);
        const auto irr = atmosphere::skyIrradiance({v, v, v}, sh);
        assert(std::isfinite(irr.x) && std::isfinite(irr.y) && std::isfinite(irr.z));
        const auto fg = atmosphere::fromWeather(badCond, v);
        assert(std::isfinite(fg.fogDensity) && std::isfinite(fg.horizonColor.x));
        atmosphere::DynamicSkyTemporal dst;
        dst.update(v, v, v);
        assert(std::isfinite(dst.coverage) && std::isfinite(dst.density));

        // weather_engine.hpp
        const auto oro = weather::evaluateOrography(v, v, v, v, v);
        assert(std::isfinite(oro.windwardUplift) && std::isfinite(oro.leeShelter) && std::isfinite(oro.bayMistRetention));
        weather::Engine we;
        we.initialize(0u, 1u);
        we.current = badCond;
        we.request(v, v, v, v, false, false);
        we.advanceFront(v);
        we.advanceHours(v);
        const auto wc = we.sample(v, v);
        assert(std::isfinite(wc.coverage) && std::isfinite(wc.speed) && std::isfinite(wc.mist));

        // rain_field.hpp
        rain::Field rf;
        rf.advance(500u, v, v);
        auto rd = rf.draw(v, v, v, v, v);
        rain::setRoofOcclusion(rd, v, v, v, v, v);
        for (unsigned i = 0; i < 8; ++i) {
            assert(std::isfinite(rd.lanes[i].shift[0]) && std::isfinite(rd.lanes[i].velocity[0]));
        }
        assert(std::isfinite(rd.roofBounds[2]) && std::isfinite(rd.roofEye[3]));
    }
}

} // namespace

int main()
{
    testNuclearWaveKinematicsAndSlopes();
    testNuclearWaveAccumulatorSaturation();
    testImpactWaveRingAndSlopes();
    testFocusedContactArt();
    testWarheadPhasesAndExplosionSpecs();
    testWeatherEngineAndOrography();
    testRainFieldWrappingAndLayout();
    testAtmosphereCoupling();
    testSeaInteractionUnifiedField();
    testSeaWaveDiffraction();
    testSmokePlumeDescriptors();
    testLandTerrainAndNormals();
    testLandCraterFieldLifecycleAndSlopes();
    testObstacleDiffraction3D();
    testEjectaCurtainMachStemAndPalettes();
    testBleveChainReactionAndPressureSensors();
    testNaNInfFuzzAllHeaders();
    std::printf("All shockwave tests passed (17 suites).\n");
    return 0;
}

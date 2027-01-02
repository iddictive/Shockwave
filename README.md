<div align="center">
  <img src="docs/assets/app-icon.png" alt="Shockwave icon" width="76">
  <br />
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/shockwave-wordmark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/shockwave-wordmark-light.svg">
    <img alt="Shockwave" src="docs/assets/shockwave-wordmark-dark.svg">
  </picture>
  <p>Header-only C++20 blast physics, 3D spatial diffraction, ocean wave trains, and Metal & WebGL2 volumetric shaders.</p>
  <p>
    <a href="https://iddictive.github.io/Shockwave/"><strong>Live 3D Sandbox</strong></a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="https://www.youtube.com/watch?v=E1qjK5J9izE">4K Film</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#quick-start">Quick Start</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#reference">Reference</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#license">License</a>
  </p>
  <p><sub>License: <a href="LICENSE">PolyForm Noncommercial 1.0.0</a> + <a href="COMMERCIAL_LICENSE.md">Commercial</a></sub></p>
</div>

<p align="center">
  <a href="https://www.youtube.com/watch?v=E1qjK5J9izE"><img src="docs/assets/hero-loop.webp" alt="Animated showcase of Shockwave ocean detonation, optical RGB shockwave dispersion, buoyant nuclear anvil, and heaving USS Arleigh Burke destroyer" width="100%"></a>
  <br />
  <sub><i><a href="https://iddictive.github.io/Shockwave/">Launch interactive 3D sandbox →</a> &nbsp;·&nbsp; Watch in 4K60 (<a href="https://www.youtube.com/watch?v=E1qjK5J9izE">EN</a> · <a href="https://www.youtube.com/watch?v=Rv-d4ZsxJPg">RU</a>) &nbsp;·&nbsp; Paired with <a href="https://github.com/iddictive/Apogee">Apogee</a></i></sub>
</p>

<br />

### Why Shockwave

Drive CPU blast physics, 3D OBB spatial diffraction, ocean wave heave, and GPU volumetric raymarchers from one zero-dependency C++20 header.

- **Shared C++20 physics & 3D OBB diffraction:** Calibrated yield scaling across 6 warheads × 3 surfaces (`Sea`, `Land`, `Midair`), C∞ ridges, C1 `tanh`-saturated craters, exact 3D OBB windward Mach reflection & Huygens wrap (`evaluateObstacleDiffraction`, `evaluateSeaWaveDiffraction`), causal fuel-tank BLEVE cook-off (`evaluateBleveChainReaction`), and Friedlander kPa blast pressure sensors (`evaluatePressureSensor`) live in `<shockwave/shockwave.hpp>`.
- **Volumetric plumes & optical shockwaves:** 64³ lattice raymarching with stratified anvil climb, non-synchronous convective smoke shredding, silver-white Wilson dome & twin stem collars, Cauchy `B > G > R` shock dispersion, and 3D OBB base-surge curl & solid exclusion.
- **Natural 8-swell ocean & coastal cliffs:** `SeaNuclearWave`, `SeaImpactWaves`, and `sea::evaluateUnifiedSeaSurface` pair an 8-swell trochoidal Gerstner storm spectrum with exact blast heights, slopes, 5-point vessel buoyancy, `1.8×` cliff reflection, and leeward wave shadows.
- **Apple Metal GPU renderer (zero AppKit):** Foundation + Metal Objective-C++ shaders (`phonk_ordnance_render.hpp`, `cluster_impact_render.hpp`) with OBB diffraction and smoke deflection, 0 compiler warnings, and `MTL_DEBUG_LAYER=1` validated GPU tests (`shockwave_metal_tests`).
- **Optional Apogee C++20 bridge:** Opt-in `-DSHOCKWAVE_WITH_APOGEE=ON` (`<shockwave/apogee_bridge.hpp>`) couples `Apogee` terminal missile kinematics into Shockwave blast, wave, crater, and diffraction solvers with zero circular build dependency.

Pair with **[Apogee](https://github.com/iddictive/Apogee)** for multi-phase missile trajectories and SAM interception.

<br />

### Live 3D Sandbox

Run an offline Three.js r188 5-pass Linear HDR, AgX Filmic, and Blue-Noise Bilateral WebGL2 sandbox at 60 FPS Retina 2× with live cross-repo **[Apogee](https://github.com/iddictive/Apogee)** inbound missile strikes across **Sea** (360° polar 8-swell GPU ocean, ballistic splash crowns & foam sheets, volumetric storm clouds & lightning, wet triplanar basalt cliff, DDG-51 hull spark ricochets & deck scorch), **Land** (cumulative Proving Range destructibility with breachable concrete blast baffle, observation bunker, shatterable ISO containers, toppling radar mast, secondary BLEVE fuel tank, armored turret-toss cook-off, and live kPa blast sensors), and **Midair** — featuring full-resolution Pass 3c true-3D `FocusedJet` volumetric torus + Mach-diamond plasma lances, non-synchronous convective smoke shredding, 36 weeping white-phosphorus incendiary streamers, speed-of-sound spatial WebAudio acoustics, FLIR / Schlieren / iris optical sensor modes, Day / Dusk / Night presets, a cinematic auto-camera director with acoustic recoil, EN/RU physical-keycode WASD free-flight + hotkeys, an Apple-Camera mobile darkroom UI, and 18 standalone + combined C++20 snippets in `{} C++`.

<p align="center">
  <a href="https://iddictive.github.io/Shockwave/"><img src="docs/assets/preview-nuclear.png" alt="Nuclear Sea detonation with stratified cauliflower mushroom, vaulted Wilson dome, twin stem collars, cavitation crater, DDG-51 destroyer, and unified Darkroom HUD" width="49%"></a>
  <a href="https://iddictive.github.io/Shockwave/"><img src="docs/assets/preview-land.png" alt="Land proving range detonation against the destructible concrete blast baffle and ISO containers showing C1 crater excavation, buoyant fireball, and ricocheting sparks" width="49%"></a>
</p>

<p align="center">
  <a href="https://iddictive.github.io/Shockwave/"><img src="docs/assets/preview-waves.png" alt="Dispersive nuclear ocean wave reflecting off the wet triplanar basalt headland and lifting the USS Arleigh Burke DDG-51 destroyer" width="49%"></a>
  <a href="https://iddictive.github.io/Shockwave/"><img src="docs/assets/preview-focused-jet.png" alt="Forward-firing tandem shaped-charge FocusedJet true-3D volumetric torus and coaxial Mach-diamond plasma lance striking the sea surface beside the DDG-51 destroyer" width="49%"></a>
</p>

```sh
python3 -m http.server 8080 --directory demo
```

<br />

### Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/exploded-blast-layers-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/exploded-blast-layers-light.svg">
    <img src="docs/assets/exploded-blast-layers-dark.svg" alt="Technical physics cross-section of Shockwave layers from shared C++20 and Metal contract through dispersive ocean cavitation, C1 land craters, raymarched mushroom plume, and Cauchy optical shockwave" width="100%">
  </picture>
</p>

<br />

### Quick Start

Add Shockwave via CMake (`add_subdirectory` or `find_package(shockwave CONFIG REQUIRED)`) or copy `include/` directly—zero dependencies beyond the C++20 standard library.

```cmake
add_subdirectory(third_party/shockwave)
target_link_libraries(your_game PRIVATE shockwave::shockwave)
```

```cpp
#include <shockwave/shockwave.hpp>
#include <cmath>

int main() {
    using namespace shockwave;

    // 1. Query yield-scaled fireball, shock radius & surface coupling
    const auto nuc = evaluateNuclearState(/*tier=*/3, /*ageSeconds=*/1.25f, SurfaceKind::Sea);

    // 2. Step the ocean blast wave and read vessel elevation + slopes
    SeaNuclearWave wave{};
    wave.x = 0.0f;
    wave.z = 0.0f;
    wave.active = true;
    wave.Advance(1.25f);

    const SeaNuclearWaveSample sea = EvaluateSeaNuclearWave(wave, wave.Front(), 0.0f);

    // 3. Evaluate 3D OBB spatial diffraction (windward Mach boost + leeward Huygens wrap)
    const ObstacleObb baffle{20.0f, 3.0f, 0.0f, 0.0f, 1.0f, 3.0f, 12.0f, 0u, 0.55f};
    const auto windward = evaluateObstacleDiffraction(18.5f, 1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 19.5f, 8.0f, &baffle, 1);
    const auto leeward = evaluateObstacleDiffraction(22.5f, 1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 25.0f, 8.0f, &baffle, 1);

    // 4. Drive tandem shaped-charge phasing
    const auto precursor = tandemPrecursor(0.10f);
    const auto mainJet = tandemMain(0.24f);

    return (std::isfinite(nuc.pressureFrontM) && std::isfinite(sea.height) &&
            windward.reflectionBoost > 0.5f && leeward.lagMeters > 0.0f &&
            precursor.visible && mainJet.visible) ? 0 : 1;
}
```

```sh
cmake -B build -DSHOCKWAVE_BUILD_TESTS=ON -DSHOCKWAVE_BUILD_EXAMPLES=ON
cmake --build build && ctest --test-dir build --output-on-failure && ./build/shockwave_quickstart
# Optional cross-repo Apogee strike bridge (links sibling ../Apogee, installed package, or FetchContent)
cmake -B build-bridge -DSHOCKWAVE_WITH_APOGEE=ON && cmake --build build-bridge && ./build-bridge/shockwave_apogee_strike
```

```sh
clang++ -std=c++20 -O2 -Wall -Wextra -Wpedantic -Werror -Iinclude tests/test_explosions.cpp -o /tmp/shockwave_tests && /tmp/shockwave_tests
clang++ -std=c++20 -O2 -Wall -Wextra -Wpedantic -Werror -Iinclude examples/quickstart.cpp -o /tmp/shockwave_quick && /tmp/shockwave_quick
clang++ -std=c++20 -ObjC++ -fobjc-arc -O2 -Wall -Wextra -Wpedantic -Werror -Iinclude -framework Metal -framework Foundation tests/test_metal_shaders.mm -o /tmp/shockwave_metal && /tmp/shockwave_metal
```

<br />

### Reference

<details>
<summary><strong>Warhead Profiles (6 calibrated detonation models)</strong></summary>

| Model | Radius | TNT Equiv | Flame Window | Lifetime | Signature Behavior |
| --- | ---: | ---: | ---: | ---: | --- |
| `Nuclear` | 220 m · `cbrt(tier)` | 15 kt (tier 1) | 4.20 s | 9.0 s | Stratified anvil mushroom cap, vaulted Wilson dome, twin stem collars, Cauchy shock dome & 14 m wave train |
| `Thermobaric` | 27.3 m (`3.2×`) | 750 kg | 1.35 s | 14.0 s | Sustained fuel-air fireball & expanded pressure dome |
| `HighExplosive` | 18.0 m (`2.5×`) | 450 kg | 0.84 s | 12.0 s | 5-lobe blast core transitioning to dark soot column |
| `Cluster` | 15.0 m (`2.0×`) | 18 kg / sub | 0.56 s | 8.5 s | Multi-submunition cascade with coalescing ripple rings & bouncing cleaved debris |
| `Incendiary` | 15.4 m (`2.5×`) | 280 kg | 2.45 s | 16.5 s | 36 weeping white-phosphorus streamers, persistent ground burn pools & dense rising ash |
| `FocusedJet` | 14.0 m (`2.6×`) | 160 kg | 0.62 s | 12.0 s | Two-stage standoff 3D volumetric torus + coaxial Mach-diamond plasma lance & crater breach plume |

</details>

<details>
<summary><strong>Header & Module Map (C++20 simulation + Apple Metal raymarchers)</strong></summary>

All portable simulation headers are included from `<shockwave/shockwave.hpp>` and depend only on the C++20 standard library:

| Header | Namespace | Responsibility |
| --- | --- | --- |
| `include/shockwave/explosion_profiles.hpp` | `shockwave` | Calibration profiles (`Nuclear`, `HighExplosive`, `Cluster`, `Incendiary`, `Thermobaric`, `FocusedJet`, `FocusedContact`) with yields, burn windows, `bandWidthM`, and `opticsLifeSec` |
| `include/shockwave/sea_nuclear_wave.hpp` | `shockwave` | Allocation-free blast cavity and dispersive wave-train solver with `tanh` clamping and analytical slopes |
| `include/shockwave/sea_impact_wave.hpp` | global | Fixed-capacity ring buffer for conventional and cluster impact wave coalescence (`SeaImpactWaves::speed`) |
| `include/shockwave/phonk_warhead.hpp` | `shockwave` | Two-stage tandem shaped-charge phasing (`0.16 s` precursor + `0.22 s` delayed plasma lance) |
| `include/shockwave/focused_contact_art.hpp` | `shockwave::focused_contact_art` | Focused contact glint lifetime, extent, and wire style metadata |
| `include/shockwave/weather_engine.hpp` | `shockwave::weather` | Deterministic storm-front advection, wind/rain/mist evolution, gusting, persistence, and orographic shelter |
| `include/shockwave/rain_field.hpp` | `shockwave::rain` | 8 interleaved coprime rain populations, wind drift, roof occlusion (`setRoofOcclusion`), and 336-byte `Draw` uniform |
| `include/shockwave/atmosphere.hpp` | `shockwave::atmosphere` | Marine aerosol extinction, Rayleigh spectral transmission, first-order SH sky irradiance, and fog coupling |
| `include/shockwave/sea_interaction.hpp` | `shockwave::sea` | Unified 8-swell trochoidal Gerstner storm spectrum, hull waterline foam & Kelvin V-wake, 5-point `sampleHullBuoyancy`, splash crowns, and `evaluateSeaWaveDiffraction` (`1.8×` cliff reflection & leeward wake) |
| `include/shockwave/land_interaction.hpp` | `shockwave::land` / `shockwave` | C∞ smooth-ridge terrain heightfield, C1 `tanh`-saturated 16-slot `LandCraterField` with exact 2D gradients, `ObstacleObb` & `evaluateObstacleDiffraction` (windward Mach reflection & Huygens wrap), `evaluateBleveChainReaction`, `evaluatePressureSensor`, ejecta curtain, and ground Mach stem |
| `include/shockwave/smoke_plume.hpp` | `shockwave::smoke` | Stratified nuclear mushroom crown geometry/raymarch contract (64³ lattice, dynamic bounds, 2-tap multi-scattering), non-synchronous smoke shredding, cluster smoke-flow metadata, and blackbody-to-soot cooling |
| `include/shockwave/apogee_bridge.hpp` | `shockwave::apogee_bridge` | Opt-in C++20 bridge (`-DSHOCKWAVE_WITH_APOGEE=ON`) mapping `Apogee` terminal strikes & warheads directly into Shockwave blast, wave, crater, and 3D OBB diffraction solvers |
| `include/shockwave/metal/` | Metal shaders | Zero-AppKit Foundation + Metal raymarchers (`phonk_ordnance_render.hpp`, `phonk_ordnance_shaders.hpp`, `cluster_impact_render.hpp`) with `PhonkObstacleBuffer` 3D OBB diffraction, smoke curl/exclusion, Cauchy `B > G > R` refraction, and `MTL_DEBUG_LAYER=1` validated `shockwave_metal_tests` |

</details>

<br />

### License

**License: [PolyForm Noncommercial 1.0.0](LICENSE) + [Commercial](COMMERCIAL_LICENSE.md)** (see [NOTICE](NOTICE)).

- **Non-Commercial Use (Free):** Personal projects, academic/scientific research, evaluation, and non-commercial open-source use under [PolyForm Noncommercial License 1.0.0](LICENSE).
- **Commercial Use (Paid License Required):** Commercial games, paid simulators, SaaS/web products, client work, studio tools, and enterprise deployments require a paid commercial license — see [COMMERCIAL_LICENSE.md](COMMERCIAL_LICENSE.md) or contact **Mikhail Drozdov (`iddictive`)** at [md@iddictive.us](mailto:md@iddictive.us) / [t.me/iddictive](https://t.me/iddictive).

Include attribution in your credits or third-party notices when shipping this library:

```text
Explosion VFX & blast wave module by iddictive
https://github.com/iddictive/Shockwave
```

<details>
<summary><strong>Third-Party Demo Assets (CC BY 4.0)</strong></summary>

- Reference destroyer model in `demo/assets/models/warship-destroyer.glb`: *"1:1 Low poly US NAVY DDG-51 USS Arleigh Burke."* by [Yi Tsung Lee](https://sketchfab.com/WTigerTw) ([Sketchfab](https://sketchfab.com/3d-models/11-low-poly-us-navy-ddg-51-uss-arleigh-burke-17be09c31c6047e4a5969b68c29eba03)), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (normalized to bow `+Z` / waterline `Y = 0` with cutout railing mask and repacked buffers). See [NOTICE](NOTICE) for full third-party credits.

</details>

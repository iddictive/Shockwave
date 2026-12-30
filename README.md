<p align="center"><img src="docs/assets/app-icon.png" alt="Shockwave icon" width="88"></p>
<h1 align="center">Shockwave</h1>
<p align="center">Header-only C++20 blast physics, dispersive ocean wave trains, and banding-free Metal & WebGL2 volumetric explosion shaders.</p>

<p align="center">
  <a href="https://iddictive.github.io/Shockwave/">Live 3D Sandbox</a> ·
  <a href="https://www.youtube.com/watch?v=E1qjK5J9izE">4K60 Film</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#live-3d-sandbox">Sandbox</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#reference">Reference</a> ·
  <a href="#license-and-attribution">License</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/C%2B%2B-20-38bdf8?style=flat-square" alt="C++20">
  <img src="https://img.shields.io/badge/Shaders-Metal_%26_WebGL2-fb923c?style=flat-square" alt="Apple Metal and WebGL2">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-PolyForm_Noncommercial_1.0.0-34d399?style=flat-square" alt="PolyForm-Noncommercial-1.0.0 + Commercial"></a>
  <a href="https://iddictive.github.io/Shockwave/"><img src="https://img.shields.io/badge/Demo-Interactive_3D-f97316?style=flat-square" alt="Interactive 3D Demo"></a>
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=E1qjK5J9izE"><img src="docs/assets/hero-loop.webp" alt="Animated showcase of Shockwave ocean detonation, optical RGB shockwave dispersion, buoyant velvet nuclear anvil, and heaving USS Arleigh Burke destroyer" width="100%"></a>
</p>

<p align="center">
  <a href="https://iddictive.github.io/Shockwave/"><strong>Launch Interactive 3D Sandbox →</strong></a> &nbsp;·&nbsp; Watch full 4K60 film with sound: <a href="https://www.youtube.com/watch?v=E1qjK5J9izE">English</a> · <a href="https://www.youtube.com/watch?v=Rv-d4ZsxJPg">Русский</a> &nbsp;·&nbsp; Paired with <a href="https://github.com/iddictive/Apogee">Apogee</a>
</p>

## Highlights

Game explosions usually split into a disconnected emitter prefab and hardcoded damage or water numbers. **Shockwave** drives CPU gameplay physics and GPU volumetric raymarchers from one zero-dependency C++20 header contract:

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Shared CPU + GPU truth</strong><br>
      Yield scaling, thermal burn windows, shock speeds, and smoke lifetimes live in <code>&lt;shockwave/shockwave.hpp&gt;</code> and feed both gameplay queries and fragment shaders.
    </td>
    <td width="50%" valign="top">
      <strong>Banding-free volumetric plumes</strong><br>
      Metal and WebGL2 raymarchers sample a deterministic 64³ lattice with dynamic bounds, 2-stage coarse-to-fine stepping, full IGN dithering, buoyant anvil spread, wind shear, and stem pinch-off.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Optical RGB shock refraction</strong><br>
      Screen-space shock domes refract scene depth with per-channel RGB chromatic dispersion and Prandtl-Glauert dew-point condensation strata.
    </td>
    <td width="50%" valign="top">
      <strong>Real ship heave, safe under salvos</strong><br>
      <code>SeaNuclearWave</code> and <code>SeaImpactWaves</code> return exact heights and analytical slopes (<code>slopeX</code>, <code>slopeZ</code>) with <code>tanh</code> clamping (±22 m, 0.55 max slope) and cluster coalescence.
    </td>
  </tr>
</table>

Pair Shockwave with **[Apogee](https://github.com/iddictive/Apogee)** for a complete header-only C++20 missile-trajectory, air-defense interception, volumetric detonation, and blast-wave stack.

## Live 3D Sandbox

Compare all six warheads across **Sea**, **Cliff**, and **Midair** scenes beside a USS Arleigh Burke DDG-51 destroyer right in your browser. Inspect live `h(r)` wave cross-sections, `Shift + Click` any surface to stack salvos, and copy ready-to-compile C++20 code from `{} C++`.

<p align="center">
  <a href="https://iddictive.github.io/Shockwave/"><img src="docs/assets/preview-nuclear.png" alt="Buoyant power-law nuclear mushroom cloud with anvil spread, maritime stem pinch-off, cavitation crater, and heaving USS Arleigh Burke destroyer" width="100%"></a>
</p>

<p align="center">
  <a href="https://iddictive.github.io/Shockwave/"><img src="docs/assets/preview-waves.png" alt="Displaced 3D ocean cavitation crater lifting the USS Arleigh Burke DDG-51 destroyer" width="49%"></a>
  <a href="https://iddictive.github.io/Shockwave/"><img src="docs/assets/preview-focused-jet.png" alt="Tandem shaped-charge Mach plasma lance striking water beside the DDG-51 destroyer" width="49%"></a>
</p>

```sh
python3 -m http.server 8080 --directory demo
```

## Architecture

<p align="center">
  <img src="docs/assets/exploded-blast-layers.svg" alt="Exploded view of Shockwave layers from shared C++20 contract through ocean displacement, fireball raymarching, and Wilson shock dome" width="100%">
</p>

## Quick Start

Add Shockwave as a CMake subdirectory or copy `include/` into your C++20 engine. Zero external dependencies—only the C++20 standard library:

```cmake
add_subdirectory(third_party/shockwave)
target_link_libraries(your_game PRIVATE shockwave::shockwave)
```

```cpp
#include <shockwave/shockwave.hpp>

using namespace shockwave;

// 1. Query yield-scaled fireball, shock radius & surface coupling
const auto nuc = evaluateNuclearState(/*tier=*/3, /*ageSeconds=*/1.25f, SurfaceKind::Sea);

// 2. Step the ocean blast wave and read vessel elevation + slopes
SeaNuclearWave wave{};
wave.x = 0.0f;
wave.z = 0.0f;
wave.active = true;
wave.Advance(dt);

const SeaNuclearWaveSample sea = EvaluateSeaNuclearWave(wave, shipX, shipZ);
// Use sea.height, sea.slopeX, sea.slopeZ and sea.foam to pitch & highlight ships

// 3. Drive tandem shaped-charge phasing
const auto precursor = tandemPrecursor(age);
const auto mainJet = tandemMain(age);
```

Run the CPU checks, quickstart CLI, and (on macOS with Apple Metal) shader verification:

```sh
clang++ -std=c++20 -O2 -Iinclude tests/test_explosions.cpp -o /tmp/shockwave_tests && /tmp/shockwave_tests
clang++ -std=c++20 -O2 -Iinclude examples/quickstart.cpp -o /tmp/shockwave_quick && /tmp/shockwave_quick
clang++ -std=c++20 -fobjc-arc -O2 -Iinclude -framework Metal -framework AppKit tests/test_metal_shaders.mm -o /tmp/shockwave_metal && /tmp/shockwave_metal
```

## Reference

<details>
<summary><strong>Warhead Profiles (6 calibrated detonation models)</strong></summary>

| Model | Radius | TNT Equiv | Flame Window | Lifetime | Signature Behavior |
| --- | ---: | ---: | ---: | ---: | --- |
| `Nuclear` | 220 m · `cbrt(tier)` | 15 kt (tier 1) | 4.20 s | 9.0 s | Buoyant anvil mushroom cap, maritime stem pinch-off, optical RGB shock dome & 14 m wave train |
| `Thermobaric` | 27.3 m (`3.2×`) | 750 kg | 1.35 s | 14.0 s | Sustained fuel-air fireball & expanded pressure dome |
| `HighExplosive` | 18.0 m (`2.5×`) | 450 kg | 0.84 s | 12.0 s | 5-lobe blast core transitioning to dark soot column |
| `Cluster` | 15.0 m (`2.0×`) | 18 kg / sub | 0.56 s | 8.5 s | Cascades into coalescing surface ripple rings |
| `Incendiary` | 15.4 m (`2.5×`) | 280 kg | 2.45 s | 16.5 s | Long burning magnesium fire & dense rising ash |
| `FocusedJet` | 14.0 m (`2.6×`) | 160 kg | 0.62 s | 12.0 s | Two-stage precursor + Mach diamond plasma lance |

</details>

<details>
<summary><strong>Header & Module Map (C++20 simulation + Apple Metal raymarchers)</strong></summary>

All portable simulation headers are included from `<shockwave/shockwave.hpp>` and depend only on the C++20 standard library:

| Header | Namespace | Responsibility |
| --- | --- | --- |
| `include/shockwave/explosion_profiles.hpp` | `shockwave` | Calibration profiles (`Nuclear`, `HighExplosive`, `Cluster`, `Incendiary`, `Thermobaric`, `FocusedJet`) with yields, burn windows, and scale multipliers |
| `include/shockwave/sea_nuclear_wave.hpp` | `shockwave` | Allocation-free blast cavity and dispersive wave-train solver with `tanh` clamping and analytical slopes |
| `include/shockwave/sea_impact_wave.hpp` | global | Fixed-capacity ring buffer for conventional and cluster impact wave coalescence |
| `include/shockwave/phonk_warhead.hpp` | `shockwave` | Two-stage tandem shaped-charge phasing (`0.16 s` precursor + `0.22 s` delayed plasma lance) |
| `include/shockwave/weather_engine.hpp` | `shockwave::weather` | Deterministic storm-front advection, wind/rain/mist evolution, gusting, and orographic uplift/shelter |
| `include/shockwave/rain_field.hpp` | `shockwave::rain` | 8 interleaved coprime rain populations, wind drift, camera-relative wrapping, and 336-byte `Draw` uniform |
| `include/shockwave/atmosphere.hpp` | `shockwave::atmosphere` | Marine aerosol extinction, Rayleigh spectral transmission, first-order SH sky irradiance, and fog coupling |
| `include/shockwave/sea_interaction.hpp` | `shockwave::sea` | Unified 6-wave Gerstner swells, hull waterline foam & Kelvin V-wake, splash crowns (`BlastSplashParams`), pressure-front skim response, and buoyancy sampling |
| `include/shockwave/smoke_plume.hpp` | `shockwave::smoke` | Nuclear mushroom crown geometry/raymarch contract (64³ lattice, dynamic bounds, 2-stage coarse-to-fine march, full IGN dithering), cluster smoke-flow metadata, and blackbody-to-soot cooling |
| `include/shockwave/metal/` | Metal shaders | Native Objective-C++ + Apple Metal raymarchers (`phonk_ordnance_render.hpp`, `cluster_impact_render.hpp`) with scene depth occlusion and optical RGB shock refraction |

</details>

## License and Attribution

Licensed under [PolyForm-Noncommercial-1.0.0 + Commercial](LICENSE) with [NOTICE](NOTICE). If you ship a game or simulator with this library, include attribution in your credits or third-party notices:

```text
Explosion VFX & blast wave module by iddictive
https://github.com/iddictive/Shockwave
```

<details>
<summary><strong>Third-Party Demo Assets (CC BY 4.0)</strong></summary>

- Reference destroyer model in `demo/assets/models/warship-destroyer.glb`: *"1:1 Low poly US NAVY DDG-51 USS Arleigh Burke."* by [Yi Tsung Lee](https://sketchfab.com/WTigerTw) ([Sketchfab](https://sketchfab.com/3d-models/11-low-poly-us-navy-ddg-51-uss-arleigh-burke-17be09c31c6047e4a5969b68c29eba03)), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (normalized to bow `+Z` / waterline `Y = 0` with cutout railing mask and repacked buffers). See [NOTICE](NOTICE) for full third-party credits.

</details>

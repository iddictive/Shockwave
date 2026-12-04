<h1 align="center">Ballistic Explosions</h1>
<p align="center">Header-only C++20 blast physics, ocean wave-train solver, warhead detonation phasing, and raymarched Apple Metal explosion shaders.</p>

<p align="center">
  <a href="https://iddictive.github.io/ballistic-explosions/">Live 3D Demo</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#warhead-and-detonation-models">Detonation models</a> ·
  <a href="#blast-driven-ocean-waves">Ocean waves</a> ·
  <a href="#metal-volumetric-shaders">Metal shaders</a> ·
  <a href="#license-and-attribution">License</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/C%2B%2B-20-38bdf8?style=flat-square" alt="C++20">
  <img src="https://img.shields.io/badge/Metal-Raymarched_VFX-fb923c?style=flat-square" alt="Metal Volumetric Shaders">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-PolyForm_Noncommercial_1.0.0-34d399?style=flat-square" alt="PolyForm-Noncommercial-1.0.0 + Commercial"></a>
  <a href="https://iddictive.github.io/ballistic-explosions/"><img src="https://img.shields.io/badge/Demo-Interactive_3D-f97316?style=flat-square" alt="Interactive 3D Demo"></a>
</p>

<p align="center">
  <img src="docs/assets/banner-wave-profiles.svg" alt="Blast-driven ocean wave train and atmospheric shockwave envelopes" width="100%">
</p>

## Live 3D Demo

Open the **[Interactive 3D Sandbox](https://iddictive.github.io/ballistic-explosions/)** to trigger **Nuclear**, **High Explosive**, **Cluster**, **Incendiary**, **Thermobaric**, and **Tandem Shaped-Charge** detonations across **Sea**, **Land Cliff**, and **Midair** environments:

- Watch live vertex-displaced 3D ocean cavitation craters and dispersive radial wave trains (`SeaNuclearWave` & `SeaImpactWaves`).
- Toggle **Click-to-Detonate** (or `Shift+Click` any water or island surface) to stack simultaneous blasts with real-time anti-folding wave clamping.
- Inspect live radial sea-elevation cross-sections `h(r)` and thermal/shock envelopes, switch camera angles (`Overview`, `Plume`, `Wave Slice`), and copy C++20 configuration snippets.

To run the demo locally:

```sh
python3 -m http.server 8080 --directory demo
```

## Quick Start

Add the repository as a submodule or copy `include/` into your engine. The core physics, wave solvers, warhead phase controllers, and scaling models require only the C++20 standard library:

```cmake
add_subdirectory(third_party/ballistic-explosions)
target_link_libraries(your_game PRIVATE ballistic_explosions::explosions)
```

```cpp
#include <ballistic_explosions/explosions.hpp>

using namespace ballistic_explosions;

// 1. Evaluate nuclear detonation geometry & shock front at tier 3, t = 1.25 s
const auto nuc = evaluateNuclearState(/*tier=*/3, /*ageSeconds=*/1.25f, SurfaceKind::Sea);

// 2. Advance & sample a blast-driven ocean surface wave train (cavity + dispersive crests)
SeaNuclearWave wave{};
wave.x = 0.0f;
wave.z = 0.0f;
wave.active = true;
wave.Advance(1.25f);
const SeaNuclearWaveSample sea = EvaluateSeaNuclearWave(wave, wave.Front(), 0.0f);

// 3. Evaluate two-stage tandem shaped-charge phasing (0.16 s precursor, 0.22 s delay)
const auto precursor = storm::ship::phonk::tandemPrecursor(0.10f);
const auto mainJet = storm::ship::phonk::tandemMain(0.24f);
```

Run the included CPU unit tests, CLI example, and (on macOS with Apple Metal) live GPU shader compilation checks:

```sh
clang++ -std=c++20 -O2 -Iinclude tests/test_explosions.cpp -o /tmp/test_be && /tmp/test_be
clang++ -std=c++20 -O2 -Iinclude examples/quickstart.cpp -o /tmp/be_quick && /tmp/be_quick
clang++ -std=c++20 -fobjc-arc -O2 -Iinclude -framework Metal -framework AppKit tests/test_metal_shaders.mm -o /tmp/test_be_metal && /tmp/test_be_metal
```

## Warhead and Detonation Models

<p align="center">
  <img src="docs/assets/warhead-effects.svg" alt="Detonation timelines and blast parameters across all warhead models" width="100%">
</p>

All constants in `include/ballistic_explosions/explosion_profiles.hpp` match both the CPU physics layer and GPU raymarching fragment shaders:

| Model | Default Radius | Visual Scale | TNT Equiv | Flame Window | Lifetime | Surface Couplings |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `Nuclear` | 220 m · `cbrt(tier)` | 1.0× | 15 kt (tier 1) | 4.20 s | 9.0 s | Sea / Land / Air · Nuclear Wave Train |
| `HighExplosive` | 18.0 m | 2.5× | 450 kg | 0.84 s | 12.0 s | Sea / Land / Air · Impact Ripple |
| `Cluster` | 15.0 m | 2.0× | 18 kg / sub | 0.56 s | 8.5 s | Sea / Land / Air · Coalescing Ripples |
| `Incendiary` | 15.4 m | 2.5× | 280 kg | 2.45 s | 16.5 s | Sea / Land / Air · Impact Ripple |
| `Thermobaric` | 27.3 m | 3.2× | 750 kg | 1.35 s | 14.0 s | Sea / Land / Air · Amplified Dome |
| `FocusedJet` | 14.0 m | 2.6× | 160 kg | 0.62 s | 12.0 s | Tandem 0.16 s Precursor + 0.22 s Main |

## Blast-Driven Ocean Waves

- **`SeaNuclearWave` (`include/ballistic_explosions/sea_nuclear_wave.hpp`)**:
  Models an initial ground-zero cavitation depression (`craterAmplitude`, max 14 m scaled by `sqrt(lengthScale)`), rebounding rim foam (`foam` in `[0, 1]`), and a compact dispersive chirp wave packet advancing radially at `28 * sqrt(lengthScale)` m/s over a 680 m radius with exact analytical surface slopes (`slopeX`, `slopeZ`) for buoyancy and normal perturbation.
- **`EvaluateSeaNuclearWaveField` / `AccumulateAndClampNuclearWaves`**:
  Smoothly accumulates arbitrary simultaneous blasts and bounds total height (`±22 m`) and gradient slope (`0.55`) via `tanh` saturation to prevent mesh self-intersection under salvo impacts.
- **`SeaImpactWaves` (`include/ballistic_explosions/sea_impact_wave.hpp`)**:
  Fixed-capacity ring (`capacity = 8`, zero dynamic allocations) generating cube-root / sqrt yield-scaled water ripples (`speed = 13 m/s`, `lifetime = 9.0 s`) that automatically coalesce adjacent near-simultaneous cluster hits within 10 m and 0.5 s.

## Metal Volumetric Shaders

Under `include/ballistic_explosions/metal/` (Objective-C++ + Apple Metal):

- **`PhonkNuclearRenderer` (`phonk_ordnance_render.hpp`, `phonk_ordnance_shaders.hpp`)**:
  Half-resolution procedural 3D noise-lattice raymarcher with depth occlusion, buoyant toroidal mushroom cap & tapered stem, ground/water contact skirt, Wilson condensation shell, and scene-snapshot atmospheric pressure refraction (`smokeSurface`: Sea / Land / Air with `stemFloor` terrain clearance).
- **`ClusterImpactRenderer` & `ClusterImpactPreload` (`cluster_impact_render.hpp`, `cluster_impact_preload.hpp`)**:
  Unified depth-aware raymarcher covering surface blasts (`cluster_surface_fs`), omni-directional midair flak/intercepts (`cluster_air_fs`), shaped-charge plasma lance & Mach shock diamonds (`cluster_jet_fs`), spherical shock accents, focused-contact chord glints, and velocity-aligned ballistic sparks (`ciWarheadSparks`).

## License and Attribution

Licensed under [PolyForm-Noncommercial-1.0.0 + Commercial](LICENSE) with [NOTICE](NOTICE). Originally extracted from explosion VFX and blast-wave physics developed for Corsairs Remaster.

If you use this library or its explosion shaders and wave models in a game or simulator, credit the project in your in-game credits or third-party notices:

```text
Explosion VFX & blast wave module by iddictive
https://github.com/iddictive/ballistic-explosions
```

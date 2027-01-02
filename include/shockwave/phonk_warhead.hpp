#pragma once

namespace storm::ship::phonk {
inline constexpr unsigned thermobaricWarhead = 6;
inline constexpr unsigned tandemWarhead = 7;
// Authored game presentation, not a physical warhead simulation. Damage stays
// with the existing single impact owner; these phases never apply extra damage.
inline constexpr float tandemDelay = .22f;
inline constexpr float tandemPrecursorLife = .16f;
static_assert(tandemPrecursorLife < tandemDelay);
[[nodiscard]] inline constexpr bool isFiniteAge(float age) noexcept {
    return (age == age) && (age > -1.0e30f) && (age < 1.0e30f);
}
[[nodiscard]] inline constexpr bool impactNeedsPressureSnapshot(unsigned warhead, float age) noexcept {
    return isFiniteAge(age) && age >= 0.f && age < .62f + (warhead == tandemWarhead ? tandemDelay : 0.f);
}
struct TandemPhase { float age; float radiusScale; bool visible; };
[[nodiscard]] inline constexpr TandemPhase tandemPrecursor(float age) noexcept {
    if (!isFiniteAge(age)) return {0.f, .28f, false};
    return {age, .28f, age >= 0.f && age < tandemPrecursorLife};
}
[[nodiscard]] inline constexpr TandemPhase tandemMain(float age) noexcept {
    if (!isFiniteAge(age)) return {0.f, 1.f, false};
    return {age - tandemDelay, 1.f, age >= tandemDelay};
}
}

namespace shockwave {
inline constexpr unsigned thermobaricWarhead = storm::ship::phonk::thermobaricWarhead;
inline constexpr unsigned tandemWarhead = storm::ship::phonk::tandemWarhead;
inline constexpr float tandemDelay = storm::ship::phonk::tandemDelay;
inline constexpr float tandemPrecursorLife = storm::ship::phonk::tandemPrecursorLife;
using TandemPhase = storm::ship::phonk::TandemPhase;
[[nodiscard]] inline constexpr bool impactNeedsPressureSnapshot(unsigned warhead, float age) noexcept {
    return storm::ship::phonk::impactNeedsPressureSnapshot(warhead, age);
}
[[nodiscard]] inline constexpr TandemPhase tandemPrecursor(float age) noexcept {
    return storm::ship::phonk::tandemPrecursor(age);
}
[[nodiscard]] inline constexpr TandemPhase tandemMain(float age) noexcept {
    return storm::ship::phonk::tandemMain(age);
}
}

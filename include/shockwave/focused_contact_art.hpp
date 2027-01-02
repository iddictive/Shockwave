#pragma once

namespace storm::focused_contact_art {
// Renderer-only wire style, not a saved ammo/profile ID.
inline constexpr unsigned style = 11;
inline constexpr float lifetime = .22f;

// Only the visual complement is hidden. Both existing game actors and all
// their outcomes still belong to their established consumers.
[[nodiscard]] constexpr bool drawFlightMesh(bool inheritedChild, unsigned visualIndex) noexcept
{
    return !inheritedChild || visualIndex == 0;
}
inline constexpr float extent = 11.f;

[[nodiscard]] constexpr bool useCue(bool confirmedSurface, bool intercepted, bool focusedProfile,
                                    bool awaitingReveal, bool inheritedChild, unsigned visualIndex) noexcept
{
    if (!confirmedSurface || intercepted) return false;
    // An existing split may report more than one contact. Only its first
    // visual member gets this treatment; all other existing cues remain.
    return inheritedChild ? visualIndex == 0 : focusedProfile && !awaitingReveal;
}
}

namespace shockwave::focused_contact_art {
inline constexpr unsigned style = storm::focused_contact_art::style;
inline constexpr float lifetime = storm::focused_contact_art::lifetime;
inline constexpr float extent = storm::focused_contact_art::extent;

[[nodiscard]] constexpr bool drawFlightMesh(bool inheritedChild, unsigned visualIndex) noexcept
{
    return storm::focused_contact_art::drawFlightMesh(inheritedChild, visualIndex);
}

[[nodiscard]] constexpr bool useCue(bool confirmedSurface, bool intercepted, bool focusedProfile,
                                    bool awaitingReveal, bool inheritedChild, unsigned visualIndex) noexcept
{
    return storm::focused_contact_art::useCue(
        confirmedSurface, intercepted, focusedProfile, awaitingReveal, inheritedChild, visualIndex);
}
} // namespace shockwave::focused_contact_art

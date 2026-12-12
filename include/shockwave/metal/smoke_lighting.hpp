#pragma once
#include <simd/simd.h>
#include <cmath>

namespace storm_metal {
// Diffuse smoke receives incident light. The atmosphere attenuates the
// whole premultiplied effect over the already fogged background.
struct SmokeLighting {
    simd_float3 incident{1.f,1.f,1.f};
    simd_float3 toLight{-.48f,.81f,-.32f};
    float extinction=0.f;

    simd_float4 transport(simd_float3 eye,simd_float3 center) const {
        return simd_make_float4(incident,std::exp(-extinction*simd_distance(eye,center)));
    }
};
} // namespace storm_metal

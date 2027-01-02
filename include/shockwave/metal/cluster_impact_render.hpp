#pragma once
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include "../explosion_profiles.hpp"
#include "../focused_contact_art.hpp"
#include "../phonk_warhead.hpp"
#include "phonk_ordnance_shaders.hpp"
#include "smoke_lighting.hpp"
#include <simd/simd.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>
#include <new>
#include <string>
#include <vector>

namespace storm_metal {
inline constexpr unsigned thermobaricWarhead = storm::ship::phonk::thermobaricWarhead;
inline constexpr unsigned tandemWarhead = storm::ship::phonk::tandemWarhead;
inline constexpr unsigned focusedContactStyle = storm::focused_contact_art::style;
static_assert(thermobaricWarhead == 6, "Update the Metal warhead wire value too");
static_assert(tandemWarhead == 7, "Update the Metal tandem/cumulative wire value too");

// A stateless, depth-occluded impact volume. The caller owns impact lifetimes,
// ordering, visibility and a frame-wide budget. Coordinates follow the existing
// nuclear renderer: center is game space, worldOrigin is the renderer's rebase.
enum class ClusterImpactSurface : unsigned { Sea = 0, Land = 1, Air = 2 };
inline constexpr float clusterImpactLifetime = 12.0f;
inline constexpr float clusterImpactLife(unsigned warhead) {
    return warhead == focusedContactStyle ? storm::focused_contact_art::lifetime :
           warhead == 2u ? 8.5f :
           warhead == 4u ? 16.5f :
           warhead == thermobaricWarhead ? 14.0f :
           clusterImpactLifetime;
}

// Section 1/3 (< 32 KB): Common types, 3D OBB helpers, sparks, FocusedContact, spherical & ground shock rings.
inline constexpr const char *clusterImpactCommonMSL = R"MSL(
#include <metal_stdlib>
using namespace metal;

struct ClusterImpactUniforms {
    float4x4 inverseVP, viewProjection;
    float4 eye, centerRadius, params, viewport, incoming, volumeParams, waveParams, smoke, toLight;
    float4 windCrater; // xy = windXZ (m/s), z = craterDepthM (m >= 0), w = reserved
};
static_assert(sizeof(ClusterImpactUniforms) == 288, "ClusterImpactUniforms ABI mismatch");

struct PhonkObstacleBuffer {
    float4 centerYaw[8]; // xyz = world center (m), w = yaw around +Y (rad)
    float4 halfExt[8];   // xyz = half-extents (m), w = kind
    uint count;
    uint pad[3];
};
static_assert(sizeof(PhonkObstacleBuffer) == 272, "PhonkObstacleBuffer ABI mismatch");

vertex float4 cluster_impact_vs(uint i [[vertex_id]]) {
    constexpr float2 p[3] = {float2(-1.f, -1.f), float2(3.f, -1.f), float2(-1.f, 3.f)};
    return float4(p[i], 0.f, 1.f);
}

struct CiCompositeOut {
    float4 position [[position]];
    float2 uv;
};

vertex CiCompositeOut cluster_half_composite_vs(uint i [[vertex_id]]) {
    constexpr float2 p[3] = {float2(-1.f, -1.f), float2(3.f, -1.f), float2(-1.f, 3.f)};
    CiCompositeOut o;
    o.position = float4(p[i], 0.f, 1.f);
    o.uv = p[i] * float2(0.5f, -0.5f) + 0.5f;
    return o;
}

fragment float4 cluster_half_composite_fs(CiCompositeOut in [[stage_in]], texture2d<float> halfColor [[texture(0)]]) {
    constexpr sampler s(filter::linear, address::clamp_to_edge);
    return halfColor.sample(s, in.uv);
}

inline float3 ciSafeNorm(float3 v, float3 fallback) {
    float l2 = dot(v, v);
    return l2 > 1.e-10f ? v * rsqrt(l2) : fallback;
}

float ciReadSceneDepth(float2 pixel, float4 viewport, depth2d<float, access::read> depth) {
    float2 scale = float2(depth.get_width(), depth.get_height()) / max(viewport.zw, float2(1.f));
    uint2 ij = min(uint2(pixel * scale), uint2(depth.get_width() - 1u, depth.get_height() - 1u));
    return depth.read(ij);
}

float3 ciUnproject(float2 pixel, float d, constant ClusterImpactUniforms &u) {
    float2 ndc = (pixel - u.viewport.xy) / max(u.viewport.zw, float2(1.f)) * float2(2.f, -2.f) + float2(-1.f, 1.f);
    float4 p = u.inverseVP * float4(ndc, d, 1.f);
    float denom = max(abs(p.w), 1.e-8f) * (p.w < 0.f ? -1.f : 1.f);
    return p.xyz / denom;
}

uint ciBits(uint x) {
    x ^= x >> 16; x *= 0x7feb352du;
    x ^= x >> 15; x *= 0x846ca68bu;
    x ^= x >> 16;
    return x;
}

float2 ciPair(uint x) {
    return float2(x & 65535u, x >> 16) * (1.f / 65535.f);
}

// Hardware trilinear-filtered smoothstepped 3D noise lattice (zero ALU hash loops).
float ciNoise(float3 p, texture3d<float> noise) {
    constexpr sampler lattice(coord::normalized, address::repeat, filter::linear);
    float3 cell = floor(p), f = fract(p);
    f = f * f * (3.f - 2.f * f);
    return noise.sample(lattice, (cell + f + 0.5f) * (1.f / 64.f)).r;
}

float ciDetail(float3 p, texture3d<float> noise) {
    return ciNoise(p * 2.13f + float3(11.3f, 5.7f, 17.9f), noise);
}

float ciFbm2(float3 p, texture3d<float> noise) {
    float a = ciNoise(p, noise);
    float b = ciDetail(p, noise);
    return a * 0.65f + b * 0.35f;
}

float3 ciCloudOffset(float seed) {
    return fract(seed * float3(0.137f, 0.293f, 0.541f)) * 17.3f;
}

// Screen-static Interleaved Gradient Noise (zero temporal flicker, eliminates raymarch slice rings).
float ciIgn(float2 pixel) {
    return fract(52.9829189f * fract(dot(pixel, float2(0.06711056f, 0.00583715f))));
}

float2 ciIntersectBox(float3 origin, float3 safeRay, float3 loBox, float3 hiBox, float stop) {
    float3 a = (loBox - origin) / safeRay;
    float3 b = (hiBox - origin) / safeRay;
    float3 lo = min(a, b), hi = max(a, b);
    return float2(max(0.f, max(lo.x, max(lo.y, lo.z))),
                  min(stop, min(hi.x, min(hi.y, hi.z))));
}

float3 ciToneCompress(float3 c, float knee, float shoulder) {
    float peak = max(c.r, max(c.g, c.b));
    if (peak <= knee) return c;
    float excess = peak - knee;
    float mapped = knee + excess / (1.f + excess / shoulder);
    return c * (mapped / max(peak, 1e-5f));
}

void ciBasisFromAxis(float3 axis, thread float3 &b1, thread float3 &b2) {
    float3 ref = abs(axis.y) < 0.9f ? float3(0.f, 1.f, 0.f) : float3(1.f, 0.f, 0.f);
    b1 = normalize(cross(axis, ref));
    b2 = cross(axis, b1);
}

inline float3 ciRotYWorldToLocal(float3 v, float cy, float sy) {
    return float3(v.x * cy - v.z * sy, v.y, v.x * sy + v.z * cy);
}

inline float3 ciRotYLocalToWorld(float3 v, float cy, float sy) {
    return float3(v.x * cy + v.z * sy, v.y, -v.x * sy + v.z * cy);
}

float ciBoxSdfLocal(float3 pL, float3 h, thread float3 &nL) {
    float3 q = abs(pL) - h;
    float outD = length(max(q, float3(0.f)));
    float inD = min(max(q.x, max(q.y, q.z)), 0.f);
    float sd = outD + inD;
    float3 sgn = select(float3(-1.f), float3(1.f), pL >= 0.f);
    if (outD > 1.e-5f) {
        nL = ciSafeNorm(max(q, float3(0.f)) * sgn, float3(0.f, 1.f, 0.f));
    } else if (q.x >= q.y && q.x >= q.z) {
        nL = float3(sgn.x, 0.f, 0.f);
    } else if (q.y >= q.z) {
        nL = float3(0.f, sgn.y, 0.f);
    } else {
        nL = float3(0.f, 0.f, sgn.z);
    }
    return sd;
}

struct CiObbSmokeMod {
    float3 samplePoint;
    float densityScale;
};

// Volumetric base-surge & plume 3D OBB solid exclusion + windward curl-up + leeward eddy pocket.
CiObbSmokeMod ciEvalObbSmokeDeflect(float3 p, float3 blastWorldCenter, float radius,
                                    constant PhonkObstacleBuffer &obs) {
    CiObbSmokeMod out = {p, 1.f};
    uint count = min(obs.count, 8u);
    if (count == 0u) return out;
    float invR = 1.f / max(radius, 1.e-3f);
    float3 radialOut = ciSafeNorm(float3(p.x, 0.f, p.z), float3(1.f, 0.f, 0.f));

    for (uint k = 0u; k < count; ++k) {
        float3 cN = (obs.centerYaw[k].xyz - blastWorldCenter) * invR;
        float3 h = max(obs.halfExt[k].xyz * invR, float3(1.e-4f));
        if (p.y > cN.y + h.y + 16.f * invR) continue;

        float yaw = obs.centerYaw[k].w;
        float cy = cos(yaw), sy = sin(yaw);
        float3 pL = ciRotYWorldToLocal(p - cN, cy, sy);
        float3 oL = ciRotYWorldToLocal(-cN, cy, sy);
        float3 nL;
        float sd = ciBoxSdfLocal(pL, h, nL);
        float sdM = sd * radius;

        float excl = smoothstep(-.10f, .35f, sdM);
        out.densityScale *= excl;
        if (out.densityScale <= 1.e-4f) return out;

        float3 nW = ciRotYLocalToWorld(nL, cy, sy);
        float3 seg = pL - oL;
        float segLen = length(seg);
        float3 safeSeg = select(seg, select(float3(-1.e-6f), float3(1.e-6f), seg >= 0.f), abs(seg) < 1.e-6f);
        float3 tA = (-h - oL) / safeSeg;
        float3 tB = ( h - oL) / safeSeg;
        float tEnter = max(max(min(tA.x, tB.x), min(tA.y, tB.y)), min(tA.z, tB.z));
        float tExit  = min(min(max(tA.x, tB.x), max(tA.y, tB.y)), max(tA.z, tB.z));
        bool leeward = (tEnter > 0.f) && (tExit < 1.f) && (tEnter < tExit);

        if (leeward) {
            float distBehind = (1.f - tExit) * segLen;
            float obsHeight = 2.f * h.y;
            out.densityScale *= mix(.28f, .92f, smoothstep(0.f, max(2.2f * obsHeight, 1.e-3f), distBehind));
            float roofBand = exp(-pow((pL.y - h.y) / max(h.y * .45f, 2.f * invR), 2.f))
                           * (1.f - smoothstep(0.f, max(2.2f * obsHeight, 1.e-3f), distBehind));
            out.samplePoint.y -= roofBand * min(h.y * .32f, 4.f * invR);
        } else {
            float windwardDot = -dot(radialOut, nW);
            float influenceM = max(10.f, min(obs.halfExt[k].y * 1.15f, 18.f));
            if (sdM < influenceM && windwardDot > .15f) {
                float prox = (1.f - smoothstep(0.f, influenceM, sdM)) * saturate((windwardDot - .15f) / .85f);
                out.samplePoint.y -= prox * min(h.y * 1.25f, .50f);
                float3 tangW = ciSafeNorm(radialOut - nW * dot(radialOut, nW), float3(0.f, 1.f, 0.f));
                out.samplePoint -= tangW * (prox * min(min(h.x, h.z) * .55f, .24f));
                out.densityScale *= (1.f + .45f * prox);
            } else if (sdM < influenceM && pL.y > h.y) {
                float roofProx = (1.f - smoothstep(0.f, influenceM, sdM)) * smoothstep(0.f, .25f * h.y + 1.e-4f, pL.y - h.y);
                out.samplePoint.y -= roofProx * min(h.y * .95f, .38f);
                out.densityScale *= (1.f + .28f * roofProx);
            }
        }
    }
    return out;
}

struct CiObbShockDiff {
    float lag;
    float transmission;
    float reflectionBoost;
    float insideMask;
};

CiObbShockDiff ciEvalObbShockDiff(float3 p, float front, float width, float age,
                                  float3 blastWorldCenter, float radius, constant PhonkObstacleBuffer &obs) {
    CiObbShockDiff res = {0.f, 1.f, 0.f, 1.f};
    uint count = min(obs.count, 8u);
    if (count == 0u) return res;
    float invR = 1.f / max(radius, 1.e-3f);
    float safeW = max(width, 1.5f * invR);
    float machNorm = saturate(1.f - age * .45f);
    for (uint k = 0u; k < count; ++k) {
        float3 cN = (obs.centerYaw[k].xyz - blastWorldCenter) * invR;
        float3 h = max(obs.halfExt[k].xyz * invR, float3(1.e-4f));
        float yaw = obs.centerYaw[k].w;
        float cy = cos(yaw), sy = sin(yaw);
        float3 pL = ciRotYWorldToLocal(p - cN, cy, sy);
        float3 oL = ciRotYWorldToLocal(-cN, cy, sy);
        float3 nL;
        float sd = ciBoxSdfLocal(pL, h, nL);
        if (sd < 0.f) res.insideMask = min(res.insideMask, smoothstep(-.25f * invR, 0.f, sd));

        float3 seg = pL - oL;
        float segLen = length(seg);
        if (segLen < 1.e-5f) continue;
        float3 safeSeg = select(seg, select(float3(-1.e-6f), float3(1.e-6f), seg >= 0.f), abs(seg) < 1.e-6f);
        float3 tA = (-h - oL) / safeSeg;
        float3 tB = ( h - oL) / safeSeg;
        float tEnter = max(max(min(tA.x, tB.x), min(tA.y, tB.y)), min(tA.z, tB.z));
        float tExit  = min(min(max(tA.x, tB.x), max(tA.y, tB.y)), max(tA.z, tB.z));
        bool leeward = (tEnter > 0.f) && (tExit < 1.f) && (tEnter < tExit);

        if (leeward && sd >= 0.f) {
            float3 midL = mix(oL, pL, .5f * (tEnter + tExit));
            float2 dXZ = seg.xz;
            float lXZ = length(dXZ);
            float2 latXZ = lXZ > 1.e-5f ? float2(-dXZ.y / lXZ, dXZ.x / lXZ) : float2(1.f, 0.f);
            float3 eL, eR;
            if (abs(latXZ.x) >= abs(latXZ.y)) {
                float sx = latXZ.x >= 0.f ? h.x : -h.x;
                eL = float3( sx, clamp(midL.y, -h.y, h.y), clamp(midL.z, -h.z, h.z));
                eR = float3(-sx, clamp(midL.y, -h.y, h.y), clamp(midL.z, -h.z, h.z));
            } else {
                float sz = latXZ.y >= 0.f ? h.z : -h.z;
                eL = float3(clamp(midL.x, -h.x, h.x), clamp(midL.y, -h.y, h.y),  sz);
                eR = float3(clamp(midL.x, -h.x, h.x), clamp(midL.y, -h.y, h.y), -sz);
            }
            float3 eT = float3(clamp(midL.x, -h.x, h.x), h.y, clamp(midL.z, -h.z, h.z));
            float dBest = min(min(length(eL - oL) + length(pL - eL), length(eR - oL) + length(pL - eR)),
                              length(eT - oL) + length(pL - eT));
            float lag = max(0.f, dBest - segLen);
            res.lag = max(res.lag, lag);
            res.transmission = min(res.transmission, clamp(1.f / (1.f + 1.85f * sqrt(lag / safeW)), .20f, 1.f));
        } else if (sd >= 0.f) {
            float3 pFaceL = clamp(pL, -h, h);
            float3 toBlastL = oL - pFaceL;
            float distFace = length(toBlastL);
            if (distFace > 1.e-4f) {
                float cosInc = dot(nL, toBlastL / distFace);
                if (cosInc > .08f) {
                    float rRefl = distFace + sd;
                    float mBoost = pow(saturate(cosInc), 1.4f) * (.85f + .75f * machNorm);
                    float wallProx = exp(-pow(sd / max(safeW * 1.35f, .04f), 2.f));
                    float crest = exp(-pow((rRefl - front) / max(safeW * .58f, .03f), 2.f));
                    float reach = smoothstep(distFace - safeW * .90f, distFace + safeW * .15f, front);
                    res.reflectionBoost = max(res.reflectionBoost, mBoost * max(wallProx, crest) * reach);
                }
            }
        }
    }
    return res;
}

// Progressive edge-inward multi-scale smoke density erosion (1:1 parity with WebGL2 applyOrganicSmokeErosion):
// Zero uniform global alpha ghosting; thin outer flanks & lower stem shred first, dense knots break into drifting islands.
float ciApplyOrganicErosion(float rawDens, float peakDens, float erodeProg, float coreWeight,
                            float slowBreakup, float wispField) {
    if (rawDens <= 0.0005f) return 0.f;
    if (erodeProg <= 0.001f) return rawDens;
    float e = saturate(erodeProg);
    float sb = smoothstep(0.24f, 0.76f, slowBreakup);
    float wf = smoothstep(0.20f, 0.82f, wispField);
    float patchField = wf * 0.44f + sb * 0.56f;
    float erodeRate = peakDens * 1.18f * pow(e, 1.25f);
    float localCut = erodeRate * clamp(1.22f - coreWeight * 0.46f - sb * 0.62f, 0.10f, 1.25f);
    float d = max(0.f, rawDens - localCut);
    if (d <= 0.0005f) return 0.f;
    float shredLo = mix(0.04f, 0.92f, pow(e, 1.12f)) - coreWeight * 0.08f * (1.f - e);
    float shredMask = smoothstep(shredLo, shredLo + 0.18f, patchField);
    float endSafety = 1.f - smoothstep(0.95f, 1.f, e);
    return d * shredMask * endSafety;
}

// Crisp, velocity-aligned glowing sparks / spall / flak fragments.
float4 ciWarheadSparks(float3 origin, float3 ray, float stop, float age, float kind,
                       float seed, bool air, float3 incomingAxis, float spatialScale, float projected) {
    if (kind < 1.5f) return 0.f;
    const bool isCluster = kind > 1.5f && kind < 2.5f;
    const bool isIncendiary = kind > 3.5f && kind < 4.5f;
    const bool isThermo = kind > 5.5f && kind < 6.5f;
    const bool isJet = kind > 6.5f && kind < 7.5f;
    const float maxAge = isIncendiary ? 1.35f : isJet ? 0.90f : isCluster ? 0.72f : 0.80f;
    if (age > maxAge) return 0.f;

    float3 b1 = float3(1.f, 0.f, 0.f), b2 = float3(0.f, 0.f, 1.f);
    if (isJet) ciBasisFromAxis(incomingAxis, b1, b2);

    const uint fullCount = isJet ? 26u : isIncendiary ? 24u : isCluster ? 16u : isThermo ? 14u : 18u;
    const uint count = projected < 0.03f ? min(fullCount, 10u) : fullCount;
    float3 sumLight = 0.f;
    float sumAlpha = 0.f;
    for (uint j = 0u; j < count; ++j) {
        uint hash = ciBits(as_type<uint>(seed) ^ (j * 0x9e3779b9u));
        float2 ra = ciPair(hash);
        float2 rb = ciPair(ciBits(hash + 1u));
        float2 rc = ciPair(ciBits(hash + 2u));
        float2 re = ciPair(ciBits(hash + 3u));
        float2 dir2 = normalize(ra * 2.f - 1.f + float2(1e-4f, 0.f));
        float delay = rc.x * (isJet ? 0.032f : 0.085f);
        float t = age - delay;
        float lifetime = (isIncendiary ? 0.45f + 0.80f * re.x :
                          isJet ? 0.28f + 0.56f * re.x : 0.24f + 0.42f * re.x);
        if (t <= 0.f || t >= lifetime) continue;

        float3 dir3;
        float speed;
        if (isJet) {
            float coneCos = mix(0.28f, 0.96f, rb.y * rb.y);
            float coneSin = sqrt(max(0.f, 1.f - coneCos * coneCos));
            dir3 = -incomingAxis * coneCos + (b1 * dir2.x + b2 * dir2.y) * coneSin;
            speed = (1.35f + 1.95f * rb.x) * spatialScale;
        } else {
            float vertical = air ? (rb.y * 2.f - 1.f) : (0.18f + 0.82f * rb.y);
            float horizontal = sqrt(max(0.f, 1.f - vertical * vertical));
            dir3 = float3(dir2.x * horizontal, vertical, dir2.y * horizontal);
            speed = (isIncendiary ? (0.65f + 1.05f * rb.x) :
                     isThermo ? (1.0f + 1.55f * rb.x) : (0.85f + 1.30f * rb.x)) * spatialScale;
        }
        float3 initial = dir3 * speed;
        float drag = isIncendiary ? 0.9f : 1.5f;
        float travel = (1.f - exp(-drag * t)) / drag;
        float3 gravity = float3(0.f, -1.25f * spatialScale, 0.f);
        float3 point = initial * travel + 0.5f * gravity * t * t;
        float3 velocity = initial * exp(-drag * t) + gravity * t;
        float vLen = length(velocity);
        float streakLength = (isJet ? 0.035f + 0.055f * rc.y : 0.014f + 0.034f * rc.y) *
                             spatialScale * min(vLen / max(speed, 1e-4f), 1.f);
        float3 trail = (vLen > 1e-5f ? velocity / vLen : dir3) * streakLength;
        float3 start = point - trail;
        float3 axis = trail;
        float3 w = origin - start;
        float b = dot(ray, axis), c = dot(axis, axis), d = dot(ray, w), e = dot(axis, w);
        float along = (b * e - c * d) / max(c - b * b, 1e-6f);
        float h = clamp((e + b * along) / max(c, 1e-6f), 0.f, 1.f);
        along = dot(start + axis * h - origin, ray);
        if (along > 0.f && along < stop && (air || isJet || point.y > 0.f)) {
            float dist = length(origin + ray * along - (start + axis * h));
            float width = (isIncendiary ? 0.0030f + 0.0025f * re.y :
                           isJet ? 0.0024f + 0.0020f * re.y : 0.0020f + 0.0018f * re.y) * spatialScale;
            float shape = 1.f - smoothstep(width * 0.45f, width * 1.9f, dist);
            float cool = t / lifetime;
            float fade = smoothstep(0.f, 0.02f, t) * (1.f - smoothstep(0.40f, 1.f, cool));
            float depthFade = smoothstep(0.f, 0.05f * spatialScale, stop - along);
            float intensity = shape * fade * (0.45f + 0.55f * rc.y) * depthFade;
            float3 sparkTint = isJet
                ? mix(float3(4.5f, 3.3f, 1.9f), float3(2.8f, 0.72f, 0.08f), smoothstep(0.1f, 0.75f, cool))
                : isIncendiary
                ? mix(float3(4.2f, 3.6f, 2.2f), float3(2.6f, 0.58f, 0.04f), smoothstep(0.15f, 0.85f, cool))
                : mix(float3(3.8f, 2.2f, 0.6f), float3(2.2f, 0.45f, 0.04f), smoothstep(0.1f, 0.75f, cool));
            sumLight += sparkTint * intensity;
            sumAlpha += intensity;
        }
    }
    float alpha = 1.f - exp(-sumAlpha * 0.9f);
    if (alpha <= 1e-4f) return 0.f;
    float3 col = (sumLight / max(sumAlpha, 1e-4f)) * alpha;
    return float4(ciToneCompress(col, 0.85f, 0.55f), alpha);
}

// Authored focused-contact glint (warhead == 11), preserved intact.
float ciFocusedChord(float3 origin, float3 ray, float stop, float3 axis, float back, float reach, float width) {
    float3 shifted = origin + axis * back;
    float axial = dot(shifted, axis), along = dot(ray, axis);
    float3 o = (shifted - axis * axial) / width + axis * (axial / reach);
    float3 r = (ray - axis * along) / width + axis * (along / reach);
    float a = dot(r, r), b = dot(o, r), c = dot(o, o) - 1.f;
    float det = b * b - a * c;
    if (det <= 0.f || a <= 1.e-8f) return 0.f;
    float root = sqrt(det);
    float near = max(0.f, (-b - root) / a), far = min(stop, (-b + root) / a);
    if (far <= near) return 0.f;
    return saturate((far - near) * sqrt(a) * .5f);
}

float4 ciFocusedContact(float3 origin, float3 ray, float stop, float age, float3 axis, float life) {
    float phase = age / max(life, 1.e-4f);
    float pulse = smoothstep(0.f, .065f, phase) * (1.f - smoothstep(.15f, 1.f, phase));
    if (pulse <= 0.f) return 0.f;
    float retract = smoothstep(.09f, .91f, phase);
    float reach = mix(.36f, .12f, retract);
    float back = reach * .62f;
    float flame = ciFocusedChord(origin, ray, stop, axis, back, reach, mix(.105f, .057f, retract));
    float hot = ciFocusedChord(origin, ray, stop, axis, back * .8f, reach * .86f, .054f);
    float contact = ciFocusedChord(origin, ray, stop, axis, 0.f, .082f, .096f);
    float warm = flame * .72f, bright = hot * .62f, tip = contact * .58f;
    float3 color = float3(1.60f, .25f, .018f) * warm + float3(2.60f, 1.34f, .16f) * bright + float3(2.8f, 2.08f, 1.30f) * tip;
    return float4(color * pulse, saturate(warm + bright + tip) * pulse);
}

struct CiMotionLobe { float3 o, inv; float opacity, roll; };
float ciFrontDist(float3 p, thread const CiMotionLobe &v) {
    float3 q = (p - v.o) * v.inv;
    return dot(q, q);
}

// Volumetric spherical shock condensation shell broken up by 3D directional turbulence + OBB diffraction.
float4 ciSphericalShock(float3 origin, float3 ray, float stop, float age, float renderRadius,
                        bool thermo, bool water, float seed, float3 blastWorldCenter,
                        constant PhonkObstacleBuffer &obs, texture3d<float> noise) {
    const float maxAge = thermo ? 0.56f : 0.42f;
    if (age >= maxAge || renderRadius < 9.f) return 0.f;
    float speed = thermo ? 2.85f : 2.15f;
    float front = 0.22f + age * speed;
    float thick = (thermo ? 0.17f : 0.11f) + 0.11f * front;
    float rOut = front + thick * 0.72f, rIn = max(0.01f, front - thick * 0.65f);
    float b = dot(origin, ray);
    float cOut = dot(origin, origin) - rOut * rOut;
    float discOut = b * b - cOut;
    if (discOut <= 0.f) return 0.f;
    float sqOut = sqrt(discOut);
    float t0 = max(0.f, -b - sqOut), t1 = min(stop, -b + sqOut);
    if (t1 <= t0) return 0.f;
    float shellPath = t1 - t0;
    float cIn = dot(origin, origin) - rIn * rIn;
    float discIn = b * b - cIn;
    if (discIn > 0.f) {
        float sqIn = sqrt(discIn);
        float i0 = max(t0, -b - sqIn), i1 = min(t1, -b + sqIn);
        if (i1 > i0) shellPath -= (i1 - i0);
    }
    float3 hitP = origin + ray * (0.5f * (t0 + t1));
    CiObbShockDiff obsD = ciEvalObbShockDiff(hitP, front, thick, age, blastWorldCenter, renderRadius, obs);
    if (obsD.insideMask <= 1.e-3f) return 0.f;

    float3 hitDir = normalize(origin + ray * t0 + float3(1e-5f));
    float3 seedOff = float3(fract(seed * 0.173f), fract(seed * 0.317f), fract(seed * 0.619f)) * 19.f;
    float turb = ciFbm2(hitDir * 3.8f + seedOff + float3(age * 1.1f, -age * 0.6f, age * 0.8f), noise);
    float wisps = smoothstep(0.28f, 0.76f, turb);
    float effFront = max(0.02f, front - obsD.lag);
    float radialAtten = 1.f - smoothstep(0.55f, 1.0f, abs(length(hitP) - effFront) / max(thick * 0.72f, 0.04f));
    float optical = (1.f - exp(-shellPath / max(thick, 0.04f) * 0.58f)) * (0.28f + 0.92f * wisps) * (0.45f + 0.55f * radialAtten);
    float env = smoothstep(0.006f, 0.045f, age) * pow(1.f - smoothstep(0.08f, maxAge, age), 1.4f);
    float yieldBoost = clamp((renderRadius - 8.f) / 36.f, 0.28f, 1.f);
    float alpha = (thermo ? 0.24f : 0.15f) * optical * env * yieldBoost * obsD.transmission * (1.f + obsD.reflectionBoost) * obsD.insideMask;
    if (alpha <= 0.001f) return 0.f;
    float3 col = water ? float3(0.80f, 0.90f, 0.97f) : float3(0.88f, 0.78f, 0.66f);
    return float4(col * alpha, saturate(alpha));
}

// Ground-hugging shock / spray / Mach-stem dust blast ring + spherical shock front (OBB diffracted & IGN jittered).
float4 ciSurfaceShockAccent(float3 origin, float3 ray, float3 safe, float stop, float age,
                            float ca, float sa, bool water, bool thermo, float scale, float renderRadius,
                            float seed, float ign, float3 smokeLight, float3 blastWorldCenter,
                            constant PhonkObstacleBuffer &obs, texture3d<float> noise) {
    float4 sphere = ciSphericalShock(origin, ray, stop, age, renderRadius, thermo, water, seed, blastWorldCenter, obs, noise);
    const float maxAge = water ? (thermo ? 0.48f : 0.36f) : (thermo ? 0.84f : 0.68f);
    if (age >= maxAge) return sphere;
    if (water) {
        if (abs(ray.y) < 1e-4f) return sphere;
        const float ringHeight = thermo ? 0.14f : 0.08f;
        float tPlane = (ringHeight * scale - origin.y) / ray.y;
        if (tPlane <= 0.f || tPlane >= stop) return sphere;
        float3 p = origin + ray * tPlane;
        float rHoriz = length(p.xz);
        float front = (0.14f + age * (thermo ? 3.25f : 2.15f)) * max(scale, 0.55f);
        float width = (thermo ? 0.11f : 0.075f) + 0.085f * front;
        CiObbShockDiff obsD = ciEvalObbShockDiff(p, front, width, age, blastWorldCenter, renderRadius, obs);
        if (obsD.insideMask <= 1.e-3f) return sphere;
        float edge = (rHoriz - max(0.02f, front - obsD.lag)) / width;
        if (abs(edge) > 2.8f) return sphere;
        float3 drift = float3(p.xz * (7.5f / max(scale, 0.55f)), age * 3.5f) + ciCloudOffset(seed);
        float breakUp = 0.24f + 1.22f * smoothstep(0.22f, 0.78f, ciNoise(drift, noise));
        float azim = 0.72f + 0.28f * (p.x * ca + p.z * sa) / max(rHoriz, 0.05f);
        float env = smoothstep(0.008f, 0.045f, age) * (1.f - smoothstep(0.11f, maxAge, age));
        float strength = (thermo ? 0.26f : 0.16f) * exp(-edge * edge) * breakUp * saturate(azim) * env * obsD.transmission * (1.f + obsD.reflectionBoost) * obsD.insideMask;
        if (strength <= 0.002f) return sphere;
        float3 cool = float3(0.74f, 0.88f, 0.98f) * smokeLight;
        float3 warm = float3(1.10f, 0.52f, 0.18f) * (1.f - smoothstep(0.05f, 0.18f, age));
        float3 col = mix(cool, cool + warm * 0.35f, thermo ? 0.35f : 0.15f);
        float4 ring = float4(col * strength, saturate(strength));
        return ring + sphere * (1.f - ring.a);
    }

    // Dry-terrain volumetric ground Mach-stem dust ring with vertical lift, OBB diffraction & IGN jitter.
    const float sc = max(scale, 0.65f);
    const float front = (0.16f + age * (thermo ? 3.15f : 2.18f)) * sc;
    const float width = ((thermo ? 0.14f : 0.105f) + 0.095f * front);
    const float maxR = front + width * 1.45f;
    const float liftH = (thermo ? 0.36f : 0.26f) * sc;
    float2 span = ciIntersectBox(origin, safe, float3(-maxR, 0.006f, -maxR), float3(maxR, liftH, maxR), stop);
    if (span.y <= span.x) return sphere;
    const float env = smoothstep(0.008f, 0.045f, age) * (1.f - smoothstep(maxAge * 0.28f, maxAge, age));
    const float step = (span.y - span.x) / 8.f;
    const float3 seedOff = ciCloudOffset(seed);
    float trans = 1.f;
    float3 sum = 0.f;
    for (uint i = 0u; i < 8u && trans > 0.08f; ++i) {
        float t = span.x + (float(i) + ign) * step;
        float3 p = origin + ray * t;
        CiObbShockDiff obsD = ciEvalObbShockDiff(p, front, width, age, blastWorldCenter, renderRadius, obs);
        if (obsD.insideMask <= 1.e-3f) continue;
        float effFront = max(0.02f, front - obsD.lag);
        float rHoriz = length(p.xz);
        float q = (rHoriz - effFront) / width;
        if (abs(q) > 2.6f) continue;
        float wakeQ = (rHoriz - (effFront - width * 0.65f)) / (width * 0.98f);
        float wall = exp(-q * q * 2.4f);
        float wake = rHoriz < effFront ? exp(-wakeQ * wakeQ) : exp(-q * q * 4.0f);
        float band = max(wall * 0.88f, wake * 0.96f);
        float localLift = liftH * (0.48f + 0.52f * wake + 0.25f * obsD.reflectionBoost);
        float vert = smoothstep(0.004f, 0.045f, p.y) * (1.f - smoothstep(localLift * 0.35f, localLift, p.y));
        float turb = smoothstep(0.18f, 0.80f, ciNoise(p * (6.2f / sc) - float3(0.f, age * 1.8f, 0.f) + seedOff, noise));
        float dens = band * vert * (0.42f + 1.05f * turb) * env * (thermo ? 2.45f : 1.95f) * obsD.transmission * (1.f + obsD.reflectionBoost) * obsD.insideMask;
        float alpha = 1.f - exp(-dens * step);
        if (alpha <= 0.002f) continue;
        float3 dustCol = mix(float3(0.46f, 0.36f, 0.27f), float3(0.72f, 0.51f, 0.30f), saturate(wall * 0.72f + p.y / max(localLift, 0.05f) * 0.35f)) * smokeLight;
        float3 shockGlint = float3(1.15f, 0.52f, 0.16f) * (1.f - smoothstep(0.04f, 0.20f, age)) * wall * (thermo ? 0.45f : 0.20f);
        sum += trans * alpha * (dustCol + shockGlint);
        trans *= 1.f - alpha;
    }
    float4 ring = float4(sum, 1.f - trans);
    return ring + sphere * (1.f - ring.a);
}
)MSL";

// Section 2/4 (< 32 KB): Surface volumetric plume shader with live windXZ, crater continuity, 2-tap Beer-Powder, and 3D OBB deflection.
inline constexpr const char *clusterImpactSurfaceMSL = R"MSL(
// Fast analytical lobe density tap for 2-tap Beer-Powder directional sun occlusion
float ciLobeDensityFast(float3 p, thread const CiMotionLobe *lobes, uint count, float3 noiseOffset, float age, texture3d<float> noise) {
    float total = 0.f;
    for (uint j = 0u; j < count; ++j) {
        float d = ciFrontDist(p, lobes[j]);
        if (d < 1.35f) {
            total += (1.f - smoothstep(0.28f, 1.12f, d)) * lobes[j].opacity;
        }
    }
    if (total <= 0.005f) return 0.f;
    float n = ciNoise(p * 4.6f - float3(0.f, age * 0.25f, 0.f) + noiseOffset, noise);
    return (1.f - exp(-total * 1.35f)) * (0.45f + 0.85f * n);
}

// Unified high-contrast procedural volumetric surface blast for HE (1), Cluster (2),
// Incendiary (4), and Thermobaric (6) on Sea / Land.
float4 ciSurfaceUnified(constant ClusterImpactUniforms& u, constant PhonkObstacleBuffer& obs,
                        float3 origin, float3 ray, float3 safe, float stop, float age, float rawAge, float life,
                        float ca, float sa, float widthScale, float heightScale, float seed,
                        bool water, float projected, float renderRadius,
                        unsigned warhead, float ign, texture3d<float> noise) {
    const bool isHE = (warhead == 1u || warhead == 3u);
    const bool isCluster = warhead == 2u;
    const bool isIncendiary = warhead == 4u;
    const bool isThermo = warhead == 6u;

    const float flameEnd = isIncendiary ? 2.45f : isThermo ? 1.35f : isCluster ? 0.56f : 0.84f;
    const float smokeStart = isIncendiary ? 0.08f : isThermo ? 0.10f : isCluster ? 0.06f : 0.07f;
    // Staggered deterministic lifetime jitter (0.72x .. 1.32x) on Cluster submunitions -> never synchronous!
    const float clusterJitter = isCluster ? (0.72f + 0.60f * fract(abs(seed) * 0.6180339f)) : 1.0f;
    const float smokeFadeStart = isIncendiary ? 6.2f : isThermo ? 5.0f : isCluster ? (2.4f * clusterJitter) : 4.2f;
    const float smokeEnd = isIncendiary ? 15.8f : isThermo ? 13.4f : isCluster ? min(8.35f, 6.30f * clusterJitter) : 11.4f;

    const float burnIn = smoothstep(0.008f, isHE ? 0.07f : isThermo ? 0.07f : 0.042f, age);
    const float burnOut = 1.f - smoothstep(flameEnd * 0.42f, flameEnd, age);
    const float lightLife = burnIn * burnOut;
    const float effEnd = life > 0.f ? min(smokeEnd, life * 0.985f) : smokeEnd;
    const float outerFade = 1.f - smoothstep(effEnd * 0.55f, effEnd, max(age, rawAge));
    const float ashIn = smoothstep(smokeStart, smokeStart + 0.22f, age);
    const float ashDissipate = 1.f - smoothstep(smokeFadeStart, effEnd, max(age, rawAge));
    const float ashLife = ashIn * (1.f - smoothstep(effEnd * 0.985f, effEnd + 0.05f, max(age, rawAge)));
    const float pulse = 1.f - smoothstep(0.010f, isThermo ? 0.135f : isIncendiary ? 0.125f : 0.080f, age);

    const float flameCapBase = isThermo ? 12.f : isIncendiary ? 9.5f : isCluster ? 7.5f : (water ? 6.5f : 7.0f);
    const float flameCapSlope = isThermo ? 0.42f : isIncendiary ? 0.36f : isCluster ? 0.32f : 0.35f;
    const float flameFloor = isThermo ? 0.48f : isIncendiary ? 0.42f : isCluster ? 0.40f : 0.38f;
    const float flameScale = clamp((flameCapBase + flameCapSlope * max(0.f, renderRadius - 12.f)) / max(renderRadius, 1e-4f), flameFloor, 1.0f);

    const float mirror = fract(seed * 0.371f) > 0.5f ? 1.f : -1.f;
    const float3 noiseOffset = ciCloudOffset(seed);
    float3 axis = float3(ca, 0.f, sa), side = float3(-sa, 0.f, ca) * mirror;
    const float safeAge = max(age, 0.001f);
    const float open = smoothstep(0.014f, isIncendiary ? 0.95f : isThermo ? 0.85f : isCluster ? 0.38f : 0.50f, age);
    const float climbRate = isThermo ? 0.58f : isIncendiary ? 0.46f : isCluster ? 0.44f : 0.48f;
    const float lift = (smoothstep(0.06f, smokeEnd * 0.72f, age) * 0.55f + climbRate * pow(safeAge, 0.70f)) * heightScale;
    const float spread = (smoothstep(0.06f, smokeEnd * 0.65f, age) * 0.65f + 0.24f * pow(safeAge, 0.66f)) * widthScale;

    // Live windXZ (m/s) scaled into normalized blast units + Land crater depth continuity
    const float craterNorm = !water ? max(0.f, u.windCrater.z) / max(renderRadius, 1.f) : 0.f;
    float2 rawWind = u.windCrater.xy / max(renderRadius, 1.f);
    float wLen = length(rawWind);
    float2 windNorm = wLen > 1.35f ? rawWind * (1.35f / wLen) : rawWind;
    float3 wind = float3(windNorm.x, 0.f, windNorm.y) * ((0.55f + 0.32f * min(lift, 2.2f)) * pow(safeAge, 0.92f));

    thread CiMotionLobe fire[5];
    uint fireCount = 4u;
    if (isHE) {
        float2 speed = water ? float2(0.93f, 0.79f) : float2(0.79f, 1.03f);
        float s = 1.f + open * 0.50f;
        fire[0] = { axis * (0.06f + 0.25f * open) + float3(0.f, 0.18f + 0.25f * open, 0.f),
                    1.f / (float3(0.24f, 0.34f, 0.24f) * s * float3(speed.x, speed.y, speed.x)), 1.0f, 0.21f };
        fire[1] = { -axis * (0.06f + 0.32f * open) + side * 0.11f + float3(0.f, 0.12f + 0.26f * open, 0.f),
                    1.f / (float3(0.22f, 0.34f, 0.22f) * s * float3(speed.x, speed.y, speed.x)), 0.92f, 0.61f };
        fire[2] = { side * (0.04f + 0.30f * open) + float3(0.f, 0.12f + 0.16f * open, 0.f),
                    1.f / (float3(0.20f, 0.26f, 0.20f) * s * float3(speed.x, speed.y, speed.x)), 0.80f, 1.17f };
        fire[3] = { -side * (0.04f + 0.24f * open) + axis * 0.09f + float3(0.f, 0.13f + 0.20f * open, 0.f),
                    1.f / (float3(0.19f, 0.30f, 0.19f) * s * float3(speed.x, speed.y, speed.x)), 0.84f, 1.51f };
        fire[4] = { float3(0.f), float3(1.f), 0.f, 0.f };
    } else if (isCluster) {
        fireCount = 4u;
        float s = 0.82f + 0.50f * open;
        fire[0] = { axis * (0.09f + 0.26f * open) + float3(0.f, 0.14f + 0.33f * open, 0.f), 1.f / (float3(0.24f, 0.35f, 0.24f) * s), 1.0f, 0.25f };
        fire[1] = { -axis * (0.11f + 0.28f * open) + side * 0.13f + float3(0.f, 0.12f + 0.25f * open, 0.f), 1.f / (float3(0.22f, 0.30f, 0.22f) * s), 0.92f, 0.75f };
        fire[2] = { side * (-0.09f - 0.22f * open) + float3(0.f, 0.11f + 0.21f * open, 0.f), 1.f / (float3(0.20f, 0.26f, 0.20f) * s), 0.84f, 1.30f };
        fire[3] = { float3(0.f, 0.16f + 0.40f * open, 0.f), 1.f / (float3(0.18f, 0.36f, 0.18f) * s), 0.86f, 1.85f };
        fire[4] = { float3(0.f), float3(1.f), 0.f, 0.f };
    } else if (isIncendiary) {
        fireCount = 5u;
        float s = 0.88f + 0.62f * open;
        float lick = 0.5f + 0.5f * sin(age * 5.2f);
        fire[0] = { axis * (0.16f + 0.32f * open) + float3(0.f, 0.13f + 0.28f * open + 0.05f * lick, 0.f), 1.f / (float3(0.32f, 0.28f, 0.30f) * s), 1.0f, 0.31f };
        fire[1] = { -axis * (0.18f + 0.34f * open) + side * 0.15f + float3(0.f, 0.11f + 0.22f * open, 0.f), 1.f / (float3(0.34f, 0.24f, 0.28f) * s), 0.94f, 0.83f };
        fire[2] = { side * (0.20f + 0.30f * open) + float3(0.f, 0.10f + 0.18f * open, 0.f), 1.f / (float3(0.28f, 0.22f, 0.32f) * s), 0.90f, 1.42f };
        fire[3] = { -side * (0.16f + 0.26f * open) - axis * 0.12f + float3(0.f, 0.14f + 0.30f * open, 0.f), 1.f / (float3(0.28f, 0.30f, 0.26f) * s), 0.88f, 1.97f };
        fire[4] = { float3(0.f, 0.22f + 0.40f * open, 0.f), 1.f / (float3(0.24f, 0.40f, 0.24f) * s), 0.96f, 2.51f };
    } else {
        fireCount = 5u;
        float capRise = smoothstep(0.14f, 1.25f, age);
        float s = 0.90f + 0.70f * open;
        fire[0] = { float3(0.f, 0.22f + 0.85f * capRise, 0.f), 1.f / (float3(0.42f, 0.38f, 0.42f) * s), 1.0f, 0.22f };
        fire[1] = { axis * (0.25f + 0.34f * open) + float3(0.f, 0.16f + 0.55f * capRise, 0.f), 1.f / (float3(0.34f, 0.32f, 0.34f) * s), 0.96f, 0.78f };
        fire[2] = { -axis * (0.25f + 0.34f * open) + side * 0.15f + float3(0.f, 0.16f + 0.62f * capRise, 0.f), 1.f / (float3(0.34f, 0.32f, 0.34f) * s), 0.94f, 1.35f };
        fire[3] = { side * (0.26f + 0.28f * open) + float3(0.f, 0.14f + 0.45f * capRise, 0.f), 1.f / (float3(0.32f, 0.30f, 0.32f) * s), 0.90f, 1.88f };
        fire[4] = { -side * (0.24f + 0.28f * open) + float3(0.f, 0.14f + 0.42f * capRise, 0.f), 1.f / (float3(0.30f, 0.34f, 0.30f) * s), 0.90f, 2.41f };
    }
    for (uint i = 0u; i < fireCount; ++i) {
        fire[i].o *= flameScale;
        fire[i].inv /= flameScale;
    }

    thread CiMotionLobe ash[6];
    uint ashCount = 5u;
    if (isThermo) {
        ashCount = 6u;
        float capH = 0.42f + 1.55f * lift;
        float capR = 0.32f + 0.48f * spread;
        ash[0] = { wind * 1.08f + float3(0.f, capH, 0.f), 1.f / float3(capR * 1.15f, 0.34f + 0.16f * spread, capR * 1.15f), 1.0f, 0.35f };
        ash[1] = { wind + axis * (capR * 0.62f) + float3(0.f, capH - 0.08f, 0.f), 1.f / float3(0.36f + 0.22f * spread, 0.32f + 0.12f * spread, 0.38f + 0.20f * spread), 0.94f, 0.89f };
        ash[2] = { wind * 0.92f - axis * (capR * 0.60f) + side * 0.16f + float3(0.f, capH - 0.05f, 0.f), 1.f / float3(0.36f + 0.22f * spread, 0.32f + 0.12f * spread, 0.38f + 0.20f * spread), 0.92f, 1.41f };
        ash[3] = { wind * 0.96f + side * (capR * 0.58f) + float3(0.f, capH - 0.10f, 0.f), 1.f / float3(0.35f + 0.18f * spread, 0.30f + 0.12f * spread, 0.35f + 0.18f * spread), 0.88f, 1.92f };
        ash[4] = { wind * 0.45f + float3(0.f, 0.22f + 0.76f * lift - craterNorm * 0.35f, 0.f), 1.f / float3(0.24f + 0.12f * spread, 0.38f + 0.48f * lift + craterNorm * 0.65f, 0.24f + 0.12f * spread), 0.95f, 2.38f };
        ash[5] = { wind * 0.15f + float3(0.f, 0.11f + 0.12f * lift - craterNorm * 0.55f, 0.f), 1.f / float3(0.45f + 0.38f * spread, 0.18f + 0.08f * spread + craterNorm * 0.75f, 0.45f + 0.38f * spread), 0.72f * (1.f - smoothstep(1.2f, 3.6f, age)), 2.85f };
    } else if (isIncendiary) {
        ashCount = 5u;
        ash[0] = { wind * 1.05f + axis * (0.14f + 0.18f * spread) + float3(0.f, 0.28f + 1.05f * lift, 0.f), 1.f / float3(0.28f + 0.20f * spread, 0.36f + 0.14f * spread, 0.28f + 0.18f * spread), 1.0f, 0.41f };
        ash[1] = { wind * 1.12f - axis * (0.12f + 0.22f * spread) + side * 0.14f + float3(0.f, 0.34f + 1.25f * lift, 0.f), 1.f / float3(0.28f + 0.19f * spread, 0.34f + 0.14f * spread, 0.26f + 0.18f * spread), 0.94f, 0.93f };
        ash[2] = { wind * 0.88f + side * (0.18f + 0.20f * spread) + float3(0.f, 0.24f + 0.88f * lift, 0.f), 1.f / float3(0.26f + 0.16f * spread, 0.32f + 0.12f * spread, 0.26f + 0.18f * spread), 0.88f, 1.48f };
        ash[3] = { wind * 0.72f - side * (0.14f + 0.18f * spread) + float3(0.f, 0.20f + 0.65f * lift, 0.f), 1.f / float3(0.28f + 0.18f * spread, 0.28f + 0.14f * spread, 0.28f + 0.18f * spread), 0.86f, 2.02f };
        ash[4] = { wind * 0.34f + float3(0.f, 0.14f + 0.38f * lift - craterNorm * 0.55f, 0.f), 1.f / float3(0.32f + 0.16f * spread, 0.22f + 0.24f * lift + craterNorm * 0.75f, 0.32f + 0.16f * spread), 0.78f * (1.f - smoothstep(1.8f, 4.5f, age)), 2.55f };
    } else if (isCluster) {
        ashCount = 4u;
        ash[0] = { wind * 1.05f + axis * (0.12f + 0.18f * spread) + float3(0.f, 0.24f + 0.72f * lift, 0.f), 1.f / float3(0.22f + 0.16f * spread, 0.28f + 0.10f * spread, 0.22f + 0.16f * spread), 0.86f, 0.44f };
        ash[1] = { wind * 1.12f - axis * (0.10f + 0.20f * spread) + side * 0.12f + float3(0.f, 0.22f + 0.85f * lift, 0.f), 1.f / float3(0.22f + 0.16f * spread, 0.26f + 0.10f * spread, 0.22f + 0.16f * spread), 0.82f, 0.98f };
        ash[2] = { wind * 0.84f + side * (0.14f + 0.15f * spread) + float3(0.f, 0.20f + 0.58f * lift, 0.f), 1.f / float3(0.20f + 0.14f * spread, 0.26f + 0.09f * spread, 0.20f + 0.14f * spread), 0.75f, 1.54f };
        ash[3] = { wind * 0.42f + float3(0.f, 0.16f + 0.42f * lift - craterNorm * 0.55f, 0.f), 1.f / float3(0.19f + 0.12f * spread, 0.24f + 0.18f * lift + craterNorm * 0.75f, 0.19f + 0.12f * spread), 0.65f, 2.10f };
    } else {
        ashCount = 5u;
        float heatFoot = 1.f - smoothstep(0.53f, 2.40f, age);
        ash[0] = { wind * 1.04f + axis * (0.15f + 0.20f * spread) + float3(0.f, 0.33f + 0.87f * lift, 0.f), 1.f / float3(0.22f + 0.18f * spread, 0.32f + 0.09f * spread, 0.24f + 0.16f * spread), 1.f, 0.39f };
        ash[1] = { wind * 1.12f - axis * (0.08f + 0.30f * spread) + side * 0.14f + float3(0.f, 0.29f + 1.10f * lift, 0.f), 1.f / float3(0.25f + 0.19f * spread, 0.29f + 0.12f * spread, 0.24f + 0.15f * spread), 0.88f, 0.84f };
        ash[2] = { wind * 0.84f + side * (0.19f + 0.18f * spread) + float3(0.f, 0.26f + 0.72f * lift, 0.f), 1.f / float3(0.25f + 0.135f * spread, 0.28f + 0.11f * spread, 0.23f + 0.19f * spread), 0.81f, 1.23f };
        ash[3] = { wind * 0.90f - side * (0.10f + 0.20f * spread) + axis * 0.09f + float3(0.f, 0.25f + 0.79f * lift, 0.f), 1.f / float3(0.19f + 0.18f * spread, 0.34f + 0.08f * spread, 0.20f + 0.16f * spread), 0.99f, 1.65f };
        ash[4] = { wind * 0.38f + float3(0.f, 0.15f + 0.46f * lift - craterNorm * 0.55f, 0.f), 1.f / float3(0.22f + 0.12f * spread, 0.29f + 0.24f * lift + craterNorm * 0.85f, 0.22f + 0.10f * spread), max(0.65f * heatFoot, craterNorm > 0.01f ? 0.75f : 0.f), 2.01f };
    }

    const float skirtGain = water
        ? (isThermo ? 1.20f : isHE ? 0.90f : isCluster ? 0.85f : 0.65f)
        : (isThermo ? 1.45f : isHE ? 1.12f : isCluster ? 1.05f : 0.92f);
    const float skirtLifeMax = isThermo ? 7.6f : isIncendiary ? 6.5f : 5.8f;
    const float skirtEnv = smoothstep(0.02f, 0.16f, age) * (1.f - smoothstep(skirtLifeMax * 0.38f, skirtLifeMax, age)) * outerFade;
    const float skirtGrowth = pow(max(age, 0.f) + 0.05f, 0.60f);
    const float skirtRadius = (0.36f + (isThermo ? 0.58f : isHE ? 0.44f : isCluster ? 0.38f : 0.32f) * skirtGrowth) * max(widthScale, 0.85f);
    const float skirtHeight = (water ? 0.18f : (isThermo ? 0.30f : isHE ? 0.26f : isCluster ? 0.22f : 0.18f)) * max(heightScale, 0.85f);

    const float ashXZ = ashLife > 0.002f ? (isThermo ? 1.08f + 0.92f * spread : isIncendiary ? 0.90f + 0.72f * spread : isCluster ? 0.74f + 0.58f * spread : 0.84f + 0.74f * spread) : 0.f;
    const float ashTop = ashLife > 0.002f ? (isThermo ? 1.25f + 1.95f * lift + 0.45f * spread : isIncendiary ? 1.10f + 1.65f * lift + 0.35f * spread : isCluster ? 0.88f + 1.32f * lift + 0.30f * spread : 1.02f + 1.68f * lift + 0.35f * spread) : 0.f;
    const float flameXZ = (lightLife > 0.002f || pulse > 0.002f) ? ((isThermo ? 1.42f : isIncendiary ? 1.30f : 0.95f) * flameScale) : 0.f;
    const float flameTop = (lightLife > 0.002f || pulse > 0.002f) ? ((isThermo ? 1.72f : isIncendiary ? 1.32f : 1.22f) * flameScale) : 0.f;
    const float skirtXZ = skirtEnv > 0.002f ? (skirtRadius * 1.25f) : 0.f;
    const float skirtTop = skirtEnv > 0.002f ? (skirtHeight * 1.85f) : 0.f;
    const float baseXZ = max(max(ashXZ, flameXZ), skirtXZ);
    const float boxTop = max(max(ashTop, flameTop), skirtTop) + 0.40f;
    if (baseXZ <= 1e-4f || boxTop <= 0.41f) return 0.f;

    const float boxMinY = water ? 0.004f : (craterNorm > 0.001f ? -max(0.28f, craterNorm + 0.14f) : 0.004f);
    const float3 windReach = ashLife > 0.002f ? (wind * 1.22f) : float3(0.f);
    const float3 boxLo = float3(min(-baseXZ, windReach.x - ashXZ), boxMinY, min(-baseXZ, windReach.z - ashXZ));
    const float3 boxHi = float3(max(baseXZ, windReach.x + ashXZ), boxTop, max(baseXZ, windReach.z + ashXZ));
    float2 span = ciIntersectBox(origin, safe, boxLo, boxHi, stop);
    float n = span.x, f = span.y;
    if (f <= n) return 0.f;

    const bool fireActive = lightLife > 0.002f || pulse > 0.002f;
    float2 fireSpan = fireActive
        ? ciIntersectBox(origin, safe, float3(-flameXZ, boxMinY, -flameXZ), float3(flameXZ, flameTop, flameXZ), stop)
        : float2(1.f, 0.f);
    const bool hitsFire = fireActive && fireSpan.y > fireSpan.x;
    const float fireStep = hitsFire ? max((fireSpan.y - fireSpan.x) / 18.f, 0.004f) : 1e6f;

    const float wanted = fireActive
        ? mix(isCluster ? 18.f : 20.f, isCluster ? 22.f : 25.f, smoothstep(0.10f, 0.36f, projected))
        : mix(16.f, 22.f, smoothstep(0.10f, 0.36f, projected));
    const float baseStep = max((f - n) / wanted, 0.010f);

    float3 sky = water ? float3(0.36f, 0.43f, 0.50f) : float3(0.56f, 0.43f, 0.31f);
    float3 dark = water ? float3(0.055f, 0.074f, 0.102f) : float3(0.095f, 0.068f, 0.046f);
    float3 surgeTint = water ? float3(0.44f, 0.54f, 0.65f) : float3(0.64f, 0.47f, 0.30f);
    if (isCluster) {
        sky = water ? float3(0.39f, 0.46f, 0.53f) : float3(0.58f, 0.45f, 0.32f);
        dark = water ? float3(0.060f, 0.078f, 0.106f) : float3(0.096f, 0.070f, 0.048f);
        surgeTint = water ? float3(0.48f, 0.58f, 0.68f) : float3(0.66f, 0.50f, 0.33f);
    } else if (isIncendiary) {
        sky = water ? float3(0.26f, 0.30f, 0.34f) : float3(0.32f, 0.24f, 0.18f);
        dark = water ? float3(0.024f, 0.028f, 0.036f) : float3(0.024f, 0.018f, 0.015f);
        surgeTint = water ? float3(0.34f, 0.41f, 0.49f) : float3(0.44f, 0.32f, 0.22f);
    } else if (isThermo) {
        sky = water ? float3(0.40f, 0.47f, 0.54f) : float3(0.48f, 0.36f, 0.25f);
        dark = water ? float3(0.058f, 0.074f, 0.098f) : float3(0.080f, 0.056f, 0.038f);
        surgeTint = water ? float3(0.46f, 0.56f, 0.66f) : float3(0.54f, 0.39f, 0.25f);
    }
    const float3 lightDir = u.toLight.xyz;

    float trans = 1.f;
    float3 result = 0.f;
    const float initialStep = hitsFire ? min(baseStep, fireStep) : baseStep;
    const float detail = max(1.f - smoothstep(1.8f, 2.4f, age), smoothstep(0.02f, 0.09f, projected));
    float tCursor = n + ign * initialStep * (hitsFire ? 0.50f : 0.16f);

    for (uint i = 0u; i < 34u && tCursor < f && trans > 0.05f; ++i) {
        float step = (hitsFire && tCursor + baseStep > fireSpan.x && tCursor < fireSpan.y)
            ? min(baseStep, fireStep)
            : baseStep;
        float segLen = min(step, f - tCursor);
        if (segLen <= 1e-5f) break;
        float3 pRaw = origin + ray * (tCursor + segLen * 0.5f);
        tCursor += segLen;

        // 3D OBB base-surge solid exclusion + windward curl-up + leeward eddy pocket
        CiObbSmokeMod smod = ciEvalObbSmokeDeflect(pRaw, u.centerRadius.xyz, renderRadius, obs);
        if (smod.densityScale <= 1.e-4f) continue;
        float3 p = smod.samplePoint;

        float craterBowl = !water ? craterNorm * (1.f - smoothstep(0.14f, 0.68f, length(p.xz))) : 0.f;
        float localFloorY = water ? 0.f : -craterBowl;
        float localY = p.y - localFloorY;
        if (localY < -0.02f) continue;

        float heatDist = 8.f, ashDist = 8.f;
        float heatShape[5];
        if (lightLife > 0.002f) {
            for (uint j = 0u; j < fireCount; ++j) {
                float3 q = (p - fire[j].o) * fire[j].inv;
                q.xz -= side.xz * (q.y * q.y * 0.16f + q.y * (fire[j].roll - 0.7f) * 0.26f);
                float v = dot(q, q) + (1.f - fire[j].opacity) * 0.15f;
                heatShape[j] = v;
                heatDist = min(heatDist, v);
            }
        }
        if (ashLife > 0.002f) {
            for (uint j = 0u; j < ashCount; ++j) ashDist = min(ashDist, ciFrontDist(p, ash[j]));
        }
        float rSkirtNorm = length(p.xz) / max(skirtRadius, 0.10f);
        bool inSkirt = skirtEnv > 0.002f && localY < skirtHeight * 1.65f && rSkirtNorm < 1.22f;
        bool inCraterFill = !water && craterNorm > 0.01f && p.y < 0.08f && length(p.xz) < 0.68f && ashLife > 0.002f;
        if (heatDist > 1.50f && ashDist > 1.52f && !inSkirt && !inCraterFill && (pulse < 0.002f || dot(p / flameScale, p / flameScale) > 0.25f)) continue;

        float3 world = float3(dot(p, axis), p.y, dot(p, side));
        float shearHeight = saturate(max(p.y, 0.f) / max(0.65f + lift, 0.65f));
        float3 smokeWorld = float3(p.x - wind.x * shearHeight * 0.72f, p.y, p.z - wind.z * shearHeight * 0.72f);
        float3 sampleCoord = smokeWorld * float3(5.2f, 4.4f, 5.2f) - float3(0.06f, 0.28f, 0.02f) * age + noiseOffset;
        float coarse = ciNoise(sampleCoord, noise) - 0.50f;
        float fine = detail > 0.f ? ciDetail(sampleCoord, noise) - 0.50f : 0.f;
        float rough = mix(coarse, fine, detail * 0.35f);
        float density = 0.f, flame = 0.f;
        float3 flameTone = 0.f, ashTone = 0.f;

        if (heatDist < 1.50f && lightLife > 0.002f) {
            const float3 flameWorld = world / flameScale;
            float flameRough = flameScale < 0.99f
                ? (ciNoise(flameWorld * float3(6.6f, 5.6f, 6.6f) - float3(0.10f, 0.92f, 0.06f) * age + noiseOffset, noise) - 0.50f)
                : rough;
            float twist = ciNoise(flameWorld * float3(7.4f, 8.4f, 6.9f) + float3(0.f, -age * (isIncendiary ? 9.f : 11.5f), 17.f) + noiseOffset, noise);
            float activator = smoothstep(0.28f, 0.68f, twist + flameRough * 0.35f);
            float energy = 0.f, interior = 0.f, heatRidge = 0.f;
            for (uint j = 0u; j < fireCount; ++j) {
                float roll = fire[j].roll;
                float tongue = sin(dot(flameWorld, float3(4.6f + roll, -4.4f, 5.8f - roll)) + roll * 4.f - age * 5.0f);
                float edge = heatShape[j] + flameRough * (isIncendiary ? 1.32f : 1.24f) +
                             (0.18f + 0.11f * activator) * tongue + 0.24f * (1.f - activator);
                float contour = 1.f - smoothstep(0.52f, 1.04f, edge);
                float glint = smoothstep(0.22f, 0.58f, edge) * contour * smoothstep(0.26f, 0.68f, twist);
                energy = max(energy, contour * (0.48f + 0.68f * activator) + 0.30f * glint);
                heatRidge = max(heatRidge, glint);
                interior = max(interior, contour * (1.f - smoothstep(0.14f, 0.72f, edge)));
            }
            float taper = smoothstep(0.012f, 0.095f, localY / flameScale);
            float fireGain = isThermo ? 1.36f : isIncendiary ? 1.20f : isCluster ? 1.12f : 1.04f;
            float cooling = smoothstep(0.18f, 0.88f, age / max(flameEnd, 0.1f));
            flame = energy * lightLife * taper * fireGain * (1.f - 0.50f * cooling) * smod.densityScale;
            float coolCrevice = (1.f - smoothstep(0.18f, 0.62f, energy)) * smoothstep(0.05f, 0.45f, interior);
            float sootVal = lightLife * (0.28f * interior + 0.55f * coolCrevice + cooling * interior * 2.15f) * taper * smod.densityScale;
            density += sootVal;
            ashTone += mix(dark, sky, 0.35f) * sootVal * u.smoke.rgb;
            float warmth = smoothstep(0.18f, 0.76f, energy * lightLife + heatRidge * 0.44f + flameRough * 0.44f);
            if (isIncendiary) {
                flameTone = mix(float3(1.10f, 0.085f, 0.005f), float3(1.88f, 0.56f, 0.045f), warmth);
                flameTone = mix(flameTone, float3(2.35f, 1.55f, 0.52f), smoothstep(0.56f, 0.96f, energy) * (0.54f + 0.44f * heatRidge));
            } else if (isThermo) {
                flameTone = mix(float3(1.15f, 0.16f, 0.015f), float3(1.98f, 0.76f, 0.15f), warmth);
                flameTone = mix(flameTone, float3(2.65f, 1.92f, 0.96f), smoothstep(0.52f, 0.94f, energy) * (0.58f + 0.42f * heatRidge));
            } else {
                flameTone = mix(float3(1.02f, 0.12f, 0.010f), float3(1.68f, 0.56f, 0.075f), warmth);
                flameTone = mix(flameTone, float3(2.05f, 1.28f, 0.44f), smoothstep(0.58f, 0.96f, energy) * (0.50f + 0.46f * heatRidge));
            }
        }

        if ((ashDist < 1.52f || inCraterFill) && ashLife > 0.001f) {
            float curl = fine * detail;
            if (fireActive) {
                float eddy = ciNoise(smokeWorld * 12.8f + float3(0.3f, -age * 1.15f, 0.7f) + noiseOffset, noise) - 0.50f;
                curl = mix(curl, eddy, smoothstep(.002f, .18f, lightLife));
            }
            float lit = 0.f, total = 0.f;
            const float erodeProg = 1.f - saturate(ashDissipate);
            const float ageShred = smoothstep(smokeFadeStart * 0.65f, smokeEnd * 0.95f, age);
            const float breakup = saturate(0.50f + rough * 2.10f + curl * 1.30f);
            const float edgeErode = erodeProg * (0.20f + 0.62f * breakup) + ageShred * (0.04f + 0.14f * breakup);
            for (uint j = 0u; j < ashCount; ++j) {
                float3 local = (p - ash[j].o) * ash[j].inv;
                float edge = dot(local, local) + rough * (fireActive ? 1.05f : (1.18f + 0.32f * erodeProg)) + curl * (0.28f + 0.16f * erodeProg) + (1.f - ashIn) * 0.32f + edgeErode;
                float shell = 1.f - smoothstep(mix(0.30f, 0.44f, erodeProg), 1.02f, edge);
                float w = shell * ash[j].opacity;
                float phase = saturate(dot(local, lightDir) * 0.85f + 0.38f);
                lit += w * saturate(phase + clamp(edge * 0.22f + 0.14f, 0.f, 0.34f) + rough * 0.52f);
                total += w;
            }
            if (inCraterFill) {
                float cRad = length(p.xz) / 0.58f;
                float cFill = (1.f - smoothstep(0.35f, 1.05f, cRad)) * smoothstep(localFloorY - 0.01f, localFloorY + 0.04f, p.y)
                            * (1.f - smoothstep(0.02f, 0.10f, p.y)) * (0.55f + 0.55f * (0.5f - rough));
                total = max(total, cFill * 1.25f);
                lit += cFill * 0.45f;
            }
            float shape = 1.f - exp(-total * (isCluster ? 1.18f : 1.44f));
            float sootScale = isIncendiary ? 3.55f : isThermo ? 3.25f : isCluster ? 2.15f : 3.05f;
            float knotField = saturate((0.50f - rough) - curl * 0.35f);
            float slowBrk = ciNoise(smokeWorld * 1.65f + noiseOffset * 1.37f, noise);
            float rawSoot = shape * ashLife * smoothstep(0.010f, 0.095f, localY) * smod.densityScale;
            float coreW = saturate(total * 0.72f) * (0.35f + 0.65f * smoothstep(0.05f, 0.75f, max(p.y, 0.f) / max(0.55f + lift, 0.35f)));
            float soot = ciApplyOrganicErosion(rawSoot, 1.0f, erodeProg, coreW, slowBrk, knotField);
            if (soot > 0.001f) {
                // 2-tap directional Beer-Powder sun self-shadowing
                float dSun1 = ciLobeDensityFast(p + lightDir * 0.14f, ash, ashCount, noiseOffset, age, noise);
                float dSun2 = ciLobeDensityFast(p + lightDir * 0.38f, ash, ashCount, noiseOffset, age, noise);
                float beer = exp(-(dSun1 * 1.35f + dSun2 * 1.65f));
                float powder = 1.f - exp(-max(soot, dSun1) * 1.85f);
                float sunVis = saturate(mix(beer, beer * (0.48f + 1.02f * powder), 0.54f));
                float selfShadow = exp(-max(0.f, 0.85f - max(p.y, 0.f)) * 0.38f);
                float relief = smoothstep(0.04f, 0.92f, mix((lit / max(total, 0.001f)) * (0.48f + 0.52f * selfShadow), sunVis, 0.45f) + .36f * curl);
                float3 plumeSky = sky;
                float3 plumeDark = dark;
                if (!water && isIncendiary) {
                    float coreChar = (1.f - smoothstep(0.12f, 0.58f, length(p.xz))) * (1.f - smoothstep(0.08f, 0.65f, max(p.y, 0.f)));
                    plumeSky = mix(sky, float3(0.14f, 0.10f, 0.085f), coreChar * 0.62f);
                    plumeDark = mix(dark, float3(0.010f, 0.009f, 0.009f), coreChar * 0.55f);
                }
                float3 plumeCol = mix(plumeDark, plumeSky, relief) * u.smoke.rgb;
                float scatterGain = isIncendiary ? 0.56f : isThermo ? 0.42f : isCluster ? 0.24f : 0.30f;
                plumeCol += float3(1.0f, 0.38f, 0.07f) * scatterGain * lightLife * (1.f - smoothstep(0.08f, 0.68f, max(p.y, 0.f))) * (0.45f + 0.45f * relief);
                density += soot * sootScale;
                ashTone += plumeCol * (soot * sootScale);
            }
        }

        if (inSkirt) {
            float noseLift = smoothstep(0.32f, 0.88f, rSkirtNorm) * (1.f - smoothstep(0.88f, 1.15f, rSkirtNorm));
            float envH = skirtHeight * (0.68f + 0.62f * noseLift);
            float radialMask = smoothstep(0.08f, 0.28f, rSkirtNorm) * (1.f - smoothstep(0.76f, 1.12f, rSkirtNorm));
            float vertMask = smoothstep(0.006f, 0.045f, localY) * (1.f - smoothstep(envH * 0.38f, envH, localY));
            float skirtTurb = smoothstep(0.20f, 0.78f, ciFbm2(world * float3(5.6f, 7.2f, 5.6f) - float3(0.f, age * 0.55f, 0.f) + noiseOffset, noise));
            float ejectaBoost = (!water && (isHE || isCluster)) ? (1.f - smoothstep(0.4f, 2.3f, age)) * smoothstep(0.25f, 0.55f, rSkirtNorm) * (1.f - smoothstep(0.55f, 0.88f, rSkirtNorm)) * 0.85f : 0.f;
            float skirtVal = radialMask * vertMask * (0.38f + 1.02f * skirtTurb) * skirtEnv * skirtGain * (water ? 0.95f : (1.55f + ejectaBoost)) * smod.densityScale;
            if (skirtVal > 0.002f) {
                float skirtLight = saturate(0.42f + 0.44f * (localY / max(envH, 0.05f)) + 0.28f * dot(normalize(float3(p.x, 0.1f, p.z)), lightDir) + rough * 0.45f);
                float3 skirtCol = mix(dark * 1.15f, surgeTint, smoothstep(0.10f, 0.92f, skirtLight)) * u.smoke.rgb;
                skirtCol += float3(1.0f, 0.42f, 0.09f) * (isIncendiary ? 0.36f : 0.24f) * lightLife * (1.f - smoothstep(0.25f, 0.85f, rSkirtNorm));
                density += skirtVal;
                ashTone += skirtCol * skirtVal;
            }
        }

        float init = 0.f;
        if (pulse > 0.002f) {
            float3 o = (p / flameScale - float3(0.f, isThermo ? 0.18f : 0.13f, 0.f)) *
                       (isThermo ? float3(3.4f, 4.4f, 3.4f) : float3(5.0f, 6.5f, 5.0f));
            init = (1.f - smoothstep(0.12f, 1.f, dot(o, o))) * pulse * smod.densityScale;
        }
        const float ext = density + flame * 2.80f + init * 6.8f;
        if (ext <= 0.001f) continue;
        float3 flashCol = isIncendiary ? float3(1.6f, 1.38f, 0.92f) : isThermo ? float3(1.85f, 1.55f, 1.15f) : float3(1.20f, 0.92f, 0.56f);
        float3 radiance = ashTone + flameTone * flame * 2.90f + flashCol * init * 7.0f;
        const float feather = water ? max(0.012f, segLen * 0.65f) : max(0.04f, segLen * 0.85f);
        const float depthFade = smoothstep(0.f, feather, stop - (tCursor - segLen * 0.5f));
        const float opticalDepth = water ? ext + 2.1f * flame + 4.f * init : ext;
        const float alpha = (1.f - exp(-opticalDepth * segLen)) * depthFade;
        result += trans * alpha * radiance / ext;
        trans *= 1.f - alpha;
    }
    return float4(ciToneCompress(result, 0.88f, 0.42f), 1.f - trans);
}
)MSL";

// Section 3/4 (< 32 KB): Air volumetric plume shader with live windXZ, 2-tap Beer-Powder shading, and 3D OBB exclusion.
inline constexpr const char *clusterImpactAirMSL = R"MSL(
// Smooth 3D omni-directional procedural volumetric airburst with live windXZ & 2-tap Beer-Powder shading.
float4 ciAirBody(constant ClusterImpactUniforms& u, constant PhonkObstacleBuffer& obs,
                 float3 origin, float3 ray, float3 safe, float stop, float age, float rawAge, float life,
                 float ca, float sa, float widthScale, float heightScale, float seed,
                 float projected, float renderRadius, unsigned warhead,
                 float3 incomingAxis, float ign, texture3d<float> noise) {
    const bool isIncendiary = warhead == 4u;
    const bool isThermo = warhead == 6u;
    const float flameEnd = isIncendiary ? 1.15f : isThermo ? 1.05f : 0.62f;
    const float smokeEnd = isIncendiary ? 8.8f : isThermo ? 7.8f : 6.4f;

    const float burnIn = smoothstep(0.006f, 0.042f, age);
    const float burnOut = 1.f - smoothstep(flameEnd * 0.35f, flameEnd, age);
    const float lightLife = burnIn * burnOut;
    const float clusterJitter = (warhead == 2u) ? (0.72f + 0.60f * fract(abs(seed) * 0.6180339f)) : 1.0f;
    const float effEnd = life > 0.f ? min(smokeEnd * clusterJitter, life * 0.985f) : (smokeEnd * clusterJitter);
    const float ashIn = smoothstep(0.055f, 0.22f, age);
    const float ashDissipate = 1.f - smoothstep(effEnd * 0.38f, effEnd, max(age, rawAge));
    const float ashLife = ashIn * (1.f - smoothstep(effEnd * 0.985f, effEnd + 0.05f, max(age, rawAge)));
    const float pulse = 1.f - smoothstep(0.008f, 0.085f, age);

    const float flameCap = (isThermo ? 10.f : 7.5f) + 0.32f * max(0.f, renderRadius - 12.f);
    const float flameScale = clamp(flameCap / max(renderRadius, 1e-4f), 0.42f, 1.0f);

    const float mirror = fract(seed * 0.371f) > 0.5f ? 1.f : -1.f;
    const float3 noiseOffset = ciCloudOffset(seed);
    float3 b1, b2;
    ciBasisFromAxis(incomingAxis, b1, b2);
    float3 r1 = b1 * ca + b2 * sa;
    float3 r2 = (b2 * ca - b1 * sa) * mirror;

    const float safeAge = max(age, 0.001f);
    const float open = smoothstep(0.008f, 0.40f, age);
    const float expand = (smoothstep(0.03f, 1.45f, age) + 0.24f * pow(safeAge, 0.68f)) * widthScale;
    const float rise = 0.25f + 1.35f * pow(safeAge, 0.72f) * heightScale;
    float2 rawWind = u.windCrater.xy / max(renderRadius, 1.f);
    float wLen = length(rawWind);
    float2 windNorm = wLen > 1.35f ? rawWind * (1.35f / wLen) : rawWind;
    float3 windVec = float3(windNorm.x, 0.f, windNorm.y) * (0.62f * pow(safeAge, 0.95f));
    const float drift = length(windVec);
    const float swirl = 0.88f * pow(safeAge, 0.82f);

    const float3 fireLift = float3(0.f, 0.18f * open * heightScale, 0.f);
    thread CiMotionLobe fire[5] = {
        { fireLift, 1.f / float3(0.32f + 0.26f * open), 1.0f, 0.25f },
        { fireLift + r1 * (0.14f + 0.24f * open) + incomingAxis * (0.06f * open), 1.f / float3(0.24f + 0.20f * open), 0.90f, 0.72f },
        { fireLift - r1 * (0.12f + 0.22f * open) + r2 * (0.10f * open), 1.f / float3(0.23f + 0.18f * open), 0.86f, 1.24f },
        { fireLift + r2 * (0.12f + 0.22f * open) - incomingAxis * (0.12f * open), 1.f / float3(0.22f + 0.18f * open), 0.84f, 1.75f },
        { fireLift - r2 * (0.12f + 0.20f * open) + float3(0.f, 0.14f * open, 0.f), 1.f / float3(0.22f + 0.18f * open), 0.84f, 2.28f }
    };
    for (uint i = 0u; i < 5u; ++i) {
        fire[i].o *= flameScale;
        fire[i].inv /= flameScale;
    }

    const float3 buoy = float3(0.f, rise, 0.f) + windVec - incomingAxis * (0.14f * min(expand, 1.35f));
    const float rollAmp = 0.11f + 0.12f * min(expand, 1.4f);
    const float c0 = cos(swirl + 0.38f), s0 = sin(swirl + 0.38f);
    const float c1 = cos(swirl + 1.65f), s1 = sin(swirl + 1.65f);
    const float c2 = cos(swirl + 2.95f), s2 = sin(swirl + 2.95f);
    const float c3 = cos(swirl + 4.30f), s3 = sin(swirl + 4.30f);
    const float s4 = sin(swirl + 5.55f);
    const float tailFade = 1.f - 0.42f * smoothstep(2.0f, smokeEnd * 0.85f, age);
    thread CiMotionLobe ash[5] = {
        { buoy + r1 * (0.16f + 0.24f * expand + rollAmp * c0) + float3(0.f, 0.16f * expand + rollAmp * 0.85f * s0, 0.f),
          1.f / float3(0.32f + 0.34f * expand, 0.26f + 0.26f * expand, 0.32f + 0.34f * expand), 1.00f, 0.38f },
        { buoy - r1 * (0.15f + 0.22f * expand - rollAmp * c1) + r2 * (0.12f + 0.08f * s1) + float3(0.f, 0.06f * expand + rollAmp * s1, 0.f),
          1.f / float3(0.28f + 0.30f * expand, 0.26f + 0.28f * expand, 0.28f + 0.30f * expand), 0.92f, 0.91f },
        { buoy + r2 * (0.16f + 0.24f * expand + rollAmp * c2) + r1 * (0.07f * s2) + float3(0.f, 0.12f * expand + rollAmp * 0.90f * s2, 0.f),
          1.f / float3(0.27f + 0.29f * expand), 0.88f, 1.44f },
        { buoy - r2 * (0.15f + 0.23f * expand - rollAmp * c3) + r1 * (0.07f * s3) + float3(0.f, -0.05f * expand + rollAmp * 0.85f * s3, 0.f),
          1.f / float3(0.26f + 0.28f * expand), 0.85f, 1.98f },
        { buoy - float3(0.f, 0.22f * expand + 0.12f * min(rise, 1.8f) - rollAmp * 0.55f * s4, 0.f) - windVec * 0.22f - incomingAxis * (0.14f * min(expand, 1.25f)),
          1.f / float3(0.24f + 0.24f * expand, 0.28f + 0.26f * expand, 0.24f + 0.24f * expand), 0.82f * tailFade, 2.51f }
    };

    const float ashBound = ashLife > 0.002f ? (0.72f + 0.78f * expand + 0.22f * drift) : 0.f;
    const float flameBound = (lightLife > 0.002f || pulse > 0.002f) ? (1.15f * flameScale) : 0.f;
    const float boxR = max(ashBound, flameBound);
    float4 volumeCol = 0.f;

    if (boxR > 1e-4f) {
        const bool fireActive = lightLife > 0.002f || pulse > 0.002f;
        const float3 ashLo = buoy - float3(ashBound + 0.28f, ashBound + 0.35f, ashBound + 0.28f);
        const float3 ashHi = buoy + float3(ashBound + 0.28f, ashBound + 0.55f, ashBound + 0.28f);
        const float hiY = max(boxR + rise + 0.55f, ashHi.y);
        const float3 loBox = fireActive
            ? (ashLife > 0.002f ? min(float3(-flameBound), ashLo) : float3(-flameBound))
            : ashLo;
        const float3 hiBox = fireActive
            ? (ashLife > 0.002f ? float3(max(flameBound, ashHi.x), max(flameBound, hiY), max(flameBound, ashHi.z)) : float3(flameBound))
            : float3(ashHi.x, hiY, ashHi.z);
        float2 span = ciIntersectBox(origin, safe, loBox, hiBox, stop);
        float n = span.x, f = span.y;
        if (f > n) {
            float2 fireSpan = fireActive
                ? ciIntersectBox(origin, safe, float3(-flameBound), float3(flameBound), stop)
                : float2(1.f, 0.f);
            const bool hitsFire = fireActive && fireSpan.y > fireSpan.x;
            const float fireStep = hitsFire ? max((fireSpan.y - fireSpan.x) / 14.f, 0.004f) : 1e6f;
            const float wanted = fireActive
                ? mix(18.f, 24.f, smoothstep(0.10f, 0.36f, projected))
                : mix(15.f, 21.f, smoothstep(0.10f, 0.36f, projected));
            const float baseStep = max((f - n) / wanted, 0.010f);

            const float3 sky = isIncendiary ? float3(0.28f, 0.26f, 0.26f) : float3(0.54f, 0.58f, 0.64f);
            const float3 dark = isIncendiary ? float3(0.030f, 0.028f, 0.030f) : float3(0.082f, 0.094f, 0.116f);
            const float3 lightDir = u.toLight.xyz;

            float trans = 1.f;
            float3 result = 0.f;
            float tCursor = max(n, n + (ign - 0.5f) * baseStep * (fireActive ? 0.28f : 0.62f));
            for (uint i = 0u; i < 34u && tCursor < f && trans > 0.05f; ++i) {
                float step = baseStep;
                if (hitsFire) {
                    if (tCursor < fireSpan.x && tCursor + step > fireSpan.x)
                        step = max(fireSpan.x - tCursor, 1e-4f);
                    else if (tCursor >= fireSpan.x && tCursor < fireSpan.y)
                        step = min(step, fireStep);
                }
                float segLen = min(step, f - tCursor);
                if (segLen <= 1e-5f) break;
                float3 pRaw = origin + ray * (tCursor + segLen * 0.5f);
                tCursor += segLen;

                CiObbSmokeMod smod = ciEvalObbSmokeDeflect(pRaw, u.centerRadius.xyz, renderRadius, obs);
                if (smod.densityScale <= 1.e-4f) continue;
                float3 p = smod.samplePoint;

                float heatDist = 8.f, ashDist = 8.f;
                float heatShape[5];
                if (lightLife > 0.002f) {
                    for (uint j = 0u; j < 5u; ++j) {
                        float3 q = (p - fire[j].o) * fire[j].inv;
                        float v = dot(q, q) + (1.f - fire[j].opacity) * 0.14f;
                        heatShape[j] = v;
                        heatDist = min(heatDist, v);
                    }
                }
                if (ashLife > 0.002f) {
                    for (uint j = 0u; j < 5u; ++j) ashDist = min(ashDist, ciFrontDist(p, ash[j]));
                }
                if (heatDist > 1.5f && ashDist > 1.5f && (pulse < 0.002f || dot(p / flameScale, p / flameScale) > 0.25f)) continue;

                float3 localAxis = float3(dot(p, r1), dot(p, incomingAxis), dot(p, r2));
                float rLen = max(length(p), 1e-4f);
                float3 radialFlow = (p / rLen) * age * 0.38f;
                float3 airCoord = localAxis * 5.2f - radialFlow + noiseOffset;
                float fbm = ciFbm2(airCoord, noise);
                float rough = fbm - 0.50f;
                float density = 0.f, flame = 0.f;
                float3 flameTone = 0.f, ashTone = 0.f;

                if (heatDist < 1.5f && lightLife > 0.002f) {
                    const float3 fp = localAxis / flameScale;
                    float flameRough = flameScale < 0.99f ? (ciFbm2(fp * 6.4f - radialFlow * 1.6f, noise) - 0.50f) : rough;
                    float twist = ciFbm2(fp * 8.2f - radialFlow * 2.2f + float3(13.f), noise);
                    float activator = smoothstep(0.24f, 0.66f, twist + flameRough * 0.35f);
                    float energy = 0.f, interior = 0.f, heatRidge = 0.f;
                    for (uint j = 0u; j < 5u; ++j) {
                        float edge = heatShape[j] + flameRough * 1.25f + 0.22f * (1.f - activator);
                        float contour = 1.f - smoothstep(0.52f, 1.04f, edge);
                        float glint = smoothstep(0.20f, 0.58f, edge) * contour * smoothstep(0.24f, 0.66f, twist);
                        energy = max(energy, contour * (0.52f + 0.62f * activator) + 0.30f * glint);
                        heatRidge = max(heatRidge, glint);
                        interior = max(interior, contour * (1.f - smoothstep(0.15f, 0.72f, edge)));
                    }
                    flame = energy * lightLife * (isThermo ? 1.35f : 1.12f) * smod.densityScale;
                    float coolCrevice = (1.f - smoothstep(0.18f, 0.60f, energy)) * smoothstep(0.05f, 0.45f, interior);
                    float fireSoot = lightLife * (0.24f * interior + 0.45f * coolCrevice) * smod.densityScale;
                    density += fireSoot;
                    ashTone += mix(dark, sky, 0.35f) * fireSoot * u.smoke.rgb;
                    float warmth = smoothstep(0.16f, 0.78f, energy * lightLife + heatRidge * 0.40f + flameRough * 0.40f);
                    flameTone = mix(float3(1.15f, 0.14f, 0.012f), float3(1.90f, 0.68f, 0.11f), warmth);
                    flameTone = mix(flameTone, float3(2.45f, 1.85f, 1.05f), smoothstep(0.55f, 0.95f, energy) * (0.52f + 0.42f * heatRidge));
                }

                if (ashDist < 1.5f && ashLife > 0.001f) {
                    float3 relP = p - buoy;
                    float3 relBasis = float3(dot(relP, r1), relP.y, dot(relP, r2));
                    float relRad = length(relBasis.xz);
                    float ringR = 0.26f + 0.24f * expand;
                    float2 torusQ = float2(relRad - ringR, relBasis.y);
                    float rollW = exp(-dot(torusQ, torusQ) / max(ringR * ringR * 1.45f, 0.08f));
                    float csR = cos(swirl * 0.65f), snR = sin(swirl * 0.65f);
                    float2 rolledQ = float2(csR * torusQ.x - snR * torusQ.y, snR * torusQ.x + csR * torusQ.y);
                    float3 advBasis = relBasis;
                    advBasis.y += rollW * (rolledQ.y - torusQ.y) * 0.34f - age * 0.22f;
                    float2 safeHoriz = relRad > 1e-4f ? (relBasis.xz / relRad) : float2(1.f, 0.f);
                    advBasis.xz += safeHoriz * (rollW * (rolledQ.x - torusQ.x) * 0.34f);
                    advBasis.x -= relBasis.y * (0.20f * min(age, 5.f));
                    float3 smokeCoord = advBasis * 4.4f + noiseOffset;
                    float smokeFbm = ciFbm2(smokeCoord, noise);
                    float smokeRough = smokeFbm - 0.50f;
                    float curl = ciNoise(smokeCoord * 2.35f + float3(3.1f, -age * 0.48f, 7.3f), noise) - 0.50f;

                    const float erodeProg = 1.f - saturate(ashDissipate);
                    const float ageShred = smoothstep(0.95f, smokeEnd * 0.92f, age);
                    const float breakup = saturate(0.50f + smokeRough * 2.10f + curl * 1.30f);
                    const float edgeErode = erodeProg * (0.20f + 0.62f * breakup) + ageShred * (0.04f + 0.14f * breakup);
                    float lit = 0.f, total = 0.f;
                    for (uint j = 0u; j < 5u; ++j) {
                        float3 local = (p - ash[j].o) * ash[j].inv;
                        float edge = dot(local, local) + smokeRough * (1.15f + 0.35f * erodeProg) + curl * (0.30f + 0.18f * erodeProg) + (1.f - ashIn) * 0.32f + edgeErode;
                        float shell = 1.f - smoothstep(mix(0.28f, 0.44f, erodeProg), 1.02f, edge);
                        float w = shell * ash[j].opacity;
                        float phase = saturate(dot(local, lightDir) * 0.85f + 0.40f);
                        lit += w * saturate(phase + clamp(edge * 0.20f + 0.16f, 0.f, 0.34f) + smokeRough * 0.52f);
                        total += w;
                    }
                    float shape = 1.f - exp(-total * 1.38f);
                    float knotField = saturate((1.f - smokeFbm) - curl * 0.35f);
                    float slowBrk = ciNoise(advBasis * 1.65f + noiseOffset * 1.37f, noise);
                    float rawSoot = shape * ashLife * smod.densityScale;
                    float soot = ciApplyOrganicErosion(rawSoot, 1.0f, erodeProg, saturate(total * 0.72f), slowBrk, knotField);
                    if (soot > 0.001f) {
                        float dSun1 = ciLobeDensityFast(p + lightDir * 0.14f, ash, 5u, noiseOffset, age, noise);
                        float dSun2 = ciLobeDensityFast(p + lightDir * 0.38f, ash, 5u, noiseOffset, age, noise);
                        float beer = exp(-(dSun1 * 1.30f + dSun2 * 1.60f));
                        float powder = 1.f - exp(-max(soot, dSun1) * 1.80f);
                        float sunVis = saturate(mix(beer, beer * (0.48f + 1.02f * powder), 0.54f));
                        float relief = smoothstep(0.05f, 0.92f, mix(lit / max(total, 0.001f), sunVis, 0.45f));
                        float3 plumeCol = mix(dark, sky, relief) * u.smoke.rgb;
                        plumeCol += float3(1.0f, 0.40f, 0.08f) * 0.32f * lightLife * (0.5f + 0.5f * relief);
                        float sootScale = isIncendiary ? 2.95f : 2.35f;
                        density += soot * sootScale;
                        ashTone += plumeCol * (soot * sootScale);
                    }
                }

                float init = 0.f;
                if (pulse > 0.002f) {
                    float3 o = (p / flameScale) * 4.8f;
                    init = (1.f - smoothstep(0.12f, 1.f, dot(o, o))) * pulse * smod.densityScale;
                }
                float ext = density + flame * 2.9f + init * 7.2f;
                if (ext <= 0.001f) continue;
                float3 radiance = ashTone + flameTone * flame * 3.0f + float3(1.65f, 1.45f, 1.15f) * init * 7.4f;
                const float depthFade = smoothstep(0.f, max(0.28f, segLen * 2.0f), stop - (tCursor - segLen * 0.5f));
                const float alpha = (1.f - exp(-ext * segLen)) * depthFade;
                result += trans * alpha * radiance / ext;
                trans *= 1.f - alpha;
            }
            volumeCol = float4(ciToneCompress(result, 0.90f, 0.45f), 1.f - trans);
        }
    }
    return volumeCol;
}
)MSL";

// Section 4/4 (< 32 KB): FocusedJet forward 18-24m standoff dead-straight Mach-diamond lance + turbulent smoke + fragment entrypoints.
inline constexpr const char *clusterImpactJetEntryMSL = R"MSL(
float2 ciIntersectZCylLocal(float3 ro, float3 rd, float cylR, float zLo, float zHi, float maxT) {
    float a = dot(rd.xy, rd.xy);
    float b = dot(ro.xy, rd.xy);
    float c = dot(ro.xy, ro.xy) - cylR * cylR;
    float t0 = 0.f;
    float t1 = maxT;
    if (a > 1e-8f) {
        float disc = b * b - a * c;
        if (disc <= 0.f) return float2(1.f, 0.f);
        float s = sqrt(disc);
        t0 = max(t0, (-b - s) / a);
        t1 = min(t1, (-b + s) / a);
    } else if (c > 0.f) {
        return float2(1.f, 0.f);
    }
    if (abs(rd.z) > 1e-6f) {
        float iz = 1.f / rd.z;
        float za = (zLo - ro.z) * iz;
        float zb = (zHi - ro.z) * iz;
        t0 = max(t0, min(za, zb));
        t1 = min(t1, max(za, zb));
    } else if (ro.z < zLo || ro.z > zHi) {
        return float2(1.f, 0.f);
    }
    return t1 > t0 ? float2(t0, t1) : float2(1.f, 0.f);
}

float2 ciIntersectSphereLocal(float3 ro, float3 rd, float3 center, float r, float tMin, float tMax) {
    if (tMax <= tMin) return float2(1.f, 0.f);
    float3 oc = ro - center;
    float b = dot(oc, rd);
    float c = dot(oc, oc) - r * r;
    float disc = b * b - c;
    if (disc <= 0.f) return float2(1.f, 0.f);
    float root = sqrt(disc);
    float t0 = max(tMin, -b - root);
    float t1 = min(tMax, -b + root);
    return t1 > t0 ? float2(t0, t1) : float2(1.f, 0.f);
}

float2 ciIntersectNoseVolLocal(float3 ro, float3 rd, float sphereR, float maxAxialZ, float maxT) {
    float2 span = ciIntersectSphereLocal(ro, rd, float3(0.f), sphereR, 0.f, maxT);
    if (span.y <= span.x) return float2(1.f, 0.f);
    if (abs(rd.z) > 1e-6f) {
        float iz = 1.f / rd.z;
        float za = (-maxAxialZ - ro.z) * iz;
        float zb = ( maxAxialZ - ro.z) * iz;
        span.x = max(span.x, min(za, zb));
        span.y = min(span.y, max(za, zb));
    } else if (abs(ro.z) > maxAxialZ) {
        return float2(1.f, 0.f);
    }
    return span.y > span.x ? span : float2(1.f, 0.f);
}

// Physically accurate shaped-charge cumulative jet shader (warhead == 7) — 1:1 parity with WebGL2:
//   - On Land/Sea: detonates at realistic 18..24 m standoff back up along -incomingAxis with a
//     compact fiery incandescent standoff ring + dark explosive-casing puff, firing a DEAD-STRAIGHT
//     coaxial Mach-diamond hypervelocity plasma lance FORWARD & DOWNWARD into impact s = 0!
//   - Zero helical/sinusoidal centerline wobble: strictly axisymmetric 7-8 collinear Mach diamonds,
//     white-cyan core + golden-amber outer shear envelope + molten contact splash at s = 0.
//   - Multi-octave turbulent cauliflower smoke across Land (dark charcoal/ochre breach + standoff puff),
//     Sea (crisp white-silver vapor & soot geyser + standoff puff), and Midair (tight directional muzzle
//     ring + dark propellant cloud trailing along incomingAxis & rising with wind).
float4 ciCumulativeJet(constant ClusterImpactUniforms& u, constant PhonkObstacleBuffer& obs,
                       float3 origin, float3 ray, float3 safe, float stop, float age, float rawAge, float life,
                       float ca, float sa, bool water, bool air, float projected, float renderRadius,
                       float3 incomingAxis, float seed, float ign, texture3d<float> noise) {
    float3 b1, b2;
    ciBasisFromAxis(incomingAxis, b1, b2);
    float3 uAxis = b1 * ca + b2 * sa;
    float3 vAxis = b2 * ca - b1 * sa;

    const float safeAge = max(age, 0.001f);
    const float safeR = max(renderRadius, 1.f);
    const float invR = 1.f / safeR;
    const float standoffM = air ? 0.f : clamp(16.0f + 0.148f * safeR, 18.0f, 24.0f);
    const float standoffNorm = standoffM * invR;
    const float3 pNoseNorm = -incomingAxis * standoffNorm;

    const float jetLife = 1.f - smoothstep(0.26f, 0.92f, safeAge);
    const float jetPunch = smoothstep(0.001f, 0.028f, safeAge);
    const float wakeLife = smoothstep(0.02f, 0.12f, safeAge) * (1.f - smoothstep(0.32f, 0.96f, safeAge));
    const float flash = 1.f - smoothstep(0.008f, 0.30f, safeAge);
    const float ringLife = smoothstep(0.002f, 0.024f, safeAge) * (1.f - smoothstep(0.18f, 0.52f, safeAge));
    const float spallLife = smoothstep(0.004f, 0.036f, safeAge) * (1.f - smoothstep(0.22f, 0.58f, safeAge));

    const float effSmokeEnd = life > 0.f ? min(8.6f, life * 0.96f) : 8.6f;
    const float ashFade = 1.f - smoothstep(3.0f, effSmokeEnd, max(safeAge, rawAge));
    const float ashLife = smoothstep(0.018f, 0.14f, safeAge) * (1.f - smoothstep(effSmokeEnd * 0.985f, effSmokeEnd + 0.05f, max(safeAge, rawAge)));
    const float puffLife = air ? 0.f : (smoothstep(0.012f, 0.07f, safeAge) * (1.f - smoothstep(5.85f, 6.05f, safeAge)));
    const float craterNorm = (!water && !air) ? max(0.f, u.windCrater.z) * invR : 0.f;

    float2 rawWind = u.windCrater.xy * invR;
    float wLen = length(rawWind);
    float2 windNorm = wLen > 1.35f ? rawWind * (1.35f / wLen) : rawWind;

    // World-meter lance-aligned local ray: z = 0 at standoff nose, z = standoffM at surface impact
    const float stopMeters = stop * safeR;
    const float3 relEyeM = (origin - pNoseNorm) * safeR;
    const float3 roM = float3(dot(relEyeM, uAxis), dot(relEyeM, vAxis), dot(relEyeM, incomingAxis));
    const float3 rdM = float3(dot(ray, uAxis), dot(ray, vAxis), dot(ray, incomingAxis));

    const float airReachM = clamp(safeR * 1.85f, 52.0f, 74.0f);
    const float fwdLenM = air
        ? mix(12.0f, airReachM, jetPunch) * (1.f - 0.10f * smoothstep(0.40f, 0.94f, safeAge))
        : mix(standoffM * 0.48f, standoffM + 2.2f, jetPunch);
    const float backLenM = air ? 3.2f : 2.6f;

    float4 jetCol = 0.f;
    if (jetLife > 0.001f || wakeLife > 0.001f || flash > 0.001f || ringLife > 0.001f) {
        float3 accum = 0.f;
        float opAcc = 0.f;
        const float seedOff = fract(abs(seed) * 0.317f) * 19.f;

        // 1) Dead-straight coaxial Mach-diamond plasma lance inside tight cylinder (ZERO wobble!)
        if (jetLife > 0.001f || wakeLife > 0.001f) {
            const float cylR = air ? 4.6f : 3.8f;
            float2 cylSpan = ciIntersectZCylLocal(roM, rdM, cylR, -backLenM - 0.8f, fwdLenM + 2.5f, stopMeters);
            if (cylSpan.y > cylSpan.x) {
                const uint steps = uint(mix(20.f, 26.f, smoothstep(0.08f, 0.35f, projected)));
                const float segLen = (cylSpan.y - cylSpan.x) / float(steps);
                float t = cylSpan.x + ign * segLen;
                const float diamondCount = air ? 8.0f : 7.0f;
                const float coreBaseM = air ? 0.58f : 0.48f;
                const float coreTipM  = air ? 0.16f : 0.34f;
                for (uint i = 0u; i < steps; ++i) {
                    float3 p = roM + rdM * t;
                    float z = p.z;
                    float rPerp = length(p.xy);
                    float depthFade = smoothstep(0.f, max(segLen * 1.6f, 0.35f), stopMeters - t);
                    float zNorm = z < 0.f ? (-z / max(backLenM, 0.5f)) : (z / max(fwdLenM, 1.f));
                    float axialEnv = smoothstep(-backLenM, 0.35f, z) * (1.f - smoothstep(air ? 0.88f : 0.96f, 1.03f, zNorm));
                    float dirGain = mix(0.38f * (1.f - smoothstep(0.f, backLenM, max(-z, 0.f))), 1.f, smoothstep(-0.65f, 0.45f, z));
                    float cylTaper = 1.f - smoothstep(cylR * 0.76f, cylR * 0.98f, rPerp);

                    if (axialEnv > 0.001f && cylTaper > 0.001f) {
                        float coreR = mix(coreBaseM, coreTipM, smoothstep(0.f, 0.96f, zNorm)) * (0.62f + 0.38f * jetLife);
                        float machZone = smoothstep(0.03f, 0.10f, zNorm) * (1.f - smoothstep(0.88f, 0.98f, zNorm)) * step(0.f, z);
                        float cellCoord = max(z, 0.f) / max(fwdLenM, 1.f) * diamondCount;
                        float cellU = fract(cellCoord);
                        float dNodeZ = abs(cellU - 0.5f) * 2.f;
                        float nodePulse = exp(-pow(dNodeZ / 0.42f, 2.f));
                        float shimmer = 0.88f + 0.12f * sin(safeAge * 42.f - floor(cellCoord) * 1.9f + seedOff);
                        float pinchR = coreR * (0.86f + 0.28f * nodePulse);

                        // Strictly axisymmetric noise in (rPerp, z) -> ZERO centerline wobble!
                        float fastStream = ciFbm2(float3(rPerp * 0.55f, seedOff * 0.2f, z * 0.35f - safeAge * 42.f), noise);
                        float shearTex = ciFbm2(float3(rPerp * 0.95f, seedOff * 0.4f, z * 0.65f - safeAge * 28.f), noise);

                        float coreQ = rPerp / max(pinchR, 0.05f);
                        float coreGlow = exp(-coreQ * coreQ * 3.9f) * axialEnv * jetLife * dirGain * (0.68f + 0.42f * nodePulse) * (0.88f + 0.24f * fastStream);

                        float dDiamond = (rPerp / max(coreR * 2.40f, 0.12f)) + (dNodeZ / 0.56f);
                        float machDiamond = exp(-dDiamond * dDiamond * 5.2f) * machZone * jetLife * shimmer;
                        float focalQ = length(float2(rPerp / max(coreR * 1.18f, 0.07f), dNodeZ / 0.28f));
                        float machFocal = exp(-focalQ * focalQ * 4.5f) * machZone * jetLife * shimmer;

                        float sheathR = mix(coreBaseM * 2.55f, coreTipM * 2.35f, smoothstep(0.f, 0.96f, zNorm)) * (0.72f + 0.28f * jetLife);
                        float sheathQ = rPerp / max(sheathR, 0.16f);
                        float outerSheath = exp(-sheathQ * sheathQ * 2.35f) * (1.f - 0.55f * exp(-coreQ * coreQ * 3.0f))
                                          * axialEnv * jetLife * (0.58f + 0.52f * shearTex) * dirGain;

                        float bowWave = 0.f;
                        float tipZ = air ? (fwdLenM * 0.97f) : min(fwdLenM, standoffM - 0.5f);
                        float backFromTip = tipZ - z;
                        if (backFromTip > 0.f && backFromTip < (air ? 16.f : 5.f)) {
                            float bowR = coreTipM * 0.55f + backFromTip * (air ? 0.145f : 0.24f);
                            float bowW = 0.18f + backFromTip * 0.048f;
                            float bowQ = abs(rPerp - bowR) / bowW;
                            float bowFade = smoothstep(0.f, 0.85f, backFromTip)
                                          * exp(-backFromTip * (air ? 0.26f : 0.65f))
                                          * (1.f - smoothstep(air ? 10.f : 3.2f, air ? 16.f : 5.f, backFromTip));
                            bowWave = exp(-bowQ * bowQ * 4.4f) * bowFade * jetLife * jetLife * (0.65f + 0.35f * fastStream);
                        }

                        float wakeR = mix(0.95f, 0.30f, zNorm) * (0.72f + 0.42f * safeAge);
                        float wakeQ = rPerp / max(wakeR, 0.16f);
                        float vaporWake = exp(-wakeQ * wakeQ * 2.6f) * axialEnv * wakeLife * (1.f - jetLife * 0.72f) * (0.42f + 0.58f * shearTex) * dirGain;

                        float3 coreCol = float3(3.4f, 9.8f, 17.6f);
                        float3 diamondCol = float3(7.2f, 12.6f, 19.2f);
                        float3 sheathCol = water
                            ? mix(float3(0.48f, 3.9f, 9.6f), float3(5.4f, 2.35f, 0.30f), smoothstep(0.48f, 0.92f, zNorm))
                            : mix(float3(0.45f, 3.8f, 9.6f), float3(6.4f, 2.35f, 0.24f), smoothstep(0.46f, 0.88f, zNorm));
                        float3 wakeCol = (!water && !air) ? float3(1.55f, 0.88f, 0.42f) : (water ? float3(0.75f, 2.10f, 3.45f) : float3(1.15f, 1.75f, 2.75f));
                        float3 stepRad = coreCol * coreGlow * 3.3f
                                       + diamondCol * (machDiamond * 4.6f + machFocal * 6.0f)
                                       + sheathCol * outerSheath * 1.45f
                                       + float3(2.2f, 6.2f, 11.4f) * bowWave * 0.92f
                                       + wakeCol * vaporWake * 0.64f;
                        float3 contrib = stepRad * cylTaper * depthFade * segLen * 0.56f;
                        accum += contrib;
                        opAcc += dot(contrib, float3(0.2126f, 0.7152f, 0.0722f)) * 0.22f;
                    }
                    t += segLen;
                }
            }
        }

        // 2) True 3D volumetric standoff blast torus + billowing fireball core at z = 0 (ZERO 2D flat plane!)
        if (ringLife > 0.001f || flash > 0.001f) {
            const float ringGrow = pow(max(safeAge, 0.001f), 0.66f);
            const float ringRadiusM = air ? (1.85f + 9.8f * ringGrow) : (1.15f + 5.2f * ringGrow);
            const float tubeR = clamp((air ? 0.96f : 0.85f) + safeAge * (air ? 2.15f : 1.75f), 0.85f, 2.10f);
            const float maxSphereR = air ? 13.5f : 9.5f;
            const float coreBoundR = air ? 5.2f : 4.0f;
            const float ringOuterR = ringRadiusM + tubeR * 2.05f;
            const float noseSphereR = min(maxSphereR, max(coreBoundR, ringLife > 0.001f ? ringOuterR : coreBoundR));
            const float maxAxialZ = min(noseSphereR, max(coreBoundR, tubeR * 2.25f + 0.55f));

            float2 nSpan = ciIntersectNoseVolLocal(roM, rdM, noseSphereR, maxAxialZ, stopMeters);
            if (nSpan.y > nSpan.x) {
                const uint noseSteps = 16u;
                const float segLen = (nSpan.y - nSpan.x) / float(noseSteps);
                float t = nSpan.x + ign * segLen;
                const float noseBright = flash * 1.48f + jetLife * 0.44f;
                const float coreScale = (air ? 1.15f : 0.92f) * (0.86f + 0.22f * smoothstep(0.f, 0.22f, safeAge));
                const float tubeNorm = 1.10f / (0.54f + 0.46f * tubeR);
                const float rollAng = safeAge * 4.2f;
                const float cRoll = cos(rollAng);
                const float sRoll = sin(rollAng);

                float3 noseRad = float3(0.f);
                float noseTrans = 1.f;

                for (uint i = 0u; i < noseSteps; ++i) {
                    if (noseTrans < 0.03f) break;
                    float3 p = roM + rdM * t;
                    float rLen = length(p);
                    float sTaper = 1.f - smoothstep(noseSphereR * 0.78f, noseSphereR, rLen);
                    float zTaper = 1.f - smoothstep(maxAxialZ * 0.76f, maxAxialZ, abs(p.z));
                    float envTaper = sTaper * zTaper;
                    float depthFade = smoothstep(0.f, max(segLen * 1.5f, 0.35f), stopMeters - t);

                    if (envTaper > 0.001f && depthFade > 0.001f) {
                        float rXY = length(p.xy);
                        float2 radDir = rXY > 1e-4f ? (p.xy / rXY) : float2(1.f, 0.f);
                        float2 qRaw = float2(rXY - ringRadiusM, p.z);
                        float2 qRolled = float2(cRoll * qRaw.x - sRoll * qRaw.y, sRoll * qRaw.x + cRoll * qRaw.y);
                        float3 pCurl = float3(radDir * (ringRadiusM + qRolled.x), qRolled.y);
                        float3 pFlow = mix(p, pCurl, 0.55f) - float3(radDir * (safeAge * 2.4f), 0.f);

                        float n0 = ciNoise(pFlow * 0.62f + float3(seedOff, -safeAge * 3.4f, seedOff * 0.63f), noise);
                        float n1 = ciNoise(pFlow * 1.42f + float3(-seedOff * 0.71f, safeAge * 6.2f, seedOff * 1.13f), noise);
                        float n2 = ciNoise(pFlow * 2.15f + float3(seedOff * 1.37f, 11.4f, -safeAge * 8.5f), noise);
                        float fbm3 = n0 * 0.54f + n1 * 0.32f + n2 * 0.14f;
                        float signedTurb = fbm3 - 0.5f;
                        float ridge = 1.f - abs(n1 * 2.f - 1.f);
                        float fineRidge = 1.f - abs(n2 * 2.f - 1.f);

                        float stepExt = 0.f;
                        float3 stepEmit = float3(0.f);

                        if (ringLife > 0.001f) {
                            float2 qWarped = qRaw + float2(signedTurb * tubeR * 1.05f, (n1 - 0.5f) * tubeR * 0.82f + (n0 - 0.5f) * tubeR * 0.52f);
                            float dTorus = length(float2(qWarped.x, qWarped.y * 0.92f));
                            float tq = dTorus / tubeR;

                            if (tq < 1.80f) {
                                float shellEdge = tq + (0.48f - fbm3) * 0.66f - fineRidge * 0.12f;
                                float bodyMask = 1.f - smoothstep(0.28f, 1.18f, shellEdge);
                                float wispMask = (1.f - smoothstep(0.74f, 1.58f, shellEdge)) * smoothstep(0.46f, 0.86f, n1 * 0.55f + n2 * 0.45f);
                                float torusDens = (bodyMask * (0.58f + 0.62f * fbm3) + wispMask * 0.38f) * ringLife * tubeNorm;

                                if (torusDens > 0.002f) {
                                    float coreHeat = exp(-tq * tq * 4.4f);
                                    float fissure = smoothstep(0.40f, 0.92f, ridge * 0.65f + fineRidge * 0.35f);
                                    float temp = saturate(
                                        coreHeat * (0.54f + 0.46f * fissure)
                                        + (1.f - smoothstep(0.15f, 1.12f, tq)) * (0.28f * fbm3 + 0.22f * ridge)
                                        - wispMask * 0.18f
                                    ) * mix(1.f, 0.72f, smoothstep(0.16f, 0.50f, safeAge));

                                    float3 fireCol = mix(float3(1.15f, 0.16f, 0.02f), float3(3.15f, 0.92f, 0.08f), smoothstep(0.06f, 0.50f, temp));
                                    fireCol = mix(fireCol, float3(6.10f, 3.85f, 1.28f), smoothstep(0.54f, 0.95f, temp));
                                    float relief = 0.52f + 0.72f * smoothstep(0.18f, 0.86f, temp * 0.75f + ridge * 0.35f);
                                    float tExt = torusDens * 1.22f;
                                    stepExt += tExt;
                                    stepEmit += fireCol * relief * tExt;
                                }
                            }
                        }

                        if (noseBright > 0.001f) {
                            float dCoreRaw = length(float3(p.xy, p.z * 1.16f));
                            float dCoreWarp = max(0.f, dCoreRaw + signedTurb * (0.85f * coreScale));
                            float fbCore = exp(-pow(dCoreWarp / (1.06f * coreScale), 2.f)) * noseBright;
                            float fbBillow = exp(-pow(dCoreWarp / (1.88f * coreScale), 2.f)) * noseBright
                                           * smoothstep(0.24f, 0.86f, fbm3 + 0.14f * ridge);
                            float fbExt = (fbCore * 1.55f + fbBillow * 0.38f) * 0.95f;
                            if (fbExt > 0.002f) {
                                float3 coreHue = float3(6.0f, 9.6f, 15.8f);
                                float3 billowHue = mix(float3(1.85f, 0.38f, 0.04f), float3(3.8f, 1.35f, 0.18f), smoothstep(0.25f, 0.82f, fbm3 + ridge * 0.25f));
                                stepExt += fbExt;
                                stepEmit += coreHue * fbCore * 1.40f + billowHue * fbBillow * 0.32f;
                            }
                        }

                        if (stepExt > 0.001f) {
                            float stepAlpha = (1.f - exp(-stepExt * segLen)) * envTaper * depthFade;
                            float3 avgCol = stepEmit / max(stepExt, 1e-4f);
                            noseRad += noseTrans * stepAlpha * avgCol;
                            noseTrans *= (1.f - stepAlpha * 0.82f);
                        }
                    }
                    t += segLen;
                }

                float noseOp = 1.f - noseTrans;
                if (noseOp > 0.0005f) {
                    accum += noseRad;
                    opAcc = max(opAcc, noseOp * 0.72f);
                }
            }
        }

        // 3) Molten white-hot contact splash & crater breach at z = standoffM (Sea & Land!)
        if (!air && (flash > 0.001f || spallLife > 0.001f || jetLife > 0.001f)) {
            const float splashR = 8.5f;
            const float3 impLocal = float3(0.f, 0.f, standoffM);
            float2 iSpan = ciIntersectSphereLocal(roM, rdM, impLocal, splashR, 0.f, stopMeters);
            if (iSpan.y > iSpan.x) {
                const float segLen = (iSpan.y - iSpan.x) / 12.f;
                float t = iSpan.x + ign * segLen;
                for (uint i = 0u; i < 12u; ++i) {
                    float3 q = (roM + rdM * t) - impLocal;
                    float rPerp = length(q.xy);
                    float sTaper = 1.f - smoothstep(splashR * 0.72f, splashR, length(q));
                    float depthFade = smoothstep(0.f, max(segLen * 1.5f, 0.35f), stopMeters - t);
                    float coreD = length(float3(q.xy * 0.85f, q.z * 1.15f));
                    float hotCore = exp(-pow(coreD / 1.95f, 2.f)) * (flash * 1.55f + jetLife * 0.72f);
                    float hotHalo = exp(-pow(coreD / 4.20f, 2.f)) * (flash * 0.78f + jetLife * 0.36f);
                    float crown = 0.f;
                    if (spallLife > 0.001f && q.z < 1.2f && q.z > -6.8f) {
                        float backM = max(0.f, -q.z + 0.45f);
                        float cq = abs(rPerp - (1.2f + backM * 0.82f)) / (0.65f + backM * 0.24f);
                        float cFade = smoothstep(-6.8f, -1.6f, q.z) * (1.f - smoothstep(0.4f, 1.2f, q.z));
                        float nSpall = ciNoise(q * 0.45f + float3(seedOff, 0.f, safeAge * 7.f), noise);
                        crown = exp(-cq * cq * 2.8f) * cFade * smoothstep(0.24f, 0.78f, nSpall) * spallLife * 1.65f;
                    }
                    float3 impCoreCol = water ? float3(7.2f, 10.8f, 14.6f) : float3(10.5f, 8.6f, 5.4f);
                    float3 impHaloCol = water ? float3(1.6f, 6.2f, 10.4f)  : float3(6.8f, 2.65f, 0.38f);
                    float3 spallCol   = water ? float3(2.4f, 6.8f, 10.2f)  : float3(7.4f, 2.55f, 0.28f);
                    float3 contrib = (impCoreCol * hotCore * 1.65f + impHaloCol * hotHalo * 1.15f + spallCol * crown * 1.75f)
                                   * sTaper * depthFade * segLen * 0.36f;
                    accum += contrib;
                    opAcc += dot(contrib, float3(0.2126f, 0.7152f, 0.0722f)) * 0.09f;
                    t += segLen;
                }
            }
        }

        float3 softHdr = accum / (float3(1.f) + accum * 0.085f);
        jetCol = float4(ciToneCompress(softHdr, 1.18f, 0.72f), saturate(opAcc));
    }

    // 4) Rebuilt Multi-Octave Turbulent Cauliflower Smoke (Land breach + standoff puff / Sea steam-soot geyser / Midair directional ring & trail)
    float4 smokeCol = 0.f;
    if (ashLife > 0.002f || puffLife > 0.002f) {
        const float open = 1.f - exp(-safeAge * 2.8f);
        const float plumeH = 0.05f + 1.12f * pow(safeAge, 0.74f) / (1.f + 0.15f * safeAge);
        const float spread = (water ? 0.11f : 0.13f) + open * (water ? 0.30f : 0.34f) + (water ? 0.18f : 0.22f) * pow(safeAge, 0.56f);
        const float puffScale = clamp(14.0f * invR, 0.28f, 0.66f);
        const float airScale = clamp(19.0f * invR, 0.45f, 0.88f);
        const float3 jetDrift = float3(windNorm.x, 0.f, windNorm.y) * (0.20f * pow(safeAge, 1.05f));

        // 5-lobe turbulent smoke structure (Air: perpendicular muzzle ring + diagonal trail along +incomingAxis;
        // Land/Sea: buoyant multi-lobe crater/geyser column + compact dark standoff casing puff at pNoseNorm!)
        const float airLift = 0.20f * pow(safeAge, 0.70f);
        const float puffRise = 0.16f * pow(safeAge, 0.68f);
        const float3 nosePos = pNoseNorm + float3(jetDrift.x * 1.15f, puffRise, jetDrift.z * 1.15f);

        thread CiMotionLobe ash[5];
        if (air) {
            const float tg = (0.62f + 0.38f * open + 0.18f * pow(safeAge, 0.56f)) * airScale;
            const float3 baseC = jetDrift + float3(0.f, airLift, 0.f);
            ash[0] = { baseC + uAxis * (0.28f * tg), 1.f / float3(0.24f * tg), 1.0f, 0.3f };
            ash[1] = { baseC - uAxis * (0.28f * tg) + vAxis * (0.22f * tg), 1.f / float3(0.24f * tg), 0.96f, 0.9f };
            ash[2] = { baseC - vAxis * (0.26f * tg) - incomingAxis * (0.20f * airScale), 1.f / float3(0.22f * tg), 0.92f, 1.5f };
            ash[3] = { baseC + incomingAxis * (0.62f * airScale), 1.f / float3(0.24f * tg), 0.90f, 2.1f };
            ash[4] = { baseC + incomingAxis * (1.28f * airScale), 1.f / float3(0.18f * tg), 0.84f, 2.7f };
        } else {
            const float sR = max(spread, 0.16f);
            ash[0] = { jetDrift * 0.85f + float3(0.f, plumeH, 0.f), 1.f / float3(sR * 0.88f, sR * 0.78f, sR * 0.88f), 1.0f, 0.3f };
            ash[1] = { jetDrift + float3(0.32f * sR, plumeH - 0.08f * sR, 0.18f * sR), 1.f / float3(sR * 0.68f), 0.94f, 0.9f };
            ash[2] = { jetDrift * 0.95f + float3(-0.28f * sR, plumeH + 0.12f * sR, -0.24f * sR), 1.f / float3(sR * 0.66f), 0.90f, 1.5f };
            ash[3] = { jetDrift * 0.45f + float3(0.f, plumeH * 0.42f - craterNorm * 0.35f, 0.f), 1.f / float3(sR * 0.56f, max(plumeH * 0.58f, 0.24f), sR * 0.56f), 0.92f, 2.1f };
            ash[4] = { nosePos, 1.f / float3(max(0.22f * puffScale * (1.f + 0.6f * open), 0.10f)), puffLife > 0.002f ? 0.95f : 0.f, 2.7f };
        }

        float3 loB, hiB;
        if (air) {
            const float trailM = (2.15f + 0.40f * pow(safeAge, 0.58f)) * airScale;
            const float rPad = (0.90f + 0.38f * pow(safeAge, 0.56f)) * airScale + 0.42f;
            float3 pB = -incomingAxis * (0.55f * airScale) + float3(0.f, airLift, 0.f);
            float3 pF =  incomingAxis * trailM + float3(0.f, airLift, 0.f);
            loB = min(pB, pF) + min(float3(0.f), jetDrift) - float3(rPad);
            hiB = max(pB, pF) + max(float3(0.f), jetDrift) + float3(rPad);
        } else {
            const float padXZ = max(spread * 1.65f + 0.72f, 1.55f);
            const float nosePad = (0.76f + 0.26f * pow(safeAge, 0.56f)) * puffScale + 0.32f;
            const float topY = max(plumeH + spread * 1.45f + 0.72f, nosePos.y + nosePad);
            const float botY = (!water && craterNorm > 0.001f) ? -max(0.36f, craterNorm + 0.18f) : -0.18f;
            loB = float3(min(min(0.f, jetDrift.x) - padXZ, nosePos.x - nosePad), botY, min(min(0.f, jetDrift.z) - padXZ, nosePos.z - nosePad));
            hiB = float3(max(max(0.f, jetDrift.x) + padXZ, nosePos.x + nosePad), topY, max(max(0.f, jetDrift.z) + padXZ, nosePos.z + nosePad));
        }

        float2 sSpan = ciIntersectBox(origin, safe, loB, hiB, stop);
        if (sSpan.y > sSpan.x) {
            const float wanted = mix(22.f, 30.f, smoothstep(0.10f, 0.36f, projected));
            const float sStep = max((sSpan.y - sSpan.x) / wanted, 0.014f);
            const float3 lightDir = u.toLight.xyz;
            const float jetErodeProg = 1.f - saturate(ashFade);
            const float3 seedOff = ciCloudOffset(seed);
            float trans = 1.f;
            float3 res = 0.f;
            for (uint i = 0u; i < 34u && trans > 0.03f; ++i) {
                float t = sSpan.x + (float(i) + 0.36f + 0.28f * ign) * sStep;
                if (t >= sSpan.y) break;
                float3 pRaw = origin + ray * t;

                // Smooth interior box wall fade -> ZERO top/side AABB slicing!
                float3 dLo = pRaw - loB;
                float3 dHi = hiB - pRaw;
                float minSide = min(min(dLo.x, dHi.x), min(dLo.z, dHi.z));
                float minVert = air ? min(dLo.y, dHi.y) : dHi.y;
                float wallFade = smoothstep(0.f, 0.24f, min(minSide, minVert));
                if (wallFade <= 0.001f) continue;

                CiObbSmokeMod smod = ciEvalObbSmokeDeflect(pRaw, u.centerRadius.xyz, safeR, obs);
                if (smod.densityScale <= 1.e-4f) continue;
                float3 p = smod.samplePoint;

                float ashDist = 8.f;
                for (uint j = 0u; j < 5u; ++j) ashDist = min(ashDist, ciFrontDist(p, ash[j]));
                if (ashDist > 1.55f) continue;

                float3 flowSample = p * 3.8f - float3(0.f, safeAge * 1.15f, 0.f) + seedOff;
                float fbm = ciFbm2(flowSample, noise);
                float curl = ciNoise(flowSample * 2.15f, noise) - 0.5f;
                float rough = fbm - 0.50f;
                const float breakup = saturate(0.50f + rough * 2.1f + curl * 1.3f);
                const float edgeErode = jetErodeProg * (0.18f + 0.58f * breakup);
                float lit = 0.f, total = 0.f;
                for (uint j = 0u; j < 5u; ++j) {
                    if (ash[j].opacity <= 0.001f) continue;
                    float3 local = (p - ash[j].o) * ash[j].inv;
                    float edge = dot(local, local) + rough * 1.48f + curl * 0.38f + edgeErode;
                    float shell = 1.f - smoothstep(mix(0.40f, 0.52f, jetErodeProg), 1.04f, edge);
                    float w = shell * ash[j].opacity;
                    float phase = saturate(dot(local, lightDir) * 0.85f + 0.38f);
                    lit += w * saturate(phase + clamp(edge * 0.20f + 0.14f, 0.f, 0.32f) + rough * 0.55f);
                    total += w;
                }
                float shape = 1.f - exp(-total * 1.45f);
                float knotField = saturate((1.f - fbm) - curl * 0.35f);
                float slowBrk = ciNoise(flowSample * 0.42f + seedOff * 1.37f, noise);
                float activeEnv = air ? ashLife : max(ashLife, puffLife);
                float rawSoot = shape * activeEnv * smod.densityScale * wallFade;
                float soot = ciApplyOrganicErosion(rawSoot, 1.0f, jetErodeProg, saturate(total * 0.72f), slowBrk, knotField);
                if (soot <= 0.001f) continue;

                float dSun1 = ciLobeDensityFast(p + lightDir * 0.14f, ash, 5u, seedOff, safeAge, noise);
                float dSun2 = ciLobeDensityFast(p + lightDir * 0.36f, ash, 5u, seedOff, safeAge, noise);
                float beer = exp(-(dSun1 * 1.35f + dSun2 * 1.60f));
                float powder = 1.f - exp(-max(soot, dSun1) * 1.85f);
                float sunVis = saturate(mix(beer, beer * (0.46f + 1.04f * powder), 0.54f));
                float relief = smoothstep(0.04f, 0.90f, mix(lit / max(total, 0.001f), sunVis, 0.48f));

                float3 darkC = air ? float3(0.025f, 0.030f, 0.038f)
                                   : (water ? float3(0.055f, 0.075f, 0.098f) : float3(0.026f, 0.022f, 0.019f));
                float3 litC  = air ? float3(0.24f, 0.27f, 0.31f)
                                   : (water ? float3(0.72f, 0.80f, 0.88f) : mix(float3(0.36f, 0.28f, 0.20f), float3(0.22f, 0.21f, 0.21f), saturate(p.y / max(plumeH, 0.25f))));
                if (water) {
                    float sootMix = smoothstep(0.25f, 0.75f, saturate(p.y / max(plumeH, 0.25f))) * smoothstep(0.35f, 0.75f, fbm);
                    darkC = mix(darkC, float3(0.022f, 0.026f, 0.032f), sootMix * 0.85f);
                    litC  = mix(litC,  float3(0.20f, 0.23f, 0.26f),    sootMix * 0.85f);
                }
                float3 tone = mix(darkC, litC, relief) * u.smoke.rgb;
                if (!water && !air) {
                    float craterGlow = (1.f - smoothstep(0.18f, 1.25f, safeAge))
                                     * exp(-dot(p, p) * 26.0f) * (1.f - smoothstep(0.10f, 0.28f, max(p.y, 0.f)));
                    tone += float3(2.4f, 0.82f, 0.12f) * craterGlow * (0.4f + 0.6f * (1.f - relief));
                } else if (water) {
                    float cavGlow = jetLife * exp(-dot(p, p) * 22.0f) * (1.f - smoothstep(0.10f, 0.28f, max(p.y, 0.f)));
                    tone += float3(0.28f, 1.15f, 2.25f) * cavGlow * (0.4f + 0.6f * (1.f - relief));
                }
                float ashExt = soot * 2.85f;
                float alpha = 1.f - exp(-ashExt * sStep);
                res += trans * alpha * tone;
                trans *= 1.f - alpha;
            }
            smokeCol = float4(res, 1.f - trans);
        }
    }

    float4 sparks = ciWarheadSparks(origin, ray, stop, safeAge, 7.f, seed, air, incomingAxis, max(clamp(16.f * invR, 0.35f, 0.90f), 0.40f), projected);
    float4 body = jetCol + smokeCol * (1.f - jetCol.a);
    return sparks + body * (1.f - sparks.a);
}

fragment float4 cluster_surface_fs(float4 pixel [[position]],
                                   constant ClusterImpactUniforms &u [[buffer(0)]],
                                   constant PhonkObstacleBuffer &obs [[buffer(1)]],
                                   depth2d<float, access::read> depth [[texture(0)]],
                                   texture3d<float> noise [[texture(1)]]) {
    float d = ciReadSceneDepth(pixel.xy, u.viewport, depth), radius = u.centerRadius.w;
    bool reverseZ = u.waveParams.y > 0.5f;
    float3 ray = normalize(ciUnproject(pixel.xy, reverseZ ? 0.f : 1.f, u) - u.eye.xyz);
    bool hasScene = reverseZ ? d > 0.f : d < 1.f;
    float stop = hasScene ? max(0.f, dot(ciUnproject(pixel.xy, d, u) - u.eye.xyz, ray)) / radius : 1.e7f;
    float3 origin = (u.eye.xyz - u.centerRadius.xyz) / radius;
    float3 safe = select(ray, select(float3(-1.e-6f), float3(1.e-6f), ray >= 0.f), abs(ray) < 1.e-6f);
    float rawAge = u.params.x;
    float age = rawAge * (1.00f + 0.20f * fract(abs(u.params.z) * 0.618f));
    float angle = u.volumeParams.y, ca = cos(angle), sa = sin(angle);
    bool water = u.params.y < 0.5f;
    unsigned warhead = uint(round(u.params.w));
    float ign = ciIgn(pixel.xy);

    float4 combined = ciSurfaceUnified(u, obs, origin, ray, safe, stop, age, rawAge, u.waveParams.z, ca, sa, u.volumeParams.z, u.volumeParams.w, u.params.z, water, u.waveParams.w, radius, warhead, ign, noise);
    const float cueScale = (warhead == 6u) ? 1.f : (warhead == 2u ? 0.65f : 1.f);
    float4 cue = ciSurfaceShockAccent(origin, ray, safe, stop, age, ca, sa, water, warhead == 6u, cueScale, radius, u.params.z, ign, u.smoke.rgb, u.centerRadius.xyz, obs, noise);
    combined = cue + combined * (1.f - cue.a);

    if (warhead != 1u && warhead != 3u) {
        const float sparkScale = warhead == 2u ? 0.72f : 0.92f;
        float4 sparks = ciWarheadSparks(origin, ray, stop, age, u.params.w, u.params.z, false, u.incoming.xyz, sparkScale, u.waveParams.w);
        combined = sparks + combined * (1.f - sparks.a);
    }
    return combined * u.smoke.w;
}

fragment float4 cluster_air_fs(float4 pixel [[position]],
                               constant ClusterImpactUniforms &u [[buffer(0)]],
                               constant PhonkObstacleBuffer &obs [[buffer(1)]],
                               depth2d<float, access::read> depth [[texture(0)]],
                               texture3d<float> noise [[texture(1)]]) {
    float d = ciReadSceneDepth(pixel.xy, u.viewport, depth), radius = u.centerRadius.w;
    bool reverseZ = u.waveParams.y > 0.5f;
    float3 ray = normalize(ciUnproject(pixel.xy, reverseZ ? 0.f : 1.f, u) - u.eye.xyz);
    bool hasScene = reverseZ ? d > 0.f : d < 1.f;
    float stop = hasScene ? max(0.f, dot(ciUnproject(pixel.xy, d, u) - u.eye.xyz, ray)) / radius : 1.e7f;
    float3 origin = (u.eye.xyz - u.centerRadius.xyz) / radius;
    float3 safe = select(ray, select(float3(-1.e-6f), float3(1.e-6f), ray >= 0.f), abs(ray) < 1.e-6f);
    float rawAge = u.params.x;
    float age = rawAge * (1.00f + 0.20f * fract(abs(u.params.z) * 0.618f));
    float angle = u.volumeParams.y, ca = cos(angle), sa = sin(angle);
    unsigned warhead = uint(round(u.params.w));
    float3 incomingAxis = normalize(u.incoming.xyz);

    float4 body = ciAirBody(u, obs, origin, ray, safe, stop, age, rawAge, u.waveParams.z, ca, sa, u.volumeParams.z, u.volumeParams.w, u.params.z, u.waveParams.w, radius, warhead, incomingAxis, ciIgn(pixel.xy), noise);
    float4 shock = ciSphericalShock(origin, ray, stop, age, radius, warhead == 6u, false, u.params.z, u.centerRadius.xyz, obs, noise);
    body = shock + body * (1.f - shock.a);
    float sparkKind = (warhead == 1u || warhead == 3u) ? 3.f : u.params.w;
    float4 sparks = ciWarheadSparks(origin, ray, stop, age, sparkKind, u.params.z, true, incomingAxis, 0.85f, u.waveParams.w);
    return (sparks + body * (1.f - sparks.a)) * u.smoke.w;
}

fragment float4 cluster_jet_fs(float4 pixel [[position]],
                               constant ClusterImpactUniforms &u [[buffer(0)]],
                               constant PhonkObstacleBuffer &obs [[buffer(1)]],
                               depth2d<float, access::read> depth [[texture(0)]],
                               texture3d<float> noise [[texture(1)]]) {
    float d = ciReadSceneDepth(pixel.xy, u.viewport, depth), radius = u.centerRadius.w;
    bool reverseZ = u.waveParams.y > 0.5f;
    float3 ray = normalize(ciUnproject(pixel.xy, reverseZ ? 0.f : 1.f, u) - u.eye.xyz);
    bool hasScene = reverseZ ? d > 0.f : d < 1.f;
    float stop = hasScene ? max(0.f, dot(ciUnproject(pixel.xy, d, u) - u.eye.xyz, ray)) / radius : 1.e7f;
    float3 origin = (u.eye.xyz - u.centerRadius.xyz) / radius;
    float3 safe = select(ray, select(float3(-1.e-6f), float3(1.e-6f), ray >= 0.f), abs(ray) < 1.e-6f);
    float rawAge = u.params.x;
    float age = rawAge * (1.00f + 0.20f * fract(abs(u.params.z) * 0.618f));
    float angle = u.volumeParams.y, ca = cos(angle), sa = sin(angle);
    bool water = u.params.y < 0.5f;
    bool air = u.params.y > 1.5f;
    return u.smoke.w * ciCumulativeJet(u, obs, origin, ray, safe, stop, age, rawAge, u.waveParams.z, ca, sa, water, air, u.waveParams.w, radius, normalize(u.incoming.xyz), u.params.z, ciIgn(pixel.xy), noise);
}

fragment float4 cluster_impact_fs(float4 pixel [[position]],
                                  constant ClusterImpactUniforms &u [[buffer(0)]],
                                  depth2d<float, access::read> depth [[texture(0)]]) {
    float d = ciReadSceneDepth(pixel.xy, u.viewport, depth), radius = u.centerRadius.w;
    bool reverseZ = u.waveParams.y > 0.5f;
    float3 ray = normalize(ciUnproject(pixel.xy, reverseZ ? 0.f : 1.f, u) - u.eye.xyz);
    bool hasScene = reverseZ ? d > 0.f : d < 1.f;
    float stop = hasScene ? max(0.f, dot(ciUnproject(pixel.xy, d, u) - u.eye.xyz, ray)) / radius : 1.e7f;
    float3 origin = (u.eye.xyz - u.centerRadius.xyz) / radius;
    if (u.waveParams.z > 0.f)
        return u.smoke.w * ciFocusedContact(origin, ray, stop, u.params.x, u.incoming.xyz, u.waveParams.z);
    return 0.f;
}
)MSL";

struct ClusterImpactUniforms {
    simd_float4x4 inverseVP, viewProjection;
    simd_float4 eye, centerRadius, params, viewport, incoming, volumeParams, waveParams, smoke, toLight;
    simd_float4 windCrater; // xy = windXZ (m/s), z = craterDepthM (m >= 0), w = reserved
};
static_assert(sizeof(ClusterImpactUniforms) == 288);

class ClusterImpactRenderer {
    id<MTLLibrary> library = nil;
    id<MTLRenderPipelineState> pipeline = nil;
    id<MTLRenderPipelineState> surfacePipeline = nil;
    id<MTLRenderPipelineState> airPipeline = nil;
    id<MTLRenderPipelineState> jetPipeline = nil;
    id<MTLRenderPipelineState> compositePipeline = nil;
    id<MTLTexture> halfColor = nil;
    id<MTLTexture> noiseTexture = nil;
    std::array<id<MTLTexture>, 19> volumeFrames{};
    std::array<unsigned, 19> volumeTimes{};
    id<MTLDevice> volumeOwner = nil;
    std::array<id<MTLTexture>, 19> midairFrames{};
    std::array<unsigned, 19> midairTimes{};
    id<MTLDevice> midairOwner = nil;
    id<MTLDevice> owner = nil;
    MTLPixelFormat format = MTLPixelFormatInvalid;
    bool proceduralReady = false;

    id<MTLRenderPipelineState> makePipeline(id<MTLDevice> device, MTLPixelFormat requested, NSString *fragmentName, NSError **error, NSString *vertexName = @"cluster_impact_vs") {
        id<MTLFunction> vf = [library newFunctionWithName:vertexName];
        id<MTLFunction> ff = [library newFunctionWithName:fragmentName];
        if (!vf || !ff) return nil;
        auto d = [MTLRenderPipelineDescriptor new];
        d.vertexFunction = vf;
        d.fragmentFunction = ff;
        auto c = d.colorAttachments[0];
        c.pixelFormat = requested;
        c.blendingEnabled = YES;
        c.sourceRGBBlendFactor = c.sourceAlphaBlendFactor = MTLBlendFactorOne;
        c.destinationRGBBlendFactor = c.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        return [device newRenderPipelineStateWithDescriptor:d error:error];
    }

    bool prepare(id<MTLDevice> device, MTLPixelFormat requested) {
        if (!device || requested == MTLPixelFormatInvalid) return false;
        if (owner != device) {
            owner = device;
            library = nil;
            noiseTexture = nil;
            pipeline = surfacePipeline = airPipeline = jetPipeline = compositePipeline = nil;
            format = MTLPixelFormatInvalid;
            proceduralReady = false;
        }
        if (pipeline && surfacePipeline && airPipeline && jetPipeline && compositePipeline && noiseTexture && format == requested) return true;
        if (!noiseTexture) {
            constexpr unsigned side = 64;
            std::vector<uint8_t> values(side * side * side);
            uint32_t rng = 0x6d2b79f5u;
            for (auto &v : values) {
                rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5;
                v = uint8_t(rng >> 24);
            }
            auto desc = [MTLTextureDescriptor new];
            desc.textureType = MTLTextureType3D;
            desc.pixelFormat = MTLPixelFormatR8Unorm;
            desc.width = desc.height = desc.depth = side;
            desc.storageMode = MTLStorageModeShared;
            desc.usage = MTLTextureUsageShaderRead;
            noiseTexture = [device newTextureWithDescriptor:desc];
            if (!noiseTexture) return false;
            [noiseTexture replaceRegion:MTLRegionMake3D(0, 0, 0, side, side, side) mipmapLevel:0 slice:0
                              withBytes:values.data() bytesPerRow:side bytesPerImage:side * side];
        }
        NSError *error = nil;
        if (!library) {
            const std::string source = std::string(clusterImpactCommonMSL) + clusterImpactSurfaceMSL + clusterImpactAirMSL + clusterImpactJetEntryMSL;
            library = [device newLibraryWithSource:[NSString stringWithUTF8String:source.c_str()] options:nil error:&error];
            if (!library) {
                fprintf(stderr, "[StormMetal] cluster impact shader: %s\n", error.localizedDescription.UTF8String);
                return false;
            }
        }
        pipeline = makePipeline(device, requested, @"cluster_impact_fs", &error);
        surfacePipeline = makePipeline(device, requested, @"cluster_surface_fs", &error);
        airPipeline = makePipeline(device, requested, @"cluster_air_fs", &error);
        jetPipeline = makePipeline(device, requested, @"cluster_jet_fs", &error);
        compositePipeline = makePipeline(device, requested, @"cluster_half_composite_fs", &error, @"cluster_half_composite_vs");
        if (!pipeline || !surfacePipeline || !airPipeline || !jetPipeline || !compositePipeline) {
            fprintf(stderr, "[StormMetal] cluster impact pipeline: %s\n", error ? error.localizedDescription.UTF8String : "missing entrypoint");
            return false;
        }
        format = requested;
        return true;
    }

public:
    static constexpr ClusterImpactSurface surfaceKindToCluster(shockwave::SurfaceKind surface) noexcept {
        switch (surface) {
        case shockwave::SurfaceKind::Sea:  return ClusterImpactSurface::Sea;
        case shockwave::SurfaceKind::Land: return ClusterImpactSurface::Land;
        case shockwave::SurfaceKind::Air:  return ClusterImpactSurface::Air;
        }
        return ClusterImpactSurface::Sea;
    }

    bool setVolumeData(id<MTLDevice> device, const void *bytes, size_t length, bool midair = false) {
        constexpr size_t count = 19, header = 12 + count * 4, frameBytes = 64 * 64 * 64 * 2;
        if (!device || !bytes || length != header + count * frameBytes) return false;
        auto data = static_cast<const uint8_t *>(bytes);
        if (std::memcmp(data, "CIVDB01\0", 8) != 0) return false;
        auto read32 = [](const uint8_t *p) {
            return unsigned(p[0]) | (unsigned(p[1]) << 8) | (unsigned(p[2]) << 16) | (unsigned(p[3]) << 24);
        };
        if (read32(data + 8) != count) return false;
        std::array<unsigned, count> times{};
        for (size_t i = 0; i < count; i++) {
            times[i] = read32(data + 12 + i * 4);
            if (times[i] > 199 || (i && times[i] <= times[i - 1])) return false;
        }
        if (times.front() != 0 || times.back() != 199) return false;
        auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRG8Unorm width:1 height:1 mipmapped:NO];
        desc.storageMode = MTLStorageModeShared;
        desc.usage = MTLTextureUsageShaderRead;
        id<MTLTexture> marker = [device newTextureWithDescriptor:desc];
        if (!marker) return false;
        if (midair) {
            midairFrames.fill(marker);
            midairTimes = times;
            midairOwner = device;
        } else {
            volumeFrames.fill(marker);
            volumeTimes = times;
            volumeOwner = device;
        }
        return true;
    }

    bool prepareDirect(id<MTLDevice> device, MTLPixelFormat color) {
        if (!prepare(device, color)) return false;
        proceduralReady = true;
        return true;
    }

    bool ready(id<MTLDevice> device, MTLPixelFormat color) {
        if (!device || color == MTLPixelFormatInvalid) return false;
        if (!proceduralReady && (volumeOwner != device || !volumeFrames[0])) return false;
        return prepare(device, color);
    }

    bool captureBackground(id<MTLDevice> device, id<MTLCommandBuffer> command, id<MTLTexture> target, bool needed) {
        (void)device; (void)command; (void)target; (void)needed;
        return true;
    }

    id<MTLTexture> halfTarget(id<MTLDevice> device, id<MTLTexture> fullTarget) {
        if (!device || !fullTarget) return nil;
        const NSUInteger hw = std::max<NSUInteger>(1, fullTarget.width / 2);
        const NSUInteger hh = std::max<NSUInteger>(1, fullTarget.height / 2);
        if (halfColor && halfColor.device == device && halfColor.width == hw &&
            halfColor.height == hh && halfColor.pixelFormat == fullTarget.pixelFormat)
            return halfColor;
        auto desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:fullTarget.pixelFormat width:hw height:hh mipmapped:NO];
        desc.storageMode = MTLStorageModePrivate;
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
        halfColor = [device newTextureWithDescriptor:desc];
        return halfColor;
    }

    id<MTLRenderCommandEncoder> beginHalfBatch(id<MTLDevice> device, id<MTLCommandBuffer> command, id<MTLTexture> fullTarget, id<MTLTexture> *outHalfTarget) {
        if (!device || !command || !fullTarget || !prepare(device, fullTarget.pixelFormat)) return nil;
        id<MTLTexture> ht = halfTarget(device, fullTarget);
        if (!ht) return nil;
        if (outHalfTarget) *outHalfTarget = ht;
        auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = ht;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0.0, 0.0, 0.0, 0.0);
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        return [command renderCommandEncoderWithDescriptor:pass];
    }

    void endHalfBatch(id<MTLCommandBuffer> command, id<MTLTexture> fullTarget, id<MTLRenderCommandEncoder> encoder, simd_float4 fullViewport) {
        if (encoder) [encoder endEncoding];
        if (!command || !fullTarget || !halfColor || !compositePipeline) return;
        auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = fullTarget;
        pass.colorAttachments[0].loadAction = MTLLoadActionLoad;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        auto comp = [command renderCommandEncoderWithDescriptor:pass];
        if (!comp) return;
        [comp setRenderPipelineState:compositePipeline];
        [comp setViewport:MTLViewport{fullViewport.x, fullViewport.y, fullViewport.z, fullViewport.w, 0, 1}];
        [comp setScissorRect:MTLScissorRect{NSUInteger(std::max(0.f, fullViewport.x)), NSUInteger(std::max(0.f, fullViewport.y)),
                                            NSUInteger(std::min(float(fullTarget.width), fullViewport.z)),
                                            NSUInteger(std::min(float(fullTarget.height), fullViewport.w))}];
        [comp setFragmentTexture:halfColor atIndex:0];
        [comp drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [comp endEncoding];
    }

    id<MTLRenderCommandEncoder> beginBatch(id<MTLDevice> device, id<MTLCommandBuffer> command, id<MTLTexture> target) {
        if (!device || !command || !target || !prepare(device, target.pixelFormat)) return nil;
        auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = target;
        pass.colorAttachments[0].loadAction = MTLLoadActionLoad;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        return [command renderCommandEncoderWithDescriptor:pass];
    }

    bool encode(id<MTLDevice> device, id<MTLCommandBuffer> command, id<MTLTexture> target, id<MTLTexture> depth,
                const simd_float4x4 &view, const simd_float4x4 &projection, simd_float3 worldOrigin,
                simd_float4 viewport, simd_float3 center, float radius, float age, shockwave::SurfaceKind surface,
                float seed, simd_float3 incoming, unsigned warhead = 1, id<MTLRenderCommandEncoder> batch = nil,
                bool precursorFlash = false, SmokeLighting lighting = {},
                simd_float2 windXZ = simd_make_float2(10.3f, 6.1f), float craterDepthM = 0.f,
                const PhonkObstacleBuffer *obstacles = nullptr) {
        return encode(device, command, target, depth, view, projection, worldOrigin, viewport, center, radius, age,
                      surfaceKindToCluster(surface), seed, incoming, warhead, batch, precursorFlash, lighting,
                      windXZ, craterDepthM, obstacles);
    }

    bool encode(id<MTLDevice> device, id<MTLCommandBuffer> command, id<MTLTexture> target, id<MTLTexture> depth,
                const simd_float4x4 &view, const simd_float4x4 &projection, simd_float3 worldOrigin,
                simd_float4 viewport, simd_float3 center, float radius, float age, ClusterImpactSurface surface,
                float seed, simd_float3 incoming, unsigned warhead = 1, id<MTLRenderCommandEncoder> batch = nil,
                bool precursorFlash = false, SmokeLighting lighting = {},
                simd_float2 windXZ = simd_make_float2(10.3f, 6.1f), float craterDepthM = 0.f,
                const PhonkObstacleBuffer *obstacles = nullptr) {
        (void)precursorFlash;
        if (!device || !command || !target || !depth || !std::isfinite(seed)) return false;
        const bool focused = warhead == focusedContactStyle;
        if (target.sampleCount != 1 || depth.sampleCount != 1 ||
            target.width > depth.width || target.height > depth.height ||
            !std::isfinite(radius) || radius <= 0.f || !std::isfinite(age) || age < 0.f ||
            (surface != ClusterImpactSurface::Sea && surface != ClusterImpactSurface::Land && surface != ClusterImpactSurface::Air) ||
            warhead < 1 || (warhead > 4 && warhead != thermobaricWarhead && warhead != tandemWarhead && !focused)) {
            return false;
        }
        for (int i = 0; i < 3; i++)
            if (!std::isfinite(center[i]) || !std::isfinite(worldOrigin[i]) || !std::isfinite(incoming[i])) return false;
        const float directionLength = simd_length(incoming);
        if (!std::isfinite(directionLength) || directionLength < 1e-5f) return false;
        for (int i = 0; i < 4; i++) if (!std::isfinite(viewport[i])) return false;
        if (viewport.z <= 0.f || viewport.w <= 0.f) return false;
        if (age >= clusterImpactLife(warhead)) return true;

        auto vp = simd_mul(projection, view);
        const float det = simd_determinant(vp), vdet = simd_determinant(view);
        if (!std::isfinite(det) || fabsf(det) < 1e-12f || !std::isfinite(vdet) || fabsf(vdet) < 1e-12f) return false;

        const float variation = std::fmod(std::fabs(seed) * 0.754877666f, 1.f);
        const float sizeVariation = warhead == 2u ? 0.80f + 0.40f * variation : 0.90f + 0.20f * variation;
        if (!focused) {
            const float mult = warhead == 2u ? 2.0f :
                               warhead == 4u ? 2.5f :
                               warhead == thermobaricWarhead ? 3.2f :
                               warhead == tandemWarhead ? 2.6f : 2.5f;
            radius *= mult * sizeVariation;
        }

        const bool midair = surface == ClusterImpactSurface::Air;
        const bool isLand = surface == ClusterImpactSurface::Land;
        const simd_float2 safeWind = {
            std::isfinite(windXZ.x) ? windXZ.x : 0.f,
            std::isfinite(windXZ.y) ? windXZ.y : 0.f
        };
        const float safeCraterM = (isLand && std::isfinite(craterDepthM)) ? std::max(0.f, craterDepthM) : 0.f;
        const float craterNorm = isLand ? safeCraterM / std::max(radius, 1.f) : 0.f;
        const simd_float3 incDir = incoming / directionLength;

        ClusterImpactUniforms u{};
        u.inverseVP = simd_inverse(vp);
        u.viewProjection = vp;
        u.eye = simd_inverse(view).columns[3];
        const simd_float3 visualCenter = center + worldOrigin;
        u.centerRadius = simd_make_float4(visualCenter, radius);
        u.smoke = lighting.transport(u.eye.xyz, visualCenter);
        u.toLight = simd_make_float4(lighting.toLight, 0.f);
        u.params = {age, midair ? 2.f : isLand ? 1.f : 0.f, seed, float(warhead)};
        u.viewport = viewport;
        u.incoming = simd_make_float4(incDir, 0.f);
        const float widthScale = 0.78f + 0.48f * variation;
        const float heightScale = 0.76f + 0.52f * std::fmod(std::fabs(seed) * 0.56984f, 1.f);
        u.volumeParams = {0.f, seed * 2.39996f, widthScale, heightScale};
        const bool reverseZ = projection.columns[3].z > 0.f;
        u.waveParams = {0.f, reverseZ ? 1.f : 0.f, focused ? storm::focused_contact_art::lifetime : clusterImpactLife(warhead), 0.f};
        u.windCrater = simd_make_float4(safeWind.x, safeWind.y, safeCraterM, 0.f);

        const bool isJet = warhead == tandemWarhead && !focused;
        const bool isThermo = warhead == thermobaricWarhead;
        const bool isIncendiary = warhead == 4u;
        const bool isCluster = warhead == 2u;

        simd_float2 rawWind = safeWind / std::max(radius, 1.f);
        const float wLen = simd_length(rawWind);
        const simd_float2 windNorm = wLen > 1.35f ? rawWind * (1.35f / wLen) : rawWind;

        const float volumeAge = age * (1.00f + 0.20f * std::fmod(std::fabs(seed) * 0.618f, 1.f));
        const float safeVolAge = std::max(volumeAge, 0.001f);
        const float shockBound = volumeAge < 0.62f ? 0.22f + volumeAge * 3.8f : 0.f;
        const auto smStep = [](float e0, float e1, float x) {
            const float t = std::clamp((x - e0) / (e1 - e0), 0.f, 1.f);
            return t * t * (3.f - 2.f * t);
        };

        float loX = -1.90f, hiX = 1.90f, loZ = -1.90f, hiZ = 1.90f;
        float lowY = -0.15f, highY = 2.55f;
        if (focused) {
            loX = loZ = lowY = -1.2f;
            hiX = hiZ = highY = 1.2f;
        } else if (isJet) {
            const float invR = 1.f / std::max(radius, 1.f);
            const float standoffM = midair ? 0.f : std::clamp(16.0f + 0.148f * std::max(radius, 1.f), 18.0f, 24.0f);
            const float standoffNorm = standoffM * invR;
            const simd_float3 pNose = -incDir * standoffNorm;
            const float airReachNorm = std::clamp(radius * 1.85f, 52.0f, 74.0f) * invR;
            const simd_float3 pFwd  = pNose + incDir * (midair ? (airReachNorm + 0.35f) : (standoffNorm + 0.45f));
            const float plumeH = 0.05f + 1.12f * std::pow(safeVolAge, 0.74f) / (1.f + 0.15f * safeVolAge);
            const float spread = 0.13f + 0.34f * (1.f - std::exp(-safeVolAge * 2.8f)) + 0.22f * std::pow(safeVolAge, 0.56f);
            const simd_float2 jDrift = windNorm * (0.24f * std::pow(safeVolAge, 1.05f));
            const float jetH = std::max(1.85f, spread * 1.85f + 0.85f);
            loX = std::min({-jetH, jDrift.x - jetH, pNose.x - 0.85f, pFwd.x - 0.85f});
            hiX = std::max({ jetH, jDrift.x + jetH, pNose.x + 0.85f, pFwd.x + 0.85f});
            loZ = std::min({-jetH, jDrift.y - jetH, pNose.z - 0.85f, pFwd.z - 0.85f});
            hiZ = std::max({ jetH, jDrift.y + jetH, pNose.z + 0.85f, pFwd.z + 0.85f});
            lowY = midair ? std::min({-jetH, pFwd.y - 0.95f}) : std::min({-0.25f, -std::max(0.36f, craterNorm + 0.18f), pFwd.y - 0.5f});
            highY = std::max({2.65f, plumeH + spread * 1.65f + 0.85f, pNose.y + 0.95f});
        } else if (midair) {
            const float airExpand = (smStep(0.03f, 1.45f, volumeAge) + 0.24f * std::pow(safeVolAge, 0.68f)) * widthScale;
            const float airRise = 0.25f + 1.35f * std::pow(safeVolAge, 0.72f) * heightScale;
            const simd_float2 airWind = windNorm * (0.62f * std::pow(safeVolAge, 0.95f));
            const float airDrift = simd_length(airWind);
            const float airBoxR = std::max(1.15f, 0.72f + 0.78f * airExpand + 0.22f * airDrift + 0.45f);
            loX = std::min({-1.55f, -shockBound, airWind.x - airBoxR});
            hiX = std::max({ 1.55f,  shockBound, airWind.x + airBoxR});
            loZ = std::min({-1.55f, -shockBound, airWind.y - airBoxR});
            hiZ = std::max({ 1.55f,  shockBound, airWind.y + airBoxR});
            lowY = -std::max({1.55f, shockBound, airBoxR});
            highY = std::max({1.55f, shockBound, airBoxR + airRise + 0.65f});
        } else {
            const float surfSmokeEnd = isIncendiary ? 15.8f : isThermo ? 13.4f : isCluster ? 8.1f : 11.4f;
            const float surfClimbRate = isThermo ? 0.58f : isIncendiary ? 0.46f : isCluster ? 0.44f : 0.48f;
            const float surfLift = (smStep(0.06f, surfSmokeEnd * 0.72f, volumeAge) * 0.55f + surfClimbRate * std::pow(safeVolAge, 0.70f)) * heightScale;
            const float surfSpread = (smStep(0.06f, surfSmokeEnd * 0.65f, volumeAge) * 0.65f + 0.24f * std::pow(safeVolAge, 0.66f)) * widthScale;
            const simd_float2 surfWind = windNorm * ((0.55f + 0.32f * std::min(surfLift, 2.2f)) * std::pow(safeVolAge, 0.92f));
            const float surfAshXZ = (isThermo ? 1.08f + 0.92f * surfSpread : isIncendiary ? 0.90f + 0.72f * surfSpread : isCluster ? 0.74f + 0.58f * surfSpread : 0.84f + 0.74f * surfSpread) + 0.30f;
            const float surfSkirtXZ = (0.36f + (isThermo ? 0.58f : isCluster ? 0.38f : 0.44f) * std::pow(volumeAge + 0.05f, 0.60f)) * std::max(widthScale, 0.85f) * 1.30f;
            const float baseXZ = std::max({isThermo ? 2.05f : 1.90f, shockBound, surfAshXZ, surfSkirtXZ});
            loX = std::min(-baseXZ, surfWind.x * 1.25f - surfAshXZ);
            hiX = std::max( baseXZ, surfWind.x * 1.25f + surfAshXZ);
            loZ = std::min(-baseXZ, surfWind.y * 1.25f - surfAshXZ);
            hiZ = std::max( baseXZ, surfWind.y * 1.25f + surfAshXZ);
            lowY = isLand ? -std::max(0.28f, craterNorm + 0.16f) : -0.15f;
            const float surfAshTop = isThermo ? 1.25f + 1.95f * surfLift + 0.45f * surfSpread : isIncendiary ? 1.10f + 1.65f * surfLift + 0.35f * surfSpread : isCluster ? 0.88f + 1.32f * surfLift + 0.30f * surfSpread : 1.02f + 1.68f * surfLift + 0.35f * surfSpread;
            highY = std::max(isThermo ? 2.95f : 2.55f, surfAshTop + 0.55f);
        }

        const float maxExtent = std::max({std::fabs(loX), std::fabs(hiX), std::fabs(loZ), std::fabs(hiZ), std::fabs(lowY), std::fabs(highY)});
        const float viewZ = view.columns[0].z * u.centerRadius.x + view.columns[1].z * u.centerRadius.y +
                            view.columns[2].z * u.centerRadius.z + view.columns[3].z;
        const float forwardZ = projection.columns[2].w < 0.f ? -viewZ : viewZ;
        if (forwardZ + radius * maxExtent < 0.05f) return true;

        float left = viewport.x + viewport.z, top = viewport.y + viewport.w, right = viewport.x, bottom = viewport.y;
        bool nearPlane = false;
        for (float x : {loX, hiX}) for (float y : {lowY, highY}) for (float z : {loZ, hiZ}) {
            auto clip = simd_mul(vp, simd_make_float4(u.centerRadius.xyz + simd_make_float3(x, y, z) * radius, 1.f));
            if (clip.w <= 1e-5f || (reverseZ ? clip.z >= clip.w : clip.z <= 0.f)) { nearPlane = true; continue; }
            float px = viewport.x + (clip.x / clip.w * 0.5f + 0.5f) * viewport.z;
            float py = viewport.y + (0.5f - clip.y / clip.w * 0.5f) * viewport.w;
            left = std::min(left, px); right = std::max(right, px);
            top = std::min(top, py); bottom = std::max(bottom, py);
        }
        if (nearPlane) {
            left = viewport.x; top = viewport.y;
            right = viewport.x + viewport.z; bottom = viewport.y + viewport.w;
        }
        left = std::clamp(floorf(left) - 2.f, 0.f, float(target.width));
        right = std::clamp(ceilf(right) + 2.f, 0.f, float(target.width));
        top = std::clamp(floorf(top) - 2.f, 0.f, float(target.height));
        bottom = std::clamp(ceilf(bottom) + 2.f, 0.f, float(target.height));
        if (right <= left || bottom <= top) return true;

        const auto projected = simd_mul(vp, simd_make_float4(visualCenter, 1.f));
        u.waveParams.w = 0.5f * std::abs(projection.columns[0].x) * radius / std::max(0.01f, projected.w);
        if (!focused && u.waveParams.w < 0.0010f) return true;

        if (!prepare(device, target.pixelFormat)) return false;
        auto encoder = batch ? batch : beginBatch(device, command, target);
        if (!encoder) return false;

        id<MTLRenderPipelineState> selected = pipeline;
        if (!focused) {
            if (isJet) selected = jetPipeline;
            else if (midair) selected = airPipeline;
            else selected = surfacePipeline;
        }
        const PhonkObstacleBuffer obsBuf = sanitizeObstacles(obstacles, worldOrigin);
        [encoder setRenderPipelineState:selected];
        [encoder setViewport:MTLViewport{viewport.x, viewport.y, viewport.z, viewport.w, 0, 1}];
        [encoder setScissorRect:MTLScissorRect{NSUInteger(left), NSUInteger(top), NSUInteger(right - left), NSUInteger(bottom - top)}];
        [encoder setFragmentBytes:&u length:sizeof(u) atIndex:0];
        if (!focused) [encoder setFragmentBytes:&obsBuf length:sizeof(obsBuf) atIndex:1];
        [encoder setFragmentTexture:depth atIndex:0];
        if (!focused) [encoder setFragmentTexture:noiseTexture atIndex:1];
        [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        if (!batch) [encoder endEncoding];
        return true;
    }
};
} // namespace storm_metal

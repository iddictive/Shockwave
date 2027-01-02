#pragma once
#include <simd/simd.h>
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace storm_metal
{
// 3D Oriented Bounding Box obstacle buffer bound at [[buffer(1)]] for both
// PhonkNuclearRenderer and ClusterImpactRenderer.
// centerYaw[k].xyz is in the caller's game-space frame (worldOrigin rebase is
// applied automatically by each renderer's encode()), centerYaw[k].w = yaw (rad
// around +Y). halfExt[k].xyz = half-extents (hx, hy, hz in m), w = kind
// (0 = wall/bunker/container, 1 = cliff/boulder, 2 = ship hull).
struct alignas(16) PhonkObstacleBuffer
{
    simd_float4 centerYaw[8]{};
    simd_float4 halfExt[8]{};
    uint32_t count = 0;
    uint32_t pad[3] = {0, 0, 0};
};
static_assert(sizeof(PhonkObstacleBuffer) == 272);

inline PhonkObstacleBuffer sanitizeObstacles(const PhonkObstacleBuffer *src, simd_float3 worldOrigin) noexcept
{
    PhonkObstacleBuffer out{};
    if (!src || src->count == 0u) return out;
    const uint32_t n = std::min<uint32_t>(src->count, 8u);
    uint32_t dst = 0u;
    for (uint32_t i = 0u; i < n; ++i) {
        const simd_float4 c = src->centerYaw[i];
        const simd_float4 h = src->halfExt[i];
        if (!std::isfinite(c.x) || !std::isfinite(c.y) || !std::isfinite(c.z) || !std::isfinite(c.w) ||
            !std::isfinite(h.x) || !std::isfinite(h.y) || !std::isfinite(h.z) || !std::isfinite(h.w)) {
            continue;
        }
        if (h.x <= 1.e-3f || h.y <= 1.e-3f || h.z <= 1.e-3f) continue;
        out.centerYaw[dst] = simd_make_float4(c.x + worldOrigin.x, c.y + worldOrigin.y, c.z + worldOrigin.z, c.w);
        out.halfExt[dst] = simd_make_float4(h.x, h.y, h.z, h.w);
        ++dst;
    }
    out.count = dst;
    return out;
}

inline constexpr const char *phonkNuclearPreludeMSL = R"MSL(
#include <metal_stdlib>
using namespace metal;

struct PhonkNuclearUniforms {
    float4x4 inverseViewProjection, viewProjection;
    float4 eye, sourceRadius, params, viewport, depthConvention, smoke, toLight;
    float4 windCrater; // xy = windXZ (m/s), z = craterDepthM (m >= 0), w = blastHeat [0..1]
};
static_assert(sizeof(PhonkNuclearUniforms) == 256, "PhonkNuclearUniforms ABI mismatch");

struct PhonkObstacleBuffer {
    float4 centerYaw[8]; // xyz = world center (m), w = yaw around +Y (rad)
    float4 halfExt[8];   // xyz = half-extents (m), w = kind
    uint count;
    uint pad[3];
};
static_assert(sizeof(PhonkObstacleBuffer) == 272, "PhonkObstacleBuffer ABI mismatch");

inline float shipFireHash(float3 p) {
    p = fract(p * .1031f);
    p += dot(p, p.yzx + 33.33f);
    return fract((p.x + p.y) * p.z);
}

inline float phonkIgn(float2 pixel) {
    return fract(52.9829189f * fract(dot(pixel, float2(.06711056f, .00583715f))));
}

inline float3 phonkSafeNorm(float3 v, float3 fallback) {
    float l2 = dot(v, v);
    return l2 > 1.e-10f ? v * rsqrt(l2) : fallback;
}

inline float3 phonkRotYWorldToLocal(float3 v, float cy, float sy) {
    return float3(v.x * cy - v.z * sy, v.y, v.x * sy + v.z * cy);
}

inline float3 phonkRotYLocalToWorld(float3 v, float cy, float sy) {
    return float3(v.x * cy + v.z * sy, v.y, -v.x * sy + v.z * cy);
}

// 4-stop physical blackbody ramp matching shockwave::smoke::evaluateBlackbodyRamp
inline float3 phonkBlackbodyRamp(float temp) {
    float t = clamp(temp, 0.f, 2.2f);
    float3 darkCrimson = float3(1.15f, .055f, .004f);
    float3 fieryOrange = float3(3.45f, .68f, .024f);
    float3 moltenAmber = float3(4.95f, 1.95f, .24f);
    float3 whiteGold   = float3(7.20f, 5.15f, 2.65f);
    float3 col = mix(darkCrimson, fieryOrange, smoothstep(.08f, .46f, t));
    col = mix(col, moltenAmber, smoothstep(.42f, .92f, t));
    col = mix(col, whiteGold, smoothstep(.88f, 1.65f, t));
    return col;
}

vertex float4 phonk_nuclear_vs(uint index [[vertex_id]]) {
    constexpr float2 corners[3] = {float2(-1, -1), float2(3, -1), float2(-1, 3)};
    return float4(corners[index], 0, 1);
}

struct PhonkNuclearCompositeOut {
    float4 position [[position]];
    float2 uv;
};

vertex PhonkNuclearCompositeOut phonk_nuclear_comp_vs(uint index [[vertex_id]]) {
    constexpr float2 corners[3] = {float2(-1, -1), float2(3, -1), float2(-1, 3)};
    PhonkNuclearCompositeOut o;
    o.position = float4(corners[index], 0, 1);
    o.uv = corners[index] * float2(.5f, -.5f) + .5f;
    return o;
}

fragment float4 phonk_nuclear_comp_fs(PhonkNuclearCompositeOut in [[stage_in]], texture2d<float> halfTex [[texture(0)]]) {
    constexpr sampler s(filter::linear, address::clamp_to_edge);
    return halfTex.sample(s, in.uv);
}

float3 phonkNuclearUnproject(float2 pixel, float depth, constant PhonkNuclearUniforms &u) {
    float2 ndc = (pixel - u.viewport.xy) / max(u.viewport.zw, float2(1.f)) * float2(2, -2) + float2(-1, 1);
    float4 p = u.inverseViewProjection * float4(ndc, depth, 1);
    float denom = max(abs(p.w), 1.e-8f) * (p.w < 0.f ? -1.f : 1.f);
    return p.xyz / denom;
}

float phonkNuclearNoise(float3 p, texture3d<float> noise) {
    constexpr sampler lattice(coord::normalized, address::repeat, filter::linear);
    return noise.sample(lattice, (p + .5f) / 64.f).r;
}

// Exact 3D OBB SDF + outward normal in local space
float phonkBoxSdfLocal(float3 pL, float3 h, thread float3 &nL) {
    float3 q = abs(pL) - h;
    float outD = length(max(q, float3(0.f)));
    float inD = min(max(q.x, max(q.y, q.z)), 0.f);
    float sd = outD + inD;
    float3 sgn = select(float3(-1.f), float3(1.f), pL >= 0.f);
    if (outD > 1.e-5f) {
        nL = phonkSafeNorm(max(q, float3(0.f)) * sgn, float3(0.f, 1.f, 0.f));
    } else if (q.x >= q.y && q.x >= q.z) {
        nL = float3(sgn.x, 0.f, 0.f);
    } else if (q.y >= q.z) {
        nL = float3(0.f, sgn.y, 0.f);
    } else {
        nL = float3(0.f, 0.f, sgn.z);
    }
    return sd;
}

struct PhonkObbDiff {
    float lag;             // Huygens shortest 3D detour lag (normalized blast units >= 0)
    float transmission;    // Fresnel-Kirchhoff transmission [0.20..1.0]
    float reflectionBoost; // Windward Mach reflection boost [0.0..1.6] -> pressure 1.8x..2.6x
    float reflCrest;       // Secondary backward-propagating reflected shock crest [0..1]
    float lip;             // Lateral & roof-crest diffraction edge lip [0..1]
    float insideMask;      // 1 outside solid, 0 inside solid OBB
    float3 bendCurl;       // World-space tangent pull bending wave around edges
};

// Exact 3D OBB ray-slab diffraction: windward Mach reflection (1.8-2.6x) +
// Huygens shortest 3D detour wrap-around (left/right/roof) + acoustic shadow reconnection.
PhonkObbDiff phonkEvalObbDiffraction(float3 p, float3 blastOrigin, float front, float width, float age,
                                     float3 blastWorldCenter, float radius, constant PhonkObstacleBuffer &obs) {
    PhonkObbDiff res = {0.f, 1.f, 0.f, 0.f, 0.f, 1.f, float3(0.f)};
    uint count = min(obs.count, 8u);
    if (count == 0u) return res;
    float invR = 1.f / max(radius, 1.e-3f);
    float safeW = max(width, 1.5f * invR);
    float machNorm = saturate(1.f - age * .35f);

    for (uint k = 0u; k < count; ++k) {
        float3 cN = (obs.centerYaw[k].xyz - blastWorldCenter) * invR;
        float3 h = max(obs.halfExt[k].xyz * invR, float3(1.e-4f));
        float yaw = obs.centerYaw[k].w;
        float cy = cos(yaw), sy = sin(yaw);

        float3 pL = phonkRotYWorldToLocal(p - cN, cy, sy);
        float3 oL = phonkRotYWorldToLocal(blastOrigin - cN, cy, sy);
        float3 nL;
        float sd = phonkBoxSdfLocal(pL, h, nL);
        if (sd < 0.f) {
            res.insideMask = min(res.insideMask, smoothstep(-.25f * invR, 0.f, sd));
        }

        // Exact 3D ray-slab intersection of segment oL -> pL against [-h, +h]
        float3 seg = pL - oL;
        float segLen = length(seg);
        if (segLen < 1.e-5f) continue;
        float3 safeSeg = select(seg, select(float3(-1.e-6f), float3(1.e-6f), seg >= 0.f), abs(seg) < 1.e-6f);
        float3 tA = (-h - oL) / safeSeg;
        float3 tB = ( h - oL) / safeSeg;
        float3 tMinV = min(tA, tB);
        float3 tMaxV = max(tA, tB);
        float tEnter = max(max(tMinV.x, tMinV.y), tMinV.z);
        float tExit  = min(min(tMaxV.x, tMaxV.y), tMaxV.z);
        bool leeward = (tEnter > 0.f) && (tExit < 1.f) && (tEnter < tExit);

        if (leeward && sd >= 0.f) {
            // Huygens minimum 3D detour path around left, right, and roof edges
            float3 midL = mix(oL, pL, .5f * (tEnter + tExit));
            float2 dirXZ = seg.xz;
            float dXZ = length(dirXZ);
            float2 latXZ = dXZ > 1.e-5f ? float2(-dirXZ.y / dXZ, dirXZ.x / dXZ) : float2(1.f, 0.f);
            float3 eLeft, eRight;
            if (abs(latXZ.x) >= abs(latXZ.y)) {
                float sx = latXZ.x >= 0.f ? h.x : -h.x;
                float cz = clamp(midL.z, -h.z, h.z);
                eLeft  = float3( sx, clamp(midL.y, -h.y, h.y), cz);
                eRight = float3(-sx, clamp(midL.y, -h.y, h.y), cz);
            } else {
                float sz = latXZ.y >= 0.f ? h.z : -h.z;
                float cx = clamp(midL.x, -h.x, h.x);
                eLeft  = float3(cx, clamp(midL.y, -h.y, h.y),  sz);
                eRight = float3(cx, clamp(midL.y, -h.y, h.y), -sz);
            }
            float3 eTop = float3(clamp(midL.x, -h.x, h.x), h.y, clamp(midL.z, -h.z, h.z));

            float dL = length(eLeft - oL) + length(pL - eLeft);
            float dR = length(eRight - oL) + length(pL - eRight);
            float dT = length(eTop - oL) + length(pL - eTop);
            float dBest = min(min(dL, dR), dT);
            float3 bestEdge = (dT <= dL && dT <= dR) ? eTop : (dL <= dR ? eLeft : eRight);

            float lag = max(0.f, dBest - segLen);
            float trans = 1.f / (1.f + 1.85f * sqrt(lag / safeW));
            res.lag = max(res.lag, lag);
            res.transmission = min(res.transmission, clamp(trans, .20f, 1.f));

            // Diffraction shear lip where creeping wave bends over edge
            float edgeProx = exp(-pow(length(pL - bestEdge) / max(safeW * 1.15f + min(h.x, h.z) * .5f, .04f), 2.f));
            float lipEnv = exp(-pow(lag / max(safeW * 1.4f, .05f), 2.f)) * smoothstep(0.f, .04f * safeW, lag);
            res.lip = max(res.lip, saturate(max(edgeProx * .85f, lipEnv * .75f)));
            float3 curlL = phonkSafeNorm(bestEdge - pL, float3(0.f, -1.f, 0.f));
            res.bendCurl += phonkRotYLocalToWorld(curlL, cy, sy) * res.lip * .72f;
        } else if (sd >= 0.f) {
            // Windward Mach reflection (1.8x..2.6x pressure boost + backward reflected crescent)
            float3 pFaceL = clamp(pL, -h, h);
            float3 toBlastL = oL - pFaceL;
            float distFace = length(toBlastL);
            if (distFace > 1.e-4f) {
                float cosInc = dot(nL, toBlastL / distFace);
                if (cosInc > .08f) {
                    float rRefl = distFace + sd;
                    float mBoost = pow(saturate(cosInc), 1.4f) * (.85f + .75f * machNorm);
                    float faceReach = smoothstep(distFace - safeW * .90f, distFace + safeW * .15f, front);
                    float reflFade = 1.f - smoothstep(distFace + safeW * 3.8f, distFace + safeW * 8.5f, front);
                    float wallProx = exp(-pow(sd / max(safeW * 1.35f, .04f), 2.f));
                    float reflDelta = (rRefl - front) / max(safeW * .58f, .03f);
                    float crest = exp(-reflDelta * reflDelta) * smoothstep(distFace - safeW * .35f, distFace + safeW * .25f, front);
                    float boost = mBoost * max(wallProx * .95f, crest) * faceReach * reflFade;
                    res.reflectionBoost = max(res.reflectionBoost, boost);
                    res.reflCrest = max(res.reflCrest, crest * pow(saturate(cosInc), 1.2f) * faceReach * reflFade);
                }
            }
        }
    }
    return res;
}

struct PhonkObbSmokeMod {
    float3 samplePoint; // Displaced lookup coordinate (windward curl-up + lateral wrap + leeward roof eddy)
    float densityScale; // Hard solid exclusion * windward pileup * leeward eddy pocket attenuation
};

// Volumetric smoke / base-surge 3D OBB solid exclusion, windward curl-up over walls, and leeward eddy pocket.
PhonkObbSmokeMod phonkEvalObbSmokeDeflect(float3 p, float3 blastOrigin, float3 blastWorldCenter, float radius,
                                          constant PhonkObstacleBuffer &obs) {
    PhonkObbSmokeMod out = {p, 1.f};
    uint count = min(obs.count, 8u);
    if (count == 0u) return out;
    float invR = 1.f / max(radius, 1.e-3f);
    float3 radialOut = phonkSafeNorm(float3(p.x - blastOrigin.x, 0.f, p.z - blastOrigin.z), float3(1.f, 0.f, 0.f));

    for (uint k = 0u; k < count; ++k) {
        float3 cN = (obs.centerYaw[k].xyz - blastWorldCenter) * invR;
        float3 h = max(obs.halfExt[k].xyz * invR, float3(1.e-4f));
        float obsTopY = cN.y + h.y;
        if (p.y > obsTopY + 16.f * invR) continue;

        float yaw = obs.centerYaw[k].w;
        float cy = cos(yaw), sy = sin(yaw);
        float3 pL = phonkRotYWorldToLocal(p - cN, cy, sy);
        float3 oL = phonkRotYWorldToLocal(blastOrigin - cN, cy, sy);
        float3 nL;
        float sd = phonkBoxSdfLocal(pL, h, nL);
        float sdM = sd * radius;

        // 1) Hard solid SDF exclusion: zero smoke clipping inside walls/bunkers/containers/cliffs/hulls
        float excl = smoothstep(-.10f, .35f, sdM);
        out.densityScale *= excl;
        if (out.densityScale <= 1.e-4f) return out;

        float3 nW = phonkRotYLocalToWorld(nL, cy, sy);

        // 2) Exact ray-slab leeward shadow check for turbulent eddy pocket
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
            float eddy = mix(.28f, .92f, smoothstep(0.f, max(2.2f * obsHeight, 1.e-3f), distBehind));
            out.densityScale *= eddy;
            // Roof-edge shear vortex curl tumbling into leeward pocket
            float roofBand = exp(-pow((pL.y - h.y) / max(h.y * .45f, 2.f * invR), 2.f))
                           * (1.f - smoothstep(0.f, max(2.2f * obsHeight, 1.e-3f), distBehind));
            out.samplePoint.y -= roofBand * min(h.y * .32f, 4.f * invR);
        } else {
            // 3) Windward curl-up over walls, roof-crest spillover & lateral wrap
            float windwardDot = -dot(radialOut, nW);
            float influenceM = max(10.f, min(obs.halfExt[k].y * 1.15f, 18.f));
            if (sdM < influenceM && windwardDot > .15f) {
                float prox = (1.f - smoothstep(0.f, influenceM, sdM)) * saturate((windwardDot - .15f) / .85f);
                // Pull lookup coordinate downward so rolling base-surge density climbs UP & OVER the wall crest!
                float lift = prox * min(h.y * 1.25f, .50f);
                out.samplePoint.y -= lift;
                // Lateral wrap around the nearer side edge
                float3 tangW = phonkSafeNorm(radialOut - nW * dot(radialOut, nW), float3(0.f, 1.f, 0.f));
                out.samplePoint -= tangW * (prox * min(min(h.x, h.z) * .55f, .24f));
                // Compression pile-up along windward face
                out.densityScale *= (1.f + .45f * prox);
            } else if (sdM < influenceM && pL.y > h.y) {
                // Deflected plume spilling over the roof crest above the wall top
                float roofProx = (1.f - smoothstep(0.f, influenceM, sdM)) * smoothstep(0.f, .25f * h.y + 1.e-4f, pL.y - h.y);
                out.samplePoint.y -= roofProx * min(h.y * .95f, .38f);
                out.densityScale *= (1.f + .28f * roofProx);
            }
        }
    }
    return out;
}
)MSL";

inline constexpr const char *phonkNuclearFieldMSL = R"MSL(
// Height-dependent atmospheric wind advection & shear (monotonic in y for exact AABB).
float2 phonkNuclearWindOffset(float y, float safeAge, float2 windNorm, bool isAir) {
    float hEff = isAir ? max(y + 1.2f, 0.f) : max(y, 0.f);
    float shelter = isAir ? 1.f : smoothstep(-.18f, .14f, y);
    float shear = isAir
        ? (.34f + .42f * pow(max(hEff + .08f, 1.e-4f), .65f))
        : ((.12f + .56f * pow(max(hEff + .03f, 1.e-4f), .74f)) * shelter);
    return windNorm * (.24f * pow(max(safeAge, 1.e-4f), 1.08f) * shear);
}

// Locked stratified nuclear climb (MASTER-ABSOLUTE-SPEC C5)
inline float phonkNuclearStemHeight(float safeAge, float varZ) {
    return .24f + (.92f + varZ * .10f) * pow(safeAge, .62f) / (1.f + .12f * safeAge);
}

inline float phonkNuclearCapSpread(float safeAge, float growth, float varW) {
    return .20f + growth * (.94f + varW * .12f) + .19f * pow(safeAge, .86f);
}

float phonkLandSurgeRadius(float age, float growth) {
    float safeAge = max(age, .001f);
    return .42f + .76f * growth + .24f * pow(safeAge, .62f);
}

float phonkLandSurgeMask(float3 sourcePoint, float age, float growth, float localFloorY) {
    float safeAge = max(age, .001f);
    float localY = sourcePoint.y - localFloorY;
    float spread = phonkLandSurgeRadius(safeAge, growth);
    float radial = length(sourcePoint.xz);
    float rNorm = radial / max(spread, .15f);
    float noseLift = .14f + .16f * smoothstep(.38f, .88f, rNorm) * (1.f - smoothstep(.88f, 1.12f, rNorm));
    float envH = mix(.22f, .34f, smoothstep(.25f, .85f, rNorm)) + noseLift * .35f;
    float horizontal = (1.f - smoothstep(.76f, 1.06f, rNorm)) * smoothstep(.04f, .24f, rNorm);
    float vertical = smoothstep(-.05f, .045f, localY) * (1.f - smoothstep(envH * .36f, envH, localY));
    float life = smoothstep(.02f, .18f, safeAge) * (1.f - smoothstep(2.4f, 8.2f, safeAge));
    return horizontal * vertical * life;
}

float phonkContactVeil(float3 sourcePoint, float age, float growth, float surface, float localFloorY) {
    if (surface < .5f) return 0.f;
    bool water = surface < 1.5f;
    if (!water) return phonkLandSurgeMask(sourcePoint, age, growth, localFloorY);
    float localY = sourcePoint.y - localFloorY;
    float spread = .24f + .26f * growth;
    float horizontal = 1.f - smoothstep(.18f * spread, spread, length(sourcePoint.xz));
    float vertical = smoothstep(-.04f, .045f, localY) * (1.f - smoothstep(.08f, .36f, localY));
    return horizontal * vertical * (1.f - smoothstep(.85f, 3.8f, age));
}

float phonkSoftUnion(float a, float b, float softness) {
    float blend = saturate(.5f + .5f * (b - a) / max(softness, 1.e-4f));
    return mix(b, a, blend) - softness * blend * (1.f - blend);
}

// Returns float4(density, thermalTemp, folds, condMask)
// condMask isolates luminous silver-white Wilson dome & twin condensation collars across Sea, Land & Air.
float4 phonkNuclearField(float3 pRaw, float age, float4 variant, float smokeSurface, float stemFloor,
                         float2 windNorm, float craterNorm, float3 blastWorldCenter, float radius,
                         constant PhonkObstacleBuffer &obs, texture3d<float> noise) {
    bool isAir = smokeSurface < .5f;
    bool isWater = smokeSurface >= .5f && smokeSurface < 1.5f;
    bool isLand = smokeSurface >= 1.5f;

    float3 blastO = float3(0.f, isAir ? 0.f : stemFloor, 0.f);
    PhonkObbSmokeMod smod = phonkEvalObbSmokeDeflect(pRaw, blastO, blastWorldCenter, radius, obs);
    if (smod.densityScale <= 1.e-4f) return float4(0.f);

    float3 q = smod.samplePoint;
    const float3 contactPoint = q;
    float safeAge = max(age, .001f);
    float growth = 1.f - exp(-safeAge * (1.35f + variant.y * .30f));
    float height = phonkNuclearStemHeight(safeAge, variant.z);
    float spread = phonkNuclearCapSpread(safeAge, growth, variant.w);

    float2 windShift = phonkNuclearWindOffset(q.y - stemFloor, safeAge, windNorm, isAir);
    q.xz -= windShift + float2(variant.y - .5f, variant.z - .5f) * min(safeAge, 6.f) * .022f;
    q.xz *= float2(.92f + variant.x * .16f, 1.08f - variant.x * .16f);

    float radial = length(q.xz), capY = q.y - height;
    float rollRadius = spread * .68f;
    float2 roll = float2(radial - rollRadius, capY);
    float capMask = smoothstep(-.05f, .30f, capY + spread * .30f);
    float rollWeight = capMask * exp(-dot(roll, roll) / max(spread * spread * .26f, .06f));
    float riseDrift = height * .48f + safeAge * (.18f + variant.w * .05f);
    float3 flow = float3(q.x, q.y - riseDrift, q.z);
    float turn = safeAge * .42f + .32f * (1.f - exp(-safeAge * .9f));
    float2 rolled = float2(cos(turn) * roll.x - sin(turn) * roll.y, sin(turn) * roll.x + cos(turn) * roll.y);
    float2 safeXZ = radial > 1.e-4f ? (q.xz / radial) : float2(1.f, 0.f);
    flow.y += rollWeight * (rolled.y - roll.y) * .24f;
    flow.xz += safeXZ * (rollWeight * ((rolled.x - roll.x) * .24f - growth * .16f));

    float3 identity = (variant.xyz - .5f) * 31.f;
    float coarse = phonkNuclearNoise(flow * 5.0f + float3(8, 0, 3) + identity, noise);
    float medium = phonkNuclearNoise(flow * 11.2f + float3(1, 7, 11) + identity, noise);
    float fine = phonkNuclearNoise(flow * 25.5f + float3(13, 2, 5) + identity, noise);
    float extraFine = phonkNuclearNoise(flow * 52.f + float3(5, 17, 9) + identity, noise);
    float churn = (coarse - .5f) * .42f + (medium - .5f) * .32f + (fine - .5f) * .18f + (extraFine - .5f) * .08f;

    float2 axis = q.xz / max(radial, .001f);
    float2 axis2 = float2(axis.x * axis.x - axis.y * axis.y, 2.f * axis.x * axis.y);
    float2 axis4 = float2(axis2.x * axis2.x - axis2.y * axis2.y, 2.f * axis2.x * axis2.y);
    float2 axis8 = float2(axis4.x * axis4.x - axis4.y * axis4.y, 2.f * axis4.x * axis4.y);
    float2 axis9 = float2(axis8.x * axis.x - axis8.y * axis.y, axis8.x * axis.y + axis8.y * axis.x);
    float2 axis13 = float2(axis9.x * axis4.x - axis9.y * axis4.y, axis9.x * axis4.y + axis9.y * axis4.x);
    float lobes = dot(axis9, float2(variant.y - .5f, variant.z - .5f) * .22f)
                + dot(axis13, float2(variant.w - .5f, variant.x - .5f) * .13f);
    float broad = dot(axis, float2(variant.z - .5f, variant.w - .5f) * .22f)
                + dot(axis2, float2(variant.x - .5f, variant.y - .5f) * .20f);

    float anvilFlat = 1.f - .18f * smoothstep(2.4f, 6.2f, safeAge);
    float crownH = (.14f + growth * (.38f + variant.z * .12f) + .04f * pow(safeAge, .70f)) * anvilFlat;
    float torusRadius = (.07f + growth * .34f + .03f * pow(safeAge, .75f)) * (1.f + lobes);
    float vortexTorus = length(float2(radial - rollRadius, capY + .06f * growth)) - torusRadius;
    float head = (length(float3(q.x / spread, capY / max(crownH, .05f), q.z / spread)) - 1.f - broad * growth) * spread;
    float airCloud = phonkSoftUnion(head, vortexTorus, .18f);
    float ball = length(q - float3(0, (isAir ? .18f : .35f) * growth, 0)) - (.06f + growth * .92f);
    float cloud = mix(ball, airCloud, smoothstep(.42f, 1.75f, safeAge));

    float craterBowl = isLand ? craterNorm * (1.f - smoothstep(.14f, .68f, radial)) : 0.f;
    float localFloorY = isAir ? -10.f : (stemFloor - craterBowl - (isLand && craterNorm > .001f ? .04f : 0.f));

    float stemErode = 1.f;
    float collarBand1 = 0.f, collarBand2 = 0.f;
    if (!isAir) {
        float together = smoothstep(.10f, 1.15f, safeAge);
        float pinch = smoothstep(1.85f, 5.40f, safeAge);
        float crownY = mix(stemFloor + .24f + .16f * growth, height, together);
        float throatFloor = isLand ? (stemFloor - (craterNorm > .001f ? max(.24f, craterNorm + .10f) : .03f)) : (stemFloor - .04f);
        float wakeBottom = mix(throatFloor, stemFloor + max(.08f, (crownY - stemFloor) * .36f), pinch);
        float wakeT = saturate((q.y - wakeBottom) / max(crownY - wakeBottom, .14f));
        float skirtFlare = (1.f - smoothstep(0.f, isWater ? .36f : .28f, max(q.y - stemFloor, 0.f))) * (isWater ? .18f : .14f) * (1.f - pinch * .82f);
        float stemProfile = mix(1.f - .12f * sin(wakeT * 3.14159f), .38f + .62f * pow(max(wakeT, 1.e-4f), .85f), pinch);
        float wakeR = (.20f + .07f * growth * wakeT) * stemProfile + skirtFlare;
        float2 wakeAxis = float2(sin(q.y * 3.0f - safeAge * .32f + variant.y * 6.28f), cos(q.y * 3.8f - safeAge * .26f + variant.z * 6.28f)) * (.052f + .038f * pinch) * growth;
        float wake = max(length(q.xz - wakeAxis) - wakeR, max(wakeBottom - q.y, q.y - crownY));
        float rising = phonkSoftUnion(airCloud, wake, .24f);
        cloud = mix(ball, rising, smoothstep(.15f, .95f, safeAge));
        float lowerStemBand = smoothstep(wakeBottom - .08f, wakeBottom + .14f, q.y) * (1.f - smoothstep(crownY - .52f, crownY - .10f, q.y));
        stemErode = 1.f - pinch * lowerStemBand * (1.f - smoothstep(0.f, .65f, wakeT)) * (.48f + .52f * (1.f - coarse));

        // Twin stem condensation collars (Sea & Land)
        float collarFade = smoothstep(.35f, 1.25f, safeAge) * (1.f - smoothstep(2.8f, 6.2f, safeAge));
        collarBand1 = exp(-pow((q.y - (stemFloor + (height - stemFloor) * .36f + .12f)) / .14f, 2.f))
                    * smoothstep(.14f, .36f, radial) * (1.f - smoothstep(.36f, .76f, radial)) * collarFade;
        collarBand2 = exp(-pow((q.y - (stemFloor + (height - stemFloor) * .64f + .06f)) / .18f, 2.f))
                    * smoothstep(.16f, .40f, radial) * (1.f - smoothstep(.40f, .82f, radial)) * collarFade;
    } else {
        // Airburst equatorial condensation collar below rising toroidal cap
        float collarFade = smoothstep(.30f, 1.15f, safeAge) * (1.f - smoothstep(2.6f, 5.8f, safeAge));
        collarBand1 = exp(-pow((capY + crownH * .72f) / .14f, 2.f))
                    * smoothstep(spread * .22f, spread * .52f, radial)
                    * (1.f - smoothstep(spread * .62f, spread * 1.04f, radial)) * collarFade;
    }

    // Luminous silver-white Wilson condensation dome cap across Sea, Land & Air
    float wY = capY - (crownH * .94f + .08f);
    float wR = radial / max(spread * .96f, .16f);
    float wilsonFade = smoothstep(.35f, 1.25f, safeAge) * (1.f - smoothstep(3.8f, 7.8f, safeAge));
    float wilsonBand = exp(-pow(wY / .085f, 2.f)) * (1.f - smoothstep(.62f, 1.08f, wR)) * wilsonFade;

    float disperse = 1.f - smoothstep(5.0f, 9.5f, safeAge);
    float erode = 1.f - disperse;
    float billow = coarse * .24f + medium * .40f + fine * .24f + extraFine * .12f;
    float knotStrength = saturate((coarse * .46f + medium * .36f + fine * .18f - .30f) / .40f);
    float outerThin = saturate(smoothstep(-.38f, .08f, cloud + churn * .55f));
    float shredNoise = (1.f - knotStrength) + (1.f - extraFine) * .18f;
    float turbErode = erode * (.18f + .48f * shredNoise + .22f * outerThin);
    float edgeSoftness = mix(.14f, .28f, saturate(safeAge * .18f));
    float density = 1.f - smoothstep(-edgeSoftness, .11f, cloud + churn + turbErode);
    float threshLo = mix(.16f, .52f, pow(max(erode, 0.f), 1.25f)) + outerThin * erode * .06f;
    float threshHi = mix(.74f, .72f, erode);
    float wispMask = smoothstep(threshLo, max(threshLo + .14f, threshHi), billow + (medium - .5f) * .16f * erode);
    density *= (wispMask * mix(1.15f, 1.32f, erode) + .12f * disperse) * saturate(stemErode);

    float condTex = smoothstep(.24f, .74f, billow);
    float wilsonDens = wilsonBand * condTex * (isWater ? .95f : (isAir ? .82f : .68f)) * (1.f - erode * .65f);
    float collarDens = max(collarBand1, collarBand2 * .85f) * condTex * (isWater ? 1.15f : .85f) * (1.f - erode * .75f);
    float condDens = max(wilsonDens, collarDens);

    if (!isAir) {
        float localBase = contactPoint.y - localFloorY;
        float surgeFade = isLand ? (1.f - smoothstep(4.2f, 9.0f, safeAge)) : (1.f - smoothstep(2.8f, 6.8f, safeAge));
        float veil = phonkContactVeil(contactPoint, safeAge, growth, smokeSurface, localFloorY);
        if (isLand) {
            float skirtTurb = smoothstep(mix(.18f, .48f, erode), .76f, coarse * .48f + medium * .34f + fine * .18f);
            density = max(density, veil * (.78f + 1.05f * skirtTurb) * surgeFade);
        } else {
            density = max(density, .65f * surgeFade * veil);
        }
        density *= smoothstep(-.055f, .065f, localBase + (coarse - .5f) * .075f);
    }

    float baseBeforeCond = density;
    density = max(density, condDens);
    float condMask = saturate(condDens / max(density + baseBeforeCond * .45f + 1.e-4f, 1.e-4f));

    density *= smoothstep(0.f, .06f, safeAge) * pow(saturate(disperse), 1.25f) * smod.densityScale;

    float core = 1.f - smoothstep(-.32f, .025f, cloud + churn * .45f);
    float innerCrevice = 1.f - smoothstep(.18f, .54f, billow);
    float heat = 2.6f * exp(-age * (.82f + variant.w * .15f)) * core * (.45f + .55f * innerCrevice + .25f * coarse);
    if (!isAir) {
        float ember = smoothstep(.28f, .73f, coarse * .39f + medium * .40f + fine * .21f);
        float warmBase = 1.f - smoothstep(.35f, 1.2f, q.y - stemFloor);
        heat *= .45f + .33f * ember + .18f * warmBase * (1.f - smoothstep(.14f, .62f, age));
    }
    heat *= (1.f - condMask * .92f) * saturate(smod.densityScale);

    float folds = (medium - coarse) * .38f + (fine - medium) * .54f + (extraFine - fine) * .25f;
    return float4(density, heat, folds, condMask);
}
)MSL";

inline constexpr const char *phonkNuclearOpticsMSL = R"MSL(
// Smooth non-binary 8-tap dual-ring depth probe (zero mast scanline striping)
float phonkProbeStop(int2 location, int2 delta, int2 dSize, float2 dScale, bool reverseZ, float radius,
                     constant PhonkNuclearUniforms &u, depth2d<float, access::read> depth) {
    uint2 p = uint2(clamp(location + delta, int2(0), dSize - 1));
    float d = depth.read(p);
    bool h = reverseZ ? d > 0.f : d < 1.f;
    if (!h) return 1.e8f;
    float2 px = (float2(p) + .5f) / max(dScale, float2(1.e-4f));
    return max(0.f, length(phonkNuclearUnproject(px, d, u) - u.eye.xyz)) / radius;
}

void phonkEvalProbeRing8(int2 location, int2 dSize, float2 dScale, bool reverseZ, float radius,
                         constant PhonkNuclearUniforms &u, depth2d<float, access::read> depth,
                         thread float outerStops[8], thread float innerStops[8]) {
    float outerPx = clamp(min(u.viewport.z, u.viewport.w) * .018f, 5.f, 12.f);
    float innerPx = max(2.f, outerPx * .42f);
    constexpr float2 dirs[8] = {
        float2( 1.f, 0.f), float2( .70710678f,  .70710678f),
        float2( 0.f, 1.f), float2(-.70710678f,  .70710678f),
        float2(-1.f, 0.f), float2(-.70710678f, -.70710678f),
        float2( 0.f,-1.f), float2( .70710678f, -.70710678f)
    };
    for (uint i = 0u; i < 8u; ++i) {
        int2 dOut = int2(round(dirs[i] * dScale * outerPx));
        int2 dIn  = int2(round(dirs[i] * dScale * innerPx));
        outerStops[i] = phonkProbeStop(location, dOut, dSize, dScale, reverseZ, radius, u, depth);
        innerStops[i] = phonkProbeStop(location, dIn,  dSize, dScale, reverseZ, radius, u, depth);
    }
}

void phonkSummarizeProbe8(float distNorm, float width, thread const float outerStops[8], thread const float innerStops[8],
                          thread float &edgeWrap, thread float &silhouetteLip, thread float2 &wrapDir) {
    float tolO = max(.06f * width, .018f);
    float tolI = max(.045f * width, .014f);
    float oSum = 0.f, iSum = 0.f;
    float2 openDir = float2(0.f);
    constexpr float2 dirs[8] = {
        float2( 1.f, 0.f), float2( .70710678f,  .70710678f),
        float2( 0.f, 1.f), float2(-.70710678f,  .70710678f),
        float2(-1.f, 0.f), float2(-.70710678f, -.70710678f),
        float2( 0.f,-1.f), float2( .70710678f, -.70710678f)
    };
    for (uint i = 0u; i < 8u; ++i) {
        // Smooth non-binary occlusion weight (eliminates binary step banding across thin poles)
        float bO = 1.f - smoothstep(distNorm - tolO * 1.6f, distNorm - tolO * .25f, outerStops[i]);
        float bI = 1.f - smoothstep(distNorm - tolI * 1.6f, distNorm - tolI * .25f, innerStops[i]);
        oSum += bO;
        iSum += bI;
        openDir += dirs[i] * ((1.f - bI) * .65f + (1.f - bO) * .35f);
    }
    float oFrac = oSum * .125f, iFrac = iSum * .125f;
    edgeWrap = oFrac * .55f + iFrac * .45f;
    silhouetteLip = saturate(max(4.f * iFrac * (1.f - iFrac) * 1.05f, 4.f * oFrac * (1.f - oFrac) * .85f));
    float l = length(openDir);
    wrapDir = l > 1.e-4f ? (openDir / l) : float2(0.f);
}

// Friedlander N-wave double-gradient profile (compression crest + negative rarefaction trough)
void phonkEvalFriedlanderNWave(float uParam, float relSigma, float negBoost,
                               thread float &signedWave, thread float &envAmp,
                               thread float &crestBright, thread float &crestDark) {
    float dIn = (1.f - uParam) / max(relSigma, .036f);
    if (dIn < 0.f) {
        float qOut = dIn / .34f;
        float rise = exp(-qOut * qOut);
        signedWave = rise;
        envAmp = rise;
        crestBright = exp(-pow((dIn + .08f) / .24f, 2.f));
        crestDark = 0.f;
    } else {
        float tau = dIn / .88f;
        float rawFried = (1.f - tau) * exp(-.72f * tau);
        float negGain = mix(1.f, negBoost, smoothstep(0.f, .18f, -rawFried));
        float joined = mix(rawFried * negGain, 1.f, exp(-tau * 7.8f));
        float innerFade = (1.f - smoothstep(1.15f, 4.6f, tau)) * smoothstep(.06f, .44f, uParam);
        signedWave = joined * innerFade;
        envAmp = abs(signedWave);
        crestBright = exp(-pow(dIn / .28f, 2.f));
        crestDark = exp(-pow((dIn - .56f) / .42f, 2.f)) * smoothstep(0.f, .28f, dIn) * smoothstep(.08f, .40f, uParam);
    }
}

struct PhonkPressureFieldSample { float4 normalDensity; float dustWeight; float machBoost; };

PhonkPressureFieldSample phonkPressureField(float3 p, float3 ray, float front, float width, float age, float4 variation,
                                            float smokeSurface, float stemFloor, float terrainClearance,
                                            float edgeWrap, float silLip, PhonkObbDiff obsD, texture3d<float> noise) {
    if (obsD.insideMask <= 1.e-3f) return {float4(0), 0.f, 0.f};
    bool onWaterPlane = smokeSurface > .5f && smokeSurface < 1.5f;
    bool onLand = smokeSurface > 1.5f;
    float localY = (onWaterPlane || onLand) ? (p.y - stemFloor) : p.y;
    if ((onWaterPlane || onLand) && localY < -.10f * width) return {float4(0), 0.f, 0.f};
    float3 domeVec = float3(p.x, max(localY, onWaterPlane ? 0.f : localY), p.z);
    float domeDist = length(domeVec);
    float3 domeDir = domeDist > 1.e-4f ? domeVec / domeDist : float3(0, 1, 0);

    float humidity = phonkNuclearNoise(domeDir * (4.f + variation.w * 4.f) + variation.xyz * 11.f, noise);
    float microWarp = (humidity - .5f) * .055f;
    float diffractLag = -.22f * width * edgeWrap - obsD.lag;
    float perturbedFront = max(.02f * width, front + diffractLag + width * microWarp);
    float rDome = (domeDist - perturbedFront) / width;
    float domeMask = onWaterPlane ? smoothstep(-.01f, .18f, localY / width) : (onLand ? smoothstep(-.02f, .14f, localY / width) : 1.f);

    float absCos = abs(dot(domeDir, ray));
    float fresnel = pow(1.f - absCos, 2.2f);
    float leadRim = exp(-pow(rDome * 3.6f, 2.f)) * (.14f + .86f * fresnel);

    // Secondary crisp windward Mach reflection crescent bouncing off obstacle faces (1.8x-2.6x)
    float machAmp = 1.f + obsD.reflectionBoost;
    float reflShell = obsD.reflCrest * (.48f + .52f * fresnel) * 1.15f;

    float wakeBand = smoothstep(-1.05f, -.20f, rDome) * (1.f - smoothstep(-.06f, .14f, rDome));
    float strataCoord = (localY / max(front, .25f)) * (6.f + variation.x * 4.f) + variation.y * 6.f - age * .12f + 2.f * (humidity - .5f);
    float altBands = .55f + .45f * sin(strataCoord);
    float3 flow = float3(p.x * 1.15f, localY * 4.4f, p.z * 1.15f) / max(width * 2.5f, .2f) + variation.xyz * 7.f;
    float silky = phonkNuclearNoise(flow, noise) * .65f + phonkNuclearNoise(flow * 2.2f, noise) * .35f;
    float vaporVeil = wakeBand * altBands * smoothstep(.28f, .72f, silky) * (.18f + .82f * fresnel) * .64f;

    float terrainHug = (terrainClearance < width * 1.15f) ? exp(-max(0.f, terrainClearance) / max(.30f * width, 1.e-4f)) * (onLand ? .55f : .22f) : 0.f;
    float lipTot = saturate(max(obsD.lip, silLip * .85f));
    float obstacleAtten = (1.f - .42f * edgeWrap) * obsD.transmission * (1.f + .48f * lipTot) * machAmp;
    float mist = smoothstep(.31f, .69f, mix(humidity, silky, .35f));
    float domeDensity = max(max(leadRim * (.09f + 1.03f * mist), vaporVeil), reflShell) * domeMask * (onWaterPlane ? .78f : 1.f) * (1.f + terrainHug) * obstacleAtten;

    float radial = length(p.xz);
    float ringDensity = 0.f;
    float dustWeight = 0.f;
    float3 ringNormal = domeDir;
    if (onWaterPlane && localY < width * .62f) {
        float collarBand = exp(-pow((radial - perturbedFront) / (width * .36f), 2.f));
        float collarTex = smoothstep(.24f, .76f, phonkNuclearNoise(float3(p.x * 3.2f, localY * 5.f, p.z * 3.2f) / max(width, .1f) + variation.xyz * 9.f, noise));
        ringDensity = max(collarBand, obsD.reflCrest * .85f) * (1.f - smoothstep(.01f, .48f * width, localY)) * smoothstep(-.008f, .05f, localY)
                    * collarTex * (.25f + .78f * mist) * obsD.transmission * machAmp;
        float2 axis = p.xz / max(radial, .001f);
        ringNormal = phonkSafeNorm(float3(axis.x * .85f, .52f, axis.y * .85f) + obsD.bendCurl * .35f, domeDir);
    } else if (onLand && localY < width * .85f) {
        float q = (radial - perturbedFront) / max(width * .44f, 1.e-4f);
        float wakeQ = (radial - (perturbedFront - width * .42f)) / max(width * .68f, 1.e-4f);
        float wall = exp(-q * q * 2.4f);
        float wake = radial < perturbedFront ? exp(-wakeQ * wakeQ) : exp(-q * q * 4.0f);
        float dustBand = max(max(wall * .88f, wake * .98f), obsD.reflCrest * .95f);
        float liftH = width * (.34f + .36f * wake + .25f * obsD.reflectionBoost);
        float ringTex = smoothstep(.18f, .78f, phonkNuclearNoise(float3(p.x * 2.6f, localY * 4.0f, p.z * 2.6f) / max(width, .1f) + variation.xyz * 9.f, noise));
        ringDensity = dustBand * (1.f - smoothstep(.01f, liftH, localY)) * smoothstep(-.025f, .05f, localY)
                    * ringTex * (.44f + .68f * mist) * .76f * obsD.transmission * machAmp;
        float2 axis = p.xz / max(radial, .001f);
        ringNormal = phonkSafeNorm(float3(axis.x * .78f, .62f, axis.y * .78f) + obsD.bendCurl * .35f, domeDir);
        dustWeight = saturate(ringDensity / (ringDensity + domeDensity * .65f + 1.e-5f));
    }

    float density = max(domeDensity, ringDensity) * obsD.insideMask;
    if (density <= .001f) return {float4(0), 0.f, 0.f};
    float ringWeight = ringDensity / (ringDensity + domeDensity + 1.e-5f);
    float3 normal = phonkSafeNorm(mix(domeDir, ringNormal, ringWeight), domeDir);
    return {float4(normal, density), dustWeight, obsD.reflectionBoost};
}

float2 phonkPressureSphere(float3 origin, float3 ray, float radius) {
    float b = dot(origin, ray), c = dot(origin, origin) - radius * radius;
    float discriminant = b * b - c;
    if (discriminant < 0.f) return float2(1, -1);
    float root = sqrt(discriminant);
    return float2(-b - root, -b + root);
}

struct PhonkPressureSample { float4 haze, bend; float machPeak; };

PhonkPressureSample phonkPressureVolume(float3 origin, float3 ray, float stop, float front, float width, float age,
                                        float4 variation, float smokeSurface, float stemFloor, bool fast,
                                        float jitter, thread const float outerStops[8], thread const float innerStops[8],
                                        bool haveProbe, float3 light, float3 blastWorldCenter, float radius,
                                        constant PhonkObstacleBuffer &obs, texture3d<float> noise) {
    bool onWaterPlane = smokeSurface > .5f && smokeSurface < 1.5f;
    bool onLand = smokeSurface > 1.5f;
    float3 domeCenter = float3(0, (onWaterPlane || onLand) ? stemFloor : 0.f, 0);
    float3 domeOrigin = origin - domeCenter;
    float outerR = front + width * .85f;
    float2 outer = phonkPressureSphere(domeOrigin, ray, outerR);
    float near = max(0.f, outer.x), far = min(stop, outer.y);
    if (onWaterPlane || onLand) {
        float floorY = stemFloor - .10f * width;
        if (abs(ray.y) < 1.e-7f) {
            if (origin.y < floorY) return {};
        } else {
            float tFloor = (floorY - origin.y) / ray.y;
            if (ray.y > 0.f) near = max(near, tFloor);
            else far = min(far, tFloor);
        }
    }
    if (far <= near) return {};

    // Skip hollow interior; when OBB obstacles are present, keep windward reflection region inside march span.
    float innerR = front - width * (onLand ? 1.55f : 1.15f);
    uint obsCount = min(obs.count, 8u);
    if (obsCount > 0u && innerR > 0.f) {
        float invR = 1.f / max(radius, 1.e-3f);
        for (uint k = 0u; k < obsCount; ++k) {
            float3 cN = (obs.centerYaw[k].xyz - blastWorldCenter) * invR - domeCenter;
            float obsRad = length(obs.halfExt[k].xyz * invR);
            innerR = min(innerR, max(0.f, length(cN) - obsRad - width * 1.6f));
        }
    }
    float2 inner = innerR > 0.f ? phonkPressureSphere(domeOrigin, ray, innerR) : float2(far, far);
    float2 ranges[2] = {float2(near, min(far, inner.x)), float2(max(near, inner.y), far)};
    if (inner.x > inner.y) { ranges[0] = float2(near, far); ranges[1] = float2(far, far); }

    float transmission = 1.f;
    float3 color = 0;
    float4 bend = 0;
    float machPeak = 0.f;
    const uint shellSteps = fast ? 4u : 10u; // 10-step IGN-jittered condensation shell (zero striping!)
    for (uint section = 0; section < 2; section++) {
        float step = max(0.f, ranges[section].y - ranges[section].x) / float(shellSteps);
        if (step <= 0.f) continue;
        for (uint i = 0; i < shellSteps; i++) {
            float distance = ranges[section].x + (float(i) + jitter) * step;
            float3 point = origin + ray * distance;
            float terrainClearance = stop < 1.e5f ? max(0.f, stop - distance) : 1.e5f;
            float edgeWrap = 0.f, silLip = 0.f;
            float2 wrapDir = float2(0.f);
            if (haveProbe) {
                phonkSummarizeProbe8(distance, width, outerStops, innerStops, edgeWrap, silLip, wrapDir);
            }
            PhonkObbDiff obsD = phonkEvalObbDiffraction(point, domeCenter, front, width, age, blastWorldCenter, radius, obs);
            PhonkPressureFieldSample sample = phonkPressureField(point, ray, front, width, age, variation, smokeSurface, stemFloor,
                                                                 terrainClearance, edgeWrap, silLip, obsD, noise);
            float4 field = sample.normalDensity;
            float alpha = 1.f - exp(-field.w * step / width * (onLand ? .48f : .46f));
            if (alpha > .0005f) {
                float3 normal = field.xyz;
                float shape = .52f + .48f * saturate(dot(normal, light) * .5f + .5f);
                float shadow = fast ? 0.f : phonkPressureField(point + light * width * .65f, ray, front, width, age, variation,
                                                               smokeSurface, stemFloor, terrainClearance, edgeWrap, silLip, obsD, noise).normalDensity.w;
                float lighting = (.42f + .64f * shape * exp(-shadow * .55f)) * (1.f + .45f * sample.machBoost);
                float waveAtten = (1.f - .42f * edgeWrap) * obsD.transmission * (1.f + sample.machBoost);
                float3 tint = onLand ? mix(float3(.82f, .81f, .79f), float3(.52f, .36f, .22f), sample.dustWeight)
                                     : (onWaterPlane ? float3(.82f, .90f, .98f) : float3(.88f, .92f, .98f));
                bend += transmission * alpha * waveAtten * float4(normal, distance);
                color += transmission * tint * lighting * alpha;
                machPeak = max(machPeak, sample.machBoost);
                transmission *= 1.f - alpha;
            }
        }
    }
    float alpha = 1.f - transmission;
    float capA = (onLand ? .34f : (onWaterPlane ? .28f : .18f)) * (1.f + .45f * machPeak);
    float limit = alpha > .001f ? rsqrt(1.f + (alpha / capA) * (alpha / capA)) : 0.f;
    return {float4(color, alpha) * limit, bend * limit, machPeak};
}

float phonkTapLinearDist(float2 tUv, float2 dSizeF, uint2 dMax, bool reverseZ,
                         constant PhonkNuclearUniforms &u, depth2d<float, access::read> depth) {
    uint2 at = min(uint2(tUv * dSizeF), dMax);
    float d = depth.read(at);
    bool h = reverseZ ? d > 0.f : d < 1.f;
    if (!h) return 1.e8f;
    float2 px = tUv * u.viewport.zw + u.viewport.xy;
    return max(0.f, length(phonkNuclearUnproject(px, d, u) - u.eye.xyz));
}

// Friedlander N-wave refraction + Physical Cauchy RGB dispersion (B > G > R, +/-7.2% crest-only)
// + linearized view-space depth foreground guards + shadowgraph doublet + Schlieren knife-edge + heat shimmer.
float4 phonkPressureComposite(float4 effect, float4 pressureBend, float hazeAlpha, float refractWeight,
                              float3 origin, float3 ray, float stop, float front, float width, float age,
                              float smokeSurface, float stemFloor, float2 windNorm, float4 variation,
                              thread const float outerStops[8], thread const float innerStops[8], bool haveProbe,
                              float2 pixel, constant PhonkNuclearUniforms &u, constant PhonkObstacleBuffer &obs,
                              depth2d<float, access::read> depth, texture3d<float> noise, texture2d<float> scene) {
    float radius = u.sourceRadius.w;
    bool isAir = smokeSurface < .5f;
    bool onWater = smokeSurface >= .5f && smokeSurface < 1.5f;
    bool onLand = smokeSurface >= 1.5f;
    float3 domeCenter = float3(0.f, isAir ? 0.f : stemFloor, 0.f);

    float2 dSizeF = float2(depth.get_width(), depth.get_height());
    uint2 dMax = uint2(depth.get_width() - 1, depth.get_height() - 1);
    float2 dScale = dSizeF / max(u.viewport.zw, float2(1.f));
    float2 uv = clamp((pixel - u.viewport.xy) / max(u.viewport.zw, float2(1.f)), float2(0.f), float2(1.f));
    bool reverseZ = u.depthConvention.x > .5f;
    float stopNorm = stop / radius;
    float maxJump = u.eye.w * radius * 8.f;
    float depthTol = max(.08f * u.eye.w * radius, .35f);

    float2 shockOffset = float2(0.f);
    float effRefract = 0.f;
    float waveDistM = 1.e8f;
    float crestBright = 0.f;
    float causticBias = 0.f;
    float3 schlierenSheen = float3(0.f);

    // 1) Analytical Friedlander N-wave optical dome + 3D OBB Mach reflection & Huygens diffraction
    if (refractWeight > .001f && front > .04f) {
        float3 dOrig = origin - domeCenter;
        float bDot = dot(dOrig, ray);
        float tClosest = max(0.f, -bDot);
        float rMin = length(dOrig + ray * tClosest);
        float outerOptR = front + width * 1.55f;

        if (rMin < outerOptR) {
            float insideSq = max(0.f, front * front - rMin * rMin);
            float tFront = max(0.f, -bDot - sqrt(insideSq));
            if (tFront < stopNorm) {
                float3 pSurf = origin + ray * tFront;
                float3 domeVec = pSurf - domeCenter;
                float surfLen = length(domeVec);
                float3 domeDir = surfLen > 1.e-4f ? (domeVec / surfLen) : float3(0.f, 1.f, 0.f);

                PhonkObbDiff obsD = phonkEvalObbDiffraction(pSurf, domeCenter, front, width, age, u.sourceRadius.xyz, radius, obs);
                float screenWrap = 0.f, screenLip = 0.f;
                float2 wrapDir = float2(0.f);
                if (haveProbe) phonkSummarizeProbe8(tFront, width, outerStops, innerStops, screenWrap, screenLip, wrapDir);

                float turb = phonkNuclearNoise(domeDir * 5.2f + variation.xyz * 9.f, noise);
                float rPerturbed = max(.05f, front + width * (turb - .5f) * .10f - obsD.lag - .24f * width * screenWrap);
                float uParam = rMin / rPerturbed;
                float relSigma = clamp(width / max(rPerturbed, .12f), .048f, .26f) * 1.08f;

                float nSigned = 0.f, nEnv = 0.f, cBright = 0.f, cDark = 0.f;
                phonkEvalFriedlanderNWave(uParam, relSigma, 1.95f, nSigned, nEnv, cBright, cDark);

                float lipTot = saturate(max(obsD.lip, screenLip * .90f));
                float obsAmp = obsD.transmission * (1.f - .42f * screenWrap) * (1.f + obsD.reflectionBoost) + .45f * lipTot;
                float yMask = isAir ? 1.f : smoothstep(-.10f, .20f, (pSurf.y - stemFloor) / max(width, .04f));
                float depthClear = smoothstep(0.f, max(width * .32f, .035f), stopNorm - tFront);
                float limbFactor = smoothstep(.06f, .66f, uParam);
                float rawEnv = max(nEnv, max(lipTot * .36f, obsD.reflCrest * .55f) * smoothstep(.18f, .82f, uParam));

                effRefract = saturate(rawEnv * obsAmp * yMask * depthClear * limbFactor * obsD.insideMask
                                      * smoothstep(0.f, .07f, age) * refractWeight * u.smoke.w);
                crestBright = saturate(max(cBright, obsD.reflCrest));

                if (effRefract > .001f) {
                    float3 worldPos = u.eye.xyz + ray * (tFront * radius);
                    float4 cCenter = u.viewProjection * float4(worldPos, 1.f);
                    float3 bendDir = phonkSafeNorm(domeDir + obsD.bendCurl * .55f, domeDir);
                    float4 cDisp = u.viewProjection * float4(worldPos + bendDir * (width * radius * 2.75f), 1.f);
                    if (cCenter.w > 1.e-4f && cDisp.w > 1.e-4f) {
                        float2 baseOff = (cDisp.xy / cDisp.w - cCenter.xy / cCenter.w) * float2(.5f, -.5f);
                        if (screenLip > .02f) baseOff += wrapDir * (length(baseOff) * .38f * screenLip);
                        float signFactor = nSigned;
                        if (abs(signFactor) < .08f && (lipTot > .1f || obsD.reflCrest > .1f)) signFactor += .28f * (lipTot + obsD.reflCrest);
                        shockOffset = baseOff * signFactor * saturate(obsAmp * yMask * depthClear * limbFactor * refractWeight);
                        float maxOff = .0155f;
                        float oLen = length(shockOffset);
                        if (oLen > maxOff) shockOffset *= maxOff / oLen;
                        waveDistM = tFront * radius;

                        float lipBoost = 1.f + .65f * lipTot + .70f * obsD.reflectionBoost;
                        causticBias = (crestBright * .20f * lipBoost - cDark * .115f) * effRefract;

                        float fwdScatter = pow(max(0.f, dot(-ray, u.toLight.xyz)), 3.2f);
                        float rimFres = pow(max(0.f, 1.f - abs(dot(domeDir, ray))), 2.5f);
                        float sheenAmt = (crestBright * (.022f + .055f * fwdScatter) + lipTot * .045f + obsD.reflectionBoost * .055f)
                                       * effRefract * (.35f + .65f * rimFres);
                        float3 sheenCol = onLand ? float3(1.00f, .90f, .76f)
                                                 : (onWater ? float3(.84f, .93f, 1.00f) : float3(.92f, .96f, 1.00f));
                        schlierenSheen = sheenCol * sheenAmt * u.smoke.rgb;
                    }
                }
            }
        }
        // Fallback/blend with volumetric bend when viewing right along the ground Mach-stem skirt
        if (effRefract < .05f && pressureBend.w > .001f && hazeAlpha > .002f) {
            float3 posV = u.eye.xyz + ray * (pressureBend.w * radius);
            float4 c0 = u.viewProjection * float4(posV, 1.f);
            float4 c1 = u.viewProjection * float4(posV + pressureBend.xyz * (width * radius * 2.6f), 1.f);
            if (c0.w > 1.e-4f && c1.w > 1.e-4f) {
                float2 vOff = (c1.xy / c1.w - c0.xy / c0.w) * float2(.5f, -.5f) * refractWeight;
                float vLen = length(vOff);
                if (vLen > .0125f) vOff *= .0125f / vLen;
                shockOffset = vOff;
                effRefract = saturate(smoothstep(.002f, .022f, hazeAlpha) * refractWeight * u.smoke.w);
                waveDistM = pressureBend.w * radius;
            }
        }
    }

    // 2) Convective heat shimmer (live windXZ drift, guarded by foreground depth)
    float heatStrength = saturate(u.windCrater.w) * u.smoke.w;
    float2 heatOffset = float2(0.f);
    float effHeat = 0.f;
    float heatDistM = 1.e8f;
    if (heatStrength > .005f) {
        float tAxis = clamp(-dot(origin.xz, ray.xz) / max(dot(ray.xz, ray.xz), 1.e-4f), 0.f, min(stopNorm, length(origin) + max(front, 1.5f) + 1.5f));
        float3 pH = origin + ray * tAxis;
        float2 wOff = phonkNuclearWindOffset(pH.y - stemFloor, max(age, .001f), windNorm, isAir);
        float rXZ = length(pH.xz - wOff);
        float plumeR = max(.55f, .95f + front * .28f);
        float radialEnv = 1.f - smoothstep(plumeR * .25f, plumeR * 1.15f, rXZ);
        float vertEnv = isAir ? (1.f - smoothstep(plumeR * .9f, plumeR * 2.2f, abs(pH.y)))
                              : (smoothstep(-.08f, .22f, pH.y - stemFloor) * (1.f - smoothstep(plumeR * 1.8f, plumeR * 3.6f, pH.y - stemFloor)));
        float dKeep = smoothstep(0.f, max(width * .35f, .05f), stopNorm - tAxis);
        effHeat = saturate(heatStrength * radialEnv * vertEnv * dKeep);
        if (effHeat > .005f) {
            float n1 = phonkNuclearNoise(float3(pH.x * 16.f, pH.y * 9.f - age * 8.f, pH.z * 16.f) + variation.xyz * 13.f, noise) - .5f;
            float n2 = phonkNuclearNoise(float3(pH.x * 32.f, pH.y * 19.f - age * 15.f, pH.z * 32.f) - variation.xyz * 7.f, noise) - .5f;
            heatOffset = float2(n1 * .68f + n2 * .32f, (n1 - n2) * .35f) * (.0092f * effHeat);
            float hLen = length(heatOffset);
            if (hLen > .0045f) heatOffset *= .0045f / hLen;
            heatDistM = tAxis * radius;
        }
    }

    if (effRefract <= .001f && effHeat <= .005f) return effect;

    constexpr sampler image(coord::normalized, address::clamp_to_edge, filter::linear);
    float3 baseBg = scene.sample(image, uv).rgb;
    float3 opticalBg = baseBg;
    bool sourceHasScene = stop < 1.e7f;

    // Apply convective heat shimmer first
    if (effHeat > .005f && dot(heatOffset, heatOffset) > 1.e-10f) {
        float2 hUvG = clamp(uv + heatOffset, float2(0.f), float2(1.f));
        float hDistG = phonkTapLinearDist(hUvG, dSizeF, dMax, reverseZ, u, depth);
        bool badHG = (hDistG < heatDistM - depthTol) || (sourceHasScene != (hDistG < 1.e7f) && hDistG < stop);
        if (!badHG) {
            float3 shCol = scene.sample(image, hUvG).rgb;
            opticalBg = mix(opticalBg, shCol, effHeat);
        }
    }

    // Apply Friedlander N-wave refraction + Physical Cauchy RGB dispersion (B > G > R, +/-7.2% crest-only!)
    if (effRefract > .001f && dot(shockOffset, shockOffset) > 1.e-12f) {
        float disp = .072f * (.20f + .80f * crestBright);
        float2 uvG = clamp(uv + shockOffset, float2(0.f), float2(1.f));
        float2 uvB = clamp(uv + shockOffset * (1.f + disp), float2(0.f), float2(1.f));
        float2 uvR = clamp(uv + shockOffset * (1.f - disp), float2(0.f), float2(1.f));

        float distG = phonkTapLinearDist(uvG, dSizeF, dMax, reverseZ, u, depth);
        bool hasG = distG < 1.e7f;
        bool badG = (distG < waveDistM - depthTol) || (sourceHasScene != hasG)
                 || (sourceHasScene && hasG && abs(distG - stop) > maxJump && distG < stop);
        if (!badG) {
            float distR = phonkTapLinearDist(uvR, dSizeF, dMax, reverseZ, u, depth);
            float distB = phonkTapLinearDist(uvB, dSizeF, dMax, reverseZ, u, depth);
            bool hasR = distR < 1.e7f, hasB = distB < 1.e7f;
            bool badR = (distR < waveDistM - depthTol) || (sourceHasScene != hasR)
                     || (sourceHasScene && hasR && abs(distR - stop) > maxJump && distR < stop);
            bool badB = (distB < waveDistM - depthTol) || (sourceHasScene != hasB)
                     || (sourceHasScene && hasB && abs(distB - stop) > maxJump && distB < stop);
            float2 safeR = badR ? uvG : uvR;
            float2 safeB = badB ? uvG : uvB;
            float3 refracted = float3(scene.sample(image, safeR).r,
                                      scene.sample(image, uvG).g,
                                      scene.sample(image, safeB).b);
            float shadowgraph = max(.75f, 1.f + causticBias);
            float3 shockRgb = refracted * shadowgraph + schlierenSheen;
            opticalBg = mix(opticalBg, shockRgb, effRefract);
        }
    }

    return float4(effect.rgb + opticalBg * (1.f - effect.a), 1.f);
}
)MSL";

inline constexpr const char *phonkNuclearMSL = R"MSL(
fragment float4 phonk_nuclear_fs(float4 pixel [[position]],
                                 constant PhonkNuclearUniforms &u [[buffer(0)]],
                                 constant PhonkObstacleBuffer &obs [[buffer(1)]],
                                 depth2d<float, access::read> depth [[texture(0)]],
                                 texture3d<float> noise [[texture(1)]],
                                 texture2d<float> scene [[texture(2)]]) {
    float2 dScale = float2(depth.get_width(), depth.get_height()) / max(u.viewport.zw, float2(1.f));
    uint2 location = min(uint2(pixel.xy * dScale), uint2(depth.get_width() - 1, depth.get_height() - 1));
    float sceneDepth = depth.read(location);
    bool reverseZ = u.depthConvention.x > .5f;
    float3 ray = normalize(phonkNuclearUnproject(pixel.xy, reverseZ ? 0.f : 1.f, u) - u.eye.xyz);
    bool hasScene = reverseZ ? sceneDepth > 0.f : sceneDepth < 1.f;
    float stop = hasScene ? max(0.f, dot(phonkNuclearUnproject(pixel.xy, sceneDepth, u) - u.eye.xyz, ray)) : 1.e8f;
    float radius = u.sourceRadius.w;
    float3 origin = (u.eye.xyz - u.sourceRadius.xyz) / radius;
    float stemFloor = u.depthConvention.z;
    bool isAir = u.depthConvention.y < .5f;
    bool isWater = u.depthConvention.y >= .5f && u.depthConvention.y < 1.5f;
    bool isLand = u.depthConvention.y >= 1.5f;
    float craterNorm = isLand ? max(0.f, u.windCrater.z) / radius : 0.f;
    float2 rawWind = u.windCrater.xy / radius;
    float wMag = length(rawWind);
    float2 windNorm = wMag > 1.35f ? rawWind * (1.35f / wMag) : rawWind;

    float boxMinY = isAir ? -1.45f : (isLand ? min(stemFloor - .14f, -max(.28f, craterNorm + .14f)) : (stemFloor - .14f));
    float jitter = phonkIgn(pixel.xy);

    float outerStops[8];
    float innerStops[8];
    bool haveProbe = false;
    if (u.params.x < abs(u.params.z)) {
        phonkEvalProbeRing8(int2(location), int2(depth.get_width(), depth.get_height()), dScale, reverseZ, radius, u, depth, outerStops, innerStops);
        haveProbe = true;
    }

    float seed = shipFireHash(u.params.w * float3(.13f, .71f, .37f));
    float4 variation = fract(sin(float4(seed, seed + 1.3f, seed + 2.7f, seed + 4.1f)) * 43758.5453f);
    float age = u.params.x;
    float safeAge = max(age, .001f);
    float dynGrowth = 1.f - exp(-safeAge * 1.50f);
    float dynHeight = phonkNuclearStemHeight(safeAge, 1.f);
    float dynSpread = phonkNuclearCapSpread(safeAge, dynGrowth, 1.f);
    float crownHMax = .22f + dynGrowth * .62f + .06f * pow(safeAge, .70f);
    float maxY = min(6.40f, max(dynHeight + crownHMax + .55f, dynHeight + dynSpread * .92f) + .82f);
    float2 wAtLo = phonkNuclearWindOffset(boxMinY - stemFloor, safeAge, windNorm, isAir);
    float2 wAtHi = phonkNuclearWindOffset(maxY - stemFloor, safeAge, windNorm, isAir);
    float2 windMin = min(float2(0.f), min(wAtLo, wAtHi));
    float2 windMax = max(float2(0.f), max(wAtLo, wAtHi));
    float surgePad = isLand ? (1.18f + dynGrowth * 1.52f + .46f * pow(safeAge, .84f))
                            : (.88f + dynGrowth * .86f + .24f * pow(safeAge, .82f));
    float padR = max(dynSpread * 1.36f + .82f, surgePad + .58f);
    float3 boxLo = float3(windMin.x - padR, boxMinY, windMin.y - padR);
    float3 boxHi = float3(windMax.x + padR, maxY, windMax.y + padR);
    float3 inverse = 1.f / select(ray, float3(1.e-7f), abs(ray) < 1.e-7f);
    float3 first = (boxLo - origin) * inverse;
    float3 last = (boxHi - origin) * inverse;
    float near = max(0.f, max(max(min(first, last).x, min(first, last).y), min(first, last).z));
    float far = min(stop / radius, min(min(max(first, last).x, max(first, last).y), max(first, last).z));

    // Light/distant fast path (IGN jittered, 1-tap Beer-Powder, zero framebuffer blit)
    if (u.params.z < 0.f) {
        float life = -u.params.z;
        float pressureDisperse = 1.f - smoothstep(life * .28f, life * .96f, age);
        float fade = smoothstep(0.f, .10f, age) * pressureDisperse * pressureDisperse;
        float4 ground = 0;
        if (age < life) {
            ground = phonkPressureVolume(origin, ray, stop / radius, u.params.y, u.eye.w, age, variation,
                                         u.depthConvention.y, stemFloor, true, jitter, outerStops, innerStops, haveProbe,
                                         u.toLight.xyz, u.sourceRadius.xyz, radius, obs, noise).haze
                   * fade * (.30f + .70f * exp(-age * .65f));
        }
        ground.rgb *= u.smoke.rgb;
        if (far <= near || age >= 9.6f) return ground * u.smoke.w;
        constexpr uint steps = 16;
        float step = (far - near) / float(steps), transmission = 1.f;
        float3 color = 0;
        for (uint i = 0; i < steps; i++) {
            float distance = near + (float(i) + jitter) * step;
            float3 point = origin + ray * distance;
            float4 field = phonkNuclearField(point, age, variation, u.depthConvention.y, stemFloor,
                                             windNorm, craterNorm, u.sourceRadius.xyz, radius, obs, noise);
            float depthFade = smoothstep(0.f, max(step * 1.6f, .07f), stop / radius - distance);
            float opacity = (1.f - exp(-field.x * step * 3.8f)) * depthFade;
            if (opacity > .0005f) {
                float dSun = phonkNuclearField(point + u.toLight.xyz * .24f, age, variation, u.depthConvention.y, stemFloor,
                                               windNorm, craterNorm, u.sourceRadius.xyz, radius, obs, noise).x;
                float beer = exp(-dSun * 2.15f);
                float powder = 1.f - exp(-max(field.x, dSun) * 2.0f);
                float sun = clamp(mix(beer, beer * (.45f + 1.05f * powder), .56f), .08f, 1.f);
                float3 palette = float3(.42f, .45f, .50f);
                float3 shadowTint = float3(.18f, .20f, .26f);
                float3 bounceGlow = 0.f;
                if (isWater) {
                    float capMix = smoothstep(.45f, 1.5f, point.y - stemFloor) * .34f;
                    palette = mix(float3(.84f, .87f, .90f), float3(.58f, .61f, .65f), capMix);
                    shadowTint = float3(.40f, .47f, .56f);
                } else if (isLand) {
                    float hFrac = smoothstep(.20f, 1.55f, point.y - stemFloor);
                    float surgeMix = (1.f - smoothstep(.08f, .44f, point.y - stemFloor)) * smoothstep(.12f, .44f, length(point.xz));
                    palette = mix(mix(float3(.34f, .24f, .15f), float3(.50f, .35f, .21f), surgeMix), float3(.46f, .44f, .43f), hFrac);
                    shadowTint = mix(mix(float3(.14f, .10f, .07f), float3(.20f, .14f, .09f), surgeMix), float3(.20f, .20f, .22f), hFrac);
                    float dustBounce = (1.f - smoothstep(0.f, .92f, point.y - stemFloor)) * (.24f + .76f * exp(-age * .48f));
                    bounceGlow = float3(.28f, .16f, .06f) * dustBounce * (.40f + .60f * sun);
                }
                float3 soot = mix(shadowTint * .65f, palette * float3(1.03f, .98f, .92f), sun) + bounceGlow;
                float3 wilsonCol = mix(float3(.55f, .60f, .68f), float3(.96f, .98f, 1.00f), sun);
                soot = mix(soot, wilsonCol, field.w * .85f);
                float3 emission = phonkBlackbodyRamp(field.y) * smoothstep(.06f, .85f, field.y) * .85f;
                color += transmission * opacity * (soot * u.smoke.rgb + emission);
                transmission *= 1.f - opacity;
                if (transmission < .015f) break;
            }
        }
        return float4(color + ground.rgb * transmission, 1.f - transmission * (1.f - ground.a)) * u.smoke.w;
    }

    // Full quality path: 10-step IGN-jittered shock volume + 72-step coarse-to-fine 2-tap Beer-Powder plume
    PhonkPressureSample pressure = {};
    float4 ground = 0;
    float pressureDisperse = 1.f - smoothstep(u.params.z * .28f, u.params.z * .96f, age);
    float fade = smoothstep(0.f, .10f, age) * pressureDisperse * pressureDisperse;
    if (age < u.params.z) {
        pressure = phonkPressureVolume(origin, ray, stop / radius, u.params.y, u.eye.w, age, variation,
                                       u.depthConvention.y, stemFloor, false, jitter, outerStops, innerStops, haveProbe,
                                       u.toLight.xyz, u.sourceRadius.xyz, radius, obs, noise);
        ground = pressure.haze * fade * (.30f + .70f * exp(-age * .65f));
        pressure.bend.w /= max(1.e-5f, pressure.haze.a);
        pressure.bend.xyz *= fade;
    }
    ground.rgb *= u.smoke.rgb;

    if (far <= near || age >= 9.6f) {
        return phonkPressureComposite(ground * u.smoke.w, pressure.bend, pressure.haze.a * fade, u.depthConvention.w,
                                      origin, ray, stop, u.params.y, u.eye.w, age, u.depthConvention.y, stemFloor,
                                      windNorm, variation, outerStops, innerStops, haveProbe, pixel.xy, u, obs, depth, noise, scene);
    }

    float fineStep = max(.045f, (far - near) / 68.f);
    float distance = near + jitter * fineStep, transmission = 1.f;
    float3 color = 0;
    bool inFine = false;
    float coreH = phonkNuclearStemHeight(safeAge, .5f) * .86f;
    float2 coreWind = phonkNuclearWindOffset(coreH - stemFloor, safeAge, windNorm, isAir);
    float3 coreCenter = float3(coreWind.x, coreH, coreWind.y);

    for (uint i = 0; i < 72; i++) {
        if (distance >= far || transmission < .015f) break;
        float3 point = origin + ray * distance;
        float2 wShear = phonkNuclearWindOffset(point.y - stemFloor, safeAge, windNorm, isAir);
        float2 qxz = point.xz - wShear;
        float qr = length(qxz);
        float cCapR = dynSpread * 1.20f + .58f;
        float cCapH = (.26f + dynGrowth * .58f + .05f * pow(safeAge, .70f)) + .56f;
        float coarseD = min((length(float2(qr / cCapR, (point.y - dynHeight) / cCapH)) - 1.f) * min(cCapR, cCapH),
                            length(float3(qxz.x, point.y - (isAir ? .18f : .35f) * dynGrowth, qxz.y)) - (.65f + dynGrowth * .96f));
        if (!isAir) {
            float dStem = max(qr - (.88f + dynGrowth * .28f), max(boxMinY - point.y, point.y - (dynHeight + .45f)));
            coarseD = min(coarseD, dStem);
            if (isLand) {
                float surgeR = phonkLandSurgeRadius(safeAge, dynGrowth) + .45f;
                float dSurge = max(qr - surgeR, max(boxMinY - point.y, point.y - (stemFloor + .90f)));
                coarseD = min(coarseD, dSurge);
            }
        }
        if (coarseD > .08f) { inFine = false; distance += max(.10f, coarseD * .76f); continue; }
        if (!inFine) { inFine = true; distance = max(near + jitter * fineStep, distance - fineStep + jitter * fineStep); point = origin + ray * distance; }
        float step = min(fineStep, far - distance);
        float4 field = phonkNuclearField(point, age, variation, u.depthConvention.y, stemFloor,
                                         windNorm, craterNorm, u.sourceRadius.xyz, radius, obs, noise);
        float depthFade = smoothstep(0.f, max(step * 1.8f, .07f), stop / radius - distance);
        float opacity = (1.f - exp(-field.x * step * 3.85f)) * depthFade;
        if (opacity > .0005f) {
            float3 light = u.toLight.xyz;
            // 2-tap directional Beer-Powder multi-scattering + internal core bounce
            float dSun1 = transmission > .04f ? phonkNuclearField(point + light * .16f, age, variation, u.depthConvention.y, stemFloor,
                                                                  windNorm, craterNorm, u.sourceRadius.xyz, radius, obs, noise).x : 0.f;
            float dSun2 = transmission > .08f ? phonkNuclearField(point + light * .48f, age, variation, u.depthConvention.y, stemFloor,
                                                                  windNorm, craterNorm, u.sourceRadius.xyz, radius, obs, noise).x : 0.f;
            float tauSun = dSun1 * .55f + dSun2 * .85f;
            float beer = exp(-tauSun);
            float powder = 1.f - exp(-max(field.x, dSun1) * 1.85f);
            float fwdRim = pow(saturate(dot(ray, light)), 4.f) * .22f * beer;
            float sunVis = saturate(mix(beer, beer * (.52f + .98f * powder), .55f) + fwdRim);
            float ambient = .34f + .28f * saturate((point.y - stemFloor) * .42f);

            float3 palette = float3(.44f, .47f, .52f);
            float3 shadowTint = float3(.18f, .20f, .26f);
            float3 bounceGlow = 0.f;
            if (isWater) {
                float capMix = smoothstep(.45f, 1.5f, point.y - stemFloor) * .34f;
                palette = mix(float3(.86f, .89f, .92f), float3(.62f, .65f, .70f), capMix);
                shadowTint = float3(.42f, .49f, .58f);
            } else if (isLand) {
                float localH = point.y - stemFloor;
                float hFrac = smoothstep(.20f, 1.55f, localH);
                float surgeMix = (1.f - smoothstep(.08f, .48f, localH)) * smoothstep(.12f, .44f, length(point.xz));
                float3 lowerPal = mix(float3(.36f, .25f, .16f), float3(.54f, .37f, .22f), surgeMix);
                float3 anvilPal = float3(.48f, .46f, .45f);
                palette = mix(lowerPal, anvilPal, hFrac);
                float3 lowerShadow = mix(float3(.15f, .11f, .07f), float3(.22f, .15f, .09f), surgeMix);
                shadowTint = mix(lowerShadow, float3(.20f, .20f, .22f), hFrac);
                float dustBounce = (1.f - smoothstep(0.f, .92f, max(localH, 0.f))) * (.24f + .76f * exp(-age * .48f));
                bounceGlow = float3(.30f, .17f, .06f) * dustBounce * (.40f + .60f * sunVis);
            }
            float3 soot = palette * ambient + palette * float3(1.04f, .99f, .92f) * .80f * sunVis;
            soot = mix(shadowTint * ambient * .92f, soot, saturate(ambient * .55f + sunVis * .88f)) + bounceGlow;
            soot *= 1.f + .65f * field.z;

            // Luminous silver-white Wilson dome & twin stem condensation collar tint
            float3 wilsonLit = mix(float3(.58f, .64f, .72f), float3(.97f, .98f, 1.00f), sunVis);
            soot = mix(soot, wilsonLit, field.w * .88f);

            // Internal fire core bounce + 4-stop blackbody emission
            float coreBounce = exp(-field.x * .55f) * exp(-length(point - coreCenter) * 1.75f) * exp(-age * .26f) * (1.f - field.w);
            float3 internalGlow = float3(2.4f, .52f, .030f) * coreBounce * .42f;
            float fireW = smoothstep(.05f, .85f, field.y);
            float3 emission = phonkBlackbodyRamp(field.y) * fireW * 1.15f;

            color += transmission * opacity * (soot * u.smoke.rgb + internalGlow + emission);
            transmission *= 1.f - opacity;
        }
        distance += fineStep;
    }
    float4 volume = float4(color + ground.rgb * transmission, 1.f - transmission * (1.f - ground.a));
    return phonkPressureComposite(volume * u.smoke.w, pressure.bend, pressure.haze.a * fade, u.depthConvention.w,
                                  origin, ray, stop, u.params.y, u.eye.w, age, u.depthConvention.y, stemFloor,
                                  windNorm, variation, outerStops, innerStops, haveProbe, pixel.xy, u, obs, depth, noise, scene);
}
)MSL";
} // namespace storm_metal

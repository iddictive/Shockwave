#pragma once
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <simd/simd.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>
#include "phonk_ordnance_shaders.hpp"
#include "smoke_lighting.hpp"
#include "../explosion_profiles.hpp"

namespace storm_metal
{
struct PhonkNuclearUniforms
{
    simd_float4x4 inverseViewProjection, viewProjection;
    simd_float4 eye, sourceRadius, params, viewport, depthConvention, smoke, toLight;
    simd_float4 windCrater; // xy = windXZ (m/s), z = craterDepthM (m >= 0), w = blastHeat [0..1]
};
static_assert(sizeof(PhonkNuclearUniforms) == 256);

class PhonkNuclearRenderer
{
    id<MTLLibrary> library = nil;
    id<MTLRenderPipelineState> pipeline = nil;
    id<MTLRenderPipelineState> compositePipeline = nil;
    id<MTLTexture> noise = nil;
    id<MTLTexture> scene = nil;
    id<MTLTexture> fallbackScene = nil;
    id<MTLTexture> halfTarget = nil;
    id<MTLDevice> owner = nil;
    MTLPixelFormat format = MTLPixelFormatInvalid;

    static float smoothstepCPU(float e0, float e1, float x) noexcept
    {
        const float t = std::clamp((x - e0) / (e1 - e0), 0.f, 1.f);
        return t * t * (3.f - 2.f * t);
    }

    static simd_float2 nuclearWindOffsetCPU(float y, float safeAge, simd_float2 windNorm, bool isAir) noexcept
    {
        const float hEff = isAir ? std::max(y + 1.2f, 0.f) : std::max(y, 0.f);
        const float shelter = isAir ? 1.f : smoothstepCPU(-0.18f, 0.14f, y);
        const float shear = isAir
            ? (0.34f + 0.42f * std::pow(std::max(hEff + 0.08f, 1.e-4f), 0.65f))
            : ((0.12f + 0.56f * std::pow(std::max(hEff + 0.03f, 1.e-4f), 0.74f)) * shelter);
        return windNorm * (0.24f * std::pow(std::max(safeAge, 1.e-4f), 1.08f) * shear);
    }

    bool prepare(id<MTLDevice> device, MTLPixelFormat requested)
    {
        if (owner != device) {
            owner = device;
            library = nil;
            pipeline = compositePipeline = nil;
            noise = scene = fallbackScene = halfTarget = nil;
            format = MTLPixelFormatInvalid;
        }
        if (pipeline && compositePipeline && noise && fallbackScene && requested == format) return true;
        NSError *error = nil;
        if (!noise) {
            // Immutable 64^3 scalar lattice replacing repeated ALU hashes in view & light marches.
            constexpr unsigned side = 64;
            std::vector<uint8_t> values(side * side * side);
            uint32_t seed = 0x6d2b79f5u;
            for (auto &value : values) {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                value = uint8_t(seed >> 24);
            }
            auto descriptor = [MTLTextureDescriptor new];
            descriptor.textureType = MTLTextureType3D;
            descriptor.pixelFormat = MTLPixelFormatR8Unorm;
            descriptor.width = descriptor.height = descriptor.depth = side;
            descriptor.storageMode = MTLStorageModeShared;
            descriptor.usage = MTLTextureUsageShaderRead;
            noise = [device newTextureWithDescriptor:descriptor];
            if (!noise) return false;
            [noise replaceRegion:MTLRegionMake3D(0, 0, 0, side, side, side) mipmapLevel:0 slice:0
                       withBytes:values.data() bytesPerRow:side bytesPerImage:side * side];
        }
        if (!fallbackScene) {
            auto fDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                            width:1 height:1 mipmapped:NO];
            fDesc.storageMode = MTLStorageModeShared;
            fDesc.usage = MTLTextureUsageShaderRead;
            fallbackScene = [device newTextureWithDescriptor:fDesc];
            if (!fallbackScene) return false;
            const uint8_t zero[4] = {0, 0, 0, 255};
            [fallbackScene replaceRegion:MTLRegionMake2D(0, 0, 1, 1) mipmapLevel:0 withBytes:zero bytesPerRow:4];
        }
        if (!library) {
            const auto source = std::string(phonkNuclearPreludeMSL) + phonkNuclearFieldMSL + phonkNuclearOpticsMSL + phonkNuclearMSL;
            library = [device newLibraryWithSource:[NSString stringWithUTF8String:source.c_str()] options:nil error:&error];
            if (!library) {
                fprintf(stderr, "[StormMetal] nuclear shader: %s\n", error.localizedDescription.UTF8String);
                return false;
            }
        }
        auto descriptor = [MTLRenderPipelineDescriptor new];
        descriptor.vertexFunction = [library newFunctionWithName:@"phonk_nuclear_vs"];
        descriptor.fragmentFunction = [library newFunctionWithName:@"phonk_nuclear_fs"];
        auto color = descriptor.colorAttachments[0];
        color.pixelFormat = requested;
        color.blendingEnabled = YES;
        color.sourceRGBBlendFactor = color.sourceAlphaBlendFactor = MTLBlendFactorOne;
        color.destinationRGBBlendFactor = color.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        pipeline = [device newRenderPipelineStateWithDescriptor:descriptor error:&error];
        if (!pipeline) {
            fprintf(stderr, "[StormMetal] nuclear pipeline: %s\n", error.localizedDescription.UTF8String);
            return false;
        }
        auto compDesc = [MTLRenderPipelineDescriptor new];
        compDesc.vertexFunction = [library newFunctionWithName:@"phonk_nuclear_comp_vs"];
        compDesc.fragmentFunction = [library newFunctionWithName:@"phonk_nuclear_comp_fs"];
        auto compColor = compDesc.colorAttachments[0];
        compColor.pixelFormat = requested;
        compColor.blendingEnabled = YES;
        compColor.sourceRGBBlendFactor = compColor.sourceAlphaBlendFactor = MTLBlendFactorOne;
        compColor.destinationRGBBlendFactor = compColor.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        compositePipeline = [device newRenderPipelineStateWithDescriptor:compDesc error:&error];
        if (!compositePipeline) {
            fprintf(stderr, "[StormMetal] nuclear composite pipeline: %s\n", error.localizedDescription.UTF8String);
            return false;
        }
        format = requested;
        return true;
    }

  public:
    static constexpr unsigned surfaceKindToWire(shockwave::SurfaceKind surface) noexcept
    {
        switch (surface) {
        case shockwave::SurfaceKind::Sea:  return 1u;
        case shockwave::SurfaceKind::Land: return 2u;
        case shockwave::SurfaceKind::Air:  return 0u;
        }
        return 0u;
    }

    bool encode(id<MTLDevice> device, id<MTLCommandBuffer> command, id<MTLTexture> target, id<MTLTexture> depth,
                const simd_float4x4 &view, const simd_float4x4 &projection, simd_float3 worldOrigin,
                simd_float4 viewport, const float *center, float radius, float age, float seed,
                float pressureFront, float pressureLife, shockwave::SurfaceKind surface,
                bool light = false, float stemFloor = 0.f, SmokeLighting lighting = {},
                simd_float2 windXZ = simd_make_float2(10.3f, 6.1f), float craterDepthM = 0.f,
                const PhonkObstacleBuffer *obstacles = nullptr, float blastHeat = -1.f)
    {
        return encode(device, command, target, depth, view, projection, worldOrigin, viewport, center, radius, age, seed,
                      pressureFront, pressureLife, light, surfaceKindToWire(surface), stemFloor, lighting,
                      windXZ, craterDepthM, obstacles, blastHeat);
    }

    bool encode(id<MTLDevice> device, id<MTLCommandBuffer> command, id<MTLTexture> target, id<MTLTexture> depth,
                const simd_float4x4 &view, const simd_float4x4 &projection, simd_float3 worldOrigin,
                simd_float4 viewport, const float *center, float radius, float age, float seed,
                float pressureFront, float pressureLife, bool light = false, unsigned smokeSurface = 0,
                float stemFloor = 0.f, SmokeLighting lighting = {},
                simd_float2 windXZ = simd_make_float2(10.3f, 6.1f), float craterDepthM = 0.f,
                const PhonkObstacleBuffer *obstacles = nullptr, float blastHeat = -1.f)
    {
        if (!device || !command || !target || !depth || !center || target.sampleCount != 1 ||
            depth.sampleCount != 1 || target.width != depth.width || target.height != depth.height ||
            !std::isfinite(radius) || radius <= 0.f || !std::isfinite(age) || age < 0.f ||
            age >= std::max(9.f, pressureLife) || !std::isfinite(seed) ||
            !std::isfinite(pressureFront) || pressureFront < 0.f ||
            !std::isfinite(pressureLife) || pressureLife <= 0.f) {
            return false;
        }
        for (unsigned n = 0; n < 3; ++n) {
            if (!std::isfinite(center[n]) || !std::isfinite(worldOrigin[n])) return false;
        }
        for (unsigned n = 0; n < 4; ++n) {
            if (!std::isfinite(viewport[n])) return false;
        }
        if (viewport.z <= 0.f || viewport.w <= 0.f) return false;

        const float clampedStemFloor = smokeSurface > 0u && std::isfinite(stemFloor) ? std::clamp(stemFloor, -0.85f, 0.f) : 0.f;
        const simd_float2 safeWind = {
            std::isfinite(windXZ.x) ? windXZ.x : 0.f,
            std::isfinite(windXZ.y) ? windXZ.y : 0.f
        };
        const float safeCraterM = (smokeSurface == 2u && std::isfinite(craterDepthM)) ? std::max(0.f, craterDepthM) : 0.f;

        PhonkNuclearUniforms uniform{};
        uniform.viewProjection = simd_mul(projection, view);
        const float determinant = simd_determinant(uniform.viewProjection);
        const float viewDet = simd_determinant(view);
        if (!std::isfinite(determinant) || std::abs(determinant) < 1.e-12f ||
            !std::isfinite(viewDet) || std::abs(viewDet) < 1.e-12f) {
            return false;
        }
        uniform.inverseViewProjection = simd_inverse(uniform.viewProjection);
        uniform.eye = simd_inverse(view).columns[3];
        uniform.eye.w = (8.f + std::min(age, 8.f) * 2.5f) / radius;
        uniform.sourceRadius = simd_make_float4(simd_make_float3(center[0], center[1], center[2]) + worldOrigin, radius);
        uniform.smoke = lighting.transport(uniform.eye.xyz, uniform.sourceRadius.xyz);
        uniform.toLight = simd_make_float4(lighting.toLight, 0.f);

        constexpr float refractLife = 1.80f;
        const float opticsLife = smokeSurface == 2u ? std::min(pressureLife, 5.5f) : pressureLife;
        const float activeRefractLife = std::min(refractLife, opticsLife);
        const float refractWeight = (!light && age < activeRefractLife)
            ? std::clamp((refractLife - age) / .70f, 0.f, 1.f)
            : 0.f;
        float resolvedHeat = 0.f;
        if (!light) {
            if (std::isfinite(blastHeat) && blastHeat >= 0.f) {
                resolvedHeat = std::clamp(blastHeat, 0.f, 1.f);
            } else if (refractWeight > 0.f) {
                resolvedHeat = refractWeight * 0.80f;
            }
        }
        uniform.windCrater = simd_make_float4(safeWind.x, safeWind.y, safeCraterM, resolvedHeat);
        uniform.params = {age, pressureFront / radius, light ? -opticsLife : opticsLife, seed};
        uniform.viewport = viewport;
        const bool reverseZ = projection.columns[3].z > 0.f;
        uniform.depthConvention = {reverseZ ? 1.f : 0.f, smokeSurface <= 2u ? float(smokeSurface) : 0.f, clampedStemFloor, refractWeight};
        if (!prepare(device, target.pixelFormat)) return false;

        // Exact dynamic AABB matching shader stratified climb, cap spread, wind drift, crater depth, and shock front.
        // Prevents CPU scissor clipping at late ages (t = 5.5..9.4s) after opticsLife expires!
        const bool isAir = smokeSurface == 0u;
        const bool isLand = smokeSurface == 2u;
        const float safeAge = std::max(age, 0.001f);
        const float dynGrowth = 1.f - std::exp(-safeAge * 1.50f);
        const float dynHeight = 0.24f + 1.02f * std::pow(safeAge, 0.62f) / (1.f + 0.12f * safeAge);
        const float dynSpread = 0.20f + dynGrowth * 1.06f + 0.19f * std::pow(safeAge, 0.86f);
        const float craterNorm = isLand ? safeCraterM / radius : 0.f;

        simd_float2 rawWind = safeWind / radius;
        const float wMag = simd_length(rawWind);
        const simd_float2 windNorm = wMag > 1.35f ? rawWind * (1.35f / wMag) : rawWind;

        const float plumeLowY = isAir
            ? -1.45f
            : (isLand ? std::min(clampedStemFloor - 0.14f, -std::max(0.28f, craterNorm + 0.14f)) : (clampedStemFloor - 0.14f));
        const float crownHMax = 0.22f + dynGrowth * 0.62f + 0.06f * std::pow(safeAge, 0.70f);
        const float plumeHighY = std::min(6.40f, std::max(dynHeight + crownHMax + 0.55f, dynHeight + dynSpread * 0.92f) + 0.82f);

        const simd_float2 wAtLo = nuclearWindOffsetCPU(plumeLowY - clampedStemFloor, safeAge, windNorm, isAir);
        const simd_float2 wAtHi = nuclearWindOffsetCPU(plumeHighY - clampedStemFloor, safeAge, windNorm, isAir);
        const float windMinX = std::min({0.f, wAtLo.x, wAtHi.x});
        const float windMaxX = std::max({0.f, wAtLo.x, wAtHi.x});
        const float windMinZ = std::min({0.f, wAtLo.y, wAtHi.y});
        const float windMaxZ = std::max({0.f, wAtLo.y, wAtHi.y});

        const float surgePad = isLand
            ? (1.18f + dynGrowth * 1.52f + 0.46f * std::pow(safeAge, 0.84f))
            : (0.88f + dynGrowth * 0.86f + 0.24f * std::pow(safeAge, 0.82f));
        const float padR = std::max(dynSpread * 1.36f + 0.82f, surgePad + 0.58f);

        const float band = uniform.eye.w;
        const float shockBound = age < opticsLife ? (pressureFront / radius + 2.0f * band) : 0.f;
        const float loX = std::min(windMinX - padR, -shockBound);
        const float hiX = std::max(windMaxX + padR,  shockBound);
        const float loZ = std::min(windMinZ - padR, -shockBound);
        const float hiZ = std::max(windMaxZ + padR,  shockBound);
        const float lowY = smokeSurface == 1u
            ? std::min(plumeLowY, clampedStemFloor - 0.25f * band)
            : std::min(plumeLowY, -shockBound);
        const float highY = std::max(plumeHighY, clampedStemFloor + shockBound);

        float minX = viewport.x + viewport.z, minY = viewport.y + viewport.w, maxX = viewport.x, maxY = viewport.y;
        bool crossesNear = false;
        for (float x : {loX, hiX}) for (float y : {lowY, highY}) for (float z : {loZ, hiZ}) {
            const auto corner = uniform.sourceRadius.xyz + simd_make_float3(x, y, z) * radius;
            const auto clip = simd_mul(uniform.viewProjection, simd_make_float4(corner, 1.f));
            if (clip.w <= 1.e-5f || (reverseZ ? clip.z >= clip.w : clip.z <= 0.f)) {
                crossesNear = true;
                continue;
            }
            const float px = viewport.x + (clip.x / clip.w * .5f + .5f) * viewport.z;
            const float py = viewport.y + (.5f - clip.y / clip.w * .5f) * viewport.w;
            minX = std::min(minX, px);
            minY = std::min(minY, py);
            maxX = std::max(maxX, px);
            maxY = std::max(maxY, py);
        }
        if (crossesNear) {
            minX = viewport.x;
            minY = viewport.y;
            maxX = viewport.x + viewport.z;
            maxY = viewport.y + viewport.w;
        }
        const auto left = NSUInteger(std::clamp(std::floor(minX) - 2.f, 0.f, float(target.width)));
        const auto top = NSUInteger(std::clamp(std::floor(minY) - 2.f, 0.f, float(target.height)));
        const auto right = NSUInteger(std::clamp(std::ceil(maxX) + 2.f, 0.f, float(target.width)));
        const auto bottom = NSUInteger(std::clamp(std::ceil(maxY) + 2.f, 0.f, float(target.height)));
        if (right <= left || bottom <= top) return true;

        const NSUInteger hw = std::max<NSUInteger>(1, target.width / 2);
        const NSUInteger hh = std::max<NSUInteger>(1, target.height / 2);
        const float sx = float(hw) / float(target.width), sy = float(hh) / float(target.height);
        const auto hLeft = NSUInteger(std::clamp(std::floor(float(left) * sx) - 1.f, 0.f, float(hw)));
        const auto hTop = NSUInteger(std::clamp(std::floor(float(top) * sy) - 1.f, 0.f, float(hh)));
        const auto hRight = NSUInteger(std::clamp(std::ceil(float(right) * sx) + 1.f, 0.f, float(hw)));
        const auto hBottom = NSUInteger(std::clamp(std::ceil(float(bottom) * sy) + 1.f, 0.f, float(hh)));
        if (hRight <= hLeft || hBottom <= hTop) return true;

        const bool needsSceneCopy = (refractWeight > 0.f || resolvedHeat > 0.005f);
        if (needsSceneCopy) {
            if (!scene || scene.width != target.width || scene.height != target.height || scene.pixelFormat != target.pixelFormat) {
                auto snapshot = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:target.pixelFormat
                                                                                   width:target.width height:target.height mipmapped:NO];
                snapshot.storageMode = MTLStorageModePrivate;
                snapshot.usage = MTLTextureUsageShaderRead;
                scene = [device newTextureWithDescriptor:snapshot];
                if (!scene) return false;
                auto initBlit = [command blitCommandEncoder];
                if (!initBlit) return false;
                [initBlit copyFromTexture:target sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
                               sourceSize:MTLSizeMake(target.width, target.height, 1) toTexture:scene
                         destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0, 0, 0)];
                [initBlit endEncoding];
            } else {
                const auto srcLeft = NSUInteger(std::clamp(std::floor(float(hLeft) / sx) - 2.f, 0.f, float(target.width)));
                const auto srcTop = NSUInteger(std::clamp(std::floor(float(hTop) / sy) - 2.f, 0.f, float(target.height)));
                const auto srcRight = NSUInteger(std::clamp(std::ceil(float(hRight) / sx) + 2.f, 0.f, float(target.width)));
                const auto srcBottom = NSUInteger(std::clamp(std::ceil(float(hBottom) / sy) + 2.f, 0.f, float(target.height)));
                const auto padX = NSUInteger(std::ceil(0.020f * float(target.width))) + 8u;
                const auto padY = NSUInteger(std::ceil(0.020f * float(target.height))) + 8u;
                const auto copyLeft = srcLeft > padX ? srcLeft - padX : NSUInteger(0);
                const auto copyTop = srcTop > padY ? srcTop - padY : NSUInteger(0);
                const auto copyRight = std::min(target.width, srcRight + padX);
                const auto copyBottom = std::min(target.height, srcBottom + padY);
                auto blit = [command blitCommandEncoder];
                if (!blit) return false;
                [blit copyFromTexture:target sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(copyLeft, copyTop, 0)
                           sourceSize:MTLSizeMake(copyRight - copyLeft, copyBottom - copyTop, 1) toTexture:scene
                     destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(copyLeft, copyTop, 0)];
                [blit endEncoding];
            }
        }

        if (!halfTarget || halfTarget.width != hw || halfTarget.height != hh || halfTarget.pixelFormat != target.pixelFormat) {
            auto hDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:target.pixelFormat width:hw height:hh mipmapped:NO];
            hDesc.storageMode = MTLStorageModePrivate;
            hDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
            halfTarget = [device newTextureWithDescriptor:hDesc];
            if (!halfTarget) return false;
        }

        const PhonkObstacleBuffer obsBuf = sanitizeObstacles(obstacles, worldOrigin);
        uniform.viewport = {viewport.x * sx, viewport.y * sy, std::max(1.f, viewport.z * sx), std::max(1.f, viewport.w * sy)};

        auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = halfTarget;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        auto encoder = [command renderCommandEncoderWithDescriptor:pass];
        if (!encoder) return false;
        [encoder setRenderPipelineState:pipeline];
        [encoder setViewport:MTLViewport{uniform.viewport.x, uniform.viewport.y, uniform.viewport.z, uniform.viewport.w, 0, 1}];
        [encoder setScissorRect:MTLScissorRect{hLeft, hTop, hRight - hLeft, hBottom - hTop}];
        [encoder setFragmentBytes:&uniform length:sizeof(uniform) atIndex:0];
        [encoder setFragmentBytes:&obsBuf length:sizeof(obsBuf) atIndex:1];
        [encoder setFragmentTexture:depth atIndex:0];
        [encoder setFragmentTexture:noise atIndex:1];
        [encoder setFragmentTexture:(needsSceneCopy && scene ? scene : fallbackScene) atIndex:2];
        [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [encoder endEncoding];

        auto compPass = [MTLRenderPassDescriptor renderPassDescriptor];
        compPass.colorAttachments[0].texture = target;
        compPass.colorAttachments[0].loadAction = MTLLoadActionLoad;
        compPass.colorAttachments[0].storeAction = MTLStoreActionStore;
        auto comp = [command renderCommandEncoderWithDescriptor:compPass];
        if (!comp) return false;
        [comp setRenderPipelineState:compositePipeline];
        [comp setViewport:MTLViewport{viewport.x, viewport.y, viewport.z, viewport.w, 0, 1}];
        [comp setScissorRect:MTLScissorRect{left, top, right - left, bottom - top}];
        [comp setFragmentTexture:halfTarget atIndex:0];
        [comp drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [comp endEncoding];
        return true;
    }
};
} // namespace storm_metal

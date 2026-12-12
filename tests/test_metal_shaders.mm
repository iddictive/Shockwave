#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#include <shockwave/metal/cluster_impact_preload.hpp>
#include <shockwave/metal/cluster_impact_render.hpp>
#include <shockwave/metal/phonk_ordnance_render.hpp>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <vector>

namespace {

simd_float4x4 lookAt(simd_float3 eye, simd_float3 target)
{
    const auto z = simd_normalize(eye - target);
    const auto x = simd_normalize(simd_cross(simd_make_float3(0.f, 1.f, 0.f), z));
    const auto y = simd_cross(z, x);
    return simd_matrix(
        simd_make_float4(x.x, y.x, z.x, 0.f),
        simd_make_float4(x.y, y.y, z.y, 0.f),
        simd_make_float4(x.z, y.z, z.z, 0.f),
        simd_make_float4(-simd_dot(x, eye), -simd_dot(y, eye), -simd_dot(z, eye), 1.f));
}

simd_float4x4 perspective(float aspect)
{
    const float f = 1.f / std::tanf(55.f * 3.14159265f / 360.f);
    const float n = 0.5f, far = 4000.f;
    return simd_matrix(
        simd_make_float4(f / aspect, 0.f, 0.f, 0.f),
        simd_make_float4(0.f, f, 0.f, 0.f),
        simd_make_float4(0.f, 0.f, far / (n - far), -1.f),
        simd_make_float4(0.f, 0.f, n * far / (n - far), 0.f));
}

double meanLuma(id<MTLTexture> tex)
{
    const NSUInteger w = tex.width, h = tex.height;
    std::vector<uint8_t> bytes(w * h * 4);
    [tex getBytes:bytes.data() bytesPerRow:w * 4 fromRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0];
    double sum = 0.0;
    for (size_t i = 0; i < bytes.size(); i += 4) {
        sum += 0.2126 * bytes[i] + 0.7152 * bytes[i + 1] + 0.0722 * bytes[i + 2];
    }
    return sum / double(w * h);
}

} // namespace

int main()
{
    @autoreleasepool {
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (!device) {
            std::printf("No Metal device available; skipping Metal GPU test.\n");
            return 0;
        }
        id<MTLCommandQueue> queue = [device newCommandQueue];
        assert(queue != nil);

        constexpr NSUInteger W = 320, H = 180;
        auto cd = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                     width:W
                                                                    height:H
                                                                 mipmapped:NO];
        cd.storageMode = MTLStorageModeShared;
        cd.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
        auto zd = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatDepth32Float
                                                                     width:W
                                                                    height:H
                                                                 mipmapped:NO];
        zd.storageMode = MTLStorageModePrivate;
        zd.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;

        id<MTLTexture> color = [device newTextureWithDescriptor:cd];
        id<MTLTexture> depth = [device newTextureWithDescriptor:zd];
        assert(color && depth);

        storm_metal::PhonkNuclearRenderer nuclear;
        storm_metal::ClusterImpactRenderer impact;
        storm_metal::ClusterImpactPreload preload;
        assert(preload.phase() == storm_metal::ClusterImpactPreload::Phase::Idle);

        const simd_float3 eye = {0.f, 180.f, 520.f};
        const auto view = lookAt(eye, simd_make_float3(0.f, 120.f, 0.f));
        const auto proj = perspective(float(W) / float(H));
        const simd_float4 vp = {0.f, 0.f, float(W), float(H)};

        // Original fireball, then identical smoke in daylight, darkness and dense fog.
        double brightness[4]{};
        for (int scene = 0; scene < 4; ++scene) {
            storm_metal::SmokeLighting air{};
            if (scene == 2) air.incident = {.1f, .1f, .1f};
            if (scene == 3) air.extinction = .03f;
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
            pass.colorAttachments[0].texture = color;
            pass.colorAttachments[0].loadAction = MTLLoadActionClear;
            pass.colorAttachments[0].clearColor = MTLClearColorMake(0.03, 0.05, 0.08, 1.0);
            pass.colorAttachments[0].storeAction = MTLStoreActionStore;
            pass.depthAttachment.texture = depth;
            pass.depthAttachment.loadAction = MTLLoadActionClear;
            pass.depthAttachment.clearDepth = 1.0;
            pass.depthAttachment.storeAction = MTLStoreActionStore;
            [[cmd renderCommandEncoderWithDescriptor:pass] endEncoding];

            const float center[3] = {0.f, 0.f, 0.f};
            const bool ok = nuclear.encode(device, cmd, color, depth, view, proj, {0, 0, 0}, vp,
                                           center, 220.f, scene ? 3.5f : 0.95f, 13.f, 290.f, 8.f, false, scene ? 1u : 0u, 0.f, air);
            assert(ok);
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            const double luma = meanLuma(color);
            brightness[scene] = luma;
        }
        assert(brightness[0] > 16.0);
        printf("Smoke: day %.3f night %.3f fog %.3f\n", brightness[1], brightness[2], brightness[3]);
        assert(brightness[1] > brightness[2] && brightness[2] > brightness[3]);

        // Encode conventional HE, Cluster, Incendiary, Thermobaric, and FocusedJet on Sea/Land/Air
        const struct {
            unsigned warhead;
            storm_metal::ClusterImpactSurface surface;
        } cases[] = {
            {1u, storm_metal::ClusterImpactSurface::Sea},
            {2u, storm_metal::ClusterImpactSurface::Land},
            {4u, storm_metal::ClusterImpactSurface::Sea},
            {6u, storm_metal::ClusterImpactSurface::Land},
            {7u, storm_metal::ClusterImpactSurface::Air},
        };
        const simd_float3 cEye = {0.f, 12.f, 28.f};
        const auto cView = lookAt(cEye, simd_make_float3(0.f, 5.f, 0.f));
        for (const auto &c : cases) {
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
            pass.colorAttachments[0].texture = color;
            pass.colorAttachments[0].loadAction = MTLLoadActionClear;
            pass.colorAttachments[0].clearColor = MTLClearColorMake(0.02, 0.03, 0.05, 1.0);
            pass.colorAttachments[0].storeAction = MTLStoreActionStore;
            pass.depthAttachment.texture = depth;
            pass.depthAttachment.loadAction = MTLLoadActionClear;
            pass.depthAttachment.clearDepth = 1.0;
            pass.depthAttachment.storeAction = MTLStoreActionStore;
            [[cmd renderCommandEncoderWithDescriptor:pass] endEncoding];

            id<MTLTexture> halfTex = nil;
            assert(impact.captureBackground(device, cmd, color, true));
            id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
            assert(enc && halfTex);
            const simd_float4 hvp = {0.f, 0.f, float(halfTex.width), float(halfTex.height)};
            const bool ok = impact.encode(device, cmd, halfTex, depth, cView, proj, {0, 0, 0}, hvp,
                                          {0.f, 0.f, 0.f}, 18.f, 0.25f, c.surface, 7.f,
                                          {0.f, -0.8f, 0.6f}, c.warhead, enc);
            assert(ok);
            impact.endHalfBatch(cmd, color, enc, vp);
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            const double luma = meanLuma(color);
            assert(luma > 9.0);
        }

        std::printf("All Metal explosion shader & renderer GPU checks passed.\n");
    }
    return 0;
}

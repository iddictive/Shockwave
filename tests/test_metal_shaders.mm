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

struct FrameStats {
    double luma = 0.0;
    double r = 0.0;
    double g = 0.0;
    double b = 0.0;
    double cx = 0.0;
    double cy = 0.0;
    double activeMass = 0.0;
    double topRowEnergy = 0.0;
    double warmRB() const { return r - b; }
    std::vector<uint8_t> rgba;
};

FrameStats readStats(id<MTLTexture> tex, double bgR = 5.1, double bgG = 7.65, double bgB = 12.75)
{
    const NSUInteger w = tex.width, h = tex.height;
    FrameStats out{};
    out.rgba.resize(w * h * 4);
    [tex getBytes:out.rgba.data() bytesPerRow:w * 4 fromRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0];
    double sr = 0.0, sg = 0.0, sb = 0.0, sl = 0.0;
    double wSum = 0.0, wx = 0.0, wy = 0.0, topE = 0.0;
    for (NSUInteger y = 0; y < h; ++y) {
        for (NSUInteger x = 0; x < w; ++x) {
            const size_t i = (y * w + x) * 4;
            const double r = out.rgba[i], g = out.rgba[i + 1], b = out.rgba[i + 2];
            sr += r;
            sg += g;
            sb += b;
            sl += 0.2126 * r + 0.7152 * g + 0.0722 * b;
            const double ex = std::max(0.0, r - bgR) + std::max(0.0, g - bgG) + std::max(0.0, b - bgB);
            if (ex > 3.0) {
                wSum += ex;
                wx += ex * double(x);
                wy += ex * double(y);
                if (y < 2) topE += ex;
            }
        }
    }
    const double n = double(w * h);
    out.r = sr / n;
    out.g = sg / n;
    out.b = sb / n;
    out.luma = sl / n;
    out.activeMass = wSum / n;
    out.topRowEnergy = topE / double(w * 2);
    if (wSum > 1e-6) {
        out.cx = wx / wSum;
        out.cy = wy / wSum;
    }
    return out;
}

double meanAbsDelta(const FrameStats &a, const FrameStats &b)
{
    assert(a.rgba.size() == b.rgba.size() && !a.rgba.empty());
    double sum = 0.0;
    for (size_t i = 0; i < a.rgba.size(); i += 4) {
        sum += std::abs(int(a.rgba[i]) - int(b.rgba[i]))
             + std::abs(int(a.rgba[i + 1]) - int(b.rgba[i + 1]))
             + std::abs(int(a.rgba[i + 2]) - int(b.rgba[i + 2]));
    }
    return sum / double(a.rgba.size() / 4 * 3);
}

const char *surfaceName(shockwave::SurfaceKind s)
{
    switch (s) {
    case shockwave::SurfaceKind::Sea:  return "Sea";
    case shockwave::SurfaceKind::Land: return "Land";
    case shockwave::SurfaceKind::Air:  return "Air";
    }
    return "?";
}

const char *warheadName(unsigned w)
{
    switch (w) {
    case 1u: return "HE";
    case 2u: return "Cluster";
    case 4u: return "Incendiary";
    case 6u: return "Thermobaric";
    case 7u: return "FocusedJet";
    default: return "Other";
    }
}

void clearTarget(id<MTLCommandBuffer> cmd, id<MTLTexture> color, id<MTLTexture> depth,
                 double cr, double cg, double cb)
{
    auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = color;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].clearColor = MTLClearColorMake(cr, cg, cb, 1.0);
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.depthAttachment.texture = depth;
    pass.depthAttachment.loadAction = MTLLoadActionClear;
    pass.depthAttachment.clearDepth = 1.0;
    pass.depthAttachment.storeAction = MTLStoreActionStore;
    [[cmd renderCommandEncoderWithDescriptor:pass] endEncoding];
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

        // Verify typed SurfaceKind -> wire mapping matches phonkNuclearMSL
        static_assert(storm_metal::PhonkNuclearRenderer::surfaceKindToWire(shockwave::SurfaceKind::Air) == 0u);
        static_assert(storm_metal::PhonkNuclearRenderer::surfaceKindToWire(shockwave::SurfaceKind::Sea) == 1u);
        static_assert(storm_metal::PhonkNuclearRenderer::surfaceKindToWire(shockwave::SurfaceKind::Land) == 2u);

        // Original fireball, then identical smoke in daylight, darkness and dense fog (using legacy & typed overload).
        double brightness[4]{};
        for (int scene = 0; scene < 4; ++scene) {
            storm_metal::SmokeLighting air{};
            if (scene == 2) air.incident = {.1f, .1f, .1f};
            if (scene == 3) air.extinction = .03f;
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.03, 0.05, 0.08);
            const float center[3] = {0.f, 0.f, 0.f};
            const simd_float3 zeroOrigin = simd_make_float3(0.f, 0.f, 0.f);
            const bool ok = scene == 0
                ? nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                 center, 220.f, 0.95f, 13.f, 290.f, 8.f, false, 0u, 0.f, air)
                : nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                 center, 220.f, 3.5f, 13.f, 290.f, 8.f, shockwave::SurfaceKind::Sea, false, 0.f, air);
            assert(ok);
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            brightness[scene] = readStats(color).luma;
        }
        assert(brightness[0] > 16.0);
        printf("Nuclear smoke: day %.3f night %.3f fog %.3f\n", brightness[1], brightness[2], brightness[3]);
        assert(brightness[1] > brightness[2] && brightness[2] > brightness[3]);

        // Nuclear Sea / Land / Air parity via typed SurfaceKind overload at smoke+base-surge+Mach-stem age.
        const shockwave::SurfaceKind surfOrder[3] = {
            shockwave::SurfaceKind::Sea, shockwave::SurfaceKind::Land, shockwave::SurfaceKind::Air
        };
        const simd_float3 zeroOrigin = simd_make_float3(0.f, 0.f, 0.f);
        FrameStats nucStats[3]{};
        for (int s = 0; s < 3; ++s) {
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
            const float center[3] = {0.f, 0.f, 0.f};
            const bool ok = nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                           center, 220.f, 3.5f, 13.f, 290.f, 8.f, surfOrder[s], false, 0.f, {});
            assert(ok);
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            nucStats[s] = readStats(color);
            assert(nucStats[s].luma > 9.0);
            printf("Nuclear/%-4s t=3.5s: luma=%6.2f RGB=(%5.2f,%5.2f,%5.2f) R-B=%+6.2f\n",
                   surfaceName(surfOrder[s]), nucStats[s].luma, nucStats[s].r, nucStats[s].g, nucStats[s].b, nucStats[s].warmRB());
        }
        const double nucDiffLS = meanAbsDelta(nucStats[1], nucStats[0]);
        const double nucDiffAS = meanAbsDelta(nucStats[2], nucStats[0]);
        const double nucDiffAL = meanAbsDelta(nucStats[2], nucStats[1]);
        printf("Nuclear deltas: dRB(L-S)=%+6.2f MAD(L,S)=%.2f MAD(A,S)=%.2f MAD(A,L)=%.2f\n",
               nucStats[1].warmRB() - nucStats[0].warmRB(), nucDiffLS, nucDiffAS, nucDiffAL);
        assert(nucStats[1].warmRB() > nucStats[0].warmRB() + 1.5);
        assert(nucDiffLS > 2.0 && nucDiffAS > 1.0 && nucDiffAL > 1.0);

        // Verify Land opticsLife clamp at t=6.0s and progressive late turbulent erosion on Sea (t=5.6s -> 6.8s -> 8.2s)
        {
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
            const float center[3] = {0.f, 0.f, 0.f};
            const bool ok = nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                           center, 220.f, 6.0f, 13.f, 450.f, 8.f, shockwave::SurfaceKind::Land, false, 0.f, {});
            assert(ok);
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            assert(readStats(color).luma > 9.0);
        }
        {
            const simd_float3 nucLateEye = {0.f, 520.f, 1350.f};
            const auto nucLateView = lookAt(nucLateEye, simd_make_float3(0.f, 620.f, 0.f));
            const float lateAges[3] = {5.6f, 7.0f, 8.4f};
            FrameStats lateNuc[3]{};
            for (int k = 0; k < 3; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                const float center[3] = {0.f, 0.f, 0.f};
                const bool ok = nuclear.encode(device, cmd, color, depth, nucLateView, proj, zeroOrigin, vp,
                                               center, 220.f, lateAges[k], 13.f, 1400.f, 9.0f,
                                               shockwave::SurfaceKind::Sea, false, 0.f, {});
                assert(ok);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                lateNuc[k] = readStats(color);
            }
            printf("Nuclear/Sea erosion: t=5.6s luma=%.2f (mass=%.2f), t=7.0s luma=%.2f (mass=%.2f), t=8.4s luma=%.2f (mass=%.2f)\n",
                   lateNuc[0].luma, lateNuc[0].activeMass, lateNuc[1].luma, lateNuc[1].activeMass,
                   lateNuc[2].luma, lateNuc[2].activeMass);
            assert(lateNuc[0].activeMass > lateNuc[1].activeMass && lateNuc[1].activeMass > lateNuc[2].activeMass);
            assert(lateNuc[1].activeMass > 1.0); // mid-erosion t=7.0s still retains distinct turbulent knots
            assert(meanAbsDelta(lateNuc[0], lateNuc[1]) > 1.0 && meanAbsDelta(lateNuc[1], lateNuc[2]) > 0.5);
        }

        // Encode ALL 5 conventional warheads x Sea / Land / Air at both early active age and smoke/base-surge age.
        // Low-angle upward view frames both ground base-surge dust skirts (Sea/Land) and climbing Midair plumes.
        const unsigned warheads[] = {1u, 2u, 4u, 6u, 7u};
        const storm_metal::ClusterImpactSurface ciSurfaces[3] = {
            storm_metal::ClusterImpactSurface::Sea,
            storm_metal::ClusterImpactSurface::Land,
            storm_metal::ClusterImpactSurface::Air,
        };
        for (unsigned wh : warheads) {
            const float whScale = (wh == 6u) ? 1.40f : (wh == 2u) ? 0.88f : 1.0f;
            const simd_float3 cEye = {0.f, 2.f * whScale, 76.f * whScale};
            const auto cView = lookAt(cEye, simd_make_float3(0.f, 40.f * whScale, 0.f));
            // Early active burst check (fireball/jet/Mach-stem/ejecta)
            FrameStats early[3]{};
            for (int s = 0; s < 3; ++s) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                assert(impact.captureBackground(device, cmd, color, true));
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = {0.f, 0.f, float(halfTex.width), float(halfTex.height)};
                const bool ok = impact.encode(device, cmd, halfTex, depth, cView, proj, {0, 0, 0}, hvp,
                                              {0.f, 0.f, 0.f}, 18.f, 0.25f, ciSurfaces[s], 7.f,
                                              {0.f, -0.8f, 0.6f}, wh, enc);
                assert(ok);
                impact.endHalfBatch(cmd, color, enc, vp);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                early[s] = readStats(color);
                assert(early[s].luma > 8.0);
            }

            // Plume + base-surge chrominance parity check
            const float plumeAge = (wh == 7u) ? 0.90f : 1.80f;
            FrameStats plume[3]{};
            for (int s = 0; s < 3; ++s) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                assert(impact.captureBackground(device, cmd, color, true));
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = {0.f, 0.f, float(halfTex.width), float(halfTex.height)};
                const bool ok = impact.encode(device, cmd, halfTex, depth, cView, proj, {0, 0, 0}, hvp,
                                              {0.f, 0.f, 0.f}, 18.f, plumeAge, ciSurfaces[s], 7.f,
                                              {0.f, -0.8f, 0.6f}, wh, enc);
                assert(ok);
                impact.endHalfBatch(cmd, color, enc, vp);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                plume[s] = readStats(color);
                assert(plume[s].luma > 8.0);
                printf("%-11s/%-4s t=%.2fs: luma=%6.2f RGB=(%5.2f,%5.2f,%5.2f) R-B=%+6.2f (t=0.25 luma=%6.2f)\n",
                       warheadName(wh), surfaceName(surfOrder[s]), plumeAge,
                       plume[s].luma, plume[s].r, plume[s].g, plume[s].b, plume[s].warmRB(), early[s].luma);
            }
            const double dRB = plume[1].warmRB() - plume[0].warmRB();
            const double madLS = meanAbsDelta(plume[1], plume[0]);
            const double madAS = meanAbsDelta(plume[2], plume[0]);
            const double madAL = meanAbsDelta(plume[2], plume[1]);
            printf("%-11s deltas: dRB(L-S)=%+6.2f MAD(L,S)=%.2f MAD(A,S)=%.2f MAD(A,L)=%.2f\n",
                   warheadName(wh), dRB, madLS, madAS, madAL);
            assert(dRB > 1.5);
            assert(madLS > 1.5 && madAS > 1.0 && madAL > 1.0);
        }

        // Midair buoyant climb, wind drift, and turbulent shred evolution check (t=0.25s -> 1.80s -> 4.50s).
        {
            const simd_float3 airEye = {0.f, 152.f, 365.f};
            const auto airView = lookAt(airEye, simd_make_float3(0.f, 152.f, 0.f));
            const float midAges[3] = {0.25f, 1.80f, 4.50f};
            FrameStats mid[3]{};
            for (int k = 0; k < 3; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                assert(impact.captureBackground(device, cmd, color, true));
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = {0.f, 0.f, float(halfTex.width), float(halfTex.height)};
                const bool ok = impact.encode(device, cmd, halfTex, depth, airView, proj, {0, 0, 0}, hvp,
                                              {0.f, 0.f, 0.f}, 18.f, midAges[k], storm_metal::ClusterImpactSurface::Air,
                                              7.f, {0.f, -0.8f, 0.6f}, 1u, enc);
                assert(ok);
                impact.endHalfBatch(cmd, color, enc, vp);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                mid[k] = readStats(color);
                printf("Midair/HE   t=%.2fs: luma=%6.2f mass=%6.2f centroid=(%6.2f,%6.2f) topRowE=%.2f\n",
                       midAges[k], mid[k].luma, mid[k].activeMass, mid[k].cx, mid[k].cy, mid[k].topRowEnergy);
                assert(mid[k].activeMass > 0.5);
                // Ensure rising plume never clips against the top of the viewport/scissor box.
                assert(mid[k].topRowEnergy < 5.0);
            }
            const double climb01 = mid[0].cy - mid[1].cy; // smaller pixel Y == higher in sky
            const double climb12 = mid[1].cy - mid[2].cy;
            const double drift02 = std::abs(mid[2].cx - mid[0].cx);
            const double mad01 = meanAbsDelta(mid[0], mid[1]);
            const double mad12 = meanAbsDelta(mid[1], mid[2]);
            printf("Midair/HE evolution: climb(0.25->1.80)=%+.2fpx climb(1.80->4.50)=%+.2fpx |dX|=%.2fpx MAD(0.25,1.80)=%.2f MAD(1.80,4.50)=%.2f\n",
                   climb01, climb12, drift02, mad01, mad12);
            assert(climb01 > 20.0 && climb12 > 20.0);
            assert(drift02 > 1.5);
            assert(mad01 > 1.5 && mad12 > 1.0);
            // Late-stage shred dissipation lowers integrated smoke mass relative to peak mid-stage cloud.
            assert(mid[2].activeMass < mid[1].activeMass);
        }

        // Surface HE buoyant climb + downwind drift + late shred check (t=0.25s -> 1.80s -> 6.50s).
        {
            const simd_float3 surfEye = {0.f, 95.f, 260.f};
            const auto surfView = lookAt(surfEye, simd_make_float3(0.f, 95.f, 0.f));
            const float surfAges[3] = {0.25f, 1.80f, 6.50f};
            FrameStats surf[3]{};
            for (int k = 0; k < 3; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                assert(impact.captureBackground(device, cmd, color, true));
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = {0.f, 0.f, float(halfTex.width), float(halfTex.height)};
                const bool ok = impact.encode(device, cmd, halfTex, depth, surfView, proj, {0, 0, 0}, hvp,
                                              {0.f, 0.f, 0.f}, 18.f, surfAges[k], storm_metal::ClusterImpactSurface::Land,
                                              7.f, {0.f, -0.8f, 0.6f}, 1u, enc);
                assert(ok);
                impact.endHalfBatch(cmd, color, enc, vp);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                surf[k] = readStats(color);
                printf("Surface/HE  t=%.2fs: luma=%6.2f mass=%6.2f centroid=(%6.2f,%6.2f) topRowE=%.2f\n",
                       surfAges[k], surf[k].luma, surf[k].activeMass, surf[k].cx, surf[k].cy, surf[k].topRowEnergy);
                assert(surf[k].activeMass > 0.5);
                assert(surf[k].topRowEnergy < 5.0);
            }
            const double sClimb01 = surf[0].cy - surf[1].cy;
            const double sClimb12 = surf[1].cy - surf[2].cy;
            const double sDrift02 = std::abs(surf[2].cx - surf[0].cx);
            printf("Surface/HE evolution: climb(0.25->1.80)=%+.2fpx climb(1.80->6.50)=%+.2fpx |dX|=%.2fpx\n",
                   sClimb01, sClimb12, sDrift02);
            assert(sClimb01 > 5.0 && sClimb12 > 15.0);
            assert(sDrift02 > 4.0);
            assert(surf[2].activeMass < surf[1].activeMass);
        }

        std::printf("All Metal explosion shader & renderer GPU checks passed.\n");
    }
    return 0;
}

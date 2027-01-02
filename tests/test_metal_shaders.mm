#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <shockwave/metal/cluster_impact_preload.hpp>
#include <shockwave/metal/cluster_impact_render.hpp>
#include <shockwave/metal/phonk_ordnance_render.hpp>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <limits>
#include <vector>

namespace {

inline simd_float2 f2(float x, float y) { return simd_make_float2(x, y); }
inline simd_float3 f3(float x, float y, float z) { return simd_make_float3(x, y, z); }
inline simd_float4 f4(float x, float y, float z, float w) { return simd_make_float4(x, y, z, w); }

simd_float4x4 lookAt(simd_float3 eye, simd_float3 target)
{
    const auto z = simd_normalize(eye - target);
    const auto x = simd_normalize(simd_cross(f3(0.f, 1.f, 0.f), z));
    const auto y = simd_cross(z, x);
    return simd_matrix(
        f4(x.x, y.x, z.x, 0.f),
        f4(x.y, y.y, z.y, 0.f),
        f4(x.z, y.z, z.z, 0.f),
        f4(-simd_dot(x, eye), -simd_dot(y, eye), -simd_dot(z, eye), 1.f));
}

simd_float4x4 perspective(float aspect, bool reverseZ = false)
{
    const float f = 1.f / std::tanf(55.f * 3.14159265f / 360.f);
    const float n = 0.5f, far = 4000.f;
    if (reverseZ) {
        return simd_matrix(
            f4(f / aspect, 0.f, 0.f, 0.f),
            f4(0.f, f, 0.f, 0.f),
            f4(0.f, 0.f, n / (far - n), -1.f),
            f4(0.f, 0.f, n * far / (far - n), 0.f));
    }
    return simd_matrix(
        f4(f / aspect, 0.f, 0.f, 0.f),
        f4(0.f, f, 0.f, 0.f),
        f4(0.f, 0.f, far / (n - far), -1.f),
        f4(0.f, 0.f, n * far / (n - far), 0.f));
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

struct RoiStats {
    double r = 0.0, g = 0.0, b = 0.0, luma = 0.0, excess = 0.0;
    double maxChroma = 0.0;
    double peakB = 0.0, peakLuma = 0.0;
    size_t count = 0;
};

RoiStats readRoi(const FrameStats &fs, NSUInteger w, NSUInteger h,
                 NSUInteger x0, NSUInteger y0, NSUInteger x1, NSUInteger y1,
                 double bgR = 5.1, double bgG = 7.65, double bgB = 12.75)
{
    x1 = std::min(x1, w);
    y1 = std::min(y1, h);
    RoiStats out{};
    for (NSUInteger y = y0; y < y1; ++y) {
        for (NSUInteger x = x0; x < x1; ++x) {
            const size_t i = (y * w + x) * 4;
            const double r = fs.rgba[i], g = fs.rgba[i + 1], b = fs.rgba[i + 2];
            const double lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            out.r += r;
            out.g += g;
            out.b += b;
            out.luma += lum;
            out.excess += std::max(0.0, r - bgR) + std::max(0.0, g - bgG) + std::max(0.0, b - bgB);
            const double ch = std::max({std::abs(r - g), std::abs(g - b), std::abs(r - b)});
            out.maxChroma = std::max(out.maxChroma, ch);
            out.peakB = std::max(out.peakB, b);
            out.peakLuma = std::max(out.peakLuma, lum);
            ++out.count;
        }
    }
    if (out.count > 0) {
        out.r /= double(out.count);
        out.g /= double(out.count);
        out.b /= double(out.count);
        out.luma /= double(out.count);
        out.excess /= double(out.count);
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

double roiMeanAbsDelta(const FrameStats &a, const FrameStats &b, NSUInteger w, NSUInteger h,
                       NSUInteger x0, NSUInteger y0, NSUInteger x1, NSUInteger y1)
{
    x1 = std::min(x1, w);
    y1 = std::min(y1, h);
    double sum = 0.0;
    size_t n = 0;
    for (NSUInteger y = y0; y < y1; ++y) {
        for (NSUInteger x = x0; x < x1; ++x) {
            const size_t i = (y * w + x) * 4;
            sum += std::abs(int(a.rgba[i]) - int(b.rgba[i]))
                 + std::abs(int(a.rgba[i + 1]) - int(b.rgba[i + 1]))
                 + std::abs(int(a.rgba[i + 2]) - int(b.rgba[i + 2]));
            ++n;
        }
    }
    return n > 0 ? sum / double(n * 3) : 0.0;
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
                 double cr, double cg, double cb, bool reverseZ = false)
{
    auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = color;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].clearColor = MTLClearColorMake(cr, cg, cb, 1.0);
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.depthAttachment.texture = depth;
    pass.depthAttachment.loadAction = MTLLoadActionClear;
    pass.depthAttachment.clearDepth = reverseZ ? 0.0 : 1.0;
    pass.depthAttachment.storeAction = MTLStoreActionStore;
    [[cmd renderCommandEncoderWithDescriptor:pass] endEncoding];
}

// Helper 3D geometry renderer for opaque depth blockers, ground planes, crater cavities, and refraction test patterns.
struct SceneHelper {
    struct Vertex {
        simd_float3 pos;
        simd_float4 color;
    };
    struct Uniforms {
        simd_float4x4 vp;
    };
    id<MTLRenderPipelineState> pipe = nil;
    id<MTLDepthStencilState> dssStd = nil;
    id<MTLDepthStencilState> dssRev = nil;

    bool init(id<MTLDevice> device)
    {
        static const char *src = R"MSL(
        #include <metal_stdlib>
        using namespace metal;
        struct VIn { float3 pos; float4 color; };
        struct VOut { float4 pos [[position]]; float4 color; };
        struct U { float4x4 vp; };
        vertex VOut helper_vs(uint vid [[vertex_id]], const device VIn *verts [[buffer(0)]], constant U &u [[buffer(1)]]) {
            VOut o;
            o.pos = u.vp * float4(verts[vid].pos, 1.f);
            o.color = verts[vid].color;
            return o;
        }
        fragment float4 helper_fs(VOut in [[stage_in]]) { return in.color; }
        )MSL";
        NSError *err = nil;
        id<MTLLibrary> lib = [device newLibraryWithSource:[NSString stringWithUTF8String:src] options:nil error:&err];
        if (!lib) {
            fprintf(stderr, "Helper shader failed: %s\n", err.localizedDescription.UTF8String);
            return false;
        }
        auto pd = [MTLRenderPipelineDescriptor new];
        pd.vertexFunction = [lib newFunctionWithName:@"helper_vs"];
        pd.fragmentFunction = [lib newFunctionWithName:@"helper_fs"];
        pd.colorAttachments[0].pixelFormat = MTLPixelFormatRGBA8Unorm;
        pd.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
        pipe = [device newRenderPipelineStateWithDescriptor:pd error:&err];
        if (!pipe) return false;

        auto ds0 = [MTLDepthStencilDescriptor new];
        ds0.depthCompareFunction = MTLCompareFunctionLessEqual;
        ds0.depthWriteEnabled = YES;
        dssStd = [device newDepthStencilStateWithDescriptor:ds0];

        auto ds1 = [MTLDepthStencilDescriptor new];
        ds1.depthCompareFunction = MTLCompareFunctionGreaterEqual;
        ds1.depthWriteEnabled = YES;
        dssRev = [device newDepthStencilStateWithDescriptor:ds1];
        return dssStd && dssRev;
    }

    void drawTriangles(id<MTLCommandBuffer> cmd, id<MTLTexture> color, id<MTLTexture> depth,
                       const simd_float4x4 &vp, const std::vector<Vertex> &verts, bool reverseZ = false) const
    {
        if (verts.empty()) return;
        auto pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = color;
        pass.colorAttachments[0].loadAction = MTLLoadActionLoad;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        pass.depthAttachment.texture = depth;
        pass.depthAttachment.loadAction = MTLLoadActionLoad;
        pass.depthAttachment.storeAction = MTLStoreActionStore;
        auto enc = [cmd renderCommandEncoderWithDescriptor:pass];
        [enc setRenderPipelineState:pipe];
        [enc setDepthStencilState:(reverseZ ? dssRev : dssStd)];
        Uniforms u{vp};
        [enc setVertexBytes:verts.data() length:verts.size() * sizeof(Vertex) atIndex:0];
        [enc setVertexBytes:&u length:sizeof(u) atIndex:1];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:verts.size()];
        [enc endEncoding];
    }

    static void pushQuad(std::vector<Vertex> &v, simd_float3 a, simd_float3 b, simd_float3 c, simd_float3 d, simd_float4 col)
    {
        v.push_back({a, col}); v.push_back({b, col}); v.push_back({c, col});
        v.push_back({a, col}); v.push_back({c, col}); v.push_back({d, col});
    }
};

simd_float2 projectPixel(const simd_float4x4 &vp, simd_float3 pt, NSUInteger w, NSUInteger h)
{
    const simd_float4 clip = simd_mul(vp, simd_make_float4(pt, 1.f));
    const float px = (clip.x / clip.w * 0.5f + 0.5f) * float(w);
    const float py = (0.5f - clip.y / clip.w * 0.5f) * float(h);
    return f2(px, py);
}

} // namespace

int main()
{
    @autoreleasepool {
        // Compile-time ABI assertions (MASTER-ABSOLUTE-SPEC §3.1 & §4.2)
        static_assert(sizeof(storm_metal::PhonkNuclearUniforms) == 256);
        static_assert(sizeof(storm_metal::PhonkObstacleBuffer) == 272);
        static_assert(sizeof(storm_metal::ClusterImpactUniforms) == 288);
        static_assert(storm_metal::PhonkNuclearRenderer::surfaceKindToWire(shockwave::SurfaceKind::Air) == 0u);
        static_assert(storm_metal::PhonkNuclearRenderer::surfaceKindToWire(shockwave::SurfaceKind::Sea) == 1u);
        static_assert(storm_metal::PhonkNuclearRenderer::surfaceKindToWire(shockwave::SurfaceKind::Land) == 2u);
        static_assert(storm_metal::ClusterImpactRenderer::surfaceKindToCluster(shockwave::SurfaceKind::Sea) == storm_metal::ClusterImpactSurface::Sea);
        static_assert(storm_metal::ClusterImpactRenderer::surfaceKindToCluster(shockwave::SurfaceKind::Land) == storm_metal::ClusterImpactSurface::Land);
        static_assert(storm_metal::ClusterImpactRenderer::surfaceKindToCluster(shockwave::SurfaceKind::Air) == storm_metal::ClusterImpactSurface::Air);

        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (!device) {
            std::printf("No Metal device available; skipping Metal GPU test.\n");
            return 0;
        }
        id<MTLCommandQueue> queue = [device newCommandQueue];
        assert(queue != nil);

        SceneHelper helper{};
        assert(helper.init(device));

        constexpr NSUInteger W = 320, H = 180;
        auto cd = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                     width:W height:H mipmapped:NO];
        cd.storageMode = MTLStorageModeShared;
        cd.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
        auto zd = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatDepth32Float
                                                                     width:W height:H mipmapped:NO];
        zd.storageMode = MTLStorageModePrivate;
        zd.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;

        id<MTLTexture> color = [device newTextureWithDescriptor:cd];
        id<MTLTexture> depth = [device newTextureWithDescriptor:zd];
        assert(color && depth);

        storm_metal::PhonkNuclearRenderer nuclear;
        storm_metal::ClusterImpactRenderer impact;
        storm_metal::ClusterImpactPreload preload;
        assert(preload.phase() == storm_metal::ClusterImpactPreload::Phase::Idle);

        const simd_float3 eye = f3(0.f, 180.f, 520.f);
        const auto view = lookAt(eye, f3(0.f, 120.f, 0.f));
        const auto proj = perspective(float(W) / float(H), false);
        const auto projRev = perspective(float(W) / float(H), true);
        const simd_float4 vp = f4(0.f, 0.f, float(W), float(H));
        const simd_float3 zeroOrigin = f3(0.f, 0.f, 0.f);
        const float origin3[3] = {0.f, 0.f, 0.f};

        // 1) Nuclear fireball + daylight / night / fog lighting
        double brightness[4]{};
        for (int scene = 0; scene < 4; ++scene) {
            storm_metal::SmokeLighting air{};
            if (scene == 2) air.incident = f3(.1f, .1f, .1f);
            if (scene == 3) air.extinction = .03f;
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.03, 0.05, 0.08);
            const bool ok = scene == 0
                ? nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                 origin3, 220.f, 0.95f, 13.f, 290.f, 8.f, false, 0u, 0.f, air)
                : nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                 origin3, 220.f, 3.5f, 13.f, 290.f, 8.f, shockwave::SurfaceKind::Sea, false, 0.f, air);
            assert(ok);
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            brightness[scene] = readStats(color).luma;
        }
        assert(brightness[0] > 16.0);
        printf("Nuclear smoke: day %.3f night %.3f fog %.3f\n", brightness[1], brightness[2], brightness[3]);
        assert(brightness[1] > brightness[2] && brightness[2] > brightness[3]);

        // 2) Nuclear Sea / Land / Air parity (with Wilson dome + twin collars + Beer-Powder)
        const shockwave::SurfaceKind surfOrder[3] = {
            shockwave::SurfaceKind::Sea, shockwave::SurfaceKind::Land, shockwave::SurfaceKind::Air
        };
        FrameStats nucStats[3]{};
        for (int s = 0; s < 3; ++s) {
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
            const bool ok = nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                           origin3, 220.f, 3.5f, 13.f, 290.f, 8.f, surfOrder[s], false, 0.f, {});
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

        // 3) Nuclear Land late-age non-clipping past opticsLife = 5.5s (t = 6.5s) + Sea late erosion
        {
            const simd_float3 lateEye = f3(0.f, 440.f, 1320.f);
            const auto lateView = lookAt(lateEye, f3(40.f, 420.f, 0.f));
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
            const bool ok = nuclear.encode(device, cmd, color, depth, lateView, proj, zeroOrigin, vp,
                                           origin3, 220.f, 6.5f, 13.f, 1400.f, 8.f,
                                           shockwave::SurfaceKind::Land, false, 0.f, {}, f2(24.f, 8.f));
            assert(ok);
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            const FrameStats landLate = readStats(color);
            printf("Nuclear/Land t=6.5s (past opticsLife): luma=%.2f mass=%.2f topRowE=%.2f\n",
                   landLate.luma, landLate.activeMass, landLate.topRowEnergy);
            assert(landLate.luma > 9.0 && landLate.activeMass > 2.0 && landLate.topRowEnergy < 5.0);
        }
        {
            const simd_float3 nucLateEye = f3(0.f, 440.f, 1320.f);
            const auto nucLateView = lookAt(nucLateEye, f3(0.f, 420.f, 0.f));
            const float lateAges[3] = {5.6f, 7.0f, 8.4f};
            FrameStats lateNuc[3]{};
            for (int k = 0; k < 3; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                const bool ok = nuclear.encode(device, cmd, color, depth, nucLateView, proj, zeroOrigin, vp,
                                               origin3, 220.f, lateAges[k], 13.f, 1400.f, 9.0f,
                                               shockwave::SurfaceKind::Sea, false, 0.f, {});
                assert(ok);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                lateNuc[k] = readStats(color);
            }
            printf("Nuclear/Sea erosion: t=5.6s mass=%.2f, t=7.0s mass=%.2f, t=8.4s mass=%.2f\n",
                   lateNuc[0].activeMass, lateNuc[1].activeMass, lateNuc[2].activeMass);
            assert(lateNuc[0].activeMass > lateNuc[1].activeMass && lateNuc[1].activeMass > lateNuc[2].activeMass);
            assert(lateNuc[1].activeMass > 1.0);
            assert(meanAbsDelta(lateNuc[0], lateNuc[1]) > 1.0 && meanAbsDelta(lateNuc[1], lateNuc[2]) > 0.5);
        }

        // 4) Nuclear light=true fast path across Sea / Land / Air
        {
            FrameStats lightStats[3]{};
            for (int s = 0; s < 3; ++s) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                const bool ok = nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp,
                                               origin3, 220.f, 2.8f, 13.f, 240.f, 8.f, surfOrder[s], true, 0.f, {});
                assert(ok);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                lightStats[s] = readStats(color);
                assert(lightStats[s].luma > 8.5);
            }
            printf("Nuclear light=true: Sea=%.2f Land=%.2f Air=%.2f dRB(L-S)=%+.2f\n",
                   lightStats[0].luma, lightStats[1].luma, lightStats[2].luma,
                   lightStats[1].warmRB() - lightStats[0].warmRB());
            assert(lightStats[1].warmRB() > lightStats[0].warmRB() + 1.0);
        }

        // 5) All 5 conventional warheads x Sea / Land / Air (via typed SurfaceKind overload!)
        const unsigned warheads[] = {1u, 2u, 4u, 6u, 7u};
        for (unsigned wh : warheads) {
            const float whScale = (wh == 6u) ? 1.40f : (wh == 2u) ? 0.88f : 1.0f;
            const simd_float3 cEye = f3(0.f, 2.f * whScale, 76.f * whScale);
            const auto cView = lookAt(cEye, f3(0.f, 40.f * whScale, 0.f));
            FrameStats early[3]{};
            for (int s = 0; s < 3; ++s) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                assert(impact.captureBackground(device, cmd, color, true));
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = f4(0.f, 0.f, float(halfTex.width), float(halfTex.height));
                const bool ok = impact.encode(device, cmd, halfTex, depth, cView, proj, zeroOrigin, hvp,
                                              f3(0.f, 0.f, 0.f), 18.f, 0.25f, surfOrder[s], 7.f,
                                              f3(0.f, -0.8f, 0.6f), wh, enc);
                assert(ok);
                impact.endHalfBatch(cmd, color, enc, vp);
                [cmd commit];
                [cmd waitUntilCompleted];
                assert(cmd.status == MTLCommandBufferStatusCompleted);
                early[s] = readStats(color);
                assert(early[s].luma > 8.0);
            }
            const float plumeAge = (wh == 7u) ? 0.90f : 1.80f;
            FrameStats plume[3]{};
            for (int s = 0; s < 3; ++s) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = f4(0.f, 0.f, float(halfTex.width), float(halfTex.height));
                const bool ok = impact.encode(device, cmd, halfTex, depth, cView, proj, zeroOrigin, hvp,
                                              f3(0.f, 0.f, 0.f), 18.f, plumeAge, surfOrder[s], 7.f,
                                              f3(0.f, -0.8f, 0.6f), wh, enc);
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

        // 6) FocusedContact (warhead == 11) active glint + post-lifetime zero energy
        {
            const simd_float3 fcEye = f3(0.f, 8.f, 24.f);
            const auto fcView = lookAt(fcEye, f3(0.f, 0.f, 0.f));
            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
            const bool ok = impact.encode(device, cmd, color, depth, fcView, proj, zeroOrigin, vp,
                                          f3(0.f, 0.f, 0.f), storm::focused_contact_art::extent, 0.06f,
                                          shockwave::SurfaceKind::Land, 3.f, f3(0.f, -0.8f, 0.6f),
                                          storm_metal::focusedContactStyle);
            assert(ok);
            [cmd commit];
            [cmd waitUntilCompleted];
            const FrameStats fcActive = readStats(color);

            id<MTLCommandBuffer> cmd2 = [queue commandBuffer];
            clearTarget(cmd2, color, depth, 0.02, 0.03, 0.05);
            assert(impact.encode(device, cmd2, color, depth, fcView, proj, zeroOrigin, vp,
                                 f3(0.f, 0.f, 0.f), storm::focused_contact_art::extent, 0.30f,
                                 shockwave::SurfaceKind::Land, 3.f, f3(0.f, -0.8f, 0.6f),
                                 storm_metal::focusedContactStyle));
            [cmd2 commit];
            [cmd2 waitUntilCompleted];
            const FrameStats fcDone = readStats(color);
            printf("FocusedContact: t=0.06s luma=%.2f mass=%.2f | t=0.30s mass=%.2f\n",
                   fcActive.luma, fcActive.activeMass, fcDone.activeMass);
            assert(fcActive.activeMass > 0.25 && fcActive.luma > fcDone.luma + 0.8);
            assert(fcDone.activeMass < 0.01);
        }

        // 7) FocusedJet 18-24m forward standoff dead-straight lance ABOVE ground + ZERO backward sky-laser + late turbulent smoke
        {
            const simd_float3 jEye = f3(0.f, 22.f, 82.f);
            const auto jView = lookAt(jEye, f3(0.f, 16.f, 0.f));
            const auto jVP = simd_mul(proj, jView);
            std::vector<SceneHelper::Vertex> groundVerts;
            SceneHelper::pushQuad(groundVerts,
                                  f3(-200.f, 0.f, -200.f), f3(200.f, 0.f, -200.f),
                                  f3(200.f, 0.f,  200.f), f3(-200.f, 0.f, 200.f),
                                  f4(0.05f, 0.05f, 0.05f, 1.f));
            for (int s = 0; s < 2; ++s) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                helper.drawTriangles(cmd, color, depth, jVP, groundVerts, false);
                const bool ok = impact.encode(device, cmd, color, depth, jView, proj, zeroOrigin, vp,
                                              f3(0.f, 0.f, 0.f), 14.f, 0.14f, surfOrder[s], 5.f,
                                              f3(0.50f, -0.76f, 0.41f), storm_metal::tandemWarhead);
                assert(ok);
                [cmd commit];
                [cmd waitUntilCompleted];
                const FrameStats js = readStats(color);
                // Tight ROI along forward standoff lance shaft (17m back along -inc, strictly between 21.7m standoff nose & ground)
                const simd_float2 midPx = projectPixel(jVP, f3(-8.5f, 13.0f, -7.0f), W, H);
                const NSUInteger x0 = NSUInteger(std::clamp(midPx.x - 16.f, 0.f, float(W - 1)));
                const NSUInteger x1 = NSUInteger(std::clamp(midPx.x + 16.f, 1.f, float(W)));
                const NSUInteger y0 = NSUInteger(std::clamp(midPx.y - 16.f, 0.f, float(H - 1)));
                const NSUInteger y1 = NSUInteger(std::clamp(midPx.y + 16.f, 1.f, float(H)));
                const RoiStats lanceRoi = readRoi(js, W, H, x0, y0, x1, y1);
                // Verify ZERO backward sky-laser shooting above the 24m standoff ceiling (~38m back along -inc)
                const simd_float2 skyPx = projectPixel(jVP, f3(-19.0f, 29.0f, -15.5f), W, H);
                const NSUInteger sx0 = NSUInteger(std::clamp(skyPx.x - 12.f, 0.f, float(W - 1)));
                const NSUInteger sx1 = NSUInteger(std::clamp(skyPx.x + 12.f, 1.f, float(W)));
                const NSUInteger sy0 = NSUInteger(std::clamp(skyPx.y - 12.f, 0.f, float(H - 1)));
                const NSUInteger sy1 = NSUInteger(std::clamp(skyPx.y + 12.f, 1.f, float(H)));
                const RoiStats skyRoi = readRoi(js, W, H, sx0, sy0, sx1, sy1);
                printf("FocusedJet/%-4s standoff lance above ground: peakB=%.1f meanRGB=(%.1f,%.1f,%.1f) | aboveStandoffPeakB=%.1f\n",
                       surfaceName(surfOrder[s]), lanceRoi.peakB, lanceRoi.r, lanceRoi.g, lanceRoi.b, skyRoi.peakB);
                assert(lanceRoi.peakB > 200.0);
                assert(lanceRoi.b > lanceRoi.r + 3.0);
                assert(skyRoi.peakB < 35.0);
            }

            // Late-time turbulent smoke check across Land, Sea, and Midair (t = 2.2s)
            for (int s = 0; s < 3; ++s) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                if (s < 2) helper.drawTriangles(cmd, color, depth, jVP, groundVerts, false);
                const simd_float3 pos = (s == 2) ? f3(0.f, 18.f, 0.f) : f3(0.f, 0.f, 0.f);
                const bool ok = impact.encode(device, cmd, color, depth, jView, proj, zeroOrigin, vp,
                                              pos, 14.f, 2.20f, surfOrder[s], 5.f,
                                              f3(0.50f, -0.76f, 0.41f), storm_metal::tandemWarhead);
                assert(ok);
                [cmd commit];
                [cmd waitUntilCompleted];
                const FrameStats lateS = readStats(color);
                printf("FocusedJet/%-4s late smoke t=2.2s: mass=%.2f luma=%.2f\n",
                       surfaceName(surfOrder[s]), lateS.activeMass, lateS.luma);
                assert(lateS.activeMass > 0.05);
            }
        }

        // 8) Opaque foreground depth blocker occlusion + ZERO chromatic fringe bleed + Physical Cauchy B > G > R
        {
            const simd_float3 oEye = f3(0.f, 60.f, 420.f);
            const auto oView = lookAt(oEye, f3(0.f, 60.f, 0.f));
            const auto oVP = simd_mul(proj, oView);

            std::vector<SceneHelper::Vertex> bgVerts;
            for (int col = 0; col < 16; ++col) {
                const float xA = -420.f + float(col) * 52.5f;
                const float xB = xA + 52.5f;
                const float lum = (col % 2 == 0) ? 0.12f : 0.88f;
                SceneHelper::pushQuad(bgVerts,
                                      f3(xA, -40.f, -220.f), f3(xB, -40.f, -220.f),
                                      f3(xB, 340.f, -220.f), f3(xA, 340.f, -220.f),
                                      f4(lum, lum, lum, 1.f));
            }
            std::vector<SceneHelper::Vertex> fgVerts;
            SceneHelper::pushQuad(fgVerts,
                                  f3(-24.f, -20.f, 260.f), f3(24.f, -20.f, 260.f),
                                  f3(24.f, 160.f, 260.f), f3(-24.f, 160.f, 260.f),
                                  f4(0.45f, 0.45f, 0.45f, 1.f));

            id<MTLCommandBuffer> cmdRef = [queue commandBuffer];
            clearTarget(cmdRef, color, depth, 0.04, 0.04, 0.04);
            helper.drawTriangles(cmdRef, color, depth, oVP, bgVerts, false);
            helper.drawTriangles(cmdRef, color, depth, oVP, fgVerts, false);
            [cmdRef commit];
            [cmdRef waitUntilCompleted];
            const FrameStats bgRef = readStats(color);

            id<MTLCommandBuffer> cmdBlast = [queue commandBuffer];
            clearTarget(cmdBlast, color, depth, 0.04, 0.04, 0.04);
            helper.drawTriangles(cmdBlast, color, depth, oVP, bgVerts, false);
            helper.drawTriangles(cmdBlast, color, depth, oVP, fgVerts, false);
            assert(nuclear.encode(device, cmdBlast, color, depth, oView, proj, zeroOrigin, vp,
                                  origin3, 120.f, 0.65f, 11.f, 175.f, 8.f,
                                  shockwave::SurfaceKind::Air, false, 0.f, {}));
            [cmdBlast commit];
            [cmdBlast waitUntilCompleted];
            const FrameStats withShock = readStats(color);

            const simd_float2 fgTL = projectPixel(oVP, f3(-20.f, 140.f, 260.f), W, H);
            const simd_float2 fgBR = projectPixel(oVP, f3( 20.f,  10.f, 260.f), W, H);
            const NSUInteger fx0 = NSUInteger(std::clamp(fgTL.x + 3.f, 0.f, float(W - 1)));
            const NSUInteger fx1 = NSUInteger(std::clamp(fgBR.x - 3.f, 1.f, float(W)));
            const NSUInteger fy0 = NSUInteger(std::clamp(fgTL.y + 3.f, 0.f, float(H - 1)));
            const NSUInteger fy1 = NSUInteger(std::clamp(fgBR.y - 3.f, 1.f, float(H)));
            const RoiStats fgRoi = readRoi(withShock, W, H, fx0, fy0, fx1, fy1);
            const double fgDelta = roiMeanAbsDelta(bgRef, withShock, W, H, fx0, fy0, fx1, fy1);
            const double shockSideDelta = roiMeanAbsDelta(bgRef, withShock, W, H, fx1 + 10, fy0, std::min(W, fx1 + 90), fy1);
            printf("Depth occlusion & 0 fringe: fgDelta=%.3f fgMaxChroma=%.2f sideShockDelta=%.2f\n",
                   fgDelta, fgRoi.maxChroma, shockSideDelta);
            assert(fgDelta < 1.0);
            assert(fgRoi.maxChroma <= 2.0);
            assert(shockSideDelta > 2.5);

            // Direct physical Cauchy sign check (B > G > R) on smooth linear gradient background
            std::vector<SceneHelper::Vertex> gradVerts;
            gradVerts.push_back({f3(-460.f, -80.f, -220.f), f4(0.0f, 0.0f, 0.0f, 1.f)});
            gradVerts.push_back({f3( 460.f, -80.f, -220.f), f4(1.0f, 1.0f, 1.0f, 1.f)});
            gradVerts.push_back({f3( 460.f, 360.f, -220.f), f4(1.0f, 1.0f, 1.0f, 1.f)});
            gradVerts.push_back({f3(-460.f, -80.f, -220.f), f4(0.0f, 0.0f, 0.0f, 1.f)});
            gradVerts.push_back({f3( 460.f, 360.f, -220.f), f4(1.0f, 1.0f, 1.0f, 1.f)});
            gradVerts.push_back({f3(-460.f, 360.f, -220.f), f4(0.0f, 0.0f, 0.0f, 1.f)});

            id<MTLCommandBuffer> cmdC = [queue commandBuffer];
            clearTarget(cmdC, color, depth, 0.0, 0.0, 0.0);
            helper.drawTriangles(cmdC, color, depth, oVP, gradVerts, false);
            storm_metal::SmokeLighting zeroIncident{};
            zeroIncident.incident = f3(0.f, 0.f, 0.f);
            assert(nuclear.encode(device, cmdC, color, depth, oView, proj, zeroOrigin, vp,
                                  origin3, 120.f, 0.55f, 11.f, 185.f, 8.f,
                                  shockwave::SurfaceKind::Air, false, 0.f, zeroIncident,
                                  f2(0.f, 0.f), 0.f, nullptr, 0.f));
            [cmdC commit];
            [cmdC waitUntilCompleted];
            const FrameStats cauchyImg = readStats(color);
            const simd_float2 rLimb = projectPixel(oVP, f3(185.f, 60.f, 0.f), W, H);
            const simd_float2 lLimb = projectPixel(oVP, f3(-185.f, 60.f, 0.f), W, H);
            const RoiStats rRoi = readRoi(cauchyImg, W, H,
                                          NSUInteger(std::clamp(rLimb.x - 10.f, 0.f, float(W - 1))),
                                          NSUInteger(std::clamp(rLimb.y - 24.f, 0.f, float(H - 1))),
                                          NSUInteger(std::clamp(rLimb.x + 10.f, 1.f, float(W))),
                                          NSUInteger(std::clamp(rLimb.y + 24.f, 1.f, float(H))));
            const RoiStats lRoi = readRoi(cauchyImg, W, H,
                                          NSUInteger(std::clamp(lLimb.x - 10.f, 0.f, float(W - 1))),
                                          NSUInteger(std::clamp(lLimb.y - 24.f, 0.f, float(H - 1))),
                                          NSUInteger(std::clamp(lLimb.x + 10.f, 1.f, float(W))),
                                          NSUInteger(std::clamp(lLimb.y + 24.f, 1.f, float(H))));
            printf("Cauchy B>G>R limb parity: right(B-R)=%+.3f left(B-R)=%+.3f\n",
                   rRoi.b - rRoi.r, lRoi.b - lRoi.r);
            assert((rRoi.b - rRoi.r) > (lRoi.b - lRoi.r));
        }

        // 9) Reverse-Z projection parity (Nuclear with blocker + HE Surface + FocusedContact)
        {
            const simd_float3 rEye = f3(0.f, 70.f, 360.f);
            const auto rView = lookAt(rEye, f3(0.f, 50.f, 0.f));
            std::vector<SceneHelper::Vertex> fgQuad;
            SceneHelper::pushQuad(fgQuad,
                                  f3(-26.f, 0.f, 180.f), f3(26.f, 0.f, 180.f),
                                  f3(26.f, 110.f, 180.f), f3(-26.f, 110.f, 180.f),
                                  f4(0.35f, 0.35f, 0.35f, 1.f));
            FrameStats rzPair[2]{};
            for (int rz = 0; rz < 2; ++rz) {
                const bool isRev = (rz == 1);
                const auto &P = isRev ? projRev : proj;
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05, isRev);
                helper.drawTriangles(cmd, color, depth, simd_mul(P, rView), fgQuad, isRev);
                assert(nuclear.encode(device, cmd, color, depth, rView, P, zeroOrigin, vp,
                                      origin3, 140.f, 1.20f, 13.f, 210.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}));
                assert(impact.encode(device, cmd, color, depth, rView, P, zeroOrigin, vp,
                                     f3(65.f, 0.f, 0.f), 18.f, 0.85f, shockwave::SurfaceKind::Land, 7.f,
                                     f3(0.f, -0.8f, 0.6f), 1u));
                assert(impact.encode(device, cmd, color, depth, rView, P, zeroOrigin, vp,
                                     f3(-65.f, 0.f, 0.f), storm::focused_contact_art::extent, 0.06f,
                                     shockwave::SurfaceKind::Land, 3.f, f3(0.f, -0.8f, 0.6f),
                                     storm_metal::focusedContactStyle));
                assert(impact.encode(device, cmd, color, depth, rView, P, zeroOrigin, vp,
                                     f3(-20.f, 0.f, -40.f), 14.f, 0.14f, shockwave::SurfaceKind::Land, 5.f,
                                     f3(0.50f, -0.76f, 0.41f), storm_metal::tandemWarhead));
                [cmd commit];
                [cmd waitUntilCompleted];
                rzPair[rz] = readStats(color);
            }
            const double rzMad = meanAbsDelta(rzPair[0], rzPair[1]);
            printf("Reverse-Z vs Standard-Z parity: MAD=%.3f (stdLuma=%.2f revLuma=%.2f)\n",
                   rzMad, rzPair[0].luma, rzPair[1].luma);
            assert(rzPair[0].luma > 10.0 && rzPair[1].luma > 10.0);
            assert(rzMad < 1.5);
        }

        // 10) Live +/-windXZ centroid shift (Nuclear & Conventional HE)
        {
            const simd_float3 wEye = f3(0.f, 200.f, 760.f);
            const auto wView = lookAt(wEye, f3(0.f, 180.f, 0.f));
            FrameStats wNuc[2]{};
            const simd_float2 winds[2] = {f2(-42.f, 0.f), f2(+42.f, 0.f)};
            for (int k = 0; k < 2; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(nuclear.encode(device, cmd, color, depth, wView, proj, zeroOrigin, vp,
                                      origin3, 180.f, 4.2f, 13.f, 1200.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}, winds[k]));
                [cmd commit];
                [cmd waitUntilCompleted];
                wNuc[k] = readStats(color);
            }
            printf("Nuclear +/-windXZ centroid: cx(-)=%.2f cx(+)=%.2f dX=%+.2fpx\n",
                   wNuc[0].cx, wNuc[1].cx, wNuc[1].cx - wNuc[0].cx);
            assert(wNuc[1].cx > wNuc[0].cx + 10.0);

            const simd_float3 cEye = f3(0.f, 75.f, 240.f);
            const auto cView = lookAt(cEye, f3(0.f, 70.f, 0.f));
            FrameStats wHe[2]{};
            const simd_float2 cWinds[2] = {f2(-22.f, 0.f), f2(+22.f, 0.f)};
            for (int k = 0; k < 2; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(impact.encode(device, cmd, color, depth, cView, proj, zeroOrigin, vp,
                                     f3(0.f, 0.f, 0.f), 18.f, 3.2f, shockwave::SurfaceKind::Land, 7.f,
                                     f3(0.f, -0.8f, 0.6f), 1u, nil, false, {}, cWinds[k]));
                [cmd commit];
                [cmd waitUntilCompleted];
                wHe[k] = readStats(color);
            }
            printf("Surface HE +/-windXZ centroid: cx(-)=%.2f cx(+)=%.2f dX=%+.2fpx\n",
                   wHe[0].cx, wHe[1].cx, wHe[1].cx - wHe[0].cx);
            assert(wHe[1].cx > wHe[0].cx + 10.0);
        }

        // 11) Crater-floor depth continuity (craterDepthM = 8.0f renders smoke below y = 0)
        {
            const simd_float3 crEye = f3(0.f, 4.f, 68.f);
            const auto crView = lookAt(crEye, f3(0.f, -4.f, 0.f));
            const auto crVP = simd_mul(proj, crView);
            FrameStats crHe[2]{};
            const float crDepths[2] = {0.f, 8.f};
            for (int k = 0; k < 2; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(impact.encode(device, cmd, color, depth, crView, proj, zeroOrigin, vp,
                                     f3(0.f, 0.f, 0.f), 16.f, 1.1f, shockwave::SurfaceKind::Land, 7.f,
                                     f3(0.f, -0.8f, 0.6f), 1u, nil, false, {}, f2(0.f, 0.f), crDepths[k]));
                [cmd commit];
                [cmd waitUntilCompleted];
                crHe[k] = readStats(color);
            }
            const simd_float2 topBowl = projectPixel(crVP, f3(0.f, -1.5f, 0.f), W, H);
            const simd_float2 botBowl = projectPixel(crVP, f3(0.f, -7.5f, 0.f), W, H);
            const NSUInteger cy0 = NSUInteger(std::clamp(topBowl.y, 0.f, float(H - 1)));
            const NSUInteger cy1 = NSUInteger(std::clamp(botBowl.y, float(cy0 + 1), float(H)));
            const RoiStats r0 = readRoi(crHe[0], W, H, W / 2 - 40, cy0, W / 2 + 40, cy1);
            const RoiStats r8 = readRoi(crHe[1], W, H, W / 2 - 40, cy0, W / 2 + 40, cy1);
            printf("Crater continuity (y<0): crater=0m excess=%.2f | crater=8m excess=%.2f\n",
                   r0.excess, r8.excess);
            assert(r8.excess > r0.excess + 4.0);

            // Nuclear Land crater-floor continuity below y = 0
            const simd_float3 nCrEye = f3(0.f, 12.f, 130.f);
            const auto nCrView = lookAt(nCrEye, f3(0.f, -6.f, 0.f));
            const auto nCrVP = simd_mul(proj, nCrView);
            FrameStats crNuc[2]{};
            for (int k = 0; k < 2; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(nuclear.encode(device, cmd, color, depth, nCrView, proj, zeroOrigin, vp,
                                      origin3, 55.f, 1.4f, 13.f, 220.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}, f2(0.f, 0.f),
                                      k == 0 ? 0.f : 12.f, nullptr, 0.f));
                [cmd commit];
                [cmd waitUntilCompleted];
                crNuc[k] = readStats(color);
            }
            const simd_float2 nTop = projectPixel(nCrVP, f3(0.f, -2.5f, 0.f), W, H);
            const simd_float2 nBot = projectPixel(nCrVP, f3(0.f, -11.f, 0.f), W, H);
            const NSUInteger ncy0 = NSUInteger(std::clamp(nTop.y, 0.f, float(H - 1)));
            const NSUInteger ncy1 = NSUInteger(std::clamp(nBot.y, float(ncy0 + 1), float(H)));
            const RoiStats nr0 = readRoi(crNuc[0], W, H, W / 2 - 40, ncy0, W / 2 + 40, ncy1);
            const RoiStats nr12 = readRoi(crNuc[1], W, H, W / 2 - 40, ncy0, W / 2 + 40, ncy1);
            printf("Nuclear crater continuity (y<0): crater=0m excess=%.2f | crater=12m excess=%.2f\n",
                   nr0.excess, nr12.excess);
            assert(nr12.excess > nr0.excess + 4.0);
        }

        // 12) 3D OBB Spatial Diffraction: Windward Mach Reflection + Leeward Acoustic Shadow/Lag + Base-Surge Deflection
        {
            // 12a) Detached Shockwave (radius=80m) slamming into concrete blast wall OBB at x=+185m (windward face x=177m, leeward x=193m)
            const simd_float3 swEye = f3(165.f, 42.f, 220.f);
            const auto swView = lookAt(swEye, f3(180.f, 22.f, 0.f));
            const auto swVP = simd_mul(proj, swView);

            storm_metal::PhonkObstacleBuffer shockWall{};
            shockWall.count = 1u;
            shockWall.centerYaw[0] = f4(185.f, 24.f, 0.f, 0.f);
            shockWall.halfExt[0]   = f4(8.f, 24.f, 52.f, 0.f);

            // Windward Mach reflection as front=182m slams into x=177m face
            FrameStats swNoWall{}, swWithWall{};
            for (int w = 0; w < 2; ++w) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(nuclear.encode(device, cmd, color, depth, swView, proj, zeroOrigin, vp,
                                      origin3, 80.f, 0.70f, 13.f, 182.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}, f2(0.f, 0.f), 0.f,
                                      w == 1 ? &shockWall : nullptr, 0.f));
                [cmd commit];
                [cmd waitUntilCompleted];
                (w == 0 ? swNoWall : swWithWall) = readStats(color);
            }
            const simd_float2 windP0 = projectPixel(swVP, f3(160.f, 38.f, 0.f), W, H);
            const simd_float2 windP1 = projectPixel(swVP, f3(176.f,  6.f, 0.f), W, H);
            const RoiStats wNo = readRoi(swNoWall, W, H,
                                         NSUInteger(std::clamp(windP0.x, 0.f, float(W - 1))),
                                         NSUInteger(std::clamp(windP0.y, 0.f, float(H - 1))),
                                         NSUInteger(std::clamp(windP1.x, 1.f, float(W))),
                                         NSUInteger(std::clamp(windP1.y, 1.f, float(H))));
            const RoiStats wYes = readRoi(swWithWall, W, H,
                                          NSUInteger(std::clamp(windP0.x, 0.f, float(W - 1))),
                                          NSUInteger(std::clamp(windP0.y, 0.f, float(H - 1))),
                                          NSUInteger(std::clamp(windP1.x, 1.f, float(W))),
                                          NSUInteger(std::clamp(windP1.y, 1.f, float(H))));
            printf("OBB Windward Mach Reflection: noWall=%.2f withWall=%.2f (ratio=%.2fx)\n",
                   wNo.excess, wYes.excess, wYes.excess / std::max(wNo.excess, 0.01));
            assert(wNo.excess > 2.0 && wYes.excess > wNo.excess * 1.25);

            // Leeward shadow behind wall as shock front sweeps past to r = 212 m
            FrameStats leeNo{}, leeYes{};
            for (int w = 0; w < 2; ++w) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(nuclear.encode(device, cmd, color, depth, swView, proj, zeroOrigin, vp,
                                      origin3, 80.f, 0.85f, 13.f, 212.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}, f2(0.f, 0.f), 0.f,
                                      w == 1 ? &shockWall : nullptr, 0.f));
                [cmd commit];
                [cmd waitUntilCompleted];
                (w == 0 ? leeNo : leeYes) = readStats(color);
            }
            const simd_float2 leeP0 = projectPixel(swVP, f3(196.f, 36.f, 0.f), W, H);
            const simd_float2 leeP1 = projectPixel(swVP, f3(222.f,  4.f, 0.f), W, H);
            const RoiStats lNo = readRoi(leeNo, W, H,
                                         NSUInteger(std::clamp(leeP0.x, 0.f, float(W - 1))),
                                         NSUInteger(std::clamp(leeP0.y, 0.f, float(H - 1))),
                                         NSUInteger(std::clamp(leeP1.x, 1.f, float(W))),
                                         NSUInteger(std::clamp(leeP1.y, 1.f, float(H))));
            const RoiStats lYes = readRoi(leeYes, W, H,
                                          NSUInteger(std::clamp(leeP0.x, 0.f, float(W - 1))),
                                          NSUInteger(std::clamp(leeP0.y, 0.f, float(H - 1))),
                                          NSUInteger(std::clamp(leeP1.x, 1.f, float(W))),
                                          NSUInteger(std::clamp(leeP1.y, 1.f, float(H))));
            printf("OBB Leeward Diffraction Shadow: noWall=%.2f withWall=%.2f (ratio=%.2fx)\n",
                   lNo.excess, lYes.excess, lYes.excess / std::max(lNo.excess, 0.01));
            assert(lNo.excess > 2.0 && lYes.excess < lNo.excess * 0.85);

            // 12b) OBB Base-Surge Volumetric Smoke Solid Exclusion + Windward Curl-Up + Leeward Eddy (Nuclear + HE)
            storm_metal::PhonkObstacleBuffer wallObs{};
            wallObs.count = 1u;
            wallObs.centerYaw[0] = f4(110.f, 18.f, 0.f, 0.f);
            wallObs.halfExt[0]   = f4(10.f, 18.f, 180.f, 0.f); // windward face x=100, leeward x=120, top y=36

            // Horizontal wall-corridor view isolates solid interior (y < 36) & windward crest curl-up (y ~ 26..50)
            const simd_float3 corrEye = f3(110.f, 26.f, 225.f);
            const auto corrView = lookAt(corrEye, f3(110.f, 20.f, 0.f));
            const auto corrVP = simd_mul(proj, corrView);
            FrameStats corrNo{}, corrYes{};
            for (int w = 0; w < 2; ++w) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(nuclear.encode(device, cmd, color, depth, corrView, proj, zeroOrigin, vp,
                                      origin3, 100.f, 2.8f, 13.f, 700.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}, f2(0.f, 0.f), 0.f,
                                      w == 1 ? &wallObs : nullptr, 0.f));
                [cmd commit];
                [cmd waitUntilCompleted];
                (w == 0 ? corrNo : corrYes) = readStats(color);
            }
            const simd_float2 inP0 = projectPixel(corrVP, f3(103.f, 30.f, 0.f), W, H);
            const simd_float2 inP1 = projectPixel(corrVP, f3(117.f,  4.f, 0.f), W, H);
            const simd_float2 curlP0 = projectPixel(corrVP, f3( 86.f, 48.f, 0.f), W, H);
            const simd_float2 curlP1 = projectPixel(corrVP, f3(102.f, 26.f, 0.f), W, H);
            const RoiStats inNo = readRoi(corrNo, W, H,
                                          NSUInteger(std::clamp(inP0.x, 0.f, float(W - 1))),
                                          NSUInteger(std::clamp(inP0.y, 0.f, float(H - 1))),
                                          NSUInteger(std::clamp(inP1.x, 1.f, float(W))),
                                          NSUInteger(std::clamp(inP1.y, 1.f, float(H))));
            const RoiStats inYes = readRoi(corrYes, W, H,
                                           NSUInteger(std::clamp(inP0.x, 0.f, float(W - 1))),
                                           NSUInteger(std::clamp(inP0.y, 0.f, float(H - 1))),
                                           NSUInteger(std::clamp(inP1.x, 1.f, float(W))),
                                           NSUInteger(std::clamp(inP1.y, 1.f, float(H))));
            const RoiStats curlNo = readRoi(corrNo, W, H,
                                            NSUInteger(std::clamp(curlP0.x, 0.f, float(W - 1))),
                                            NSUInteger(std::clamp(curlP0.y, 0.f, float(H - 1))),
                                            NSUInteger(std::clamp(curlP1.x, 1.f, float(W))),
                                            NSUInteger(std::clamp(curlP1.y, 1.f, float(H))));
            const RoiStats curlYes = readRoi(corrYes, W, H,
                                             NSUInteger(std::clamp(curlP0.x, 0.f, float(W - 1))),
                                             NSUInteger(std::clamp(curlP0.y, 0.f, float(H - 1))),
                                             NSUInteger(std::clamp(curlP1.x, 1.f, float(W))),
                                             NSUInteger(std::clamp(curlP1.y, 1.f, float(H))));

            // Elevated proving-range oblique view slices across the ~28m base-surge thickness to reveal leeward eddy pocket
            const simd_float3 oblEye = f3(110.f, 88.f, 125.f);
            const auto oblView = lookAt(oblEye, f3(110.f, 16.f, 0.f));
            const auto oblVP = simd_mul(proj, oblView);
            FrameStats oblNo{}, oblYes{};
            for (int w = 0; w < 2; ++w) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(nuclear.encode(device, cmd, color, depth, oblView, proj, zeroOrigin, vp,
                                      origin3, 100.f, 4.4f, 13.f, 900.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}, f2(0.f, 0.f), 0.f,
                                      w == 1 ? &wallObs : nullptr, 0.f));
                [cmd commit];
                [cmd waitUntilCompleted];
                (w == 0 ? oblNo : oblYes) = readStats(color);
            }
            const simd_float2 smLee0 = projectPixel(oblVP, f3(122.f, 22.f, 0.f), W, H);
            const simd_float2 smLee1 = projectPixel(oblVP, f3(142.f,  4.f, 0.f), W, H);
            const RoiStats eddyNo = readRoi(oblNo, W, H,
                                            NSUInteger(std::clamp(smLee0.x, 0.f, float(W - 1))),
                                            NSUInteger(std::clamp(smLee0.y, 0.f, float(H - 1))),
                                            NSUInteger(std::clamp(smLee1.x, 1.f, float(W))),
                                            NSUInteger(std::clamp(smLee1.y, 1.f, float(H))));
            const RoiStats eddyYes = readRoi(oblYes, W, H,
                                             NSUInteger(std::clamp(smLee0.x, 0.f, float(W - 1))),
                                             NSUInteger(std::clamp(smLee0.y, 0.f, float(H - 1))),
                                             NSUInteger(std::clamp(smLee1.x, 1.f, float(W))),
                                             NSUInteger(std::clamp(smLee1.y, 1.f, float(H))));
            printf("OBB Nuclear Smoke: solidExcl(%.2f->%.2f) windCurl(%.2f->%.2f) leeEddy(%.2f->%.2f)\n",
                   inNo.excess, inYes.excess, curlNo.excess, curlYes.excess, eddyNo.excess, eddyYes.excess);
            assert(inNo.excess > 1.5 && inYes.excess < inNo.excess * 0.20);
            assert(curlYes.excess > curlNo.excess * 1.15);
            assert(eddyNo.excess > 1.0 && eddyYes.excess < eddyNo.excess * 0.75);

            // Also verify Cluster/HE Surface OBB smoke exclusion & deflection
            storm_metal::PhonkObstacleBuffer heWall{};
            heWall.count = 1u;
            heWall.centerYaw[0] = f4(32.f, 14.f, 0.f, 0.f);
            heWall.halfExt[0]   = f4(7.f, 14.f, 110.f, 0.f);
            const simd_float3 heEye = f3(32.f, 18.f, 145.f);
            const auto heView = lookAt(heEye, f3(32.f, 14.f, 0.f));
            const auto heVP = simd_mul(proj, heView);
            FrameStats heNo{}, heYes{};
            for (int w = 0; w < 2; ++w) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(impact.encode(device, cmd, color, depth, heView, proj, zeroOrigin, vp,
                                     f3(0.f, 0.f, 0.f), 24.f, 1.6f, shockwave::SurfaceKind::Land, 7.f,
                                     f3(0.f, -0.8f, 0.6f), 1u, nil, false, {}, f2(14.f, 0.f), 0.f,
                                     w == 1 ? &heWall : nullptr));
                [cmd commit];
                [cmd waitUntilCompleted];
                (w == 0 ? heNo : heYes) = readStats(color);
            }
            const simd_float2 heIn0 = projectPixel(heVP, f3(27.f, 22.f, 0.f), W, H);
            const simd_float2 heIn1 = projectPixel(heVP, f3(37.f,  3.f, 0.f), W, H);
            const RoiStats hInNo = readRoi(heNo, W, H,
                                           NSUInteger(std::clamp(heIn0.x, 0.f, float(W - 1))),
                                           NSUInteger(std::clamp(heIn0.y, 0.f, float(H - 1))),
                                           NSUInteger(std::clamp(heIn1.x, 1.f, float(W))),
                                           NSUInteger(std::clamp(heIn1.y, 1.f, float(H))));
            const RoiStats hInYes = readRoi(heYes, W, H,
                                            NSUInteger(std::clamp(heIn0.x, 0.f, float(W - 1))),
                                            NSUInteger(std::clamp(heIn0.y, 0.f, float(H - 1))),
                                            NSUInteger(std::clamp(heIn1.x, 1.f, float(W))),
                                            NSUInteger(std::clamp(heIn1.y, 1.f, float(H))));
            printf("OBB HE Smoke solid exclusion: noWall=%.2f withWall=%.2f\n", hInNo.excess, hInYes.excess);
            assert(hInNo.excess > 1.5 && hInYes.excess < hInNo.excess * 0.25);

            // 12c) Rotated (yaw = 0.65 rad) 3D OBB solid exclusion & directional Mach reflection check
            const float yaw = 0.65f;
            const float cy = std::cos(yaw), sy = std::sin(yaw);
            // Wall centered along rotated radial direction (+cos, +sin) at distance 110m, oriented perpendicular to blast
            const simd_float3 rotCenter = f3(110.f * cy, 18.f, -110.f * sy);
            // Camera sits along wall's local +Z axis looking along the rotated wall corridor
            const simd_float3 wallAxisZ = f3(sy, 0.f, cy);
            const simd_float3 rotEye = rotCenter + wallAxisZ * 215.f + f3(0.f, 8.f, 0.f);
            const auto rotView = lookAt(rotEye, rotCenter);
            const auto rotVP = simd_mul(proj, rotView);
            storm_metal::PhonkObstacleBuffer rotWall{};
            rotWall.count = 1u;
            rotWall.centerYaw[0] = f4(rotCenter.x, rotCenter.y, rotCenter.z, yaw);
            rotWall.halfExt[0]   = f4(10.f, 18.f, 180.f, 0.f);
            FrameStats rotNo{}, rotYes{};
            for (int w = 0; w < 2; ++w) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                assert(nuclear.encode(device, cmd, color, depth, rotView, proj, zeroOrigin, vp,
                                      origin3, 100.f, 2.8f, 13.f, 700.f, 8.f,
                                      shockwave::SurfaceKind::Land, false, 0.f, {}, f2(0.f, 0.f), 0.f,
                                      w == 1 ? &rotWall : nullptr, 0.f));
                [cmd commit];
                [cmd waitUntilCompleted];
                (w == 0 ? rotNo : rotYes) = readStats(color);
            }
            const simd_float2 rIn0 = projectPixel(rotVP, rotCenter, W, H);
            const RoiStats rNoS = readRoi(rotNo, W, H,
                                          NSUInteger(std::clamp(rIn0.x - 8.f, 0.f, float(W - 1))),
                                          NSUInteger(std::clamp(rIn0.y - 8.f, 0.f, float(H - 1))),
                                          NSUInteger(std::clamp(rIn0.x + 8.f, 1.f, float(W))),
                                          NSUInteger(std::clamp(rIn0.y + 8.f, 1.f, float(H))));
            const RoiStats rYesS = readRoi(rotYes, W, H,
                                           NSUInteger(std::clamp(rIn0.x - 8.f, 0.f, float(W - 1))),
                                           NSUInteger(std::clamp(rIn0.y - 8.f, 0.f, float(H - 1))),
                                           NSUInteger(std::clamp(rIn0.x + 8.f, 1.f, float(W))),
                                           NSUInteger(std::clamp(rIn0.y + 8.f, 1.f, float(H))));
            printf("OBB Rotated (yaw=0.65 rad) solid exclusion: noWall=%.2f withWall=%.2f\n", rNoS.excess, rYesS.excess);
            assert(rNoS.excess > 1.5 && rYesS.excess < rNoS.excess * 0.20);
        }

        // 13) Midair & Surface HE buoyant climb, wind drift, and late shred evolution
        {
            const simd_float3 airEye = f3(0.f, 152.f, 365.f);
            const auto airView = lookAt(airEye, f3(0.f, 152.f, 0.f));
            const float midAges[3] = {0.25f, 1.80f, 4.50f};
            FrameStats mid[3]{};
            for (int k = 0; k < 3; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = f4(0.f, 0.f, float(halfTex.width), float(halfTex.height));
                assert(impact.encode(device, cmd, halfTex, depth, airView, proj, zeroOrigin, hvp,
                                     f3(0.f, 0.f, 0.f), 18.f, midAges[k], shockwave::SurfaceKind::Air,
                                     7.f, f3(0.f, -0.8f, 0.6f), 1u, enc));
                impact.endHalfBatch(cmd, color, enc, vp);
                [cmd commit];
                [cmd waitUntilCompleted];
                mid[k] = readStats(color);
                assert(mid[k].activeMass > 0.5 && mid[k].topRowEnergy < 5.0);
            }
            const double climb01 = mid[0].cy - mid[1].cy;
            const double climb12 = mid[1].cy - mid[2].cy;
            const double drift02 = std::abs(mid[2].cx - mid[0].cx);
            printf("Midair/HE evolution: climb=%+.2f/%+.2fpx |dX|=%.2fpx\n", climb01, climb12, drift02);
            assert(climb01 > 20.0 && climb12 > 20.0 && drift02 > 1.5 && mid[2].activeMass < mid[1].activeMass);
        }
        {
            const simd_float3 surfEye = f3(0.f, 95.f, 260.f);
            const auto surfView = lookAt(surfEye, f3(0.f, 95.f, 0.f));
            const float surfAges[3] = {0.25f, 1.80f, 6.50f};
            FrameStats surf[3]{};
            for (int k = 0; k < 3; ++k) {
                id<MTLCommandBuffer> cmd = [queue commandBuffer];
                clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
                id<MTLTexture> halfTex = nil;
                id<MTLRenderCommandEncoder> enc = impact.beginHalfBatch(device, cmd, color, &halfTex);
                assert(enc && halfTex);
                const simd_float4 hvp = f4(0.f, 0.f, float(halfTex.width), float(halfTex.height));
                assert(impact.encode(device, cmd, halfTex, depth, surfView, proj, zeroOrigin, hvp,
                                     f3(0.f, 0.f, 0.f), 18.f, surfAges[k], shockwave::SurfaceKind::Land,
                                     7.f, f3(0.f, -0.8f, 0.6f), 1u, enc));
                impact.endHalfBatch(cmd, color, enc, vp);
                [cmd commit];
                [cmd waitUntilCompleted];
                surf[k] = readStats(color);
                assert(surf[k].activeMass > 0.5 && surf[k].topRowEnergy < 5.0);
            }
            const double sClimb01 = surf[0].cy - surf[1].cy;
            const double sClimb12 = surf[1].cy - surf[2].cy;
            const double sDrift02 = std::abs(surf[2].cx - surf[0].cx);
            printf("Surface/HE evolution: climb=%+.2f/%+.2fpx |dX|=%.2fpx\n", sClimb01, sClimb12, sDrift02);
            assert(sClimb01 > 5.0 && sClimb12 > 15.0 && sDrift02 > 4.0 && surf[2].activeMass < surf[1].activeMass);
        }

        // 14) NaN / Inf / degenerate input rejection & obstacle sanitization matrix
        {
            const float nan = std::numeric_limits<float>::quiet_NaN();
            const float inf = std::numeric_limits<float>::infinity();
            const float badCenter[3] = {nan, 0.f, 0.f};
            const simd_float4x4 singular = simd_matrix(
                f4(0, 0, 0, 0), f4(0, 0, 0, 0), f4(0, 0, 0, 0), f4(0, 0, 0, 0));

            id<MTLCommandBuffer> cmd = [queue commandBuffer];
            clearTarget(cmd, color, depth, 0.02, 0.03, 0.05);
            assert(!nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, badCenter, 220.f, 1.f, 1.f, 100.f, 8.f));
            assert(!nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, origin3, -10.f, 1.f, 1.f, 100.f, 8.f));
            assert(!nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, origin3, nan, 1.f, 1.f, 100.f, 8.f));
            assert(!nuclear.encode(device, cmd, color, depth, view, singular, zeroOrigin, vp, origin3, 220.f, 1.f, 1.f, 100.f, 8.f));
            assert(!nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, f4(0.f, 0.f, 0.f, float(H)), origin3, 220.f, 1.f, 1.f, 100.f, 8.f));

            assert(!impact.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, f3(nan, 0.f, 0.f), 18.f, 0.5f, shockwave::SurfaceKind::Land, 1.f, f3(0.f, -1.f, 0.f), 1u));
            assert(!impact.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, f3(0.f, 0.f, 0.f), 0.f, 0.5f, shockwave::SurfaceKind::Land, 1.f, f3(0.f, -1.f, 0.f), 1u));
            assert(!impact.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, f3(0.f, 0.f, 0.f), 18.f, 0.5f, shockwave::SurfaceKind::Land, 1.f, f3(0.f, 0.f, 0.f), 1u));
            assert(!impact.encode(device, cmd, color, depth, view, singular, zeroOrigin, vp, f3(0.f, 0.f, 0.f), 18.f, 0.5f, shockwave::SurfaceKind::Land, 1.f, f3(0.f, -1.f, 0.f), 1u));
            assert(!impact.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, f3(0.f, 0.f, 0.f), 18.f, 0.5f, shockwave::SurfaceKind::Land, 1.f, f3(0.f, -1.f, 0.f), 99u));

            // Non-finite wind/crater/obstacles should sanitize cleanly and render without GPU errors
            storm_metal::PhonkObstacleBuffer dirtyObs{};
            dirtyObs.count = 99u;
            dirtyObs.centerYaw[0] = f4(nan, 0.f, 0.f, 0.f);
            dirtyObs.halfExt[0]   = f4(10.f, 10.f, 10.f, 0.f);
            dirtyObs.centerYaw[1] = f4(0.f, 10.f, 0.f, inf);
            dirtyObs.halfExt[1]   = f4(-5.f, 10.f, 10.f, 0.f);
            assert(nuclear.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, origin3, 220.f, 1.5f, 13.f, 200.f, 8.f,
                                  shockwave::SurfaceKind::Land, false, 0.f, {}, f2(nan, inf), nan, &dirtyObs, nan));
            assert(impact.encode(device, cmd, color, depth, view, proj, zeroOrigin, vp, f3(0.f, 0.f, 0.f), 18.f, 0.8f,
                                 shockwave::SurfaceKind::Land, 7.f, f3(0.f, -0.8f, 0.6f), 1u, nil, false, {}, f2(nan, inf), nan, &dirtyObs));
            [cmd commit];
            [cmd waitUntilCompleted];
            assert(cmd.status == MTLCommandBufferStatusCompleted);
            assert(readStats(color).luma > 8.0);
            printf("NaN/Inf/degenerate safety matrix: PASS\n");
        }

        std::printf("All Metal explosion shader & renderer GPU checks passed.\n");
    }
    return 0;
}

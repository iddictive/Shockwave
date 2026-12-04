#pragma once
#import <Foundation/Foundation.h>
#include <dispatch/dispatch.h>
#include <atomic>
#include <chrono>
#include <memory>
#include "cluster_impact_render.hpp"

namespace storm_metal {

// One sea attachment format per Metal device. A job owns an isolated
// renderer until adoption; no render-device pointer or open encoder escapes.
class ClusterImpactPreload {
public:
    enum class Phase { Idle, Working, Ready, Failed };
private:
    struct Mailbox {
        std::atomic<Phase> phase{Phase::Working};
        std::unique_ptr<ClusterImpactRenderer> renderer;
    };
    std::shared_ptr<Mailbox> request;

public:
    Phase phase() const {
        return request ? request->phase.load(std::memory_order_acquire) : Phase::Idle;
    }

    bool begin(id<MTLDevice> device, MTLPixelFormat format, NSString *assetDirectory, bool profile) {
        if(request || !device || format==MTLPixelFormatInvalid || !assetDirectory.length)return false;
        const auto mailbox=std::make_shared<Mailbox>();
        request=mailbox;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^{
            @autoreleasepool {
                using Clock=std::chrono::steady_clock;
                const auto started=Clock::now();
                auto fresh=std::make_unique<ClusterImpactRenderer>();
                auto load=[&](NSString *file, bool airborne){
                    NSString *path=[assetDirectory stringByAppendingPathComponent:file];
                    NSData *data=[NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nullptr];
                    return data&&fresh->setVolumeData(device,data.bytes,data.length,airborne);
                };
                const bool ground=load(@"GroundExplosion64.rg8",false);
                const bool air=ground&&load(@"MidairExplosion64.rg8",true);
                const auto uploaded=Clock::now();
                const bool ready=ground&&fresh->ready(device,format);
                const auto compiled=Clock::now();
                if(!ground)std::fprintf(stderr,"[StormMetal] cluster volume unavailable; using legacy impact effect\n");
                else if(!air)std::fprintf(stderr,"[StormMetal] midair explosion volume unavailable; using legacy impact effect\n");
                if(profile) {
                    const auto ms=[](auto d){return std::chrono::duration<double,std::milli>(d).count();};
                    std::fprintf(stderr,"[StormMetal] impact preload format=%lu volumes=%s/%s ready=%d upload_ms=%.2f pipeline_ms=%.2f\n",
                        static_cast<unsigned long>(format),ground?"ground":"-",air?"air":"-",int(ready),
                        ms(uploaded-started),ms(compiled-uploaded));
                }
                if(ready)mailbox->renderer=std::move(fresh);
                mailbox->phase.store(ready ? Phase::Ready : Phase::Failed,std::memory_order_release);
            }
        });
        return true;
    }

    // This returns immediately when preparation is still in progress. Empty
    // and moved mailboxes leave a valid verified fallback to the caller.
    std::unique_ptr<ClusterImpactRenderer> take() {
        return phase()==Phase::Ready ? std::move(request->renderer) : nullptr;
    }
};
}

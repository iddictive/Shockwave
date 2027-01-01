#pragma once
namespace storm_metal
{
inline constexpr const char *phonkNuclearPreludeMSL = R"MSL(
#include <metal_stdlib>
using namespace metal;
inline float shipFireHash(float3 p){p=fract(p*.1031f);p+=dot(p,p.yzx+33.33f);return fract((p.x+p.y)*p.z);}
)MSL";
inline constexpr const char *phonkNuclearMSL = R"MSL(
struct PhonkNuclearUniforms {
    float4x4 inverseViewProjection,viewProjection;
    float4 eye,sourceRadius,params,viewport,depthConvention,smoke,toLight;
};
vertex float4 phonk_nuclear_vs(uint index [[vertex_id]]) {
    constexpr float2 corners[3]={float2(-1,-1),float2(3,-1),float2(-1,3)};
    return float4(corners[index],0,1);
}
struct PhonkNuclearCompositeOut {
    float4 position [[position]];
    float2 uv;
};
vertex PhonkNuclearCompositeOut phonk_nuclear_comp_vs(uint index [[vertex_id]]) {
    constexpr float2 corners[3]={float2(-1,-1),float2(3,-1),float2(-1,3)};
    PhonkNuclearCompositeOut o;
    o.position=float4(corners[index],0,1);
    o.uv=corners[index]*float2(.5f,-.5f)+.5f;
    return o;
}
fragment float4 phonk_nuclear_comp_fs(PhonkNuclearCompositeOut in [[stage_in]],texture2d<float> halfTex [[texture(0)]]) {
    constexpr sampler s(filter::linear,address::clamp_to_edge);
    return halfTex.sample(s,in.uv);
}
float3 phonkNuclearUnproject(float2 pixel,float depth,constant PhonkNuclearUniforms &u) {
    float2 ndc=(pixel-u.viewport.xy)/u.viewport.zw*float2(2,-2)+float2(-1,1);
    float4 p=u.inverseViewProjection*float4(ndc,depth,1);
    return p.xyz/max(abs(p.w),1.e-8f)*sign(p.w);
}
// Advected, nested density scales roll around the rising cap instead of
// translating a texture through a fixed cylinder. No per-frame random seed.
float phonkNuclearNoise(float3 p,texture3d<float> noise) {
    constexpr sampler lattice(coord::normalized,address::repeat,filter::linear);
    return noise.sample(lattice,(p+.5f)/64.f).r;
}
// Shared base-surge density current geometry for Land (rolling earthen ochre skirt)
// and Sea (cool maritime mist skirt). Air always returns zero.
float phonkLandSurgeRadius(float age,float growth) {
    float safeAge=max(age,.001f);
    return .42f+.76f*growth+.24f*pow(safeAge,.62f);
}
float phonkLandSurgeMask(float3 sourcePoint,float age,float growth,float stemFloor) {
    float safeAge=max(age,.001f);
    float localY=sourcePoint.y-stemFloor;
    float spread=phonkLandSurgeRadius(safeAge,growth);
    float radial=length(sourcePoint.xz);
    float rNorm=radial/max(spread,.15f);
    // Rolling density-current nose crests slightly higher near the outer front.
    float noseLift=.14f+.16f*smoothstep(.38f,.88f,rNorm)*(1.f-smoothstep(.88f,1.12f,rNorm));
    float envH=mix(.22f,.34f,smoothstep(.25f,.85f,rNorm))+noseLift*.35f;
    float horizontal=(1.f-smoothstep(.76f,1.06f,rNorm))*smoothstep(.04f,.24f,rNorm);
    float vertical=smoothstep(-.05f,.045f,localY)*(1.f-smoothstep(envH*.36f,envH,localY));
    float life=smoothstep(.02f,.18f,safeAge)*(1.f-smoothstep(2.4f,8.2f,safeAge));
    return horizontal*vertical*life;
}
// Short decorative veil joining the established contact to the existing
// rising volume. Its base stays at the surface point (q.y - stemFloor) while the cap advects.
float phonkContactVeil(float3 sourcePoint,float age,float growth,float surface,float stemFloor) {
    if(surface<.5f)return 0.f;
    bool water=surface<1.5f;
    if(!water)return phonkLandSurgeMask(sourcePoint,age,growth,stemFloor);
    float localY=sourcePoint.y-stemFloor;
    float spread=.24f+.26f*growth;
    float horizontal=1.f-smoothstep(.18f*spread,spread,length(sourcePoint.xz));
    float vertical=smoothstep(-.04f,.045f,localY)*
        (1.f-smoothstep(.08f,.36f,localY));
    return horizontal*vertical*(1.f-smoothstep(.85f,3.8f,age));
}
float phonkSoftUnion(float a,float b,float softness) {
    float blend=saturate(.5f+.5f*(b-a)/softness);
    return mix(b,a,blend)-softness*blend*(1.f-blend);
}
float3 phonkNuclearField(float3 q,float age,float4 variant,float smokeSurface,float stemFloor,texture3d<float> noise) {
    // Continuous buoyant power-law rise + broadening anvil + storm-wind shear + maritime stem pinch-off.
    const float3 contactPoint=q;
    float safeAge=max(age,.001f);
    float growth=1.f-exp(-safeAge*(1.35f+variant.y*.35f));
    float height=.24f+(1.06f+variant.z*.14f)*pow(safeAge,.72f);
    float spread=.12f+growth*(.96f+variant.w*.13f)+.18f*pow(safeAge,.85f);
    float2 windDir=normalize(float2(.86f,.51f));
    float2 windShear=windDir*(.042f*max(q.y-stemFloor,0.f)*pow(safeAge,.92f));
    q.xz-=windShear+float2(variant.y-.5f,variant.z-.5f)*min(safeAge,6.f)*.030f;
    q.xz*=float2(.90f+variant.x*.20f,1.10f-variant.x*.20f);
    float radial=length(q.xz),capY=q.y-height;
    float rollRadius=spread*.70f;
    float2 roll=float2(radial-rollRadius,capY);
    float capMask=smoothstep(-.05f,.30f,capY+spread*.30f);
    float rollWeight=capMask*exp(-dot(roll,roll)/max(spread*spread*.26f,.06f));
    float riseDrift=height*.48f+safeAge*(.18f+variant.w*.05f);
    float3 flow=float3(q.x,q.y-riseDrift,q.z);
    float turn=safeAge*.42f+.32f*(1.f-exp(-safeAge*.9f));
    float2 rolled=float2(cos(turn)*roll.x-sin(turn)*roll.y,sin(turn)*roll.x+cos(turn)*roll.y);
    float2 safeXZ=radial>1.e-4f?(q.xz/radial):float2(1.f,0.f);
    flow.y+=rollWeight*(rolled.y-roll.y)*.24f;
    flow.xz+=safeXZ*(rollWeight*((rolled.x-roll.x)*.24f-growth*.16f));
    float3 identity=(variant.xyz-.5f)*31.f;
    float coarse=phonkNuclearNoise(flow*5.0f+float3(8,0,3)+identity,noise);
    float medium=phonkNuclearNoise(flow*11.2f+float3(1,7,11)+identity,noise);
    float fine=phonkNuclearNoise(flow*25.5f+float3(13,2,5)+identity,noise);
    float extraFine=phonkNuclearNoise(flow*52.f+float3(5,17,9)+identity,noise);
    float churn=(coarse-.5f)*.42f+(medium-.5f)*.32f+(fine-.5f)*.18f+(extraFine-.5f)*.08f;
    float2 axis=q.xz/max(radial,.001f);
    float2 axis2=float2(axis.x*axis.x-axis.y*axis.y,2.f*axis.x*axis.y);
    float2 axis4=float2(axis2.x*axis2.x-axis2.y*axis2.y,2.f*axis2.x*axis2.y);
    float2 axis8=float2(axis4.x*axis4.x-axis4.y*axis4.y,2.f*axis4.x*axis4.y);
    float2 axis9=float2(axis8.x*axis.x-axis8.y*axis.y,axis8.x*axis.y+axis8.y*axis.x);
    float2 axis13=float2(axis9.x*axis4.x-axis9.y*axis4.y,axis9.x*axis4.y+axis9.y*axis4.x);
    float lobes=dot(axis9,float2(variant.y-.5f,variant.z-.5f)*.24f)+dot(axis13,float2(variant.w-.5f,variant.x-.5f)*.14f);
    float broad=dot(axis,float2(variant.z-.5f,variant.w-.5f)*.25f)
               +dot(axis2,float2(variant.x-.5f,variant.y-.5f)*.22f);
    float anvilFlat=1.f-.18f*smoothstep(2.4f,6.2f,safeAge);
    float torusRadius=(.07f+growth*.34f+.03f*pow(safeAge,.75f))*(1.f+lobes);
    float vortexTorus=length(float2(radial-rollRadius,capY+.06f*growth))-torusRadius;
    float head=(length(float3(q.x/spread,capY/((.12f+growth*(.37f+variant.z*.13f)+.04f*pow(safeAge,.70f))*anvilFlat),q.z/spread))-1.f-broad*growth)*spread;
    float airCloud=phonkSoftUnion(head,vortexTorus,.18f);
    float ball=length(q-float3(0,.35f*growth,0))-(.06f+growth*.95f);
    float cloud=mix(ball,airCloud,smoothstep(.45f,1.9f,safeAge));
    float stemErode=1.f;
    if(smokeSurface>.5f) {
        // Surface detonation: vigorous early suction column that naturally pinches off,
        // narrows, and erodes from the ocean surface upward as the buoyant anvil climbs away.
        bool water=smokeSurface<1.5f;
        float together=smoothstep(.10f,1.15f,safeAge);
        float pinch=smoothstep(1.85f,5.40f,safeAge);
        float crownY=mix(stemFloor+.24f+.16f*growth,height,together);
        float wakeBottom=mix(stemFloor-.03f,stemFloor+max(.08f,(crownY-stemFloor)*.36f),pinch);
        float wakeT=saturate((q.y-wakeBottom)/max(crownY-wakeBottom,.14f));
        float skirtFlare=(1.f-smoothstep(0.f,water?.36f:.28f,max(q.y-stemFloor,0.f)))*(water?.18f:.13f)*(1.f-pinch*.85f);
        float stemProfile=mix(1.f-.12f*sin(wakeT*3.14159f),.38f+.62f*pow(wakeT,.85f),pinch);
        float wakeR=(.20f+.07f*growth*wakeT)*stemProfile+skirtFlare;
        float2 wakeAxis=float2(sin(q.y*3.0f-safeAge*.32f+variant.y*6.28f),cos(q.y*3.8f-safeAge*.26f+variant.z*6.28f))*(.055f+.04f*pinch)*growth;
        float wake=max(length(q.xz-wakeAxis)-wakeR,max(wakeBottom-q.y,q.y-crownY));
        float rising=phonkSoftUnion(airCloud,wake,.24f);
        cloud=mix(ball,rising,smoothstep(.15f,.95f,safeAge));
        float lowerStemBand=smoothstep(wakeBottom-.08f,wakeBottom+.14f,q.y)*(1.f-smoothstep(crownY-.52f,crownY-.10f,q.y));
        stemErode=1.f-pinch*lowerStemBand*(1.f-smoothstep(0.f,.65f,wakeT))*(.48f+.52f*(1.f-coarse));
    }
    float disperse=1.f-smoothstep(5.4f,9.5f,safeAge);
    float erode=1.f-disperse;
    float billow=coarse*.24f+medium*.40f+fine*.24f+extraFine*.12f;
    // Progressive turbulent threshold erosion calibrated to the 4-octave lattice range (~0.32..0.68):
    // thin outer tendrils shred into wisps first while dense knots linger before dissolving.
    float knotStrength=saturate((coarse*.46f+medium*.36f+fine*.18f-.30f)/.40f);
    float outerThin=saturate(smoothstep(-.38f,.08f,cloud+churn*.55f));
    float shredNoise=(1.f-knotStrength)+(1.f-extraFine)*.18f;
    float turbErode=erode*(.18f+.48f*shredNoise+.22f*outerThin);
    float edgeSoftness=mix(.14f,.28f,saturate(safeAge*.18f));
    float density=1.f-smoothstep(-edgeSoftness,.11f,cloud+churn+turbErode);
    float threshLo=mix(.16f,.52f,pow(max(erode,0.f),1.25f))+outerThin*erode*.06f;
    float threshHi=mix(.74f,.72f,erode);
    float wispMask=smoothstep(threshLo,max(threshLo+.14f,threshHi),billow+(medium-.5f)*.16f*erode);
    density*=(wispMask*mix(1.15f,1.32f,erode)+.12f*disperse)*saturate(stemErode);
    if(smokeSurface>.5f) {
        float localBase=contactPoint.y-stemFloor;
        density*=smoothstep(-.055f,.065f,localBase+(coarse-.5f)*.075f);
        float surgeFade=smokeSurface>1.5f?(1.f-smoothstep(4.2f,9.0f,safeAge)):(1.f-smoothstep(2.8f,6.8f,safeAge));
        float veil=phonkContactVeil(contactPoint,safeAge,growth,smokeSurface,stemFloor);
        if(smokeSurface>1.5f) {
            // Turbulent billowing soil/basalt base-surge density current skirt on dry terrain.
            float skirtTurb=smoothstep(mix(.18f,.48f,erode),.76f,coarse*.48f+medium*.34f+fine*.18f);
            density=max(density,veil*(.78f+1.05f*skirtTurb)*surgeFade);
        } else {
            density=max(density,.65f*surgeFade*veil);
        }
    }
    density*=smoothstep(0.f,.06f,safeAge)*pow(saturate(disperse),1.25f);
    float core=1.f-smoothstep(-.32f,.025f,cloud+churn*.45f);
    float heat=3.f*exp(-age*(.95f+variant.w*.15f))*core*(.70f+coarse*.30f);
    if(smokeSurface>.5f) {
        float ember=smoothstep(.28f,.73f,coarse*.39f+medium*.40f+fine*.21f);
        float warmBase=1.f-smoothstep(.35f,1.2f,q.y-stemFloor);
        heat*=.45f+.33f*ember+.18f*warmBase*(1.f-smoothstep(.14f,.62f,age));
    }
    // Sample the same advected folds for diffuse shading, even on the path
    // without shadow rays. Distinguish fine ridges from their broader billow.
    float folds=(medium-coarse)*.38f+(fine-medium)*.54f+(extraFine-fine)*.25f;
    return float3(density,heat,folds);
}
// Volumetric 3D pressure front: full 3D organic sphere in air or over 3D terrain
// (diffracting/attenuating around obstacles and hugging 3D slopes via scene depth),
// atmospheric dome + water-surface Mach-stem collar on Sea, or dome + earthen
// ground-hugging Mach-stem dust ring on Land.
struct PhonkPressureFieldSample {float4 normalDensity;float dustWeight;};
PhonkPressureFieldSample phonkPressureField(float3 p,float3 ray,float front,float width,float age,float4 variation,float smokeSurface,float stemFloor,
                          float terrainClearance,float edgeWrap,texture3d<float> noise) {
    bool onWaterPlane=smokeSurface>.5f&&smokeSurface<1.5f;
    bool onLand=smokeSurface>1.5f;
    float localY=(onWaterPlane||onLand)?(p.y-stemFloor):p.y;
    if((onWaterPlane||onLand)&&localY<-.10f*width)return {float4(0),0.f};
    float3 domeVec=float3(p.x,max(localY,onWaterPlane?0.f:localY),p.z);
    float domeDist=length(domeVec);
    float3 domeDir=domeDist>1.e-4f?domeVec/domeDist:float3(0,1,0);

    // Subtle micro-ripple on a physically smooth supersonic shock surface + obstacle diffraction lag.
    float humidity=phonkNuclearNoise(domeDir*(4.f+variation.w*4.f)+variation.xyz*11.f,noise);
    float microWarp=(humidity-.5f)*.055f;
    float diffractLag=-.22f*width*edgeWrap;
    float perturbedFront=max(.02f*width,front+diffractLag+width*microWarp);
    float rDome=(domeDist-perturbedFront)/width;
    float domeMask=onWaterPlane?smoothstep(-.01f,.18f,localY/width):(onLand?smoothstep(-.02f,.14f,localY/width):1.f);

    // Grazing view-angle Fresnel rim so the dome reads as a crisp transparent optical shock boundary
    // rather than muddy grey camouflage noise obscuring the fireball center.
    float absCos=abs(dot(domeDir,ray));
    float fresnel=pow(1.f-absCos,2.2f);
    float leadRim=exp(-pow(rDome*3.6f,2.f))*(.14f+.86f*fresnel);

    // Silky horizontal Prandtl-Glauert dew-point condensation strata trailing the front.
    float wakeBand=smoothstep(-1.05f,-.20f,rDome)*(1.f-smoothstep(-.06f,.14f,rDome));
    float strataCoord=(localY/max(front,.25f))*(6.f+variation.x*4.f)+variation.y*6.f-age*.12f+2.f*(humidity-.5f);
    float altBands=.55f+.45f*sin(strataCoord);
    float3 flow=float3(p.x*1.15f,localY*4.4f,p.z*1.15f)/max(width*2.5f,.2f)+variation.xyz*7.f;
    float silky=phonkNuclearNoise(flow,noise)*.65f+phonkNuclearNoise(flow*2.2f,noise)*.35f;
    float vaporVeil=wakeBand*altBands*smoothstep(.28f,.72f,silky)*(.18f+.82f*fresnel)*.64f;

    float terrainHug=(terrainClearance<width*1.15f)?exp(-max(0.f,terrainClearance)/max(.30f*width,1.e-4f))*(onLand?.55f:.22f):0.f;
    float obstacleDamp=1.f-.45f*edgeWrap;
    // Patchy condensation along the front, not a uniformly opaque glass rim.
    float mist=smoothstep(.31f,.69f,mix(humidity,silky,.35f));
    float domeDensity=max(leadRim*(.09f+1.03f*mist),vaporVeil)*domeMask*(onWaterPlane?.78f:1.f)*(1.f+terrainHug)*obstacleDamp;

    float radial=length(p.xz);
    float ringDensity=0.f;
    float dustWeight=0.f;
    float3 ringNormal=domeDir;
    if(onWaterPlane&&localY<width*.55f) {
        // Water-surface Mach-stem spray/mist collar hugging sea level.
        float collarBand=exp(-pow((radial-perturbedFront)/(width*.36f),2.f));
        float collarTex=smoothstep(.24f,.76f,phonkNuclearNoise(float3(p.x*3.2f,localY*5.f,p.z*3.2f)/max(width,.1f)+variation.xyz*9.f,noise));
        ringDensity=collarBand*(1.f-smoothstep(.01f,.45f*width,localY))*smoothstep(-.008f,.05f,localY)*collarTex*(.25f+.78f*mist);
        float2 axis=p.xz/max(radial,.001f);
        ringNormal=normalize(float3(axis.x*.85f,.52f,axis.y*.85f));
    } else if(onLand&&localY<width*.72f) {
        // Dry-terrain triple-point Mach-stem dust ring (steep wall + trailing rolling wake).
        float q=(radial-perturbedFront)/max(width*.44f,1.e-4f);
        float wakeQ=(radial-(perturbedFront-width*.42f))/max(width*.68f,1.e-4f);
        float wall=exp(-q*q*2.4f);
        float wake=radial<perturbedFront?exp(-wakeQ*wakeQ):exp(-q*q*4.0f);
        float dustBand=max(wall*.88f,wake*.98f);
        float liftH=width*(.32f+.34f*wake);
        float ringTex=smoothstep(.18f,.78f,phonkNuclearNoise(float3(p.x*2.6f,localY*4.0f,p.z*2.6f)/max(width,.1f)+variation.xyz*9.f,noise));
        ringDensity=dustBand*(1.f-smoothstep(.01f,liftH,localY))*smoothstep(-.025f,.05f,localY)*ringTex*(.44f+.68f*mist)*.72f;
        float2 axis=p.xz/max(radial,.001f);
        ringNormal=normalize(float3(axis.x*.78f,.62f,axis.y*.78f));
        dustWeight=saturate(ringDensity/(ringDensity+domeDensity*.65f+1.e-5f));
    }

    float density=max(domeDensity,ringDensity);
    if(density<=.001f)return {float4(0),0.f};
    float ringWeight=ringDensity/(ringDensity+domeDensity+1.e-5f);
    float3 normal=normalize(mix(domeDir,ringNormal,ringWeight));
    return {float4(normal,density),dustWeight};
}
float2 phonkPressureSphere(float3 origin,float3 ray,float radius) {
    float b=dot(origin,ray),c=dot(origin,origin)-radius*radius;
    float discriminant=b*b-c;
    if(discriminant<0.f)return float2(1,-1);
    float root=sqrt(discriminant);
    return float2(-b-root,-b+root);
}
struct PhonkPressureSample {float4 haze,bend;};
PhonkPressureSample phonkPressureVolume(float3 origin,float3 ray,float stop,float front,float width,float age,
                          float4 variation,float smokeSurface,float stemFloor,bool fast,
                          float4 blockerStops,float3 light,texture3d<float> noise) {
    bool onWaterPlane=smokeSurface>.5f&&smokeSurface<1.5f;
    bool onLand=smokeSurface>1.5f;
    float3 domeCenter=float3(0,(onWaterPlane||onLand)?stemFloor:0.f,0);
    float3 domeOrigin=origin-domeCenter;
    float outerR=front+width*.70f;
    float2 outer=phonkPressureSphere(domeOrigin,ray,outerR);
    float near=max(0.f,outer.x),far=min(stop,outer.y);
    if(onWaterPlane||onLand) {
        float floorY=stemFloor-.10f*width;
        if(abs(ray.y)<1.e-7f) {
            if(origin.y<floorY)return {};
        } else {
            float tFloor=(floorY-origin.y)/ray.y;
            if(ray.y>0.f)near=max(near,tFloor);
            else far=min(far,tFloor);
        }
    }
    if(far<=near)return {};
    // Skip hollow interior inside the thin shock/condensation shell.
    float innerR=front-width*(onLand?1.55f:1.15f);
    float2 inner=innerR>0.f?phonkPressureSphere(domeOrigin,ray,innerR):float2(far,far);
    float2 ranges[2]={float2(near,min(far,inner.x)),float2(max(near,inner.y),far)};
    if(inner.x>inner.y){ranges[0]=float2(near,far);ranges[1]=float2(far,far);}
    float transmission=1.f;float3 color=0;float4 bend=0;
    const uint shellSteps=fast?3u:5u;
    for(uint section=0;section<2;section++) {
        float step=max(0.f,ranges[section].y-ranges[section].x)/float(shellSteps);
        if(step<=0.f)continue;
        for(uint i=0;i<shellSteps;i++) {
            float distance=ranges[section].x+(float(i)+.5f)*step;
            float3 point=origin+ray*distance;
            float terrainClearance=stop<1.e5f?max(0.f,stop-distance):1.e5f;
            float edgeWrap=((blockerStops.x<distance-.05f*width?1.f:0.f)+(blockerStops.y<distance-.05f*width?1.f:0.f)
                          +(blockerStops.z<distance-.05f*width?1.f:0.f)+(blockerStops.w<distance-.05f*width?1.f:0.f))*.25f;
            PhonkPressureFieldSample sample=phonkPressureField(point,ray,front,width,age,variation,smokeSurface,stemFloor,terrainClearance,edgeWrap,noise);
            float4 field=sample.normalDensity;
            float alpha=1.f-exp(-field.w*step/width*(onLand?.46f:.45f));
            if(alpha>.0005f) {
                float3 normal=field.xyz;
                float shape=.52f+.48f*saturate(dot(normal,light)*.5f+.5f);
                float shadow=fast?0.f:phonkPressureField(point+light*width*.65f,ray,front,width,age,variation,smokeSurface,stemFloor,terrainClearance,edgeWrap,noise).normalDensity.w;
                float lighting=.42f+.64f*shape*exp(-shadow*.55f);
                float waveAtten=1.f-.45f*edgeWrap;
                float3 tint=onLand?mix(float3(.82f,.81f,.79f),float3(.52f,.36f,.22f),sample.dustWeight)
                                  :(onWaterPlane?float3(.82f,.90f,.98f):float3(.88f,.92f,.98f));
                bend+=transmission*alpha*waveAtten*float4(normal,distance);
                color+=transmission*tint*lighting*alpha;
                transmission*=1.f-alpha;
            }
        }
    }
    float alpha=1.f-transmission,limit=alpha>.001f?rsqrt(1.f+(alpha/.24f)*(alpha/.24f)):0.f;
    return {float4(color,alpha)*limit,bend*limit};
}
float4 phonkPressureComposite(float4 effect,float4 pressure,float refractStrength,float2 pixel,float3 ray,
                              constant PhonkNuclearUniforms&u,depth2d<float,access::read> depth,
                              texture2d<float> scene) {
    if(pressure.w<=.001f||refractStrength<=.001f)return effect;
    float3 position=u.eye.xyz+ray*pressure.w*u.sourceRadius.w;
    float4 center=u.viewProjection*float4(position,1);
    float4 displaced=u.viewProjection*float4(position+pressure.xyz*u.eye.w*u.sourceRadius.w*3.f,1);
    if(center.w<=1.e-5f||displaced.w<=1.e-5f)return effect;
    float2 offset=(displaced.xy/displaced.w-center.xy/center.w)*float2(.5f,-.5f)*refractStrength;
    offset*=min(1.f,.0125f/max(length(offset),1.e-5f));
    float2 dSizeF=float2(depth.get_width(),depth.get_height());
    uint2 dMax=uint2(depth.get_width()-1,depth.get_height()-1);
    float2 dScale=dSizeF/max(u.viewport.zw,float2(1.f));
    float2 uv=(pixel-u.viewport.xy)/max(u.viewport.zw,float2(1.f));
    // Per-channel chromatic RGB dispersion along the displaced pressure-front vector (R:+12%, G:0%, B:-12%).
    float2 uvG=clamp(uv+offset,float2(0.f),float2(1.f));
    float2 uvR=clamp(uv+offset*1.12f,float2(0.f),float2(1.f));
    float2 uvB=clamp(uv+offset*0.88f,float2(0.f),float2(1.f));
    uint2 at=min(uint2(uvG*dSizeF),dMax);
    uint2 srcAt=min(uint2(pixel*dScale),dMax);
    float shiftedDepth=depth.read(at),sourceDepth=depth.read(srcAt);
    bool reverseZ=u.depthConvention.x>0.5f;
    float waveDepth=center.z/center.w;
    bool sourceHasScene=reverseZ?sourceDepth>0.f:sourceDepth<1.f;
    bool shiftedHasScene=reverseZ?shiftedDepth>0.f:shiftedDepth<1.f;
    bool discontinuity=(sourceHasScene!=shiftedHasScene)||(reverseZ?shiftedDepth>waveDepth:shiftedDepth<waveDepth);
    float3 source=sourceHasScene?phonkNuclearUnproject(pixel,sourceDepth,u):float3(0.f);
    float maxJump=u.eye.w*u.sourceRadius.w*8.f;
    if(sourceHasScene&&shiftedHasScene) {
        float3 receiver=phonkNuclearUnproject(uvG*u.viewport.zw+u.viewport.xy,shiftedDepth,u);
        discontinuity|=length(receiver-source)>maxJump;
    }
    if(discontinuity)return effect;
    // Depth-guard R (+12%) and B (-12%) taps so foreground silhouettes never bleed chromatic fringes.
    uint2 atR=min(uint2(uvR*dSizeF),dMax),atB=min(uint2(uvB*dSizeF),dMax);
    float depthR=depth.read(atR),depthB=depth.read(atB);
    bool hasR=reverseZ?depthR>0.f:depthR<1.f,hasB=reverseZ?depthB>0.f:depthB<1.f;
    bool badR=(sourceHasScene!=hasR)||(reverseZ?depthR>waveDepth:depthR<waveDepth);
    bool badB=(sourceHasScene!=hasB)||(reverseZ?depthB>waveDepth:depthB<waveDepth);
    if(!badR&&sourceHasScene&&hasR) {
        badR=length(phonkNuclearUnproject(uvR*u.viewport.zw+u.viewport.xy,depthR,u)-source)>maxJump;
    }
    if(!badB&&sourceHasScene&&hasB) {
        badB=length(phonkNuclearUnproject(uvB*u.viewport.zw+u.viewport.xy,depthB,u)-source)>maxJump;
    }
    float2 safeR=badR?uvG:uvR,safeB=badB?uvG:uvB;
    constexpr sampler image(coord::normalized,address::clamp_to_edge,filter::linear);
    float3 refracted=float3(scene.sample(image,safeR).r,scene.sample(image,uvG).g,scene.sample(image,safeB).b);
    float3 blendedBg=mix(scene.sample(image,uv).rgb,refracted,refractStrength);
    return float4(effect.rgb+blendedBg*(1.f-effect.a),1);
}
float phonkProbeStop(int2 location,int2 delta,int2 dSize,float2 dScale,bool reverseZ,float radius,
                     constant PhonkNuclearUniforms &u,depth2d<float,access::read> depth) {
    uint2 p=uint2(clamp(location+delta,int2(0),dSize-1));
    float d=depth.read(p);
    bool h=reverseZ?d>0.f:d<1.f;
    if(!h)return 1.e8f;
    float2 px=(float2(p)+.5f)/max(dScale,float2(1.e-4f));
    return max(0.f,length(phonkNuclearUnproject(px,d,u)-u.eye.xyz))/radius;
}
fragment float4 phonk_nuclear_fs(float4 pixel [[position]],constant PhonkNuclearUniforms &u [[buffer(0)]],
                                depth2d<float,access::read> depth [[texture(0)]],texture3d<float> noise [[texture(1)]],
                                texture2d<float> smokeSprite [[texture(2)]],texture2d<float> scene [[texture(3)]]) {
    float2 dScale=float2(depth.get_width(),depth.get_height())/max(u.viewport.zw,float2(1.f));
    uint2 location=min(uint2(pixel.xy*dScale),uint2(depth.get_width()-1,depth.get_height()-1));
    float sceneDepth=depth.read(location);
    bool reverseZ=u.depthConvention.x>0.5f;
    float3 ray=normalize(phonkNuclearUnproject(pixel.xy,reverseZ?0.f:1.f,u)-u.eye.xyz);
    bool hasScene=reverseZ?sceneDepth>0.f:sceneDepth<1.f;
    float stop=hasScene?max(0.f,dot(phonkNuclearUnproject(pixel.xy,sceneDepth,u)-u.eye.xyz,ray)):1.e8f;
    float radius=u.sourceRadius.w;
    float3 origin=(u.eye.xyz-u.sourceRadius.xyz)/radius;
    float stemFloor=u.depthConvention.z;
    float boxMinY=u.depthConvention.y>1.5f?min(-.14f,stemFloor-.10f):min(-.30f,stemFloor-.10f);
    float4 blockerStops=float4(1.e8f);
    if(u.params.x<abs(u.params.z)) {
        int2 dSize=int2(depth.get_width(),depth.get_height());
        float span=max(6.f,min(u.viewport.z,u.viewport.w)*.018f);
        int2 stride=max(int2(1),int2(round(dScale*span)));
        blockerStops=float4(phonkProbeStop(int2(location),int2(stride.x,0),dSize,dScale,reverseZ,radius,u,depth),
                            phonkProbeStop(int2(location),int2(-stride.x,0),dSize,dScale,reverseZ,radius,u,depth),
                            phonkProbeStop(int2(location),int2(0,stride.y),dSize,dScale,reverseZ,radius,u,depth),
                            phonkProbeStop(int2(location),int2(0,-stride.y),dSize,dScale,reverseZ,radius,u,depth));
    }
    // Older/distant overlapping blasts retain their plume and pressure haze with a
    // shorter march without blitting the framebuffer.
    if (u.params.z < 0.f) {
        float seed=shipFireHash(u.params.w*float3(.13f,.71f,.37f));
        float4 variation=fract(sin(float4(seed,seed+1.3f,seed+2.7f,seed+4.1f))*43758.5453f);
        float life=-u.params.z;
        float pressureDisperse=1.f-smoothstep(life*.28f,life*.96f,u.params.x);
        float fade=smoothstep(0.f,.10f,u.params.x)*pressureDisperse*pressureDisperse;
        float4 ground=0;
        if (u.params.x<life)
            ground=phonkPressureVolume(origin,ray,stop/radius,u.params.y,u.eye.w,u.params.x,variation,u.depthConvention.y,stemFloor,true,blockerStops,u.toLight.xyz,noise).haze
                *fade*(.30f+.70f*exp(-u.params.x*.65f));
        float3 inverse=1.f/select(ray,float3(1.e-7f),abs(ray)<1.e-7f);
        float3 first=(float3(-3.35f,boxMinY,-3.35f)-origin)*inverse;
        float3 last=(float3(3.35f,6.2f,3.35f)-origin)*inverse;
        float near=max(0.f,max(max(min(first,last).x,min(first,last).y),min(first,last).z));
        float far=min(stop/radius,min(min(max(first,last).x,max(first,last).y),max(first,last).z));
        ground.rgb*=u.smoke.rgb;
        if (far<=near || u.params.x>=9.6f) return ground*u.smoke.w;
        constexpr uint steps=14;
        float step=(far-near)/float(steps),transmission=1.f;float3 color=0;
        float jitter=fract(sin(dot(pixel.xy,float2(12.9898f,78.233f)))*43758.5453f);
        for(uint i=0;i<steps;i++) {
            float distance=near+(float(i)+jitter)*step;
            float3 point=origin+ray*distance;
            float3 field=phonkNuclearField(point,u.params.x,variation,u.depthConvention.y,stemFloor,noise);
            float depthFade=smoothstep(0.f,max(step*1.6f,.07f),stop/radius-distance);
            float opacity=(1.f-exp(-field.x*step*3.8f))*depthFade;
            if(opacity>.0005f) {
                float fire=smoothstep(.04f,.65f,field.y);
                float sun=saturate(.35f+.58f*saturate((point.y-stemFloor)*.42f)
                                   +.30f*dot(point.xz,u.toLight.xz)+field.z);
                float3 palette=float3(.42f,.45f,.50f);
                float3 shadowTint=float3(.18f,.20f,.26f);
                float3 bounceGlow=0.f;
                if(u.depthConvention.y>.5f) {
                    if(u.depthConvention.y<1.5f) {
                        float capMix=smoothstep(.45f,1.5f,point.y-stemFloor)*.34f;
                        palette=mix(float3(.84f,.87f,.90f),float3(.58f,.61f,.65f),capMix);
                        shadowTint=float3(.40f,.47f,.56f);
                    } else {
                        float hFrac=smoothstep(.20f,1.55f,point.y-stemFloor);
                        float surgeMix=(1.f-smoothstep(.08f,.44f,point.y-stemFloor))*smoothstep(.12f,.44f,length(point.xz));
                        float3 lowerPal=mix(float3(.32f,.23f,.15f),float3(.48f,.34f,.21f),surgeMix);
                        float3 anvilPal=float3(.46f,.44f,.43f);
                        palette=mix(lowerPal,anvilPal,hFrac);
                        shadowTint=mix(mix(float3(.14f,.10f,.07f),float3(.20f,.14f,.09f),surgeMix),float3(.20f,.20f,.22f),hFrac);
                        float dustBounce=(1.f-smoothstep(0.f,.92f,point.y-stemFloor))*(.24f+.76f*exp(-u.params.x*.48f));
                        bounceGlow=float3(.28f,.16f,.06f)*dustBounce*(.40f+.60f*sun);
                    }
                }
                float3 soot=mix(shadowTint*0.65f,palette*float3(1.03f,.98f,.92f),sun)+bounceGlow;
                float3 emission=mix(float3(1.6f,.18f,.014f),float3(3.6f,2.0f,.55f),fire);
                color+=transmission*opacity*(soot*u.smoke.rgb+emission*pow(min(field.y,1.9f),1.45f)*1.55f);
                transmission*=1.f-opacity;
                if(transmission<.015f)break;
            }
        }
        return float4(color+ground.rgb*transmission,1.f-transmission*(1.f-ground.a))*u.smoke.w;
    }
    // sourceRadius is camera-rebased: it must never seed a blast's identity.
    float seed=shipFireHash(u.params.w*float3(.13f,.71f,.37f));
    float4 variation=fract(sin(float4(seed,seed+1.3f,seed+2.7f,seed+4.1f))*43758.5453f);
    PhonkPressureSample pressure={};float4 ground=0;
    float pressureDisperse=1.f-smoothstep(u.params.z*.28f,u.params.z*.96f,u.params.x);
    float fade=smoothstep(0.f,.10f,u.params.x)*pressureDisperse*pressureDisperse;
    if(u.params.x<u.params.z) {
        pressure=phonkPressureVolume(origin,ray,stop/radius,u.params.y,u.eye.w,u.params.x,variation,u.depthConvention.y,stemFloor,false,blockerStops,u.toLight.xyz,noise);
        ground=pressure.haze*fade*(.30f+.70f*exp(-u.params.x*.65f));
        pressure.bend.w/=max(1.e-5f,pressure.haze.a);
        pressure.bend.xyz*=fade;
    }
    float age=u.params.x;
    ground.rgb*=u.smoke.rgb;
    float refractStrength=smoothstep(.002f,.022f,pressure.haze.a*fade)*u.depthConvention.w*u.smoke.w;
    float safeAge=max(age,.001f);
    float dynGrowth=1.f-exp(-safeAge*1.50f);
    float dynHeight=.24f+1.20f*pow(safeAge,.72f);
    float dynSpread=.12f+dynGrowth*1.08f+.18f*pow(safeAge,.85f);
    float2 windDir=normalize(float2(.86f,.51f));
    float maxY=min(6.4f,dynHeight+dynSpread*.90f+.65f);
    float2 maxWind=windDir*(.042f*maxY*pow(safeAge,.92f));
    float padR=min(3.45f,dynSpread*1.22f+(u.depthConvention.y>1.5f?1.08f:.68f));
    float3 boxLo=float3(min(0.f,maxWind.x)-padR,boxMinY,min(0.f,maxWind.y)-padR);
    float3 boxHi=float3(max(0.f,maxWind.x)+padR,maxY,max(0.f,maxWind.y)+padR);
    float3 inverse=1.f/select(ray,float3(1.e-7f),abs(ray)<1.e-7f);
    float3 first=(boxLo-origin)*inverse;
    float3 last=(boxHi-origin)*inverse;
    float near=max(0.f,max(max(min(first,last).x,min(first,last).y),min(first,last).z));
    float far=min(stop/radius,min(min(max(first,last).x,max(first,last).y),max(first,last).z));
    if(far<=near || age>=9.6f)return phonkPressureComposite(ground*u.smoke.w,
        refractStrength>.001f?pressure.bend:float4(0),refractStrength,pixel.xy,ray,u,depth,scene);
    // Full-range [0..1] Interleaved Gradient Noise + 2-stage coarse-to-fine march (zero step-banding!)
    float jitter=fract(52.9829189f*fract(dot(pixel.xy,float2(.06711056f,.00583715f))));
    constexpr float fineStep=.055f;
    float distance=near+jitter*fineStep,transmission=1.f;
    float3 color=0;
    bool inFine=false;
    for(uint i=0;i<72;i++) {
        if(distance>=far || transmission<.015f)break;
        float3 point=origin+ray*distance;
        float2 wShear=windDir*(.042f*max(point.y-stemFloor,0.f)*pow(safeAge,.92f));
        float2 qxz=point.xz-wShear;
        float qr=length(qxz);
        float cCapR=dynSpread*1.18f+.56f;
        float cCapH=(.26f+dynGrowth*.58f+.05f*pow(safeAge,.70f))+.52f;
        float coarseD=min((length(float2(qr/cCapR,(point.y-dynHeight)/cCapH))-1.f)*min(cCapR,cCapH),
                          length(float3(qxz.x,point.y-.35f*dynGrowth,qxz.y))-(.65f+dynGrowth*.96f));
        if(u.depthConvention.y>.5f) {
            float dStem=max(qr-(.86f+dynGrowth*.25f),max(stemFloor-.08f-point.y,point.y-(dynHeight+.35f)));
            coarseD=min(coarseD,dStem);
            if(u.depthConvention.y>1.5f) {
                float surgeR=phonkLandSurgeRadius(safeAge,dynGrowth)+.30f;
                float dSurge=max(qr-surgeR,max(stemFloor-.08f-point.y,point.y-(stemFloor+.46f)));
                coarseD=min(coarseD,dSurge);
            }
        }
        if(coarseD>.08f) { inFine=false; distance+=max(.10f,coarseD*.76f); continue; }
        if(!inFine) { inFine=true; distance=max(near+jitter*fineStep,distance-.05f+jitter*fineStep); point=origin+ray*distance; }
        float step=min(fineStep,far-distance);
        float3 field=phonkNuclearField(point,u.params.x,variation,u.depthConvention.y,stemFloor,noise);
        float depthFade=smoothstep(0.f,max(step*1.8f,.07f),stop/radius-distance);
        float opacity=(1.f-exp(-field.x*step*3.8f))*depthFade;
        if(opacity>.0005f) {
            float3 light=u.toLight.xyz;
            float shadow=transmission>.05f?(phonkNuclearField(point+light*.22f,u.params.x,variation,u.depthConvention.y,stemFloor,noise).x*.26f
                +phonkNuclearField(point+light*.62f,u.params.x,variation,u.depthConvention.y,stemFloor,noise).x*.44f):0.f;
            float direct=exp(-shadow*1.95f);
            float ambient=.32f+.28f*saturate((point.y-stemFloor)*.42f);
            float3 palette=float3(.42f,.45f,.50f);
            float3 shadowTint=float3(.18f,.20f,.26f);
            float3 bounceGlow=0.f;
            if(u.depthConvention.y>.5f) {
                if(u.depthConvention.y<1.5f) {
                    float capMix=smoothstep(.45f,1.5f,point.y-stemFloor)*.34f;
                    palette=mix(float3(.84f,.87f,.90f),float3(.58f,.61f,.65f),capMix);
                    shadowTint=float3(.40f,.47f,.56f);
                } else {
                    float localH=point.y-stemFloor;
                    float hFrac=smoothstep(.20f,1.55f,localH);
                    float surgeMix=(1.f-smoothstep(.08f,.44f,localH))*smoothstep(.12f,.44f,length(point.xz));
                    // Lower warm-charcoal stem infused with earthen basalt/ochre dust -> rolling ochre base surge -> cooler ash-grey anvil.
                    float3 lowerPal=mix(float3(.34f,.24f,.15f),float3(.50f,.35f,.21f),surgeMix);
                    float3 anvilPal=float3(.46f,.44f,.43f);
                    palette=mix(lowerPal,anvilPal,hFrac);
                    float3 lowerShadow=mix(float3(.14f,.10f,.07f),float3(.20f,.14f,.09f),surgeMix);
                    shadowTint=mix(lowerShadow,float3(.20f,.20f,.22f),hFrac);
                    float dustBounce=(1.f-smoothstep(0.f,.92f,localH))*(.24f+.76f*exp(-age*.48f));
                    bounceGlow=float3(.30f,.17f,.06f)*dustBounce*(.40f+.60f*direct);
                }
            }
            float3 soot=palette*ambient+palette*float3(1.04f,.99f,.92f)*.72f*direct;
            soot=mix(shadowTint*ambient*.92f,soot,saturate(ambient*.55f+direct*.85f))+bounceGlow;
            soot*=1.f+.70f*field.z;
            float fire=smoothstep(.04f,.65f,field.y);
            float3 emission=mix(float3(1.6f,.18f,.014f),float3(3.6f,2.0f,.55f),fire);
            color+=transmission*opacity*(soot*u.smoke.rgb+emission*pow(min(field.y,1.9f),1.45f)*1.55f);
            transmission*=1.f-opacity;
        }
        distance+=fineStep;
    }
    float4 volume=float4(color+ground.rgb*transmission,1.f-transmission*(1.f-ground.a));
    return phonkPressureComposite(volume*u.smoke.w,
        refractStrength>.001f?pressure.bend:float4(0),refractStrength,pixel.xy,ray,u,depth,scene);
}
)MSL";
}

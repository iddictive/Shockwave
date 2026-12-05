// WebGL2 / GLSL 300 es volumetric explosion & optical-wave shaders
// Adapted directly from Shockwave Metal raymarching shaders (phonk_ordnance_shaders.hpp & cluster_impact_render.hpp)

export const FULLSCREEN_BLIT_VS = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const FULLSCREEN_BLIT_FS = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSceneTex;
uniform float uExposure;

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec4 c = texture(uSceneTex, vUv);
  vec3 mapped = acesFilm(c.rgb * uExposure);
  mapped = pow(mapped, vec3(1.0 / 2.2));
  fragColor = vec4(mapped, 1.0);
}
`;

export const VOLUME_PROXY_VS = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMMON_GLSL = /* glsl */ `
#define saturate(x) clamp(x, 0.0, 1.0)

float ignNoise(vec2 pixel) {
  return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))));
}

vec2 intersectBox(vec3 origin, vec3 rayDir, vec3 lo, vec3 hi, float maxDist) {
  vec3 safeRay = mix(rayDir, vec3(1e-6), lessThan(abs(rayDir), vec3(1e-6)));
  vec3 inv = 1.0 / safeRay;
  vec3 a = (lo - origin) * inv;
  vec3 b = (hi - origin) * inv;
  vec3 tmin = min(a, b);
  vec3 tmax = max(a, b);
  float n = max(0.0, max(tmin.x, max(tmin.y, tmin.z)));
  float f = min(maxDist, min(tmax.x, min(tmax.y, tmax.z)));
  return vec2(n, f);
}

vec3 toneCompress(vec3 c, float knee, float shoulder) {
  float peak = max(c.r, max(c.g, c.b));
  if (peak <= knee) return c;
  float excess = peak - knee;
  float mapped = knee + excess / (1.0 + excess / shoulder);
  return c * (mapped / max(peak, 1e-5));
}

float noise3d(vec3 p, sampler3D noiseTex) {
  vec3 cell = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return texture(noiseTex, (cell + f + 0.5) * (1.0 / 64.0)).r;
}

float fbm2(vec3 p, sampler3D noiseTex) {
  return noise3d(p, noiseTex) * 0.65 + noise3d(p * 2.13 + vec3(11.3, 5.7, 17.9), noiseTex) * 0.35;
}

float fbm3(vec3 p, sampler3D noiseTex) {
  return noise3d(p, noiseTex) * 0.54
       + noise3d(p * 2.17 + vec3(11.3, 5.7, 17.9), noiseTex) * 0.30
       + noise3d(p * 4.41 + vec3(3.1, 14.2, 7.6), noiseTex) * 0.16;
}

vec3 unprojectWorld(vec2 uv, float depthVal, mat4 invVP) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depthVal * 2.0 - 1.0, 1.0);
  vec4 wp = invVP * ndc;
  return wp.xyz / max(abs(wp.w), 1e-6) * sign(wp.w);
}

void buildRayAndStop(
  vec2 fragXY, vec2 viewport, vec3 eye, mat4 invVP, sampler2D depthTex,
  out vec3 ray, out float stopDist, out vec2 uv
) {
  uv = fragXY / viewport;
  float sceneD = texture(depthTex, uv).r;
  vec3 farPt = unprojectWorld(uv, 1.0, invVP);
  ray = normalize(farPt - eye);
  if (sceneD < 0.99999) {
    vec3 hitPt = unprojectWorld(uv, sceneD, invVP);
    stopDist = max(0.0, dot(hitPt - eye, ray));
  } else {
    stopDist = 1.0e7;
  }
}

vec3 acesOut(vec3 x, float exposure) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  vec3 m = clamp(((x * exposure) * (a * (x * exposure) + b)) / ((x * exposure) * (c * (x * exposure) + d) + e), 0.0, 1.0);
  return pow(m, vec3(1.0 / 2.2));
}
`;

export const NUCLEAR_VOLUME_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

out vec4 fragColor;

uniform mat4 uInvVP;
uniform vec3 uEye;
uniform vec2 uViewport;
uniform sampler2D uDepthTex;
uniform sampler2D uSceneTex;
uniform sampler3D uNoiseTex;

uniform vec3 uCenter;
uniform float uRadius;
uniform float uAge;
uniform float uSeed;
uniform float uPressureFront;
uniform float uSurface;   // 0=Sea, 1=Land, 2=Air
uniform float uShowShock; // 1.0 or 0.0
uniform float uExposure;

${COMMON_GLSL}

float softUnion(float a, float b, float k) {
  float h = saturate(0.5 + 0.5 * (b - a) / k);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float contactVeil(vec3 p, float age, float growth, float surface) {
  if (surface > 1.5) return 0.0;
  bool water = surface < 0.5;
  float localY = p.y;
  float spread = water ? 0.24 + 0.28 * growth : 0.18 + 0.22 * growth;
  float horiz = 1.0 - smoothstep(0.16 * spread, spread, length(p.xz));
  float vert = smoothstep(-0.04, 0.06, localY) * (1.0 - smoothstep(0.09, water ? 0.34 : 0.26, localY));
  return horiz * vert * (1.0 - smoothstep(0.85, 3.8, age));
}

// Mirrors phonkNuclearField in phonk_ordnance_shaders.hpp
vec2 nuclearField(vec3 q, float age, vec4 variant, float surface) {
  vec3 contactPt = q;
  q.xz *= vec2(0.92 + variant.x * 0.18, 1.08 - variant.x * 0.18);
  q.xz -= vec2(variant.y - 0.5, variant.z - 0.5) * min(age, 6.0) * 0.035;

  float growth = 1.0 - exp(-age * (1.7 + variant.y * 0.45));
  float rise = 2.05 * (1.0 - exp(-age * (0.44 + variant.z * 0.09)));
  float height = 0.20 + rise;
  float spread = 0.09 + growth * (1.02 + variant.w * 0.12);
  float radial = length(q.xz);
  float capY = q.y - height;
  float rollRadius = spread * 0.70;
  vec2 roll = vec2(radial - rollRadius, capY);

  float capMask = smoothstep(-0.05, 0.30, capY + spread * 0.30);
  float rollWeight = capMask * exp(-dot(roll, roll) / max(spread * spread * 0.24, 0.06));
  float riseDrift = height * 0.46 + age * (0.12 + variant.w * 0.04);
  vec3 flow = vec3(q.x, q.y - riseDrift, q.z);
  float turn = min(age * 0.34, 0.72);
  vec2 rolled = vec2(cos(turn) * roll.x - sin(turn) * roll.y, sin(turn) * roll.x + cos(turn) * roll.y);
  vec2 safeXZ = radial > 1e-4 ? (q.xz / radial) : vec2(1.0, 0.0);
  flow.y += rollWeight * (rolled.y - roll.y) * 0.20;
  flow.xz += safeXZ * (rollWeight * ((rolled.x - roll.x) * 0.20 - growth * 0.14));

  vec3 identity = (variant.xyz - 0.5) * 31.0;
  float coarse = texture(uNoiseTex, (flow * 5.0 + vec3(8.0, 0.0, 3.0) + identity) / 64.0).r;
  float medium = texture(uNoiseTex, (flow * 11.2 + vec3(1.0, 7.0, 11.0) + identity) / 64.0).r;
  float fine = texture(uNoiseTex, (flow * 25.5 + vec3(13.0, 2.0, 5.0) + identity) / 64.0).r;
  float churn = (coarse - 0.5) * 0.44 + (medium - 0.5) * 0.34 + (fine - 0.5) * 0.22;

  vec2 axis = q.xz / max(radial, 0.001);
  vec2 axis2 = vec2(axis.x * axis.x - axis.y * axis.y, 2.0 * axis.x * axis.y);
  vec2 axis4 = vec2(axis2.x * axis2.x - axis2.y * axis2.y, 2.0 * axis2.x * axis2.y);
  vec2 axis7 = vec2(axis4.x * axis2.x - axis4.y * axis2.y, axis4.x * axis2.y + axis4.y * axis2.x);
  float lobes = dot(axis7, vec2(variant.y - 0.5, variant.z - 0.5) * 0.24) + dot(axis2, vec2(variant.x - 0.5, variant.y - 0.5) * 0.18);

  float torusRadius = (0.07 + growth * 0.34) * (1.0 + lobes);
  float vortexTorus = length(vec2(radial - rollRadius, capY + 0.06 * growth)) - torusRadius;
  float head = (length(vec3(q.x / spread, capY / (0.12 + growth * (0.37 + variant.z * 0.12)), q.z / spread)) - 1.0 - lobes * 0.4 * growth) * spread;
  float airCloud = softUnion(head, vortexTorus, 0.16);
  float ball = length(q - vec3(0.0, 0.34 * growth, 0.0)) - (0.06 + growth * 0.94);
  float cloud = mix(ball, airCloud, smoothstep(0.45, 1.9, age));

  if (surface < 1.5) {
    bool water = surface < 0.5;
    float together = smoothstep(0.10, 1.15, age);
    float pinchFade = 1.0 - smoothstep(4.6, 8.8, age);
    float crownY = mix(0.24 + 0.16 * growth, height, together);
    float wakeBottom = mix(-0.02, max(0.04, crownY * 0.24), smoothstep(4.8, 8.7, age));
    float wakeT = saturate((q.y - wakeBottom) / max(crownY - wakeBottom, 0.12));
    float skirtFlare = (1.0 - smoothstep(0.0, water ? 0.32 : 0.24, q.y - wakeBottom)) * (water ? 0.13 : 0.10);
    float wakeR = (0.19 + 0.05 * pinchFade) + skirtFlare + 0.08 * growth * wakeT;
    vec2 wakeAxis = vec2(sin(q.y * 3.2 - age * 0.27 + variant.y * 6.28), cos(q.y * 4.1 - age * 0.21 + variant.z * 6.28)) * 0.05 * growth;
    float wake = max(length(q.xz - wakeAxis) - wakeR, max(wakeBottom - q.y, q.y - crownY));
    float rising = softUnion(airCloud, wake, 0.24);
    cloud = mix(ball, rising, smoothstep(0.15, 0.95, age));
  }

  float disperse = 1.0 - smoothstep(4.8, 8.95, age);
  float billow = coarse * 0.20 + medium * 0.42 + fine * 0.38;
  float edgeSoft = mix(0.085, 0.20, saturate(age * 0.20));
  float density = 1.0 - smoothstep(-edgeSoft, 0.08, cloud + churn * 1.45 + (1.0 - disperse) * 0.30);
  density *= smoothstep(mix(0.24, 0.44, 1.0 - disperse), 0.78, billow) * 1.35 + 0.04 * disperse;

  if (surface < 1.5) {
    density *= smoothstep(-0.045, 0.065, contactPt.y + (coarse - 0.5) * 0.07);
    density = max(density, 0.55 * contactVeil(contactPt, age, growth, surface));
  }
  density *= smoothstep(0.0, 0.06, age) * disperse * disperse;

  float core = 1.0 - smoothstep(-0.46, 0.04, cloud + churn * 0.58);
  float underBell = smoothstep(-0.22, 0.14, -capY) * (1.0 - smoothstep(0.08, spread * 0.90, radial));
  float throat = smoothstep(0.20, 0.75, q.y) * (1.0 - smoothstep(0.85, 1.45, q.y)) * (1.0 - smoothstep(0.12, 0.38, radial));
  float coreTherm = max(core, max(underBell * 0.92, throat * 0.75) * smoothstep(0.18, 1.1, age));
  float heat = 3.2 * exp(-age * (0.44 + variant.w * 0.08)) * coreTherm * (0.50 + 0.50 * smoothstep(0.26, 0.74, billow));
  if (surface < 1.5) {
    float ember = smoothstep(0.24, 0.72, billow);
    float warmBase = 1.0 - smoothstep(0.32, 1.35, q.y);
    heat *= 0.48 + 0.38 * ember + 0.22 * warmBase * (1.0 - smoothstep(0.18, 1.15, age));
  }
  return vec2(density, heat);
}

// Single coherent atmospheric Wilson shock dome:
// - Crisp optical supersonic shock rim (Fresnel grazing highlight, crystal-clear center)
// - Horizontal stratified atmospheric dew-point vapor veils (Prandtl-Glauert condensation bands, zero blotchy static noise)
// - Low ground/water Mach-stem collar hugging y = 0
vec4 evaluateSinglePressureDome(vec3 origin, vec3 ray, float stopNorm, float front, float width, float age, vec4 variant, float surface) {
  bool isSurface = surface < 1.5;
  float outerR = front + width * 0.65;
  float innerR = max(0.0, front - width * 1.15);

  float b = dot(origin, ray);
  float cOut = dot(origin, origin) - outerR * outerR;
  float discOut = b * b - cOut;
  if (discOut <= 0.0) return vec4(0.0);
  float sqOut = sqrt(discOut);
  float t0 = max(0.0, -b - sqOut);
  float t1 = min(stopNorm, -b + sqOut);
  if (isSurface && abs(ray.y) > 1e-6) {
    float tFloor = (-0.015 - origin.y) / ray.y;
    if (ray.y > 0.0) t0 = max(t0, tFloor);
    else t1 = min(t1, tFloor);
  }
  if (t1 <= t0) return vec4(0.0);

  // Skip hollow interior inside innerR so all samples concentrate cleanly inside the front/back thin shock shell
  float segStart[2];
  float segEnd[2];
  int segCount = 1;
  segStart[0] = t0;
  segEnd[0] = t1;
  if (innerR > 0.02) {
    float cIn = dot(origin, origin) - innerR * innerR;
    float discIn = b * b - cIn;
    if (discIn > 0.0) {
      float sqIn = sqrt(discIn);
      float i0 = max(t0, -b - sqIn);
      float i1 = min(t1, -b + sqIn);
      if (i1 > i0) {
        segStart[0] = t0;
        segEnd[0] = i0;
        segStart[1] = i1;
        segEnd[1] = t1;
        segCount = 2;
      }
    }
  }

  float trans = 1.0;
  vec3 col = vec3(0.0);
  vec3 lightDir = normalize(vec3(-0.48, 0.81, -0.32));
  const int STEPS_PER_SEG = 6;

  for (int seg = 0; seg < 2; ++seg) {
    if (seg >= segCount) break;
    float segLen = segEnd[seg] - segStart[seg];
    if (segLen <= 1e-4) continue;
    float stepLen = segLen / float(STEPS_PER_SEG);
    for (int i = 0; i < STEPS_PER_SEG; ++i) {
      float d = segStart[seg] + (float(i) + 0.5) * stepLen;
      vec3 p = origin + ray * d;
      if (isSurface && p.y < 0.0) continue;

      vec3 domeVec = vec3(p.x, isSurface ? max(0.0, p.y) : p.y, p.z);
      float dist = length(domeVec);
      vec3 dir = dist > 1e-4 ? domeVec / dist : vec3(0.0, 1.0, 0.0);

      // Subtle atmospheric micro-ripple along smooth wave front (never lumpy low-freq blob distortion)
      float microWarp = (noise3d(dir * 7.5 + variant.xyz * 11.0, uNoiseTex) - 0.5) * 0.045;
      float rShell = (dist - (front + microWarp * width)) / width;

      // View-dependent Fresnel edge: clean translucent center so core fireball shines clearly, bright crisp shock arc at limb
      float absCos = abs(dot(dir, ray));
      float fresnel = pow(1.0 - absCos, 2.25);

      // Leading sharp optical shock boundary right at rShell ~ 0
      float leadRim = exp(-pow(rShell * 3.8, 2.0)) * (0.14 + 0.86 * fresnel);

      // Soft silky horizontal Prandtl-Glauert condensation veil trailing slightly behind front (rShell in [-0.95, 0.05])
      float wakeBand = smoothstep(-1.05, -0.22, rShell) * (1.0 - smoothstep(-0.08, 0.14, rShell));
      float strataCoord = (p.y / max(front, 0.25)) * 7.5 + variant.y * 6.0 - age * 0.12;
      float altBands = 0.55 + 0.45 * sin(strataCoord);
      float silkyNoise = fbm2(vec3(p.x * 1.15, p.y * 4.4, p.z * 1.15) / max(width * 2.5, 0.2) + variant.xyz * 7.0, uNoiseTex);
      float vaporVeil = wakeBand * altBands * smoothstep(0.28, 0.72, silkyNoise) * (0.18 + 0.82 * fresnel) * 0.62;

      float domeMask = isSurface ? smoothstep(-0.005, 0.18, p.y / max(width, 0.01)) : 1.0;

      // Ground / water surface Mach-stem spray collar hugging impact plane
      float collar = 0.0;
      if (isSurface && p.y < width * 0.55) {
        float xzR = length(p.xz);
        float collarBand = exp(-pow((xzR - front) / (width * 0.34), 2.0));
        float collarTex = smoothstep(0.26, 0.78, fbm2(vec3(p.x * 3.2, p.y * 5.0, p.z * 3.2) / max(width, 0.1), uNoiseTex));
        collar = collarBand * (1.0 - smoothstep(0.01, 0.42 * width, p.y)) * smoothstep(-0.005, 0.04, p.y) * collarTex * 0.58;
      }

      float dens = max(max(leadRim * 0.92, vaporVeil) * domeMask, collar);
      if (dens > 0.002) {
        float alpha = 1.0 - exp(-dens * stepLen / max(width, 0.02) * 0.52);
        float sunLit = 0.56 + 0.44 * saturate(dot(dir, lightDir) * 0.5 + 0.5);
        float fireWarm = exp(-dist * 0.65) * max(0.0, 1.0 - age * 0.45);
        vec3 shockCol = mix(vec3(0.86, 0.92, 0.99), vec3(1.05, 0.84, 0.62), saturate(fireWarm * 0.65));
        col += trans * shockCol * sunLit * alpha;
        trans *= 1.0 - alpha;
      }
    }
  }
  float a = clamp(1.0 - trans, 0.0, 0.58);
  return vec4(col, a);
}

void main() {
  vec3 ray;
  float stopWorld;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  vec3 origin = (uEye - uCenter) / radius;
  float stopNorm = stopWorld / radius;
  float ign = ignNoise(gl_FragCoord.xy);

  float hVal = fract(sin(uSeed * 12.9898 + 78.233) * 43758.5453);
  vec4 variant = fract(sin(vec4(hVal, hVal + 1.3, hVal + 2.7, hVal + 4.1)) * 43758.5453);

  // Single crisp hemispherical Wilson shock dome
  vec4 pressureCol = vec4(0.0);
  if (uShowShock > 0.5 && uAge < 3.4) {
    float pFade = smoothstep(0.0, 0.10, uAge) * (1.0 - smoothstep(0.95, 3.4, uAge));
    float widthNorm = (5.0 + min(uAge, 4.0) * 1.6) / radius;
    float frontNorm = uPressureFront / radius;
    pressureCol = evaluateSinglePressureDome(origin, ray, stopNorm, frontNorm, max(widthNorm, 0.065), uAge, variant, uSurface);
    pressureCol *= pFade * pFade;
  }

  float minY = uSurface > 1.5 ? -1.4 : -0.10;
  vec2 span = intersectBox(origin, ray, vec3(-1.75, minY, -1.75), vec3(1.75, 3.25, 1.75), stopNorm);
  float trans = 1.0;
  vec3 col = vec3(0.0);

  if (span.y > span.x && uAge < 9.0) {
    const int STEPS = 44;
    float stepLen = (span.y - span.x) / float(STEPS);
    float water = uSurface < 0.5 ? 1.0 : 0.0;
    float tCursor = span.x + ign * stepLen * 0.45;
    vec3 sunDir = normalize(vec3(-0.48, 0.81, -0.32));
    for (int i = 0; i < STEPS; ++i) {
      if (tCursor >= span.y || trans < 0.015) break;
      vec3 p = origin + ray * (tCursor + stepLen * 0.5);
      tCursor += stepLen;
      vec2 field = nuclearField(p, uAge, variant, uSurface);
      float opacity = 1.0 - exp(-field.x * stepLen * 1.75);
      if (opacity > 0.0005) {
        float fire = smoothstep(0.04, 0.85, field.y);
        float rimLit = saturate(0.22 + 0.78 * saturate(dot(normalize(p + vec3(1e-4)), sunDir) * 0.5 + 0.5) * saturate(p.y * 0.48));
        vec3 basePal = mix(vec3(0.42, 0.37, 0.32), mix(vec3(0.68, 0.71, 0.75), vec3(0.48, 0.52, 0.58), smoothstep(0.45, 1.5, p.y) * 0.42), water);
        vec3 shadowCol = mix(vec3(0.042, 0.040, 0.044), vec3(0.065, 0.082, 0.115), water);
        vec3 soot = mix(shadowCol, basePal * vec3(1.04, 0.96, 0.88), rimLit);
        vec3 emission = mix(vec3(1.95, 0.22, 0.015), vec3(3.45, 1.18, 0.14), fire);
        col += trans * opacity * (soot + emission * pow(min(field.y, 2.2), 1.38) * 1.45);
        trans *= 1.0 - opacity;
      }
    }
  }

  vec3 finalRgb = col + pressureCol.rgb * trans;
  float finalAlpha = clamp(1.0 - trans * (1.0 - pressureCol.a), 0.0, 1.0);
  if (finalAlpha <= 0.001) discard;
  fragColor = vec4(acesOut(finalRgb / max(finalAlpha, 1e-4), uExposure) * finalAlpha, finalAlpha);
}
`;

export const IMPACT_VOLUME_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;

out vec4 fragColor;

uniform mat4 uInvVP;
uniform vec3 uEye;
uniform vec2 uViewport;
uniform sampler2D uDepthTex;
uniform sampler3D uNoiseTex;

uniform vec3 uCenter;
uniform float uRadius;
uniform float uAge;
uniform float uSeed;
uniform float uLife;
uniform float uWarhead;   // 1=HE, 2=Cluster, 4=Incendiary, 6=Thermo, 7=FocusedJet
uniform float uSurface;   // 0=Sea, 1=Land, 2=Air
uniform vec3 uIncoming;   // normalized incoming vector
uniform float uShowShock;
uniform float uExposure;

${COMMON_GLSL}

void basisFromAxis(vec3 axis, out vec3 b1, out vec3 b2) {
  vec3 refVec = abs(axis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  b1 = normalize(cross(axis, refVec));
  b2 = cross(axis, b1);
}

vec4 singleSphericalShock(vec3 origin, vec3 ray, float stopNorm, float age, float renderR, bool thermo, bool water, bool air, float seed) {
  float maxAge = thermo ? 0.58 : 0.42;
  if (age >= maxAge || uShowShock < 0.5) return vec4(0.0);
  float speed = thermo ? 2.85 : 2.15;
  float front = 0.22 + age * speed;
  float thick = (thermo ? 0.17 : 0.11) + 0.11 * front;
  float rOut = front + thick * 0.72;
  float rIn = max(0.01, front - thick * 0.65);

  float b = dot(origin, ray);
  float cOut = dot(origin, origin) - rOut * rOut;
  float discOut = b * b - cOut;
  if (discOut <= 0.0) return vec4(0.0);
  float sqOut = sqrt(discOut);
  float t0 = max(0.0, -b - sqOut), t1 = min(stopNorm, -b + sqOut);

  // Hemispherical clip on Sea / Land so shock wave radiates cleanly upward/outward without a downward subsurface wave
  if (!air && abs(ray.y) > 1e-6) {
    float tGround = (0.0 - origin.y) / ray.y;
    if (ray.y > 0.0) t0 = max(t0, tGround);
    else t1 = min(t1, tGround);
  }
  if (t1 <= t0) return vec4(0.0);

  float shellPath = t1 - t0;
  float cIn = dot(origin, origin) - rIn * rIn;
  float discIn = b * b - cIn;
  if (discIn > 0.0) {
    float sqIn = sqrt(discIn);
    float i0 = max(t0, -b - sqIn), i1 = min(t1, -b + sqIn);
    if (i1 > i0) shellPath -= (i1 - i0);
  }
  vec3 hitDir = normalize(origin + ray * t0 + vec3(1e-5));
  vec3 seedOff = vec3(fract(seed * 0.173), fract(seed * 0.317), fract(seed * 0.619)) * 19.0;
  float turb = fbm3(hitDir * 4.4 + seedOff + vec3(age * 1.1, -age * 0.6, age * 0.8), uNoiseTex);
  float wisps = smoothstep(0.32, 0.78, turb);
  float midR = length(origin + ray * (0.5 * (t0 + t1)));
  float radAtten = 1.0 - smoothstep(0.45, 1.0, abs(midR - front) / max(thick * 0.68, 0.04));
  float graze = 0.28 + 0.72 * pow(1.0 - abs(dot(hitDir, ray)), 0.75);
  float optical = (1.0 - exp(-shellPath / max(thick, 0.04) * 0.72)) * (0.28 + 0.92 * wisps) * (0.45 + 0.55 * radAtten) * graze;
  float env = smoothstep(0.006, 0.045, age) * pow(1.0 - smoothstep(0.08, maxAge, age), 1.4);
  float yieldBoost = clamp((renderR - 6.0) / 34.0, 0.35, 1.0);
  float alpha = (thermo ? 0.36 : 0.24) * optical * env * yieldBoost;
  if (alpha <= 0.001) return vec4(0.0);
  vec3 col = water ? vec3(0.84, 0.91, 0.96) : vec3(0.90, 0.85, 0.79);
  return vec4(col * alpha, saturate(alpha));
}

vec4 evalCumulativeJet(vec3 origin, vec3 ray, float stopNorm, float age, float life, bool water, bool air, float ign) {
  vec3 inc = normalize(uIncoming);
  vec3 b1, b2;
  basisFromAxis(inc, b1, b2);
  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 uAxis = b1 * ca + b2 * sa;
  vec3 vAxis = b2 * ca - b1 * sa;

  float jetScale = 1.0;
  float jetLife = 1.0 - smoothstep(0.24, 0.72, age);
  float jetPunch = smoothstep(0.004, 0.036, age);
  float flash = 1.0 - smoothstep(0.010, 0.20, age);
  float spallLife = smoothstep(0.008, 0.045, age) * (1.0 - smoothstep(0.22, 0.54, age));
  float ashLife = smoothstep(0.055, 0.25, age) * pow(saturate(1.0 - smoothstep(3.0, max(life, 4.0), age)), 1.65);

  vec4 jetCol = vec4(0.0);
  if (jetLife > 0.002 || flash > 0.002) {
    vec2 jSpan = intersectBox(origin, ray, vec3(-1.85), vec3(1.85), stopNorm);
    if (jSpan.y > jSpan.x) {
      const int STEPS = 32;
      float stepLen = (jSpan.y - jSpan.x) / float(STEPS);
      float trans = 1.0;
      vec3 light = vec3(0.0);
      float tCur = jSpan.x + ign * stepLen * 0.35;
      for (int i = 0; i < STEPS; ++i) {
        if (tCur >= jSpan.y || trans < 0.02) break;
        float t = tCur + stepLen * 0.5;
        tCur += stepLen;
        vec3 p = origin + ray * t;
        float s = dot(p, inc) / jetScale;
        if (s < -1.70 || s > 1.15) continue;

        float px = dot(p, uAxis) / jetScale;
        float py = dot(p, vAxis) / jetScale;
        float rPerp = length(vec2(px, py));

        float outReach = mix(0.35, 1.58, jetPunch) * (1.0 - 0.30 * smoothstep(0.25, 0.72, age));
        float inReach = mix(0.25, 1.06, jetPunch) * (1.0 - 0.35 * smoothstep(0.25, 0.72, age));
        float sNorm = s < 0.0 ? (-s / max(outReach, 0.1)) : (s / max(inReach, 0.1));
        float axialMask = 1.0 - smoothstep(0.68, 1.04, sNorm);

        float pinch = mix(0.085, 0.016, smoothstep(0.0, 0.95, sNorm)) * (0.45 + 0.55 * jetLife);
        float streak = fbm2(vec3(px * 15.0, py * 15.0, s * 5.2 - age * 30.0), uNoiseTex);
        float mach = 0.60 + 0.40 * cos(s * 26.0 - age * 52.0);
        float radDist = rPerp / max(pinch * (0.85 + 0.35 * streak), 0.006);
        float coreLance = exp(-radDist * radDist * 5.5) * axialMask * jetLife;
        float outerSheath = exp(-radDist * radDist * 1.65) * axialMask * jetLife * (0.55 + 0.55 * streak);

        float spall = 0.0;
        if (spallLife > 0.002 && s < 0.10 && s > -0.68) {
          float backDist = max(0.0, -s + 0.04);
          float coneR = 0.065 + backDist * 0.95;
          float coneT = 0.085 + backDist * 0.25;
          float rSpall = abs(rPerp - coneR * 0.62) / coneT;
          float sNoise = fbm2(vec3(px * 9.0, py * 9.0, s * 8.0 + age * 14.0), uNoiseTex);
          spall = exp(-rSpall * rSpall * 2.2) * smoothstep(-0.68, -0.18, s) * (1.0 - smoothstep(0.02, 0.10, s)) * smoothstep(0.28, 0.72, sNoise) * spallLife * 1.45;
        }

        float focal = 0.0;
        if (flash > 0.002) {
          vec3 fp = vec3(px, py, (s + 0.04) * 0.65) / 0.21;
          focal = (1.0 - smoothstep(0.10, 1.0, dot(fp, fp))) * flash * 2.2;
        }

        float emit = coreLance * (2.6 + 1.4 * mach) + outerSheath * 1.45 + spall + focal * 2.4;
        if (emit <= 0.002) continue;

        vec3 rad = vec3(3.2, 4.1, 5.2) * (coreLance * (2.6 + 1.4 * mach) + focal * 2.4)
                 + vec3(3.6, 1.55, 0.25) * (outerSheath * 1.45)
                 + vec3(2.8, 0.85, 0.10) * (spall * 1.35);
        float dens = (coreLance * 2.2 + outerSheath * 1.6 + spall * 1.2 + focal * 2.0);
        float alpha = 1.0 - exp(-dens * stepLen * 2.4);
        light += trans * alpha * (rad / max(dens, 1e-3));
        trans *= 1.0 - alpha;
      }
      jetCol = vec4(toneCompress(light, 0.95, 0.58), 1.0 - trans);
    }
  }

  vec4 smokeCol = vec4(0.0);
  if (ashLife > 0.002) {
    float lift = smoothstep(0.12, 2.8, age);
    float expand = smoothstep(0.08, 2.2, age);
    vec3 ventDir = normalize(-inc * 0.72 + vec3(0.0, 0.68, 0.0));
    vec3 loB = vec3(-1.8, air ? -1.8 : -0.05, -1.8);
    vec3 hiB = vec3(1.8, 2.35, 1.8);
    vec2 sSpan = intersectBox(origin, ray, loB, hiB, stopNorm);
    if (sSpan.y > sSpan.x) {
      const int STEPS = 20;
      float sStep = (sSpan.y - sSpan.x) / float(STEPS);
      vec3 sky = water ? vec3(0.45, 0.50, 0.54) : vec3(0.42, 0.39, 0.35);
      vec3 dark = vec3(0.055, 0.052, 0.054);
      vec3 lightDir = normalize(vec3(-0.48, 0.81, -0.32));
      float trans = 1.0;
      vec3 res = vec3(0.0);
      for (int i = 0; i < STEPS; ++i) {
        float t = sSpan.x + (float(i) + 0.36 + 0.28 * ign) * sStep;
        if (t >= sSpan.y || trans < 0.03) break;
        vec3 p = origin + ray * t;
        vec3 ashCenter = ventDir * (0.28 + 0.72 * lift) + vec3(0.0, 0.38 * lift, 0.0);
        vec3 q = (p - ashCenter) / vec3(0.32 + 0.24 * expand, 0.35 + 0.28 * expand, 0.32 + 0.24 * expand);
        float nVal = fbm2(p * 4.8 - ventDir * age * 1.4, uNoiseTex);
        float shape = 1.0 - smoothstep(0.35, 1.05, dot(q, q) + (nVal - 0.5) * 1.35);
        float soot = shape * ashLife;
        if (soot > 0.002) {
          float phase = saturate(dot(q, lightDir) * 0.85 + 0.42);
          vec3 tone = mix(dark, sky, smoothstep(0.05, 0.90, phase));
          float alpha = 1.0 - exp(-soot * 2.45 * sStep);
          res += trans * alpha * tone;
          trans *= 1.0 - alpha;
        }
      }
      smokeCol = vec4(res, 1.0 - trans);
    }
  }
  return jetCol + smokeCol * (1.0 - jetCol.a);
}

void main() {
  vec3 ray;
  float stopWorld;
  vec2 uv;
  buildRayAndStop(gl_FragCoord.xy, uViewport, uEye, uInvVP, uDepthTex, ray, stopWorld, uv);

  float radius = max(uRadius, 1.0);
  vec3 origin = (uEye - uCenter) / radius;
  float stopNorm = stopWorld / radius;
  float ign = ignNoise(gl_FragCoord.xy);
  bool water = uSurface < 0.5;
  bool air = uSurface > 1.5;

  if (uWarhead > 6.5) {
    vec4 jc = evalCumulativeJet(origin, ray, stopNorm, uAge, uLife, water, air, ign);
    if (jc.a <= 0.001) discard;
    fragColor = vec4(acesOut(jc.rgb / max(jc.a, 1e-4), uExposure) * jc.a, jc.a);
    return;
  }

  bool isCluster = uWarhead > 1.5 && uWarhead < 2.5;
  bool isIncendiary = uWarhead > 3.5 && uWarhead < 4.5;
  bool isThermo = uWarhead > 5.5 && uWarhead < 6.5;

  float flameEnd = isIncendiary ? 2.55 : isThermo ? 1.85 : isCluster ? 0.68 : 1.05;
  float smokeFadeStart = isIncendiary ? 7.2 : isThermo ? 5.8 : isCluster ? 2.8 : 4.6;
  float smokeEnd = isIncendiary ? 15.8 : isThermo ? 13.4 : isCluster ? 8.1 : 11.4;

  float burnIn = smoothstep(0.008, 0.06, uAge);
  float burnOut = 1.0 - smoothstep(flameEnd * 0.38, flameEnd, uAge);
  float lightLife = burnIn * burnOut;
  float outerFade = 1.0 - smoothstep(uLife * 0.42, uLife * 0.96, uAge);
  float ashFade = 1.0 - smoothstep(smokeFadeStart, smokeEnd, uAge);
  float ashIn = smoothstep(0.07, 0.30, uAge);
  float ashLife = ashIn * pow(saturate(ashFade * outerFade), 1.65);
  float pulse = 1.0 - smoothstep(0.010, isThermo ? 0.16 : 0.10, uAge);

  float open = smoothstep(0.014, isIncendiary ? 0.95 : isThermo ? 0.85 : isCluster ? 0.40 : 0.52, uAge);
  float lift = smoothstep(0.08, smokeEnd * 0.88, uAge);
  float spread = smoothstep(0.08, smokeEnd * 0.78, uAge);

  float ang = uSeed * 2.39996;
  float ca = cos(ang), sa = sin(ang);
  vec3 axis = vec3(ca, 0.0, sa);
  vec3 side = vec3(-sa, 0.0, ca);
  vec3 noiseOff = vec3(fract(uSeed * 0.137), fract(uSeed * 0.293), fract(uSeed * 0.541)) * 17.3;

  float boxXZ = (isThermo ? 1.65 : isIncendiary ? 1.35 : 1.15) * (0.45 + 0.65 * spread);
  float boxMinY = air ? -boxXZ : 0.005;
  float boxTop = air ? boxXZ : (isThermo ? 2.85 : isIncendiary ? 2.25 : 2.10) * (0.45 + 0.75 * lift);

  vec4 shock = singleSphericalShock(origin, ray, stopNorm, uAge, radius, isThermo, water, air, uSeed);

  vec2 span = intersectBox(origin, ray, vec3(-boxXZ, boxMinY, -boxXZ), vec3(boxXZ, boxTop, boxXZ), stopNorm);
  float trans = 1.0;
  vec3 result = vec3(0.0);

  if (span.y > span.x) {
    const int STEPS = 42;
    float stepLen = (span.y - span.x) / float(STEPS);
    vec3 sky = isIncendiary ? vec3(0.32, 0.29, 0.27) : (water ? vec3(0.56, 0.60, 0.65) : vec3(0.54, 0.49, 0.43));
    vec3 dark = isIncendiary ? vec3(0.018, 0.016, 0.018) : (water ? vec3(0.036, 0.044, 0.056) : vec3(0.042, 0.036, 0.032));
    vec3 lightDir = normalize(vec3(-0.48, 0.81, -0.32));

    float tCursor = span.x + ign * stepLen * 0.42;
    vec3 fireOffsets[4];
    float sF = 0.85 + 0.60 * open;
    float capRise = isThermo ? smoothstep(0.12, 1.35, uAge) * 0.62 : 0.22 * open;
    fireOffsets[0] = vec3(0.0, air ? 0.0 : 0.18 + capRise, 0.0);
    fireOffsets[1] = axis * (0.14 + 0.24 * open) + vec3(0.0, air ? 0.06 : 0.14 + capRise * 0.7, 0.0);
    fireOffsets[2] = -axis * (0.12 + 0.24 * open) + side * 0.12 + vec3(0.0, air ? -0.05 : 0.14 + capRise * 0.8, 0.0);
    fireOffsets[3] = side * (-0.12 - 0.18 * open) + vec3(0.0, air ? 0.08 : 0.12 + capRise * 0.6, 0.0);

    vec3 ashOffsets[4];
    float colH = (air ? 0.35 : 0.24 + (isThermo ? 1.50 : 1.05) * lift);
    ashOffsets[0] = vec3(0.0, colH, 0.0) + axis * (0.14 * lift);
    ashOffsets[1] = axis * (0.16 + 0.22 * spread) + vec3(0.0, colH * 0.82, 0.0);
    ashOffsets[2] = -axis * (0.14 + 0.20 * spread) + side * 0.14 + vec3(0.0, colH * 0.66, 0.0);
    ashOffsets[3] = vec3(0.0, air ? 0.0 : 0.14 + colH * 0.36, 0.0);

    for (int i = 0; i < STEPS; ++i) {
      if (tCursor >= span.y || trans < 0.03) break;
      vec3 p = origin + ray * (tCursor + stepLen * 0.5);
      tCursor += stepLen;

      vec3 world = vec3(dot(p, axis), p.y, dot(p, side));
      vec3 sampleCoord = world * vec3(5.6, 4.8, 5.6) - vec3(0.025, 0.32, 0.02) * uAge + noiseOff;
      float fbm = fbm3(sampleCoord, uNoiseTex);
      float rough = fbm - 0.50;

      float density = 0.0, flame = 0.0;
      vec3 flameTone = vec3(0.0), ashTone = vec3(0.0);

      if (lightLife > 0.002) {
        vec3 invF = 1.0 / (vec3(isThermo ? 0.34 : 0.26, isThermo ? 0.32 : 0.28, isThermo ? 0.34 : 0.26) * sF);
        float heatD = 8.0;
        for (int j = 0; j < 4; ++j) {
          vec3 q = (p - fireOffsets[j]) * invF;
          heatD = min(heatD, dot(q, q));
        }
        if (heatD < 1.35) {
          float twist = fbm2(world * 9.5 + vec3(0.0, -uAge * 10.2, 17.0) + noiseOff, uNoiseTex);
          float edge = heatD + rough * 1.65 + (1.0 - twist) * 0.44;
          float contour = 1.0 - smoothstep(0.24, 0.82, edge);
          float energy = contour * (0.38 + 0.92 * smoothstep(0.22, 0.82, twist));
          float taper = air ? 1.0 : smoothstep(0.014, 0.095, p.y);
          float cooling = smoothstep(0.14, 0.86, uAge / max(flameEnd, 0.1));
          flame = energy * lightLife * taper * (isThermo ? 1.35 : 1.15) * (1.0 - 0.58 * cooling);
          float warmth = smoothstep(0.18, 0.82, energy * lightLife + rough * 0.48);
          flameTone = mix(vec3(1.55, 0.12, 0.008), vec3(2.65, 0.58, 0.045), warmth);
          flameTone = mix(flameTone, vec3(3.40, 1.55, 0.28), smoothstep(0.68, 0.96, energy) * (1.0 - 0.72 * cooling));
        }
      }

      if (ashLife > 0.001) {
        vec3 invA = 1.0 / vec3(0.28 + 0.26 * spread, 0.32 + 0.18 * spread, 0.28 + 0.26 * spread);
        float total = 0.0, lit = 0.0;
        for (int j = 0; j < 4; ++j) {
          vec3 q = (p - ashOffsets[j]) * invA;
          float edge = dot(q, q) + rough * 1.52;
          float shell = 1.0 - smoothstep(0.22, 0.92, edge);
          total += shell;
          lit += shell * saturate(dot(q, lightDir) * 0.85 + 0.34 + rough * 0.62);
        }
        float shape = (1.0 - exp(-total * 1.55)) * smoothstep(0.20, 0.74, fbm);
        float sootScale = isIncendiary ? 3.8 : isThermo ? 3.45 : isCluster ? 2.4 : 3.25;
        float soot = shape * ashLife * (air ? 1.0 : smoothstep(0.016, 0.10, p.y)) * sootScale;
        float relief = smoothstep(0.06, 0.90, lit / max(total, 0.001));
        ashTone = mix(dark, sky * 0.86, relief);
        ashTone += vec3(1.35, 0.38, 0.05) * (isIncendiary ? 0.68 : 0.48) * lightLife * (1.0 - smoothstep(0.06, 0.72, p.y));
        density += soot;
        ashTone *= soot;
      }

      float init = 0.0;
      if (pulse > 0.002) {
        vec3 o = (p - vec3(0.0, air ? 0.0 : 0.14, 0.0)) * (isThermo ? vec3(3.2) : vec3(4.6));
        init = (1.0 - smoothstep(0.12, 1.0, dot(o, o))) * pulse;
      }
      float ext = density + flame * 2.80 + init * 6.8;
      if (ext <= 0.001) continue;
      vec3 radiance = ashTone + flameTone * flame * 2.95 + vec3(1.80, 1.50, 1.10) * init * 7.0;
      float alpha = 1.0 - exp(-ext * stepLen);
      result += trans * alpha * radiance / ext;
      trans *= 1.0 - alpha;
    }
  }

  vec4 body = vec4(toneCompress(result, 0.90, 0.44), 1.0 - trans);
  vec4 combined = shock + body * (1.0 - shock.a);
  if (combined.a <= 0.001) discard;
  fragColor = vec4(acesOut(combined.rgb / max(combined.a, 1e-4), uExposure) * combined.a, combined.a);
}
`;

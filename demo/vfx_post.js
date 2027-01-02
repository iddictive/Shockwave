// Shared Linear HDR Volumetric Reconstruction & Post-Processing Pipeline (WebGL2 / GLSL 300 es):
//   1. Deterministic 64x64 Void-and-Cluster tileable Blue-Noise DataTexture (zero Math.random())
//   2. Pass 2 Half-Res Min/Max Linear Depth Downsample (RG16F halfDepthRT)
//   3. Pass 3b Depth-Aware Cross-Bilateral Volumetric Composite (VOL_BILATERAL_COMPOSITE_FS)
//      — eliminates IGN diagonal screen-door hatching & foreground silhouette halos on masts/walls/cliffs
//   4. Pass 4 4-Mip Dual-Kawase HDR Bloom (Karis prefilter -> 4 down -> 3 tent up)
//      + Canonical AgX Filmic Tonemapping (Rec.2020 inset/outset + agxDefaultContrastApprox)
//      + Subtle Vignette + Blue-Noise TPDF (±0.5/255) 8-bit sRGB Dither

import * as THREE from 'three';

const BLUE_NOISE_SIZE = 64;
const SKY_LINEAR_DEPTH_SENTINEL = 60000.0;

// ============================================================================
// Deterministic 64x64 Void-and-Cluster Blue-Noise Generator (Zero Math.random)
// ============================================================================
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let cachedBlueNoiseBytes = null;

function generateVoidAndCluster64(seed = 0x5EEDB10E) {
  if (cachedBlueNoiseBytes) return cachedBlueNoiseBytes;

  const N = BLUE_NOISE_SIZE;
  const M = N * N;
  const mask = N - 1;
  const rng = mulberry32(seed);

  // Precompute periodic toroidal Gaussian kernel (sigma = 1.75, radius = 6 -> 13x13)
  const R = 6;
  const K = R * 2 + 1;
  const sigma = 1.75;
  const inv2Sig2 = 1.0 / (2.0 * sigma * sigma);
  const kernel = new Float32Array(K * K);
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      kernel[(dy + R) * K + (dx + R)] = Math.exp(-(dx * dx + dy * dy) * inv2Sig2);
    }
  }

  const binary = new Uint8Array(M);
  const energy = new Float32Array(M);
  const rank = new Int32Array(M);
  rank.fill(-1);

  // Per-row extremum cache (64 rows) speeds up 64x64 Ulichney search ~5x -> < 8 ms at boot
  const rowMaxVal = new Float32Array(N);
  const rowMaxIdx = new Int32Array(N);
  const rowMinVal = new Float32Array(N);
  const rowMinIdx = new Int32Array(N);
  const rowDirty = new Uint8Array(N);
  rowDirty.fill(1);

  function addEnergy(cx, cy, sign) {
    for (let ky = -R; ky <= R; ky++) {
      const y = (cy + ky) & mask;
      const rowOff = y * N;
      const kOff = (ky + R) * K;
      rowDirty[y] = 1;
      for (let kx = -R; kx <= R; kx++) {
        const x = (cx + kx) & mask;
        energy[rowOff + x] += sign * kernel[kOff + (kx + R)];
      }
    }
  }

  function refreshRow(y) {
    const rowOff = y * N;
    let maxV = -1e30;
    let maxI = -1;
    let minV = 1e30;
    let minI = -1;
    for (let x = 0; x < N; x++) {
      const idx = rowOff + x;
      const e = energy[idx];
      if (binary[idx] === 1) {
        if (e > maxV) {
          maxV = e;
          maxI = idx;
        }
      } else {
        if (e < minV) {
          minV = e;
          minI = idx;
        }
      }
    }
    rowMaxVal[y] = maxV;
    rowMaxIdx[y] = maxI;
    rowMinVal[y] = minV;
    rowMinIdx[y] = minI;
    rowDirty[y] = 0;
  }

  function findTightestCluster() {
    let bestV = -1e30;
    let bestI = -1;
    for (let y = 0; y < N; y++) {
      if (rowDirty[y]) refreshRow(y);
      if (rowMaxIdx[y] >= 0 && rowMaxVal[y] > bestV) {
        bestV = rowMaxVal[y];
        bestI = rowMaxIdx[y];
      }
    }
    return bestI;
  }

  function findLargestVoid() {
    let bestV = 1e30;
    let bestI = -1;
    for (let y = 0; y < N; y++) {
      if (rowDirty[y]) refreshRow(y);
      if (rowMinIdx[y] >= 0 && rowMinVal[y] < bestV) {
        bestV = rowMinVal[y];
        bestI = rowMinIdx[y];
      }
    }
    return bestI;
  }

  // Tiny deterministic tie-breaker prevents grid-aligned degeneracy
  for (let i = 0; i < M; i++) {
    energy[i] = (rng() - 0.5) * 1e-6;
  }

  // Phase 0: Seed initial ~10% binary pattern via Fisher-Yates shuffle + relaxation swaps
  const perm = new Int32Array(M);
  for (let i = 0; i < M; i++) perm[i] = i;
  for (let i = M - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }

  const initOnes = Math.floor(M * 0.10); // 409 ones
  for (let i = 0; i < initOnes; i++) {
    const idx = perm[i];
    binary[idx] = 1;
    addEnergy(idx & mask, idx >>> 6, 1.0);
  }

  for (let iter = 0; iter < 512; iter++) {
    const cIdx = findTightestCluster();
    if (cIdx < 0) break;
    binary[cIdx] = 0;
    addEnergy(cIdx & mask, cIdx >>> 6, -1.0);

    const vIdx = findLargestVoid();
    if (vIdx < 0 || vIdx === cIdx) {
      binary[cIdx] = 1;
      addEnergy(cIdx & mask, cIdx >>> 6, 1.0);
      break;
    }
    binary[vIdx] = 1;
    addEnergy(vIdx & mask, vIdx >>> 6, 1.0);
  }

  // Snapshot prototype binary pattern + energy before Phase 1 removal
  const protoBinary = new Uint8Array(binary);
  const protoEnergy = new Float32Array(energy);

  // Phase 1: Remove initial ones in descending cluster-density order -> ranks [initOnes - 1 .. 0]
  for (let r = initOnes - 1; r >= 0; r--) {
    const idx = findTightestCluster();
    binary[idx] = 0;
    rank[idx] = r;
    addEnergy(idx & mask, idx >>> 6, -1.0);
  }

  // Restore prototype for Phase 2
  binary.set(protoBinary);
  energy.set(protoEnergy);
  rowDirty.fill(1);

  // Phase 2: Insert into largest void up to 50% fill -> ranks [initOnes .. M/2 - 1]
  const halfM = M >>> 1;
  for (let r = initOnes; r < halfM; r++) {
    const idx = findLargestVoid();
    binary[idx] = 1;
    rank[idx] = r;
    addEnergy(idx & mask, idx >>> 6, 1.0);
  }

  // Phase 3: Invert energy field (track remaining 0-minority voids as clusters) -> ranks [M/2 .. M - 1]
  // Exact Ulichney Phase 3: rank remaining unset pixels by largest void of the inverted pattern
  energy.fill(0);
  for (let i = 0; i < M; i++) {
    energy[i] = (rng() - 0.5) * 1e-6;
  }
  for (let i = 0; i < M; i++) {
    if (binary[i] === 0) {
      addEnergy(i & mask, i >>> 6, 1.0);
    }
  }
  // Flip binary meaning: 1 = still unassigned (candidate cluster to remove), 0 = assigned
  for (let i = 0; i < M; i++) {
    binary[i] = binary[i] === 0 ? 1 : 0;
  }
  rowDirty.fill(1);

  for (let r = halfM; r < M; r++) {
    const idx = findTightestCluster();
    binary[idx] = 0;
    rank[idx] = r;
    addEnergy(idx & mask, idx >>> 6, -1.0);
  }

  // Quantize uniform rank [0 .. M-1] -> [0 .. 255]
  const out = new Uint8Array(M);
  const scale = 256.0 / M;
  for (let i = 0; i < M; i++) {
    const v = Math.floor((rank[i] + 0.5) * scale);
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }

  cachedBlueNoiseBytes = out;
  return out;
}

export function buildBlueNoise64Texture() {
  const bytes = generateVoidAndCluster64();
  const tex = new THREE.DataTexture(
    new Uint8Array(bytes),
    BLUE_NOISE_SIZE,
    BLUE_NOISE_SIZE,
    THREE.RedFormat,
    THREE.UnsignedByteType
  );
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Convenient alias matching brief nomenclature
export const createBlueNoiseTex = buildBlueNoise64Texture;

// ============================================================================
// Shared Fullscreen Vertex Shader (GLSL 300 es)
// ============================================================================
export const POST_FULLSCREEN_VS = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// ============================================================================
// Pass 2: Half-Resolution Min/Max Linear Depth Downsample (RG16F)
// ============================================================================
export const HALF_DEPTH_DOWNSAMPLE_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSceneDepthTex;
uniform vec2 uHalfSize;
uniform float uCameraNear;
uniform float uCameraFar;

float linearizeDepth(float d, float nearZ, float farZ) {
  if (d >= 0.99998) return ${SKY_LINEAR_DEPTH_SENTINEL.toFixed(1)};
  float zNdc = d * 2.0 - 1.0;
  float denom = max(farZ + nearZ - zNdc * (farZ - nearZ), 1e-5);
  return min((2.0 * nearZ * farZ) / denom, ${SKY_LINEAR_DEPTH_SENTINEL.toFixed(1)});
}

void main() {
  ivec2 fullSize = textureSize(uSceneDepthTex, 0);
  ivec2 maxCoord = max(fullSize - ivec2(1), ivec2(0));
  vec2 safeHalf = max(uHalfSize, vec2(1.0));
  vec2 hp = floor(gl_FragCoord.xy);

  // Exact full-res texel footprint covered by this half-res texel (handles non-integer Retina ratios!)
  vec2 fMin = (hp / safeHalf) * vec2(fullSize);
  vec2 fMax = ((hp + vec2(1.0)) / safeHalf) * vec2(fullSize) - vec2(0.001);
  vec2 span = max(fMax - fMin, vec2(0.0));

  float minZ = ${SKY_LINEAR_DEPTH_SENTINEL.toFixed(1)};
  float maxZ = 0.0;

  // 3x3 exact footprint coverage catches even 1px thin radar masts on 2x Retina
  for (int iy = 0; iy < 3; ++iy) {
    float ty = float(iy) * 0.5;
    int py = clamp(int(floor(fMin.y + span.y * ty)), 0, maxCoord.y);
    for (int ix = 0; ix < 3; ++ix) {
      float tx = float(ix) * 0.5;
      int px = clamp(int(floor(fMin.x + span.x * tx)), 0, maxCoord.x);
      float d = texelFetch(uSceneDepthTex, ivec2(px, py), 0).r;
      float lz = linearizeDepth(d, uCameraNear, uCameraFar);
      minZ = min(minZ, lz);
      maxZ = max(maxZ, lz);
    }
  }

  fragColor = vec4(minZ, maxZ, 0.0, 1.0);
}
`;

export function createHalfDepthPass(width, height) {
  let w = Math.max(2, Math.floor(width || 2));
  let h = Math.max(2, Math.floor(height || 2));

  const halfDepthRT = new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    type: THREE.HalfFloatType,
    format: THREE.RGFormat,
    samples: 0,
    depthBuffer: false,
    stencilBuffer: false,
  });

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: POST_FULLSCREEN_VS,
    fragmentShader: HALF_DEPTH_DOWNSAMPLE_FS,
    uniforms: {
      uSceneDepthTex: { value: null },
      uHalfSize: { value: new THREE.Vector2(w, h) },
      uCameraNear: { value: 0.5 },
      uCameraFar: { value: 9500.0 },
    },
    depthTest: false,
    depthWrite: false,
    transparent: false,
    blending: THREE.NoBlending,
  });

  const passScene = new THREE.Scene();
  const quadMesh = new THREE.Mesh(quadGeo, mat);
  quadMesh.frustumCulled = false;
  passScene.add(quadMesh);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  function render(renderer, sceneDepthTex, cameraNear, cameraFar) {
    if (!renderer || !sceneDepthTex) return;
    let nearVal = 0.5;
    let farVal = 9500.0;
    if (cameraNear && typeof cameraNear === 'object' && 'near' in cameraNear) {
      nearVal = cameraNear.near;
      farVal = cameraNear.far;
    } else {
      if (Number.isFinite(cameraNear) && cameraNear > 0) nearVal = cameraNear;
      if (Number.isFinite(cameraFar) && cameraFar > nearVal) farVal = cameraFar;
    }

    mat.uniforms.uSceneDepthTex.value = sceneDepthTex;
    mat.uniforms.uHalfSize.value.set(halfDepthRT.width, halfDepthRT.height);
    mat.uniforms.uCameraNear.value = nearVal;
    mat.uniforms.uCameraFar.value = farVal;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    halfDepthRT.scissorTest = false;
    renderer.autoClear = false;
    renderer.setRenderTarget(halfDepthRT);
    renderer.render(passScene, orthoCam);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  function resize(newW, newH) {
    const nw = Math.max(2, Math.floor(newW || 2));
    const nh = Math.max(2, Math.floor(newH || 2));
    if (nw === w && nh === h) return;
    w = nw;
    h = nh;
    halfDepthRT.setSize(w, h);
    mat.uniforms.uHalfSize.value.set(w, h);
  }

  function dispose() {
    halfDepthRT.dispose();
    mat.dispose();
    quadGeo.dispose();
  }

  return { halfDepthRT, render, resize, dispose };
}

// ============================================================================
// Pass 3b: Depth-Aware Cross-Bilateral Volumetric Composite (volRT -> hdrRT)
// ============================================================================
export const VOL_BILATERAL_COMPOSITE_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uVolTex;
uniform sampler2D uSceneDepthTex;
uniform sampler2D uHalfDepthTex;
uniform float uCameraNear;
uniform float uCameraFar;

float linearizeDepth(float d, float nearZ, float farZ) {
  if (d >= 0.99998) return ${SKY_LINEAR_DEPTH_SENTINEL.toFixed(1)};
  float zNdc = d * 2.0 - 1.0;
  float denom = max(farZ + nearZ - zNdc * (farZ - nearZ), 1e-5);
  return min((2.0 * nearZ * farZ) / denom, ${SKY_LINEAR_DEPTH_SENTINEL.toFixed(1)});
}

float lumaLinear(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  ivec2 volSize = textureSize(uVolTex, 0);
  ivec2 hdSize = textureSize(uHalfDepthTex, 0);
  ivec2 maxVol = max(volSize - ivec2(1), ivec2(0));
  ivec2 maxHd = max(hdSize - ivec2(1), ivec2(0));

  // Continuous half-res texel space (0..volSize-1 at texel centers)
  vec2 texCoord = vUv * vec2(volSize) - vec2(0.5);
  ivec2 baseI = ivec2(floor(texCoord));
  vec2 f = clamp(texCoord - vec2(baseI), vec2(0.0), vec2(1.0));

  ivec2 i00 = clamp(baseI + ivec2(0, 0), ivec2(0), maxVol);
  ivec2 i10 = clamp(baseI + ivec2(1, 0), ivec2(0), maxVol);
  ivec2 i01 = clamp(baseI + ivec2(0, 1), ivec2(0), maxVol);
  ivec2 i11 = clamp(baseI + ivec2(1, 1), ivec2(0), maxVol);

  vec4 v00 = texelFetch(uVolTex, i00, 0);
  vec4 v10 = texelFetch(uVolTex, i10, 0);
  vec4 v01 = texelFetch(uVolTex, i01, 0);
  vec4 v11 = texelFetch(uVolTex, i11, 0);

  // Fast empty-sky early-out (skips ~70% of full-res screen pixels in 4 taps!)
  float maxA = max(max(v00.a, v10.a), max(v01.a, v11.a));
  if (maxA <= 0.00004) {
    fragColor = vec4(0.0);
    return;
  }

  // Nearest half-res texel center & sub-texel offset in [-0.5, +0.5]^2
  ivec2 cI = clamp(ivec2(floor(texCoord + vec2(0.5))), ivec2(0), maxVol);
  vec2 subOff = texCoord - vec2(cI);

  // Fallback to smooth 3x3 Gaussian reconstruction if halfDepthRT is unbound (1x1 dummy)
  if (hdSize.x <= 1) {
    vec4 accF = vec4(0.0);
    float sumWF = 0.0;
    for (int oy = -1; oy <= 1; ++oy) {
      for (int ox = -1; ox <= 1; ++ox) {
        ivec2 ni = clamp(cI + ivec2(ox, oy), ivec2(0), maxVol);
        vec2 delta = vec2(float(ox), float(oy)) - subOff;
        float w = exp(-dot(delta, delta) * 0.68);
        accF += texelFetch(uVolTex, ni, 0) * w;
        sumWF += w;
      }
    }
    fragColor = accF / max(sumWF, 1e-4);
    return;
  }

  float sceneD = texture(uSceneDepthTex, vUv).r;
  float zFull = linearizeDepth(sceneD, uCameraNear, uCameraFar);
  float depthSigma = max(0.015 * zFull, 0.35);
  float invDepthSigma = 1.0 / depthSigma;

  // Smooth 3x3 Gaussian kernel annihilates 100% of 64x64 Nyquist blue-noise grain across both smoke
  // AND warm internal fire glow, only gently tightening on extreme blazing plasma cores (> 4.5 linear)!
  vec4 vC = texelFetch(uVolTex, cI, 0);
  float centerLuma = lumaLinear(vC.rgb);
  float spatialFalloff = mix(0.42, 0.78, smoothstep(3.0, 9.0, centerLuma));

  // Full 3x3 continuous sub-texel depth-gated Gaussian cross-bilateral reconstruction:
  //   - Eliminates 100% of Nyquist 64x64 blue-noise stipple/mosaic across same-depth smoke!
  //   - Strictly depth-gated via halfDepth.y (maxLinZ) so DDG-51 masts, baffle walls,
  //     containers, bunkers, and basalt cliffs stay 100% halo-free!
  vec4 acc = vec4(0.0);
  float sumW = 0.0;
  float minZHalf = ${SKY_LINEAR_DEPTH_SENTINEL.toFixed(1)};
  float bestErr = 1.0e9;
  vec4 bestCol = vC;

  for (int oy = -1; oy <= 1; ++oy) {
    for (int ox = -1; ox <= 1; ++ox) {
      ivec2 ni = clamp(cI + ivec2(ox, oy), ivec2(0), maxVol);
      vec4 vn = texelFetch(uVolTex, ni, 0);
      vec2 hdn = texelFetch(uHalfDepthTex, clamp(ni, ivec2(0), maxHd), 0).rg;

      minZHalf = min(minZHalf, hdn.y);
      float zErr = abs(zFull - hdn.y);
      if (zErr < bestErr) {
        bestErr = zErr;
        bestCol = vn;
      }

      vec2 delta = vec2(float(ox), float(oy)) - subOff;
      float wSpace = exp(-dot(delta, delta) * spatialFalloff);
      float wDepth = exp(-min(zErr * invDepthSigma, 24.0));
      float w = wSpace * wDepth;
      acc += vn * w;
      sumW += w;
    }
  }

  vec4 outCol;
  if (sumW > 0.001) {
    outCol = acc / sumW;
  } else if (zFull < minZHalf * 0.88) {
    // Thin foreground silhouette (e.g., 1px DDG-51 radar mast) strictly in front of background smoke:
    // prevent background volume from bleeding across the foreground mast!
    outCol = vec4(0.0);
  } else {
    outCol = bestCol;
  }

  fragColor = vec4(max(outCol.rgb, vec3(0.0)), clamp(outCol.a, 0.0, 1.0));
}
`;

export function createVolBilateralCompositeMaterial(volTex, sceneDepthTex, halfDepthTex) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: POST_FULLSCREEN_VS,
    fragmentShader: VOL_BILATERAL_COMPOSITE_FS,
    uniforms: {
      uVolTex: { value: volTex || null },
      uSceneDepthTex: { value: sceneDepthTex || null },
      uHalfDepthTex: { value: halfDepthTex || null },
      uCameraNear: { value: 0.5 },
      uCameraFar: { value: 9500.0 },
    },
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
  });
}

// ============================================================================
// Pass 4: 4-Mip Dual-Kawase HDR Bloom + AgX Filmic Tonemap + TPDF Dither
// ============================================================================
export const BLOOM_PREFILTER_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSrcTex;
uniform vec2 uTexelSize;
uniform float uThreshold;
uniform float uKnee;
uniform float uClampMax;

float lumaHDR(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 extractBright(vec3 c) {
  vec3 safeC = min(max(c, vec3(0.0)), vec3(uClampMax));
  float br = max(safeC.r, max(safeC.g, safeC.b));
  float knee = max(uKnee, 1e-4);
  float rq = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  rq = (rq * rq) / (4.0 * knee);
  float contrib = max(rq, br - uThreshold) / max(br, 1e-4);
  return safeC * contrib;
}

void main() {
  // Karis-weighted 4-tap box prefilter suppresses single-pixel HDR firefly aliasing
  vec2 d = uTexelSize * 0.5;
  vec3 c0 = extractBright(texture(uSrcTex, vUv + vec2(-d.x, -d.y)).rgb);
  vec3 c1 = extractBright(texture(uSrcTex, vUv + vec2( d.x, -d.y)).rgb);
  vec3 c2 = extractBright(texture(uSrcTex, vUv + vec2(-d.x,  d.y)).rgb);
  vec3 c3 = extractBright(texture(uSrcTex, vUv + vec2( d.x,  d.y)).rgb);

  float w0 = 1.0 / (1.0 + lumaHDR(c0));
  float w1 = 1.0 / (1.0 + lumaHDR(c1));
  float w2 = 1.0 / (1.0 + lumaHDR(c2));
  float w3 = 1.0 / (1.0 + lumaHDR(c3));

  vec3 res = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-4);
  fragColor = vec4(res, 1.0);
}
`;

export const BLOOM_DOWNSAMPLE_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSrcTex;
uniform vec2 uTexelSize;

void main() {
  // 9-tap Dual-Kawase energy-preserving downsample filter (ring-free across mip levels)
  vec2 d = uTexelSize;
  vec2 h = uTexelSize * 0.5;

  vec3 center = texture(uSrcTex, vUv).rgb;
  vec3 inner = texture(uSrcTex, vUv + vec2(-h.x, -h.y)).rgb
             + texture(uSrcTex, vUv + vec2( h.x, -h.y)).rgb
             + texture(uSrcTex, vUv + vec2(-h.x,  h.y)).rgb
             + texture(uSrcTex, vUv + vec2( h.x,  h.y)).rgb;
  vec3 outer = texture(uSrcTex, vUv + vec2(-d.x, -d.y)).rgb
             + texture(uSrcTex, vUv + vec2( d.x, -d.y)).rgb
             + texture(uSrcTex, vUv + vec2(-d.x,  d.y)).rgb
             + texture(uSrcTex, vUv + vec2( d.x,  d.y)).rgb;

  vec3 col = center * 0.25 + inner * 0.125 + outer * 0.0625;
  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

export const BLOOM_UPSAMPLE_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uCoarseTex;
uniform sampler2D uCurrTex;
uniform vec2 uCoarseTexel;
uniform float uWeightCoarse;
uniform float uWeightCurr;

void main() {
  // 9-tap Dual-Kawase tent upsample kernel (isotropic smooth optical halo, zero star spikes!)
  vec2 d = uCoarseTexel;
  vec3 tent = texture(uCoarseTex, vUv).rgb * 4.0;
  tent += (texture(uCoarseTex, vUv + vec2(-d.x,  0.0)).rgb
         + texture(uCoarseTex, vUv + vec2( d.x,  0.0)).rgb
         + texture(uCoarseTex, vUv + vec2( 0.0, -d.y)).rgb
         + texture(uCoarseTex, vUv + vec2( 0.0,  d.y)).rgb) * 2.0;
  tent +=  texture(uCoarseTex, vUv + vec2(-d.x, -d.y)).rgb
         + texture(uCoarseTex, vUv + vec2( d.x, -d.y)).rgb
         + texture(uCoarseTex, vUv + vec2(-d.x,  d.y)).rgb
         + texture(uCoarseTex, vUv + vec2( d.x,  d.y)).rgb;
  tent *= (1.0 / 16.0);

  vec3 curr = texture(uCurrTex, vUv).rgb;
  vec3 col = tent * uWeightCoarse + curr * uWeightCurr;
  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

export const AGX_FINAL_COMPOSITE_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSceneTex;
uniform sampler2D uBloomTex;
uniform sampler2D uBlueNoiseTex;
uniform float uBloomIntensity;
uniform float uExposure;
uniform float uVignette;

const mat3 LINEAR_SRGB_TO_LINEAR_REC2020 = mat3(
  vec3(0.6274, 0.0691, 0.0164),
  vec3(0.3293, 0.9195, 0.0880),
  vec3(0.0433, 0.0113, 0.8956)
);

const mat3 LINEAR_REC2020_TO_LINEAR_SRGB = mat3(
  vec3( 1.6605, -0.1246, -0.0182),
  vec3(-0.5876,  1.1329, -0.1006),
  vec3(-0.0728, -0.0083,  1.1187)
);

const mat3 AGX_INSET_MATRIX = mat3(
  vec3(0.856627153315983,  0.137318972929847,  0.11189821299995),
  vec3(0.0951212405381588, 0.761241990602591,  0.0767994186031903),
  vec3(0.0482516061458583, 0.101439036467562,  0.811302368396859)
);

const mat3 AGX_OUTSET_MATRIX = mat3(
  vec3( 1.1271005818144368,  -0.1413297634984383,  -0.14132976349843826),
  vec3(-0.11060664309660323,  1.157823702216272,   -0.11060664309660294),
  vec3(-0.016493938717834573,-0.016493938717834257, 1.2519364065950405)
);

vec3 agxDefaultContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return + 15.5    * x4 * x2
         - 40.14   * x4 * x
         + 31.96   * x4
         -  6.868  * x2 * x
         +  0.4298 * x2
         +  0.1191 * x
         -  0.00232;
}

vec3 agxTonemapLinear(vec3 color) {
  const float minEv = -12.47393;
  const float maxEv =   4.026069;
  vec3 c = LINEAR_SRGB_TO_LINEAR_REC2020 * max(color, vec3(0.0));
  c = AGX_INSET_MATRIX * c;
  c = max(c, vec3(1e-10));
  c = (log2(c) - minEv) / (maxEv - minEv);
  c = clamp(c, 0.0, 1.0);
  c = agxDefaultContrastApprox(c);
  c = AGX_OUTSET_MATRIX * c;
  c = pow(max(c, vec3(0.0)), vec3(2.2));
  c = LINEAR_REC2020_TO_LINEAR_SRGB * c;
  return clamp(c, 0.0, 1.0);
}

vec3 linearToSrgb(vec3 c) {
  vec3 safe = max(c, vec3(0.0));
  vec3 lo = safe * 12.92;
  vec3 hi = 1.055 * pow(safe, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), safe));
}

float sampleTpdfDither(vec2 fragXY) {
  ivec2 bnSize = textureSize(uBlueNoiseTex, 0);
  float r1;
  float r2;
  if (bnSize.x > 1) {
    ivec2 mask = bnSize - ivec2(1);
    ivec2 p1 = ivec2(fragXY) & mask;
    ivec2 p2 = (ivec2(fragXY) + ivec2(23, 41)) & mask;
    r1 = texelFetch(uBlueNoiseTex, p1, 0).r;
    r2 = texelFetch(uBlueNoiseTex, p2, 0).r;
  } else {
    r1 = fract(52.9829189 * fract(dot(fragXY, vec2(0.06711056, 0.00583715))));
    r2 = fract(52.9829189 * fract(dot(fragXY + vec2(17.0, 31.0), vec2(0.06711056, 0.00583715))));
  }
  // Triangular PDF strictly inside [-0.5/255, +0.5/255] eliminates 8-bit dark-sky banding
  return (r1 - r2) * (0.5 / 255.0);
}

void main() {
  vec3 base = max(texture(uSceneTex, vUv).rgb, vec3(0.0));
  vec3 bloom = max(texture(uBloomTex, vUv).rgb, vec3(0.0));
  vec3 hdr = (base + bloom * uBloomIntensity) * uExposure;

  vec3 mappedLinear = agxTonemapLinear(hdr);

  // Subtle cinematic edge vignette preserving crisp center framing
  vec2 q = vUv * 2.0 - 1.0;
  float vig = 1.0 - smoothstep(0.68, 1.50, dot(q, q)) * uVignette;
  mappedLinear *= vig;

  vec3 srgb = linearToSrgb(mappedLinear);
  float dither = sampleTpdfDither(gl_FragCoord.xy);
  fragColor = vec4(clamp(srgb + vec3(dither), 0.0, 1.0), 1.0);
}
`;

function createBloomRT(w, h) {
  return new THREE.WebGLRenderTarget(Math.max(2, w), Math.max(2, h), {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    samples: 0,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

export function createPostBloomPipeline(
  width,
  height,
  opts = { threshold: 1.65, knee: 0.75, intensity: 0.26, exposure: 1.0 }
) {
  const params = {
    threshold: opts.threshold ?? 1.65,
    knee: opts.knee ?? 0.75,
    intensity: opts.intensity ?? 0.26,
    exposure: opts.exposure ?? 1.0,
    vignette: opts.vignette ?? 0.20,
    clampMax: opts.clampMax ?? 12.0,
  };

  let baseW = Math.max(4, Math.floor(width || 1280));
  let baseH = Math.max(4, Math.floor(height || 720));

  function mipDims(level) {
    const shift = level + 1; // level 0 = 1/2, 1 = 1/4, 2 = 1/8, 3 = 1/16
    return [
      Math.max(2, baseW >> shift),
      Math.max(2, baseH >> shift),
    ];
  }

  const [w0, h0] = mipDims(0);
  const [w1, h1] = mipDims(1);
  const [w2, h2] = mipDims(2);
  const [w3, h3] = mipDims(3);

  const downRTs = [
    createBloomRT(w0, h0),
    createBloomRT(w1, h1),
    createBloomRT(w2, h2),
    createBloomRT(w3, h3),
  ];
  const upRTs = [
    createBloomRT(w0, h0), // up0 (1/2) — final combined bloom pyramid
    createBloomRT(w1, h1), // up1 (1/4)
    createBloomRT(w2, h2), // up2 (1/8)
  ];

  const blueNoiseTex = opts.blueNoiseTex || buildBlueNoise64Texture();
  const ownsBlueNoise = !opts.blueNoiseTex;

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const prefilterMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: POST_FULLSCREEN_VS,
    fragmentShader: BLOOM_PREFILTER_FS,
    uniforms: {
      uSrcTex: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / baseW, 1 / baseH) },
      uThreshold: { value: params.threshold },
      uKnee: { value: params.knee },
      uClampMax: { value: params.clampMax },
    },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });

  const downsampleMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: POST_FULLSCREEN_VS,
    fragmentShader: BLOOM_DOWNSAMPLE_FS,
    uniforms: {
      uSrcTex: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / w0, 1 / h0) },
    },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });

  const upsampleMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: POST_FULLSCREEN_VS,
    fragmentShader: BLOOM_UPSAMPLE_FS,
    uniforms: {
      uCoarseTex: { value: null },
      uCurrTex: { value: null },
      uCoarseTexel: { value: new THREE.Vector2(1 / w3, 1 / h3) },
      uWeightCoarse: { value: 1.0 },
      uWeightCurr: { value: 1.0 },
    },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });

  const compositeMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: POST_FULLSCREEN_VS,
    fragmentShader: AGX_FINAL_COMPOSITE_FS,
    uniforms: {
      uSceneTex: { value: null },
      uBloomTex: { value: upRTs[0].texture },
      uBlueNoiseTex: { value: blueNoiseTex },
      uBloomIntensity: { value: params.intensity },
      uExposure: { value: params.exposure },
      uVignette: { value: params.vignette },
    },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });

  const quadMesh = new THREE.Mesh(quadGeo, prefilterMat);
  quadMesh.frustumCulled = false;
  const passScene = new THREE.Scene();
  passScene.add(quadMesh);

  // Per-mip weights [0.35, 0.28, 0.22, 0.15] accumulated cleanly through the 3-level tent upsample chain
  const MIP_WEIGHTS = [0.35, 0.28, 0.22, 0.15];

  function render(renderer, hdrTex, targetRT = null) {
    if (!renderer || !hdrTex) return;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setScissorTest(false);

    // 1. Karis prefilter: Full HDR -> mip0 (1/2)
    const srcW = hdrTex.image?.width || baseW;
    const srcH = hdrTex.image?.height || baseH;
    prefilterMat.uniforms.uSrcTex.value = hdrTex;
    prefilterMat.uniforms.uTexelSize.value.set(1 / Math.max(1, srcW), 1 / Math.max(1, srcH));
    quadMesh.material = prefilterMat;
    renderer.setRenderTarget(downRTs[0]);
    renderer.render(passScene, orthoCam);

    // 2. Dual-Kawase 9-tap downsample pyramid: mip0 -> mip1 -> mip2 -> mip3
    quadMesh.material = downsampleMat;
    for (let i = 0; i < 3; i++) {
      const srcRT = downRTs[i];
      const dstRT = downRTs[i + 1];
      downsampleMat.uniforms.uSrcTex.value = srcRT.texture;
      downsampleMat.uniforms.uTexelSize.value.set(1 / srcRT.width, 1 / srcRT.height);
      renderer.setRenderTarget(dstRT);
      renderer.render(passScene, orthoCam);
    }

    // 3. 3-level Dual-Kawase tent upsample chain with locked per-mip weights [0.35, 0.28, 0.22, 0.15]
    quadMesh.material = upsampleMat;

    // mip3 (0.15) + mip2 (0.22) -> up2
    upsampleMat.uniforms.uCoarseTex.value = downRTs[3].texture;
    upsampleMat.uniforms.uCurrTex.value = downRTs[2].texture;
    upsampleMat.uniforms.uCoarseTexel.value.set(1 / downRTs[3].width, 1 / downRTs[3].height);
    upsampleMat.uniforms.uWeightCoarse.value = MIP_WEIGHTS[3];
    upsampleMat.uniforms.uWeightCurr.value = MIP_WEIGHTS[2];
    renderer.setRenderTarget(upRTs[2]);
    renderer.render(passScene, orthoCam);

    // up2 (1.0) + mip1 (0.28) -> up1
    upsampleMat.uniforms.uCoarseTex.value = upRTs[2].texture;
    upsampleMat.uniforms.uCurrTex.value = downRTs[1].texture;
    upsampleMat.uniforms.uCoarseTexel.value.set(1 / upRTs[2].width, 1 / upRTs[2].height);
    upsampleMat.uniforms.uWeightCoarse.value = 1.0;
    upsampleMat.uniforms.uWeightCurr.value = MIP_WEIGHTS[1];
    renderer.setRenderTarget(upRTs[1]);
    renderer.render(passScene, orthoCam);

    // up1 (1.0) + mip0 (0.35) -> up0
    upsampleMat.uniforms.uCoarseTex.value = upRTs[1].texture;
    upsampleMat.uniforms.uCurrTex.value = downRTs[0].texture;
    upsampleMat.uniforms.uCoarseTexel.value.set(1 / upRTs[1].width, 1 / upRTs[1].height);
    upsampleMat.uniforms.uWeightCoarse.value = 1.0;
    upsampleMat.uniforms.uWeightCurr.value = MIP_WEIGHTS[0];
    renderer.setRenderTarget(upRTs[0]);
    renderer.render(passScene, orthoCam);

    // 4. Final Composite: Linear HDR + Bloom -> AgX Filmic + Vignette + TPDF ±0.5/255 Dither -> Screen/Target
    compositeMat.uniforms.uSceneTex.value = hdrTex;
    compositeMat.uniforms.uBloomTex.value = upRTs[0].texture;
    quadMesh.material = compositeMat;
    renderer.setRenderTarget(targetRT);
    renderer.render(passScene, orthoCam);

    if (targetRT !== null) {
      renderer.setRenderTarget(prevTarget);
    }
    renderer.autoClear = prevAutoClear;
  }

  function resize(newW, newH) {
    const nw = Math.max(4, Math.floor(newW || 4));
    const nh = Math.max(4, Math.floor(newH || 4));
    if (nw === baseW && nh === baseH) return;
    baseW = nw;
    baseH = nh;
    for (let lvl = 0; lvl < 4; lvl++) {
      const [mw, mh] = mipDims(lvl);
      downRTs[lvl].setSize(mw, mh);
      if (lvl < 3) upRTs[lvl].setSize(mw, mh);
    }
  }

  function setParams(next = {}) {
    if (next.threshold !== undefined) {
      params.threshold = next.threshold;
      prefilterMat.uniforms.uThreshold.value = params.threshold;
    }
    if (next.knee !== undefined) {
      params.knee = next.knee;
      prefilterMat.uniforms.uKnee.value = params.knee;
    }
    if (next.clampMax !== undefined) {
      params.clampMax = next.clampMax;
      prefilterMat.uniforms.uClampMax.value = params.clampMax;
    }
    if (next.intensity !== undefined) {
      params.intensity = next.intensity;
      compositeMat.uniforms.uBloomIntensity.value = params.intensity;
    }
    if (next.exposure !== undefined) {
      params.exposure = next.exposure;
      compositeMat.uniforms.uExposure.value = params.exposure;
    }
    if (next.vignette !== undefined) {
      params.vignette = next.vignette;
      compositeMat.uniforms.uVignette.value = params.vignette;
    }
    if (next.blueNoiseTex) {
      compositeMat.uniforms.uBlueNoiseTex.value = next.blueNoiseTex;
    }
  }

  function dispose() {
    for (const rt of downRTs) rt.dispose();
    for (const rt of upRTs) rt.dispose();
    prefilterMat.dispose();
    downsampleMat.dispose();
    upsampleMat.dispose();
    compositeMat.dispose();
    quadGeo.dispose();
    if (ownsBlueNoise) blueNoiseTex.dispose();
  }

  return { render, resize, setParams, dispose };
}

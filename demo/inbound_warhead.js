// Procedural 3D Inbound Ordnance Airframe Pool (Nuclear RV, FocusedJet Tandem Dart,
// Cluster Dispenser, Tactical Cruise/Ballistic) + Volumetric HDR Mach-Diamond Rocket Exhaust
// + 32-Segment Camera-Facing Curling Contrail Smoke Ribbon (persists 2.4 s post-detonation)
// + Moving Inbound Engine PointLight. Zero runtime geometry/material churn!

import * as THREE from 'three';
import { clamp } from './explosion_math.js?v=23';

const CONTRAIL_SEGMENTS = 32;
const CONTRAIL_LINGER_SEC = 2.4;

// ============================================================================
// Volumetric HDR Rocket Motor Exhaust Plume Shader (Mach shock diamonds + Fresnel core)
// ============================================================================
export const EXHAUST_PLUME_VS = /* glsl */ `
precision highp float;

out vec2 vUv;
out vec3 vNormalW;
out vec3 vWorldPos;

void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const EXHAUST_PLUME_FS = /* glsl */ `
precision highp float;

in vec2 vUv;
in vec3 vNormalW;
in vec3 vWorldPos;

out vec4 fragColor;

uniform float uTime;
uniform float uIntensity;
uniform vec3 uCoreColor;
uniform vec3 uOuterColor;

void main() {
  // vUv.y: 0 = tail nozzle exit, 1 = aft exhaust tip; strictly reaches 0.000 by ax = 0.88!
  float ax = clamp(vUv.y, 0.0, 1.0);
  if (ax >= 0.88 || uIntensity <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 nW = normalize(gl_FrontFacing ? vNormalW : -vNormalW);
  float ndv = max(abs(dot(nW, viewDir)), 0.0);
  float radialCore = pow(ndv, 1.35);

  // 5 crisp animated oscillating Mach shock diamonds along exhaust axis
  float shockWave = abs(cos(ax * 22.0 - uTime * 68.0));
  float diamonds = pow(max(shockWave, 0.0), 4.2) * (1.0 - smoothstep(0.05, 0.72, ax));

  float nozzleIn = smoothstep(0.0, 0.045, ax);
  float tailOut = pow(max(1.0 - smoothstep(0.06, 0.88, ax), 0.0), 1.65);
  float flicker = 0.90 + 0.10 * sin(uTime * 82.0 + ax * 14.0);

  float coreMask = pow(max(radialCore, 0.0), 1.8) * (0.55 + 0.85 * diamonds);
  vec3 col = mix(uOuterColor, uCoreColor, clamp(coreMask * 1.15, 0.0, 1.0));
  col *= (1.0 + diamonds * 1.85) * flicker * uIntensity;

  float alpha = clamp(nozzleIn * tailOut * (0.28 * radialCore + 0.72 * coreMask), 0.0, 1.0);
  fragColor = vec4(col * alpha, alpha);
}
`;

// ============================================================================
// 32-Segment Camera-Facing Curling Contrail Smoke Ribbon Shader
// ============================================================================
export const CONTRAIL_RIBBON_VS = /* glsl */ `
precision highp float;

attribute float aAgeNorm; // 0 = right behind nozzle, 1 = oldest tail
attribute float aSide;    // -1 = bottom/left edge, +1 = top/right edge

out float vAgeNorm;
out float vSide;
out vec3 vWorldPos;
out vec3 vNormalApprox;

void main() {
  vAgeNorm = aAgeNorm;
  vSide = aSide;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vNormalApprox = normalize(normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const CONTRAIL_RIBBON_FS = /* glsl */ `
precision highp float;

in float vAgeNorm;
in float vSide;
in vec3 vWorldPos;
in vec3 vNormalApprox;

out vec4 fragColor;

uniform float uTime;
uniform float uGlobalFade;
uniform float uEngineActive;
uniform vec3 uSunDir;
uniform vec3 uEngineColor;

float trailHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.53);
  return fract(p.x * p.y);
}

float trailNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(trailHash(i), trailHash(i + vec2(1.0, 0.0)), f.x),
    mix(trailHash(i + vec2(0.0, 1.0)), trailHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

void main() {
  float age = clamp(vAgeNorm, 0.0, 1.0);
  float across = abs(vSide);
  if (uGlobalFade <= 0.001 || across >= 0.995) {
    fragColor = vec4(0.0);
    return;
  }

  // Turbulent curling smoke texture breaking up tubular silhouette
  float n1 = trailNoise(vec2(age * 16.0 - uTime * 0.85, vSide * 2.8 + uTime * 0.35));
  float n2 = trailNoise(vec2(age * 34.0 - uTime * 1.4, vSide * 5.2 - uTime * 0.45));
  float puff = n1 * 0.62 + n2 * 0.38;

  // Soft cylindrical cross-section + ragged turbulent edges as plume matures
  float edgeNoise = mix(0.06, 0.34, age) * (puff - 0.5);
  float radFade = pow(max(1.0 - clamp(across + edgeNoise, 0.0, 1.0), 0.0), 1.45);
  float headFade = smoothstep(0.0, 0.04, age);
  float tailFade = pow(max(1.0 - smoothstep(0.28, 1.0, age), 0.0), 1.55);

  float alpha = clamp(radFade * headFade * tailFade * (0.48 + 0.52 * puff) * uGlobalFade * 0.64, 0.0, 0.72);
  if (alpha <= 0.0001) discard;

  // Cylindrical sunlit top / cool storm-slate shadowed underside
  vec3 sunL = normalize(uSunDir);
  float cylLight = clamp(0.45 + 0.55 * dot(normalize(vNormalApprox), sunL) + 0.25 * vSide, 0.0, 1.0);
  vec3 smokeShadow = vec3(0.065, 0.075, 0.092);
  vec3 smokeLit    = vec3(0.44, 0.47, 0.52);
  vec3 col = mix(smokeShadow, smokeLit, cylLight * (0.68 + 0.32 * puff));

  // Blazing rocket motor illumination scattered into freshest 20% of contrail
  float nozzleGlow = exp(-age * 14.0) * uEngineActive * (1.0 - across * 0.65);
  col += uEngineColor * nozzleGlow * 2.4;

  fragColor = vec4(col, alpha);
}
`;

// ============================================================================
// Procedural Brushed Titanium / Ordnance Micro-Surface Texture (deterministic!)
// ============================================================================
function createBrushedMetalTexture(width = 128, height = 128) {
  const roughData = new Uint8Array(width * height * 4);
  const bumpData = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    // Subtle circumferential panel ring seams
    const seam = y % 32 === 0 || y % 32 === 1 ? -46 : 0;
    for (let x = 0; x < width; x++) {
      let h = ((y * 131 + (x >> 2) * 37) ^ 0x5bd1e995) >>> 0;
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
      h ^= h >>> 12;
      const streak = ((h & 255) / 255) * 34 - 17;
      const rVal = clamp(Math.round(92 + streak - seam * 0.4), 24, 220);
      const bVal = clamp(Math.round(128 + streak * 0.7 + seam), 24, 235);
      const idx = (y * width + x) * 4;
      roughData[idx] = rVal;
      roughData[idx + 1] = rVal;
      roughData[idx + 2] = rVal;
      roughData[idx + 3] = 255;
      bumpData[idx] = bVal;
      bumpData[idx + 1] = bVal;
      bumpData[idx + 2] = bVal;
      bumpData[idx + 3] = 255;
    }
  }
  const roughnessMap = new THREE.DataTexture(roughData, width, height, THREE.RGBAFormat);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const bumpMap = new THREE.DataTexture(bumpData, width, height, THREE.RGBAFormat);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;
  return { roughnessMap, bumpMap };
}

// ============================================================================
// Beveled Swept Aerodynamic Fin Geometry (ExtrudeGeometry with machined chamfers)
// ============================================================================
function createSweptFinGeometry(rootChord, tipChord, span, sweepBack, thickness = 0.05) {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(rootChord, 0);
  shape.lineTo(sweepBack + tipChord, span);
  shape.lineTo(sweepBack, span);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: thickness * 0.36,
    bevelSize: thickness * 0.32,
    bevelSegments: 2,
  });
  // Center thickness on Z, then orient so chord runs along -Z (nose +Z, tail -Z) and span extends +Y
  geo.translate(0, 0, -thickness * 0.5);
  geo.rotateY(Math.PI * 0.5); // maps +X chord -> -Z aft, +Y span -> +Y radial, thickness along X
  geo.computeVertexNormals();
  return geo;
}

// Smooth ogive nosecone lathe oriented along +Z (base at z=0, tip at z=+len)
function createOgiveNoseGeometry(radius, length, radialSegs = 24, axialSegs = 12) {
  const pts = [];
  for (let i = 0; i <= axialSegs; i++) {
    const t = i / axialSegs;
    const r = radius * Math.pow(Math.max(1.0 - t * t, 0.0), 0.72);
    pts.push(new THREE.Vector2(Math.max(r, 0.004), t * length));
  }
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.rotateX(Math.PI * 0.5); // +Y lathe axis -> +Z forward nose axis
  geo.computeVertexNormals();
  return geo;
}

function addCruciformFins(parent, finGeo, mat, bodyRadius, zOffset, count = 4) {
  for (let i = 0; i < count; i++) {
    const fin = new THREE.Mesh(finGeo, mat);
    const ang = (i / count) * Math.PI * 2.0 + Math.PI * 0.25;
    fin.rotation.z = ang;
    fin.position.set(
      -Math.sin(ang) * (bodyRadius * 0.88),
      Math.cos(ang) * (bodyRadius * 0.88),
      zOffset
    );
    parent.add(fin);
  }
}

// ============================================================================
// Build 4 Distinct Machined 3D Warhead Airframe Variants (nose +Z, tail -Z)
// ============================================================================
function buildSharedOrdnanceAssets() {
  const metalTex = createBrushedMetalTexture(128, 128);

  const titaniumMat = new THREE.MeshStandardMaterial({
    color: '#5a6370',
    metalness: 0.78,
    roughness: 0.34,
    roughnessMap: metalTex.roughnessMap,
    bumpMap: metalTex.bumpMap,
    bumpScale: 0.04,
    envMapIntensity: 1.0,
  });
  const darkCarbonMat = new THREE.MeshStandardMaterial({
    color: '#20242a',
    metalness: 0.32,
    roughness: 0.52,
    roughnessMap: metalTex.roughnessMap,
    bumpMap: metalTex.bumpMap,
    bumpScale: 0.05,
    envMapIntensity: 0.9,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: '#8892a0',
    metalness: 0.86,
    roughness: 0.24,
    roughnessMap: metalTex.roughnessMap,
    bumpMap: metalTex.bumpMap,
    bumpScale: 0.03,
    envMapIntensity: 1.1,
  });
  const nozzleMat = new THREE.MeshStandardMaterial({
    color: '#34302d',
    metalness: 0.74,
    roughness: 0.44,
    roughnessMap: metalTex.roughnessMap,
    envMapIntensity: 0.95,
  });

  const bandColors = {
    nuclear: '#fb923c',
    thermobaric: '#f97316',
    he: '#f59e0b',
    incendiary: '#ef4444',
    cluster: '#38bdf8',
    focused: '#60a5fa',
  };
  const bandMats = {};
  for (const [k, hex] of Object.entries(bandColors)) {
    bandMats[k] = new THREE.MeshStandardMaterial({
      color: hex,
      metalness: 0.45,
      roughness: 0.32,
      roughnessMap: metalTex.roughnessMap,
    });
  }

  // Exhaust plume geometry: tapered cone extending aft along -Z from z=0 to z=-1
  // CylinderGeometry has uv.y=1 at top (+Y) and uv.y=0 at bottom (-Y); orient so nozzle=uv.y 0, tip=uv.y 1
  const exhaustGeo = new THREE.CylinderGeometry(1.0, 0.26, 1.0, 18, 8, true);
  exhaustGeo.translate(0, 0.5, 0);
  exhaustGeo.rotateX(-Math.PI * 0.5); // +Y -> -Z (tail aft), uv.y=0 at z=0 (nozzle), uv.y=1 at z=-1 (tip)!
  exhaustGeo.computeVertexNormals();

  // Shared geometries
  const geos = {
    exhaustGeo,
    // Nuclear RV (10.5 m ballistic reentry vehicle — flush cone + ogive nose + collars)
    nucCone: (() => {
      const g = new THREE.CylinderGeometry(0.42, 1.35, 8.4, 28, 1, false);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    nucNose: createOgiveNoseGeometry(0.42, 2.1, 24, 10),
    nucRing1: new THREE.TorusGeometry(1.04, 0.06, 10, 28),
    nucRing2: new THREE.TorusGeometry(0.73, 0.055, 10, 28),
    nucNozzle: (() => {
      const g = new THREE.CylinderGeometry(0.72, 0.95, 0.9, 20, 1, true);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    // FocusedJet Tandem Penetrator Dart (5.2 m)
    focBody: (() => {
      const g = new THREE.CylinderGeometry(0.36, 0.36, 3.2, 22);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    focNose: createOgiveNoseGeometry(0.36, 1.05, 22, 10),
    focProbe: (() => {
      const g = new THREE.CylinderGeometry(0.035, 0.09, 1.55, 12);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    focBand: (() => {
      const g = new THREE.CylinderGeometry(0.375, 0.375, 0.42, 22);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    focFin: createSweptFinGeometry(1.15, 0.42, 0.92, 0.58, 0.045),
    // Cluster Tactical Canister Dispenser (5.8 m)
    cluBody: (() => {
      const g = new THREE.CylinderGeometry(0.58, 0.58, 4.1, 24);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    cluNose: createOgiveNoseGeometry(0.58, 1.35, 24, 10),
    cluBand: (() => {
      const g = new THREE.CylinderGeometry(0.595, 0.595, 0.52, 24);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    cluFin: createSweptFinGeometry(1.10, 0.62, 0.78, 0.36, 0.055),
    // Tactical Cruise/Ballistic Ordnance (Thermobaric / HE / Incendiary, 6.4 m)
    tacBody: (() => {
      const g = new THREE.CylinderGeometry(0.48, 0.48, 4.3, 24);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    tacNose: createOgiveNoseGeometry(0.48, 1.75, 24, 10),
    tacBand: (() => {
      const g = new THREE.CylinderGeometry(0.495, 0.495, 0.56, 24);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    tacNozzle: (() => {
      const g = new THREE.CylinderGeometry(0.34, 0.44, 0.55, 18, 1, true);
      g.rotateX(Math.PI * 0.5);
      return g;
    })(),
    tacFin: createSweptFinGeometry(1.35, 0.48, 1.05, 0.68, 0.05),
  };

  function dispose() {
    metalTex.roughnessMap.dispose();
    metalTex.bumpMap.dispose();
    titaniumMat.dispose();
    darkCarbonMat.dispose();
    steelMat.dispose();
    nozzleMat.dispose();
    for (const m of Object.values(bandMats)) m.dispose();
    for (const g of Object.values(geos)) g.dispose();
  }

  return { titaniumMat, darkCarbonMat, steelMat, nozzleMat, bandMats, geos, dispose };
}

function buildWarheadVisualVariants(assets) {
  const { titaniumMat, darkCarbonMat, steelMat, nozzleMat, bandMats, geos } = assets;

  // 1. Nuclear Ballistic RV (length ~10.5 m, flush nose/collars/nozzle)
  const nuclear = new THREE.Group();
  const nCone = new THREE.Mesh(geos.nucCone, darkCarbonMat);
  nCone.position.z = -0.2;
  const nNose = new THREE.Mesh(geos.nucNose, titaniumMat);
  nNose.position.z = 4.0;
  const nRing1 = new THREE.Mesh(geos.nucRing1, bandMats.nuclear);
  nRing1.position.z = -1.6;
  const nRing2 = new THREE.Mesh(geos.nucRing2, steelMat);
  nRing2.position.z = 1.2;
  const nNoz = new THREE.Mesh(geos.nucNozzle, nozzleMat);
  nNoz.position.z = -4.85;
  nuclear.add(nCone, nNose, nRing1, nRing2, nNoz);

  // 2. FocusedJet Tandem Penetrator Dart (length ~5.5 m)
  const focused = new THREE.Group();
  const fBody = new THREE.Mesh(geos.focBody, titaniumMat);
  const fNose = new THREE.Mesh(geos.focNose, steelMat);
  fNose.position.z = 1.6;
  const fProbe = new THREE.Mesh(geos.focProbe, steelMat);
  fProbe.position.z = 3.15;
  const fBand = new THREE.Mesh(geos.focBand, bandMats.focused);
  fBand.position.z = 0.85;
  addCruciformFins(focused, geos.focFin, darkCarbonMat, 0.36, -0.45, 4);
  focused.add(fBody, fNose, fProbe, fBand);

  // 3. Cluster Submunition Dispenser (length ~5.5 m)
  const cluster = new THREE.Group();
  const cBody = new THREE.Mesh(geos.cluBody, titaniumMat);
  const cNose = new THREE.Mesh(geos.cluNose, darkCarbonMat);
  cNose.position.z = 2.05;
  const cBand1 = new THREE.Mesh(geos.cluBand, bandMats.cluster);
  cBand1.position.z = 1.1;
  const cBand2 = new THREE.Mesh(geos.cluBand, bandMats.he);
  cBand2.scale.set(1.0, 1.0, 0.42);
  cBand2.position.z = -0.3;
  addCruciformFins(cluster, geos.cluFin, darkCarbonMat, 0.58, -0.95, 4);
  cluster.add(cBody, cNose, cBand1, cBand2);

  // 4. Tactical Cruise/Ballistic Missile (Thermobaric / HE / Incendiary, length ~6.6 m)
  const tactical = new THREE.Group();
  const tBody = new THREE.Mesh(geos.tacBody, titaniumMat);
  const tNose = new THREE.Mesh(geos.tacNose, darkCarbonMat);
  tNose.position.z = 2.15;
  const tBand = new THREE.Mesh(geos.tacBand, bandMats.thermobaric);
  tBand.position.z = 1.05;
  const tNoz = new THREE.Mesh(geos.tacNozzle, nozzleMat);
  tNoz.position.z = -2.42;
  addCruciformFins(tactical, geos.tacFin, steelMat, 0.48, -0.80, 4);
  tactical.add(tBody, tNose, tBand, tNoz);

  return {
    nuclear,
    focused,
    cluster,
    tactical,
    tacticalBandMesh: tBand,
  };
}

// ============================================================================
// Pre-Allocated 32-Segment Camera-Facing Contrail Ribbon Geometry per Slot
// ============================================================================
function createContrailRibbonMesh() {
  const vCount = CONTRAIL_SEGMENTS * 2;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const ageNorm = new Float32Array(vCount);
  const side = new Float32Array(vCount);
  const indices = new Uint16Array((CONTRAIL_SEGMENTS - 1) * 6);

  for (let i = 0; i < CONTRAIL_SEGMENTS; i++) {
    const a = i / (CONTRAIL_SEGMENTS - 1);
    ageNorm[i * 2] = a;
    ageNorm[i * 2 + 1] = a;
    side[i * 2] = -1.0;
    side[i * 2 + 1] = 1.0;
    normals[i * 6 + 1] = 1.0;
    normals[i * 6 + 4] = 1.0;
  }
  let ip = 0;
  for (let i = 0; i < CONTRAIL_SEGMENTS - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices[ip++] = a;
    indices[ip++] = b;
    indices[ip++] = c;
    indices[ip++] = b;
    indices[ip++] = d;
    indices[ip++] = c;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const normAttr = new THREE.BufferAttribute(normals, 3);
  normAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('normal', normAttr);
  geo.setAttribute('aAgeNorm', new THREE.BufferAttribute(ageNorm, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: CONTRAIL_RIBBON_VS,
    fragmentShader: CONTRAIL_RIBBON_FS,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0.0 },
      uGlobalFade: { value: 0.0 },
      uEngineActive: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(0.68, 0.38, -0.62).normalize() },
      uEngineColor: { value: new THREE.Color(1.0, 0.56, 0.18) },
    },
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 3;
  return { mesh, geo, mat, posAttr, normAttr };
}

function toVec3(out, v) {
  if (!v) return out.set(0, 0, 0);
  if (Array.isArray(v)) return out.set(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0);
  return out.set(v.x ?? 0, v.y ?? 0, v.z ?? 0);
}

// ============================================================================
// Factory: createInboundWarheadPool(maxSlots = 4)
// ============================================================================
export function createInboundWarheadPool(maxSlots = 4) {
  const poolSize = Math.max(1, Math.min(8, Math.floor(maxSlots)));
  const group = new THREE.Group();
  const assets = buildSharedOrdnanceAssets();

  // Moving warm-white inbound rocket motor point light illuminating water/clouds beneath diving ordnance
  const engineLight = new THREE.PointLight('#ffbb66', 0, 280, 1.35);
  engineLight.visible = false;
  group.add(engineLight);

  const slots = [];
  for (let i = 0; i < poolSize; i++) {
    const airframeRoot = new THREE.Group();
    airframeRoot.visible = false;
    const variants = buildWarheadVisualVariants(assets);
    airframeRoot.add(variants.nuclear, variants.focused, variants.cluster, variants.tactical);

    const exhaustMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: EXHAUST_PLUME_VS,
      fragmentShader: EXHAUST_PLUME_FS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0.0 },
        uIntensity: { value: 1.0 },
        uCoreColor: { value: new THREE.Color(7.8, 5.2, 2.4) },
        uOuterColor: { value: new THREE.Color(2.6, 0.72, 0.12) },
      },
    });
    const exhaustMesh = new THREE.Mesh(assets.geos.exhaustGeo, exhaustMat);
    exhaustMesh.renderOrder = 4;
    airframeRoot.add(exhaustMesh);
    group.add(airframeRoot);

    const ribbon = createContrailRibbonMesh();
    group.add(ribbon.mesh);

    slots.push({
      state: 'idle', // 'idle' | 'flying' | 'lingering'
      typeId: 'thermobaric',
      surface: 0,
      start: new THREE.Vector3(),
      end: new THREE.Vector3(),
      visualEnd: new THREE.Vector3(),
      dir: new THREE.Vector3(0, -1, 0),
      pos: new THREE.Vector3(),
      elapsed: 0,
      duration: 0.36,
      lingerAge: 0,
      tailOffset: 2.5,
      baseWidth: 0.6,
      payload: null,
      airframeRoot,
      variants,
      exhaustMesh,
      exhaustMat,
      ribbon,
      nodes: Array.from({ length: CONTRAIL_SEGMENTS }, () => new THREE.Vector3()),
      nodeAges: new Float32Array(CONTRAIL_SEGMENTS),
      nodeCount: 0,
    });
  }

  const _up = new THREE.Vector3(0, 1, 0);
  const _altUp = new THREE.Vector3(1, 0, 0);
  const _matRot = new THREE.Matrix4();
  const _targetPt = new THREE.Vector3();
  const _tan = new THREE.Vector3();
  const _toCam = new THREE.Vector3();
  const _sideVec = new THREE.Vector3();
  const _normVec = new THREE.Vector3();
  const _sunVec = new THREE.Vector3(0.68, 0.38, -0.62).normalize();
  const _nozzleWorld = new THREE.Vector3();

  function configureSlotAppearance(slot, typeId) {
    const v = slot.variants;
    v.nuclear.visible = typeId === 'nuclear';
    v.focused.visible = typeId === 'focused';
    v.cluster.visible = typeId === 'cluster';
    const isTac = typeId !== 'nuclear' && typeId !== 'focused' && typeId !== 'cluster';
    v.tactical.visible = isTac;
    if (isTac) {
      v.tacticalBandMesh.material = assets.bandMats[typeId] || assets.bandMats.thermobaric;
    }

    if (typeId === 'nuclear') {
      slot.tailOffset = 5.1;
      slot.baseWidth = 1.05;
      slot.exhaustMesh.position.set(0, 0, -5.2);
      slot.exhaustMesh.scale.set(1.35, 1.35, 16.5);
      slot.exhaustMat.uniforms.uCoreColor.value.setRGB(8.5, 6.2, 3.2);
      slot.exhaustMat.uniforms.uOuterColor.value.setRGB(3.1, 0.92, 0.16);
      slot.ribbon.mat.uniforms.uEngineColor.value.setRGB(1.0, 0.62, 0.22);
    } else if (typeId === 'focused') {
      slot.tailOffset = 1.8;
      slot.baseWidth = 0.45;
      slot.exhaustMesh.position.set(0, 0, -1.75);
      slot.exhaustMesh.scale.set(0.48, 0.48, 8.8);
      slot.exhaustMat.uniforms.uCoreColor.value.setRGB(3.6, 7.6, 11.2);
      slot.exhaustMat.uniforms.uOuterColor.value.setRGB(0.65, 2.2, 5.2);
      slot.ribbon.mat.uniforms.uEngineColor.value.setRGB(0.42, 0.82, 1.0);
    } else if (typeId === 'cluster') {
      slot.tailOffset = 2.2;
      slot.baseWidth = 0.68;
      slot.exhaustMesh.position.set(0, 0, -2.15);
      slot.exhaustMesh.scale.set(0.70, 0.70, 10.5);
      slot.exhaustMat.uniforms.uCoreColor.value.setRGB(7.4, 4.9, 2.0);
      slot.exhaustMat.uniforms.uOuterColor.value.setRGB(2.4, 0.68, 0.12);
      slot.ribbon.mat.uniforms.uEngineColor.value.setRGB(1.0, 0.56, 0.18);
    } else {
      slot.tailOffset = 2.6;
      slot.baseWidth = 0.58;
      slot.exhaustMesh.position.set(0, 0, -2.6);
      slot.exhaustMesh.scale.set(0.62, 0.62, 11.5);
      slot.exhaustMat.uniforms.uCoreColor.value.setRGB(7.8, 5.1, 2.1);
      slot.exhaustMat.uniforms.uOuterColor.value.setRGB(2.8, 0.74, 0.12);
      slot.ribbon.mat.uniforms.uEngineColor.value.setRGB(1.0, 0.52, 0.14);
    }
  }

  function pickSlot() {
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].state === 'idle') return slots[i];
    }
    // Prefer recycling oldest lingering contrail before preempting an active flying warhead
    let bestLinger = null;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].state === 'lingering' && (!bestLinger || slots[i].lingerAge > bestLinger.lingerAge)) {
        bestLinger = slots[i];
      }
    }
    if (bestLinger) return bestLinger;
    let oldest = slots[0];
    for (let i = 1; i < slots.length; i++) {
      if (slots[i].elapsed > oldest.elapsed) oldest = slots[i];
    }
    return oldest;
  }

  function spawn(start, end, duration = 0.36, typeId = 'thermobaric', surface = 0, opts = {}) {
    const slot = pickSlot();
    slot.state = 'flying';
    slot.typeId = typeId || 'thermobaric';
    slot.surface = surface;
    toVec3(slot.start, start);
    toVec3(slot.end, end);
    if (opts && opts.visualEnd) {
      toVec3(slot.visualEnd, opts.visualEnd);
    } else {
      slot.visualEnd.copy(slot.end);
    }
    slot.payload = opts || null;
    slot.duration = Math.max(0.08, Number.isFinite(duration) ? duration : 0.36);
    slot.elapsed = 0.0;
    slot.lingerAge = 0.0;

    slot.dir.copy(slot.visualEnd).sub(slot.start);
    const len = slot.dir.length();
    if (len > 1e-4) slot.dir.multiplyScalar(1.0 / len);
    else slot.dir.set(0, -1, 0);

    slot.pos.copy(slot.start);
    configureSlotAppearance(slot, slot.typeId);

    // Orient +Z nose strictly along flight velocity vector!
    const upRef = Math.abs(slot.dir.y) > 0.96 ? _altUp : _up;
    _targetPt.copy(slot.pos).add(slot.dir);
    // lookAt faces -Z toward target on cameras, but on Object3D faces +Z toward target!
    _matRot.lookAt(_targetPt, slot.pos, upRef);
    slot.airframeRoot.position.copy(slot.pos);
    slot.airframeRoot.quaternion.setFromRotationMatrix(_matRot);
    slot.airframeRoot.visible = true;

    // Seed contrail ribbon nodes cleanly at tail nozzle
    _nozzleWorld.copy(slot.pos).addScaledVector(slot.dir, -slot.tailOffset);
    for (let k = 0; k < CONTRAIL_SEGMENTS; k++) {
      slot.nodes[k].copy(_nozzleWorld);
      slot.nodeAges[k] = 0.0;
    }
    slot.nodeCount = CONTRAIL_SEGMENTS;
    slot.ribbon.mesh.visible = true;
    slot.ribbon.mat.uniforms.uGlobalFade.value = 1.0;
    slot.ribbon.mat.uniforms.uEngineActive.value = 1.0;
    return slot;
  }

  function rebuildRibbonGeometry(slot, cameraPos, timeSec) {
    const posArr = slot.ribbon.posAttr.array;
    const normArr = slot.ribbon.normAttr.array;
    const nodes = slot.nodes;

    for (let i = 0; i < CONTRAIL_SEGMENTS; i++) {
      const aNorm = i / (CONTRAIL_SEGMENTS - 1);
      const curr = nodes[i];
      const prev = nodes[Math.max(0, i - 1)];
      const next = nodes[Math.min(CONTRAIL_SEGMENTS - 1, i + 1)];
      _tan.copy(next).sub(prev);
      if (_tan.lengthSq() < 1e-6) _tan.copy(slot.dir).negate();
      else _tan.normalize();

      _toCam.copy(cameraPos).sub(curr);
      if (_toCam.lengthSq() < 1e-6) _toCam.set(0, 0, 1);
      else _toCam.normalize();

      _sideVec.crossVectors(_tan, _toCam);
      if (_sideVec.lengthSq() < 1e-6) _sideVec.set(1, 0, 0);
      else _sideVec.normalize();

      _normVec.crossVectors(_sideVec, _tan).normalize();

      // Organic plume width expansion + gentle helical vortex curl along age
      const segAge = slot.nodeAges[i];
      const width = slot.baseWidth * (0.55 + aNorm * 3.8 + segAge * 1.65);
      const curlAmp = width * 0.22 * aNorm;
      const curl = Math.sin(aNorm * 14.0 - timeSec * 4.5 + i * 0.35) * curlAmp;

      const cx = curr.x + _sideVec.x * curl;
      const cy = curr.y + _sideVec.y * curl;
      const cz = curr.z + _sideVec.z * curl;

      const i0 = i * 6;
      const i1 = i0 + 3;
      posArr[i0] = cx - _sideVec.x * width;
      posArr[i0 + 1] = cy - _sideVec.y * width;
      posArr[i0 + 2] = cz - _sideVec.z * width;

      posArr[i1] = cx + _sideVec.x * width;
      posArr[i1 + 1] = cy + _sideVec.y * width;
      posArr[i1 + 2] = cz + _sideVec.z * width;

      normArr[i0] = _normVec.x - _sideVec.x * 0.45;
      normArr[i0 + 1] = _normVec.y - _sideVec.y * 0.45;
      normArr[i0 + 2] = _normVec.z - _sideVec.z * 0.45;

      normArr[i1] = _normVec.x + _sideVec.x * 0.45;
      normArr[i1 + 1] = _normVec.y + _sideVec.y * 0.45;
      normArr[i1 + 2] = _normVec.z + _sideVec.z * 0.45;
    }

    slot.ribbon.posAttr.needsUpdate = true;
    slot.ribbon.normAttr.needsUpdate = true;
  }

  function update(dt, time, windXZ, sunDir, camera, onImpact) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const safeTime = Number.isFinite(time) ? time : 0;
    const wx = Array.isArray(windXZ) ? (windXZ[0] ?? 0) : (windXZ?.x ?? 0);
    const wz = Array.isArray(windXZ) ? (windXZ[1] ?? 0) : (windXZ?.y ?? 0);
    if (sunDir) toVec3(_sunVec, sunDir).normalize();
    const camPos = camera?.position || _up;

    let leadLightSlot = null;

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot.state === 'idle') continue;

      slot.exhaustMat.uniforms.uTime.value = safeTime;
      slot.ribbon.mat.uniforms.uTime.value = safeTime;
      slot.ribbon.mat.uniforms.uSunDir.value.copy(_sunVec);

      if (slot.state === 'flying') {
        slot.elapsed += safeDt;
        const u = clamp(slot.elapsed / slot.duration, 0, 1);
        slot.pos.lerpVectors(slot.start, slot.visualEnd, u);
        slot.airframeRoot.position.copy(slot.pos);
        // Subtle aerodynamic roll spin on diving penetrator/tactical missiles
        if (safeDt > 0 && slot.typeId !== 'nuclear') {
          slot.airframeRoot.rotateZ(safeDt * (slot.typeId === 'focused' ? 5.2 : 2.1));
        }

        // Resample ribbon backbone smoothly along traversed trajectory + advect older nodes downwind
        _nozzleWorld.copy(slot.pos).addScaledVector(slot.dir, -slot.tailOffset);
        const trailSpan = Math.min(u, 0.72);
        for (let k = 0; k < CONTRAIL_SEGMENTS; k++) {
          const frac = k / (CONTRAIL_SEGMENTS - 1);
          const uSample = Math.max(0, u - frac * trailSpan);
          const node = slot.nodes[k];
          node.lerpVectors(slot.start, slot.visualEnd, uSample);
          node.addScaledVector(slot.dir, -slot.tailOffset);
          const segAge = frac * slot.elapsed;
          slot.nodeAges[k] = segAge;
          // Downwind drift grows smoothly with contrail age
          node.x += wx * segAge * 0.42;
          node.z += wz * segAge * 0.42;
          node.y += segAge * 0.35; // faint thermal buoyancy lift
        }

        slot.ribbon.mat.uniforms.uGlobalFade.value = 1.0;
        slot.ribbon.mat.uniforms.uEngineActive.value = 1.0;
        rebuildRibbonGeometry(slot, camPos, safeTime);

        if (!leadLightSlot) leadLightSlot = slot;

        if (u >= 1.0) {
          // Detonate! Hide solid airframe & rocket plume, keep contrail lingering smoothly for 2.4 s
          slot.state = 'lingering';
          slot.lingerAge = 0.0;
          slot.airframeRoot.visible = false;
          slot.ribbon.mat.uniforms.uEngineActive.value = 0.0;
          if (typeof onImpact === 'function') {
            onImpact({
              end: slot.end.clone(),
              visualEnd: slot.visualEnd.clone(),
              start: slot.start.clone(),
              dir: slot.dir.clone(),
              typeId: slot.typeId,
              surface: slot.surface,
              payload: slot.payload,
            });
          }
        }
      } else if (slot.state === 'lingering') {
        slot.lingerAge += safeDt;
        const fade = Math.max(0.0, 1.0 - slot.lingerAge / CONTRAIL_LINGER_SEC);
        if (fade <= 0.001) {
          slot.state = 'idle';
          slot.ribbon.mesh.visible = false;
          continue;
        }
        // Drift entire lingering contrail downwind & gently disperse
        if (safeDt > 0) {
          for (let k = 0; k < CONTRAIL_SEGMENTS; k++) {
            const node = slot.nodes[k];
            slot.nodeAges[k] += safeDt;
            node.x += wx * safeDt * 0.55;
            node.z += wz * safeDt * 0.55;
            node.y += safeDt * 0.65;
          }
        }
        slot.ribbon.mat.uniforms.uGlobalFade.value = fade * fade;
        slot.ribbon.mat.uniforms.uEngineActive.value = Math.exp(-slot.lingerAge * 12.0);
        rebuildRibbonGeometry(slot, camPos, safeTime);
      }
    }

    if (leadLightSlot) {
      _nozzleWorld.copy(leadLightSlot.pos).addScaledVector(leadLightSlot.dir, -leadLightSlot.tailOffset * 1.15);
      engineLight.position.copy(_nozzleWorld);
      const isFocused = leadLightSlot.typeId === 'focused';
      const isNuc = leadLightSlot.typeId === 'nuclear';
      engineLight.color.setRGB(isFocused ? 0.45 : 1.0, isFocused ? 0.85 : 0.72, isFocused ? 1.0 : 0.36);
      engineLight.intensity = isNuc ? 2400 : isFocused ? 1400 : 1650;
      engineLight.visible = true;
    } else {
      engineLight.intensity = 0;
      engineLight.visible = false;
    }
  }

  function activeCount() {
    let n = 0;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].state === 'flying') n++;
    }
    return n;
  }

  function lingeringCount() {
    let n = 0;
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].state === 'lingering') n++;
    }
    return n;
  }

  function getEngineLight() {
    return engineLight;
  }

  function clear() {
    for (let i = 0; i < slots.length; i++) {
      slots[i].state = 'idle';
      slots[i].airframeRoot.visible = false;
      slots[i].ribbon.mesh.visible = false;
      slots[i].ribbon.mat.uniforms.uGlobalFade.value = 0.0;
    }
    engineLight.intensity = 0;
    engineLight.visible = false;
  }

  function warmUp(renderer, camera, envMap = null) {
    if (!renderer || !camera) return;
    const warmScene = new THREE.Scene();
    warmScene.environment = envMap;
    const s0 = slots[0];
    const prevVisAir = s0.airframeRoot.visible;
    const prevVisRib = s0.ribbon.mesh.visible;
    s0.airframeRoot.visible = true;
    s0.ribbon.mesh.visible = true;
    group.remove(s0.airframeRoot, s0.ribbon.mesh);
    warmScene.add(s0.airframeRoot, s0.ribbon.mesh);
    renderer.compile(warmScene, camera);
    warmScene.remove(s0.airframeRoot, s0.ribbon.mesh);
    group.add(s0.airframeRoot, s0.ribbon.mesh);
    s0.airframeRoot.visible = prevVisAir;
    s0.ribbon.mesh.visible = prevVisRib;
  }

  function dispose() {
    clear();
    for (let i = 0; i < slots.length; i++) {
      slots[i].exhaustMat.dispose();
      slots[i].ribbon.geo.dispose();
      slots[i].ribbon.mat.dispose();
    }
    assets.dispose();
  }

  return {
    spawn,
    update,
    group,
    activeCount,
    lingeringCount,
    getEngineLight,
    clear,
    warmUp,
    dispose,
  };
}

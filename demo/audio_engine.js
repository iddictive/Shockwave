// Shockwave Procedural Speed-of-Sound Spatial Physics Audio Engine
// 100% procedural Web Audio API synthesis — zero external MP3/WAV assets,
// 100% deterministic seeded PRNG & noise buffers (zero unseeded RNG).
//
// Runtime & Preference Contract (web-ui-sound-design-p):
//   - Fresh/unknown users default to muted (`enabled = false`); zero AudioContext
//     is created, resumed, or unlocked before explicit opt-in via user gesture.
//   - Explicit opt-in (`setEnabled(true)` / `toggle()`) lazily creates AudioContext,
//     plays ONE quiet truthful acoustic preview pulse (~-18 dBFS), persists state
//     to localStorage (`shockwave:audio:v1`) inside try/catch, syncs across
//     same-origin tabs via `storage`, and handles Safari `interrupted`/`suspended`.
//   - Immediate mute cutoff: `setEnabled(false)` immediately cancels every pending
//     speed-of-sound blast timer, ramps master gain to 0 within <= 15 ms, and stops
//     all active voices cleanly — zero stale explosions after mute.
//   - Independent from `prefers-reduced-motion`; UI clicks/hover/scroll/sliders silent.
//   - Hard polyphony cap (`MAX_VOICES = 14`), 35 ms per-category coalescing cooldown,
//     and DynamicsCompressorNode safety limiter (-6 dB, 12:1, knee 6, 2 ms / 120 ms)
//     followed by a transparent soft ceiling guaranteeing peak <= -0.5 dBFS & 0 NaN.

export const SPEED_OF_SOUND_MPS = 343.0;
export const AUDIO_STORAGE_KEY = 'shockwave:audio:v1';
export const MAX_VOICES = 14;
export const COALESCE_COOLDOWN_MS = 35;
export const MAX_DELAY_SEC = 4.5;
export const MUTE_RAMP_SEC = 0.012; // <= 15 ms immediate mute cutoff
export const PREVIEW_PEAK_LINEAR = 0.125; // ~ -18 dBFS truthful preview pulse

const AIR_ABSORPTION_SCALE_M = 420.0;
const AIR_CUTOFF_MAX_HZ = 14000.0;
const AIR_CUTOFF_MIN_HZ = 220.0;
const AIR_CUTOFF_BASE_HZ = 16000.0;
const AMBIENCE_MAX_GAIN = 0.042; // hard ceiling <= -26 dBFS

// ============================================================================
// Pure Deterministic Math, Seeded PRNG & Sanitization (Zero Unseeded RNG)
// ============================================================================

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function smoothstep(edge0, edge1, x) {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge1 ? 1.0 : 0.0;
  const t = clamp((x - edge0) / denom, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function hashUint32(a, b, c) {
  let h = (a | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = (h + ((b | 0) ^ 0xc2b2ae35)) | 0;
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f);
  h = (h + (c | 0)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  return (h ^ (h >>> 16)) >>> 0;
}

function hashString(str) {
  let h = 2166136261 >>> 0;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let state = (seed >>> 0) || 0x5a17c3d1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
  };
}

function normalizeSurface(surface) {
  if (surface === 1 || surface === 'land' || surface === 'Land') return 'land';
  if (surface === 2 || surface === 'air' || surface === 'Air' || surface === 'midair') return 'air';
  return 'sea';
}

function normalizeTypeId(typeId, isBleve) {
  if (isBleve) return 'bleve';
  const raw = String(typeId || 'he').toLowerCase();
  if (raw === 'nuclear' || raw === 'nuke') return 'nuclear';
  if (raw === 'thermobaric' || raw === 'fae') return 'thermobaric';
  if (raw === 'cluster' || raw === 'submunition') return 'cluster';
  if (raw === 'incendiary' || raw === 'wp') return 'incendiary';
  if (raw === 'focused' || raw === 'focusedjet' || raw === 'tandem' || raw === 'plasma') return 'focused';
  if (raw === 'bleve' || raw === 'fuel') return 'bleve';
  return 'he';
}

function readVec3(v, fx, fy, fz) {
  if (!v) return { x: fx, y: fy, z: fz };
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    return {
      x: finiteOr(v[0], fx),
      y: finiteOr(v[1], fy),
      z: finiteOr(v[2], fz),
    };
  }
  return {
    x: finiteOr(v.x, fx),
    y: finiteOr(v.y, fy),
    z: finiteOr(v.z, fz),
  };
}

function deriveCameraRight(cameraPos, cameraRight, cameraForward, cameraTarget) {
  if (cameraRight) {
    const r = readVec3(cameraRight, 1, 0, 0);
    const len = Math.hypot(r.x, r.y, r.z);
    if (len > 1e-5) return { x: r.x / len, y: r.y / len, z: r.z / len };
  }
  let fx = 0;
  let fy = 0;
  let fz = -1;
  if (cameraForward) {
    const f = readVec3(cameraForward, 0, 0, -1);
    const len = Math.hypot(f.x, f.y, f.z);
    if (len > 1e-5) {
      fx = f.x / len;
      fy = f.y / len;
      fz = f.z / len;
    }
  } else if (cameraTarget && cameraPos) {
    const dx = cameraTarget.x - cameraPos.x;
    const dy = cameraTarget.y - cameraPos.y;
    const dz = cameraTarget.z - cameraPos.z;
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-5) {
      fx = dx / len;
      fy = dy / len;
      fz = dz / len;
    }
  }
  // Right-handed Three.js coordinate system: right = normalize(forward x up(0,1,0)) = (-fz, 0, fx)
  const rx = -fz;
  const rz = fx;
  const rLen = Math.hypot(rx, rz);
  if (rLen > 1e-5) {
    return { x: rx / rLen, y: 0, z: rz / rLen };
  }
  return { x: 1, y: 0, z: 0 };
}

/**
 * Computes physically grounded speed-of-sound propagation, distance air-absorption
 * low-pass cutoff, and stereo azimuth pan from 3D world coordinates.
 */
export function computeAcousticPropagation({
  pos,
  cameraPos,
  cameraRight,
  cameraForward,
  cameraTarget,
} = {}) {
  const src = readVec3(pos, 0, 0, 0);
  const cam = readVec3(cameraPos, 0, 0, 0);
  const dx = src.x - cam.x;
  const dy = src.y - cam.y;
  const dz = src.z - cam.z;
  const distM = Math.hypot(dx, dy, dz);
  const delaySec = clamp(distM / SPEED_OF_SOUND_MPS, 0.0, MAX_DELAY_SEC);
  const cutoffHz = clamp(
    AIR_CUTOFF_BASE_HZ * Math.exp(-distM / AIR_ABSORPTION_SCALE_M),
    AIR_CUTOFF_MIN_HZ,
    AIR_CUTOFF_MAX_HZ
  );

  let pan = 0.0;
  if (distM > 1e-4) {
    const right = deriveCameraRight(
      cam,
      cameraRight,
      cameraForward,
      cameraTarget ? readVec3(cameraTarget, 0, 0, 0) : null
    );
    const invDist = 1.0 / distM;
    const rawDot = (dx * right.x + dy * right.y + dz * right.z) * invDist;
    const nearBlend = smoothstep(0.0, 14.0, distM);
    pan = clamp(rawDot * 0.92 * nearBlend, -0.92, 0.92);
  }

  return { distM, delaySec, cutoffHz, pan };
}

function computeDistanceGain(distM, refDistM) {
  const ref = Math.max(12.0, finiteOr(refDistM, 110.0));
  const d = Math.max(0.0, finiteOr(distM, 0.0));
  // Physical 1/r acoustic pressure roll-off with mild far-field atmospheric excess loss
  const denom = ref + d * (1.0 + d / (ref * 9.0));
  return clamp(ref / denom, 0.055, 1.0);
}

// ============================================================================
// Deterministic Pre-Computed Synthesis Buffers & Soft-Ceiling Curve
// ============================================================================

function buildSoftCeilingCurve(samples = 2048) {
  const curve = new Float32Array(samples);
  const knee = 0.72; // linear below -2.85 dBFS
  const headroom = 0.18; // asymptote strictly at 0.90 (-0.915 dBFS <= -0.5 dBFS)
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2.0 - 1.0;
    const ax = Math.abs(x);
    if (ax <= knee) {
      curve[i] = x;
    } else {
      const excess = (ax - knee) / headroom;
      const y = knee + headroom * Math.tanh(excess);
      curve[i] = x < 0 ? -y : y;
    }
  }
  return curve;
}

const SOFT_CEILING_CURVE = buildSoftCeilingCurve(2048);

function normalizeBufferPeak(buffer, targetPeak = 0.85) {
  let maxAbs = 1e-6;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxAbs) maxAbs = a;
    }
  }
  const scale = targetPeak / maxAbs;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] *= scale;
    }
  }
  return buffer;
}

function createNoiseBank(ctx, sessionSeed) {
  const sr = ctx.sampleRate || 48000;

  // 1. Decorrelated Stereo White Noise (4.0 s)
  const whiteLen = Math.floor(sr * 4.0);
  const white = ctx.createBuffer(2, whiteLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(hashUint32(sessionSeed, 0x1101, ch));
    const data = white.getChannelData(ch);
    for (let i = 0; i < whiteLen; i++) {
      data[i] = (rng() * 2.0 - 1.0) * 0.85;
    }
  }

  // 2. Decorrelated Stereo Pink Noise (5.0 s, Paul Kellet 7-pole -3 dB/oct filter)
  const pinkLen = Math.floor(sr * 5.0);
  const pink = ctx.createBuffer(2, pinkLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(hashUint32(sessionSeed, 0x2202, ch));
    const data = pink.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < pinkLen; i++) {
      const w = rng() * 2.0 - 1.0;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      data[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    }
    // Seamless loop crossfade over last 64 ms
    const fadeSamples = Math.min(Math.floor(sr * 0.064), Math.floor(pinkLen * 0.1));
    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      data[pinkLen - fadeSamples + i] =
        data[pinkLen - fadeSamples + i] * (1.0 - t) + data[i] * t;
    }
  }
  normalizeBufferPeak(pink, 0.85);

  // 3. Decorrelated Stereo Brown / Red Noise (5.0 s, leaky integrator + DC block)
  const brownLen = Math.floor(sr * 5.0);
  const brown = ctx.createBuffer(2, brownLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(hashUint32(sessionSeed, 0x3303, ch));
    const data = brown.getChannelData(ch);
    let acc = 0.0;
    let prevIn = 0.0;
    let prevOut = 0.0;
    for (let i = 0; i < brownLen; i++) {
      const w = rng() * 2.0 - 1.0;
      acc = acc * 0.985 + w * 0.12;
      // Gentle 12 Hz DC blocker
      const y = acc - prevIn + 0.9985 * prevOut;
      prevIn = acc;
      prevOut = y;
      data[i] = y;
    }
    const fadeSamples = Math.min(Math.floor(sr * 0.08), Math.floor(brownLen * 0.1));
    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      data[brownLen - fadeSamples + i] =
        data[brownLen - fadeSamples + i] * (1.0 - t) + data[i] * t;
    }
  }
  normalizeBufferPeak(brown, 0.85);

  // 4. Sparse Deterministic Crackle / Gravel / Sizzle Impulse Buffer (3.0 s)
  const crackleLen = Math.floor(sr * 3.0);
  const crackle = ctx.createBuffer(2, crackleLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(hashUint32(sessionSeed, 0x4404, ch));
    const data = crackle.getChannelData(ch);
    let i = Math.floor(rng() * 140);
    while (i < crackleLen - 96) {
      const amp = (0.28 + 0.72 * rng()) * (rng() < 0.5 ? -1.0 : 1.0);
      const decaySamples = 8 + Math.floor(rng() * 44);
      const pitch = 0.35 + rng() * 1.4;
      for (let k = 0; k < decaySamples && i + k < crackleLen; k++) {
        const env = Math.exp((-4.5 * k) / decaySamples);
        const grain = Math.cos(k * pitch) * 0.65 + (rng() * 2.0 - 1.0) * 0.35;
        data[i + k] += amp * env * grain;
      }
      i += Math.floor(90 + rng() * rng() * 1350);
    }
  }
  normalizeBufferPeak(crackle, 0.85);

  // 5. Physical Friedlander / Supersonic N-Wave Shock Transient (0.09 s, mono)
  const nWaveLen = Math.floor(sr * 0.09);
  const nWave = ctx.createBuffer(1, nWaveLen, sr);
  const nData = nWave.getChannelData(0);
  const nRng = mulberry32(hashUint32(sessionSeed, 0x5505, 0));
  const posPhaseSec = 0.016;
  for (let i = 0; i < nWaveLen; i++) {
    const t = i / sr;
    const attackEnv = smoothstep(0.0, 0.00055, t);
    const u = t / posPhaseSec;
    const friedlander = (1.0 - u) * Math.exp(-1.75 * u);
    const microShock = (nRng() * 2.0 - 1.0) * Math.exp(-t * 68.0) * 0.42;
    const tailFade = 1.0 - smoothstep(0.068, 0.09, t);
    nData[i] = attackEnv * (friedlander + microShock) * tailFade;
  }
  normalizeBufferPeak(nWave, 0.9);

  return { white, pink, brown, crackle, nWave };
}

// ============================================================================
// Pure Safe AudioParam / Node Helpers
// ============================================================================

function isOfflineContext(ctx) {
  if (!ctx) return false;
  if (typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext) {
    return true;
  }
  return typeof ctx.startRendering === 'function';
}

function clampFreq(ctx, hz) {
  const maxHz = Math.min(20000, (ctx.sampleRate || 48000) * 0.46);
  return clamp(finiteOr(hz, 440), 18.0, maxHz);
}

function safeExpRamp(param, value, endTime) {
  param.exponentialRampToValueAtTime(Math.max(0.0001, finiteOr(value, 0.0001)), endTime);
}

function createStereoPannerSafe(ctx, panValue) {
  const pan = clamp(finiteOr(panValue, 0.0), -1.0, 1.0);
  if (typeof ctx.createStereoPanner === 'function') {
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    return p;
  }
  const g = ctx.createGain();
  g.gain.value = 1.0;
  return g;
}

function safeStopSource(src, when) {
  try {
    if (typeof when === 'number' && Number.isFinite(when)) {
      src.stop(when);
    } else {
      src.stop();
    }
  } catch (_) {
    // Source already stopped or not yet started
  }
}

function safeDisconnect(node) {
  try {
    node.disconnect();
  } catch (_) {
    // Already disconnected
  }
}

function safeRampParamToZero(param, now, rampSec, fallbackValue) {
  const t = Math.max(0.0, finiteOr(now, 0.0));
  const dur = Math.max(0.001, finiteOr(rampSec, MUTE_RAMP_SEC));
  try {
    if (typeof param.cancelAndHoldAtTime === 'function') {
      param.cancelAndHoldAtTime(t);
    } else {
      param.cancelScheduledValues(t);
      param.setValueAtTime(finiteOr(param.value, fallbackValue), t);
    }
  } catch (_) {
    try {
      param.cancelScheduledValues(t);
      param.setValueAtTime(finiteOr(fallbackValue, 0.0), t);
    } catch (_e2) {
      // ignore
    }
  }
  try {
    param.linearRampToValueAtTime(0.0, t + dur);
  } catch (_) {
    // ignore
  }
}

// ============================================================================
// Audio Engine Factory
// ============================================================================

export function createShockwaveAudioEngine(opts = {}) {
  const storageKey = typeof opts.storageKey === 'string' && opts.storageKey.length > 0
    ? opts.storageKey
    : AUDIO_STORAGE_KEY;
  const sessionSeed = (finiteOr(opts.sessionSeed, 0x53484b57) >>> 0) || 0x53484b57;
  const injectedCtx = opts.audioContext || null;
  const hasWindow = typeof window !== 'undefined';
  const hasDocument = typeof document !== 'undefined';

  // Read persisted preference strictly inside try/catch; default FALSE for fresh/unknown users
  function readStoredEnabled() {
    if (typeof opts.initialEnabled === 'boolean') return opts.initialEnabled;
    if (injectedCtx) return true; // Offline / injected test contexts start armed unless explicitly set false
    try {
      if (!hasWindow || !window.localStorage) return false;
      const raw = window.localStorage.getItem(storageKey);
      return raw === '1' || raw === 'true';
    } catch (_) {
      return false;
    }
  }

  function writeStoredEnabled(val) {
    if (injectedCtx) return;
    try {
      if (hasWindow && window.localStorage) {
        window.localStorage.setItem(storageKey, val ? '1' : '0');
      }
    } catch (_) {
      // Storage unavailable (private mode / quota) — degrade cleanly without throwing
    }
  }

  let enabled = readStoredEnabled();
  let paused = false;
  let timeScale = 1.0;
  let disposed = false;
  let muteEpoch = 0;
  let triggerCounter = 0;

  // Lazy Web Audio graph state (NEVER constructed until explicit opt-in or injectedCtx)
  let ctx = null;
  let ownsCtx = false;
  let offlineMode = false;
  let banks = null;

  let detonationBus = null;
  let destructionBus = null;
  let ambienceBus = null;
  let previewBus = null;
  let masterPreGain = null;
  let dcBlocker = null;
  let safetyCompressor = null;
  let softCeiling = null;
  let masterOutputGain = null;

  // Continuous ambience bed nodes (lazily created on first updateAmbience when enabled)
  let ambienceState = {
    surface: 'sea',
    stormIntensity: 0.0,
    windSpeed: 8.0,
    paused: false,
  };
  let ambienceRig = null;
  let lastThunderAtMs = -1e9;

  // Default listener state (can be updated via setListener or overridden per call)
  let listenerPos = { x: 110, y: 56, z: 145 };
  let listenerRight = { x: 1, y: 0, z: 0 };
  let listenerForward = null;
  let listenerTarget = null;

  // Concurrency, cooldown, timers & listeners
  const activeVoices = new Set();
  const pendingTimers = new Map(); // id -> { handle, fireAtPerfMs, remainingMs, fn, epoch }
  let nextTimerId = 1;
  const lastCategoryTimeMs = new Map();
  const subscribers = new Set();

  function getClockMs() {
    if (ctx && offlineMode) return ctx.currentTime * 1000.0;
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function emitChange() {
    if (subscribers.size === 0) return;
    const snap = getState();
    for (const cb of subscribers) {
      try {
        cb(snap);
      } catch (_) {
        // Isolate subscriber errors
      }
    }
  }

  function getState() {
    return {
      enabled,
      paused,
      timeScale,
      unlocked: Boolean(ctx && (offlineMode || ctx.state === 'running')),
      contextState: ctx ? ctx.state : 'uninitialized',
      activeVoices: activeVoices.size,
      pendingCues: pendingTimers.size,
      storageKey,
    };
  }

  // --------------------------------------------------------------------------
  // Master Audio Graph Construction (Lazy — ONLY after opt-in or injectedCtx)
  // --------------------------------------------------------------------------

  function handleContextStateChange() {
    if (disposed || !ctx) return;
    emitChange();
  }

  function buildMasterGraph(audioCtx, owned) {
    ctx = audioCtx;
    ownsCtx = owned;
    offlineMode = isOfflineContext(audioCtx);
    banks = createNoiseBank(ctx, sessionSeed);

    detonationBus = ctx.createGain();
    detonationBus.gain.value = 0.92;

    destructionBus = ctx.createGain();
    destructionBus.gain.value = 0.85;

    ambienceBus = ctx.createGain();
    ambienceBus.gain.value = 0.0;

    previewBus = ctx.createGain();
    previewBus.gain.value = 1.0;

    masterPreGain = ctx.createGain();
    masterPreGain.gain.value = 1.0;

    dcBlocker = ctx.createBiquadFilter();
    dcBlocker.type = 'highpass';
    dcBlocker.frequency.value = 18.0;
    dcBlocker.Q.value = 0.707;

    // Exact safety limiter spec: threshold -6 dB, ratio 12:1, knee 6, attack 0.002, release 0.12
    safetyCompressor = ctx.createDynamicsCompressor();
    safetyCompressor.threshold.value = -6.0;
    safetyCompressor.ratio.value = 12.0;
    safetyCompressor.knee.value = 6.0;
    safetyCompressor.attack.value = 0.002;
    safetyCompressor.release.value = 0.12;

    // Transparent soft ceiling strictly bounded at 0.90 (-0.915 dBFS <= -0.5 dBFS)
    softCeiling = ctx.createWaveShaper();
    softCeiling.curve = SOFT_CEILING_CURVE;
    softCeiling.oversample = offlineMode ? '2x' : 'none';

    masterOutputGain = ctx.createGain();
    masterOutputGain.gain.value = enabled && !paused ? 1.0 : 0.0;

    detonationBus.connect(masterPreGain);
    destructionBus.connect(masterPreGain);
    ambienceBus.connect(masterPreGain);

    masterPreGain.connect(dcBlocker);
    dcBlocker.connect(safetyCompressor);
    safetyCompressor.connect(softCeiling);
    // Preview pulse bypasses compressor cold-start lag so sample-0 opt-in lands
    // right at -18 dBFS with near-zero leading silence while keeping softCeiling & mute cutoff.
    previewBus.connect(softCeiling);
    softCeiling.connect(masterOutputGain);
    masterOutputGain.connect(ctx.destination);

    if (!offlineMode && typeof ctx.addEventListener === 'function') {
      ctx.addEventListener('statechange', handleContextStateChange);
    }
  }

  function ensureContext(fromUserGesture) {
    if (disposed) return null;
    if (ctx) {
      if (fromUserGesture && !offlineMode && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
        try {
          const p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {
          // ignore
        }
      }
      return ctx;
    }
    if (injectedCtx) {
      buildMasterGraph(injectedCtx, false);
      return ctx;
    }
    if (!fromUserGesture || !hasWindow) return null;
    const AudioCtxCtor = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtxCtor !== 'function') return null;
    try {
      const created = new AudioCtxCtor({ latencyHint: 'interactive' });
      buildMasterGraph(created, true);
      if (created.state === 'suspended' || created.state === 'interrupted') {
        const p = created.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
      return ctx;
    } catch (_) {
      return null;
    }
  }

  // If caller injected an OfflineAudioContext for verification, wire it now
  if (injectedCtx) {
    buildMasterGraph(injectedCtx, false);
  }

  // --------------------------------------------------------------------------
  // Voice Pool Management (MAX_VOICES = 14) & Immediate Cutoff
  // --------------------------------------------------------------------------

  function cleanupVoiceNodes(voice) {
    if (voice.cleaned) return;
    voice.cleaned = true;
    activeVoices.delete(voice);
    if (voice.cleanupHandle !== null) {
      clearTimeout(voice.cleanupHandle);
      voice.cleanupHandle = null;
    }
    for (let i = 0; i < voice.sources.length; i++) {
      safeStopSource(voice.sources[i]);
      safeDisconnect(voice.sources[i]);
    }
    for (let i = 0; i < voice.nodes.length; i++) {
      safeDisconnect(voice.nodes[i]);
    }
  }

  function stopVoiceImmediately(voice, atTime) {
    if (voice.cleaned || !ctx) return;
    const t = finiteOr(atTime, ctx.currentTime);
    if (offlineMode && voice.startTime >= t) {
      // Scheduled in the future on offline timeline -> hard zero before it ever sounds
      try {
        voice.voiceGain.gain.cancelScheduledValues(0);
        voice.voiceGain.gain.setValueAtTime(0.0, 0);
      } catch (_) {
        // ignore
      }
      for (let i = 0; i < voice.sources.length; i++) {
        safeStopSource(voice.sources[i], Math.max(0.001, t));
      }
      activeVoices.delete(voice);
      voice.cleaned = true;
      return;
    }

    safeRampParamToZero(voice.voiceGain.gain, t, MUTE_RAMP_SEC, 0.5);
    const stopAt = t + MUTE_RAMP_SEC + 0.004;
    for (let i = 0; i < voice.sources.length; i++) {
      safeStopSource(voice.sources[i], stopAt);
    }
    if (offlineMode) {
      activeVoices.delete(voice);
      voice.cleaned = true;
    } else {
      if (voice.cleanupHandle !== null) {
        clearTimeout(voice.cleanupHandle);
      }
      voice.cleanupHandle = setTimeout(() => cleanupVoiceNodes(voice), 28);
    }
  }

  function enforcePolyphonyCap(incomingPriority, now) {
    while (activeVoices.size >= MAX_VOICES) {
      let victim = null;
      for (const v of activeVoices) {
        if (!victim) {
          victim = v;
        } else if (v.priority < victim.priority) {
          victim = v;
        } else if (v.priority === victim.priority && v.createdSeq < victim.createdSeq) {
          victim = v;
        }
      }
      if (!victim) break;
      if (victim.priority > incomingPriority && activeVoices.size < MAX_VOICES) break;
      stopVoiceImmediately(victim, now);
      activeVoices.delete(victim);
    }
  }

  function createVoiceTracker(bus, panValue, startTime, durationSec, priority) {
    enforcePolyphonyCap(priority, startTime);
    const voiceGain = ctx.createGain();
    voiceGain.gain.value = 1.0;
    const panner = createStereoPannerSafe(ctx, panValue);
    voiceGain.connect(panner);
    panner.connect(bus);

    const voice = {
      createdSeq: ++triggerCounter,
      priority,
      startTime,
      durationSec,
      voiceGain,
      panner,
      sources: [],
      rateSources: [],
      nodes: [voiceGain, panner],
      cleaned: false,
      cleanupHandle: null,
    };
    activeVoices.add(voice);

    if (!offlineMode) {
      const cleanupDelayMs = Math.ceil((Math.max(0, startTime - ctx.currentTime) + durationSec + 0.15) * 1000);
      voice.cleanupHandle = setTimeout(() => cleanupVoiceNodes(voice), cleanupDelayMs);
    }
    return voice;
  }

  function getPitchScale() {
    return clamp(Math.pow(clamp(timeScale, 0.1, 2.5), 0.42), 0.42, 1.35);
  }

  function getDurationStretch() {
    return clamp(1.0 / Math.pow(clamp(timeScale, 0.15, 2.5), 0.35), 0.65, 2.1);
  }

  function addNoiseSource(voice, buffer, startTime, durationSec, rate, offsetSec, loop = false) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = loop;
    const baseRate = clamp(finiteOr(rate, 1.0), 0.15, 4.0);
    src.playbackRate.setValueAtTime(baseRate * getPitchScale(), startTime);
    const safeOffset = buffer && buffer.duration > 0.05
      ? clamp(finiteOr(offsetSec, 0.0), 0.0, Math.max(0.0, buffer.duration - 0.04))
      : 0.0;
    src.start(startTime, safeOffset);
    src.stop(startTime + Math.max(0.02, durationSec));
    voice.sources.push(src);
    voice.rateSources.push({ src, baseRate });
    return src;
  }

  function addOscSource(voice, type, startFreq, endFreq, startTime, durationSec) {
    const osc = ctx.createOscillator();
    osc.type = type;
    const pScale = getPitchScale();
    const f0 = clampFreq(ctx, startFreq * pScale);
    const f1 = clampFreq(ctx, endFreq * pScale);
    osc.frequency.setValueAtTime(f0, startTime);
    if (Math.abs(f1 - f0) > 0.5) {
      safeExpRamp(osc.frequency, f1, startTime + Math.max(0.015, durationSec * 0.92));
    }
    osc.start(startTime);
    osc.stop(startTime + Math.max(0.02, durationSec));
    voice.sources.push(osc);
    return osc;
  }

  function addFilter(voice, type, freqHz, q = 0.707) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = clampFreq(ctx, freqHz);
    f.Q.value = clamp(finiteOr(q, 0.707), 0.1, 18.0);
    voice.nodes.push(f);
    return f;
  }

  function addGain(voice, value = 0.0) {
    const g = ctx.createGain();
    g.gain.value = clamp(finiteOr(value, 0.0), 0.0, 4.0);
    voice.nodes.push(g);
    return g;
  }

  // --------------------------------------------------------------------------
  // Pending Speed-of-Sound Timers (Instant Cancellation & Pause Support)
  // --------------------------------------------------------------------------

  function cancelAllPendingTimers() {
    const count = pendingTimers.size;
    for (const entry of pendingTimers.values()) {
      if (entry.handle !== null) {
        clearTimeout(entry.handle);
        entry.handle = null;
      }
    }
    pendingTimers.clear();
    return count;
  }

  function pausePendingTimers() {
    const nowMs = getClockMs();
    for (const entry of pendingTimers.values()) {
      if (entry.handle !== null) {
        clearTimeout(entry.handle);
        entry.handle = null;
        entry.remainingMs = Math.max(0, entry.fireAtPerfMs - nowMs);
      }
    }
  }

  function resumePendingTimers() {
    const nowMs = getClockMs();
    for (const [id, entry] of pendingTimers.entries()) {
      if (entry.handle === null) {
        const waitMs = Math.max(0, entry.remainingMs);
        entry.fireAtPerfMs = nowMs + waitMs;
        entry.handle = setTimeout(() => {
          pendingTimers.delete(id);
          if (disposed || !enabled || paused || entry.epoch !== muteEpoch) return;
          entry.fn();
        }, waitMs);
      }
    }
  }

  function scheduleCue(delaySec, fn) {
    const safeDelay = clamp(finiteOr(delaySec, 0.0), 0.0, MAX_DELAY_SEC);
    if (offlineMode) {
      fn(safeDelay);
      return;
    }
    const effectiveDelaySec = clamp(
      safeDelay / clamp(timeScale, 0.25, 2.0),
      0.0,
      MAX_DELAY_SEC
    );
    if (effectiveDelaySec <= 0.018) {
      fn(effectiveDelaySec);
      return;
    }
    const id = nextTimerId++;
    const epoch = muteEpoch;
    // Wake 12 ms early so Web Audio schedules the exact final sub-millisecond onset
    const lookaheadSec = 0.012;
    const waitMs = Math.max(1, Math.round((effectiveDelaySec - lookaheadSec) * 1000));
    const entry = {
      handle: null,
      fireAtPerfMs: getClockMs() + waitMs,
      remainingMs: waitMs,
      epoch,
      fn: () => fn(lookaheadSec),
    };
    if (!paused) {
      entry.handle = setTimeout(() => {
        pendingTimers.delete(id);
        if (disposed || !enabled || paused || epoch !== muteEpoch) return;
        entry.fn();
      }, waitMs);
    }
    pendingTimers.set(id, entry);
  }

  function checkCoalesceCooldown(categoryKey, nowMs) {
    const prev = lastCategoryTimeMs.get(categoryKey);
    if (prev !== undefined && nowMs - prev < COALESCE_COOLDOWN_MS) {
      return false;
    }
    lastCategoryTimeMs.set(categoryKey, nowMs);
    return true;
  }

  // --------------------------------------------------------------------------
  // Truthful Opt-In Acoustic Preview Pulse (~ -18 dBFS, ~75 ms)
  // --------------------------------------------------------------------------

  function playOptInPreviewPulse(atTime) {
    if (!ctx || !previewBus) return;
    const t0 = finiteOr(atTime, ctx.currentTime);
    const voice = createVoiceTracker(previewBus, 0.0, t0, 0.11, 10);

    // Warm, restrained resonant acoustic pulse calibrated right at ~ -18 dBFS (0.125 linear stereo)
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240.0, t0);
    safeExpRamp(osc.frequency, 152.0, t0 + 0.072);
    osc.start(t0);
    osc.stop(t0 + 0.09);
    voice.sources.push(osc);

    const oscGain = addGain(voice, 0.0);
    oscGain.gain.setValueAtTime(0.0001, t0);
    oscGain.gain.linearRampToValueAtTime(PREVIEW_PEAK_LINEAR * 1.06, t0 + 0.006);
    safeExpRamp(oscGain.gain, 0.0001, t0 + 0.082);
    oscGain.gain.linearRampToValueAtTime(0.0, t0 + 0.088);

    const lpf = addFilter(voice, 'lowpass', 1600.0, 0.707);
    osc.connect(lpf);
    lpf.connect(oscGain);
    oscGain.connect(voice.voiceGain);

    // Subtle soft air transient for tactile acoustic clarity without harsh click
    const tick = addNoiseSource(voice, banks.pink, t0, 0.026, 1.0, 0.12, false);
    const tickBp = addFilter(voice, 'bandpass', 1250.0, 1.6);
    const tickGain = addGain(voice, 0.0);
    tickGain.gain.setValueAtTime(0.0001, t0);
    tickGain.gain.linearRampToValueAtTime(PREVIEW_PEAK_LINEAR * 0.28, t0 + 0.003);
    safeExpRamp(tickGain.gain, 0.0001, t0 + 0.024);
    tick.connect(tickBp);
    tickBp.connect(tickGain);
    tickGain.connect(voice.voiceGain);
  }

  // --------------------------------------------------------------------------
  // Procedural Detonation Signatures (All 6 Warheads + BLEVE)
  // --------------------------------------------------------------------------

  function synthesizeDetonation({
    typeId,
    surface,
    yieldScale,
    tier,
    subCount,
    seed,
    distM,
    cutoffHz,
    pan,
    startTime,
  }) {
    if (!ctx || !banks || !detonationBus) return;
    const rng = mulberry32(hashUint32(sessionSeed, hashString(typeId) ^ (seed | 0), triggerCounter + 1));
    // Bounded seeded micro-variation (±2.5% pitch/filter dispersion)
    const microPitch = 0.975 + rng() * 0.05;
    const microFilter = 0.96 + rng() * 0.08;
    const stretch = getDurationStretch();
    const yScale = clamp(finiteOr(yieldScale, 1.0), 0.35, 3.0);
    const tierBoost = clamp(1.0 + (finiteOr(tier, 1) - 1) * 0.16, 0.85, 1.38);
    const energy = clamp(Math.pow(yScale, 0.28) * tierBoost, 0.65, 1.45);
    const airHz = clampFreq(ctx, cutoffHz * microFilter);

    const refDistMap = {
      nuclear: 250.0,
      thermobaric: 145.0,
      bleve: 140.0,
      he: 118.0,
      incendiary: 95.0,
      focused: 112.0,
      cluster: 105.0,
    };
    const distGain = computeDistanceGain(distM, refDistMap[typeId] || 115.0);
    const baseAmp = clamp(distGain * energy, 0.05, 1.15);

    if (typeId === 'nuclear') {
      const totalDur = 4.45 * stretch;
      const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 9);

      // 1. Blistering Supersonic N-Wave Shock Crack
      const nSrc = addNoiseSource(voice, banks.nWave, startTime, 0.12 * stretch, 1.0 * microPitch, 0.0, false);
      const nLpf = addFilter(voice, 'lowpass', airHz, 0.72);
      const nGain = addGain(voice, 0.0);
      nGain.gain.setValueAtTime(0.0001, startTime);
      nGain.gain.linearRampToValueAtTime(baseAmp * 1.15, startTime + 0.0018);
      safeExpRamp(nGain.gain, 0.0001, startTime + 0.115 * stretch);
      nSrc.connect(nLpf);
      nLpf.connect(nGain);
      nGain.connect(voice.voiceGain);

      const crackSrc = addNoiseSource(voice, banks.white, startTime, 0.18 * stretch, 1.05 * microPitch, rng() * 3.0, false);
      const crackHp = addFilter(voice, 'highpass', 380.0, 0.7);
      const crackLp = addFilter(voice, 'lowpass', airHz, 0.85);
      const crackGain = addGain(voice, 0.0);
      crackGain.gain.setValueAtTime(0.0001, startTime);
      crackGain.gain.linearRampToValueAtTime(baseAmp * 0.78, startTime + 0.0012);
      safeExpRamp(crackGain.gain, 0.0001, startTime + 0.16 * stretch);
      crackSrc.connect(crackHp);
      crackHp.connect(crackLp);
      crackLp.connect(crackGain);
      crackGain.connect(voice.voiceGain);

      // 2. Chest-Thumping 28-58 Hz Sub-Bass Boom + Negative-Phase Return
      const subDur = 2.25 * stretch;
      const subOsc1 = addOscSource(voice, 'sine', 58.0 * microPitch, 28.0 * microPitch, startTime, subDur);
      const subOsc2 = addOscSource(voice, 'triangle', 46.0 * microPitch, 26.0 * microPitch, startTime, subDur * 0.85);
      const subLpf = addFilter(voice, 'lowpass', 105.0, 0.8);
      const subGain = addGain(voice, 0.0);
      subGain.gain.setValueAtTime(0.0001, startTime);
      subGain.gain.linearRampToValueAtTime(baseAmp * 0.96, startTime + 0.016);
      subGain.gain.linearRampToValueAtTime(baseAmp * 0.62, startTime + 0.32 * stretch);
      safeExpRamp(subGain.gain, 0.0001, startTime + subDur);
      subOsc1.connect(subLpf);
      subOsc2.connect(subLpf);
      subLpf.connect(subGain);
      subGain.connect(voice.voiceGain);

      // 3. 4.2 s Rolling Low-Passed Atmospheric Thunder with Troposphere Echo Swells
      const thunderDur = 4.32 * stretch;
      const brownSrc = addNoiseSource(voice, banks.brown, startTime, thunderDur, 0.86 * microPitch, rng() * 3.5, true);
      const pinkSrc = addNoiseSource(voice, banks.pink, startTime, thunderDur * 0.92, 0.92 * microPitch, rng() * 3.5, true);
      const thunderLp = addFilter(voice, 'lowpass', Math.min(airHz, 1250.0), 0.78);
      thunderLp.frequency.setValueAtTime(clampFreq(ctx, Math.min(airHz, 1250.0)), startTime);
      safeExpRamp(thunderLp.frequency, clampFreq(ctx, Math.min(airHz, 175.0)), startTime + thunderDur * 0.95);

      const thunderGain = addGain(voice, 0.0);
      thunderGain.gain.setValueAtTime(0.0001, startTime);
      thunderGain.gain.linearRampToValueAtTime(baseAmp * 0.88, startTime + 0.03);
      thunderGain.gain.linearRampToValueAtTime(baseAmp * 0.56, startTime + 0.68 * stretch);
      thunderGain.gain.linearRampToValueAtTime(baseAmp * 0.64, startTime + 1.18 * stretch);
      thunderGain.gain.linearRampToValueAtTime(baseAmp * 0.38, startTime + 2.15 * stretch);
      thunderGain.gain.linearRampToValueAtTime(baseAmp * 0.42, startTime + 2.65 * stretch);
      safeExpRamp(thunderGain.gain, 0.0001, startTime + thunderDur);
      thunderGain.gain.linearRampToValueAtTime(0.0, startTime + thunderDur + 0.04);

      brownSrc.connect(thunderLp);
      pinkSrc.connect(thunderLp);
      thunderLp.connect(thunderGain);
      thunderGain.connect(voice.voiceGain);

      // Sea surface water-column surge
      if (surface === 'sea') {
        const surfDur = 2.6 * stretch;
        const surfSrc = addNoiseSource(voice, banks.pink, startTime + 0.16 * stretch, surfDur, 0.95, rng() * 3.0, true);
        const surfBp = addFilter(voice, 'bandpass', Math.min(airHz, 640.0), 0.9);
        const surfGain = addGain(voice, 0.0);
        surfGain.gain.setValueAtTime(0.0001, startTime + 0.16 * stretch);
        surfGain.gain.linearRampToValueAtTime(baseAmp * 0.28, startTime + 0.65 * stretch);
        safeExpRamp(surfGain.gain, 0.0001, startTime + 0.16 * stretch + surfDur);
        surfSrc.connect(surfBp);
        surfBp.connect(surfGain);
        surfGain.connect(voice.voiceGain);
      }
      return;
    }

    if (typeId === 'thermobaric') {
      const totalDur = 2.75 * stretch;
      const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 7);

      // Pulse 1: Aerosol dispersal canister crack
      const dispSrc = addNoiseSource(voice, banks.white, startTime, 0.11 * stretch, 1.12 * microPitch, rng() * 2.5, false);
      const dispBp = addFilter(voice, 'bandpass', Math.min(airHz, 1650.0), 1.1);
      const dispGain = addGain(voice, 0.0);
      dispGain.gain.setValueAtTime(0.0001, startTime);
      dispGain.gain.linearRampToValueAtTime(baseAmp * 0.52, startTime + 0.002);
      safeExpRamp(dispGain.gain, 0.0001, startTime + 0.10 * stretch);
      dispSrc.connect(dispBp);
      dispBp.connect(dispGain);
      dispGain.connect(voice.voiceGain);

      const dispOsc = addOscSource(voice, 'sine', 92.0 * microPitch, 48.0 * microPitch, startTime, 0.12 * stretch);
      const dispOscG = addGain(voice, 0.0);
      dispOscG.gain.setValueAtTime(0.0001, startTime);
      dispOscG.gain.linearRampToValueAtTime(baseAmp * 0.42, startTime + 0.005);
      safeExpRamp(dispOscG.gain, 0.0001, startTime + 0.115 * stretch);
      dispOsc.connect(dispOscG);
      dispOscG.connect(voice.voiceGain);

      // Pulse 2 (+0.12 s): Heavy Fuel-Air Ignition Boom
      const p2 = startTime + 0.12 * stretch;
      const faeDur = 2.1 * stretch;
      const nSrc = addNoiseSource(voice, banks.nWave, p2, 0.10 * stretch, 0.92 * microPitch, 0.0, false);
      const nLp = addFilter(voice, 'lowpass', Math.min(airHz, 4200.0), 0.75);
      const nGain = addGain(voice, 0.0);
      nGain.gain.setValueAtTime(0.0001, p2);
      nGain.gain.linearRampToValueAtTime(baseAmp * 0.92, p2 + 0.003);
      safeExpRamp(nGain.gain, 0.0001, p2 + 0.095 * stretch);
      nSrc.connect(nLp);
      nLp.connect(nGain);
      nGain.connect(voice.voiceGain);

      const roarSrc = addNoiseSource(voice, banks.brown, p2, faeDur, 0.9 * microPitch, rng() * 3.0, true);
      const roarPink = addNoiseSource(voice, banks.pink, p2, faeDur * 0.85, 0.95 * microPitch, rng() * 3.0, true);
      const roarLp = addFilter(voice, 'lowpass', Math.min(airHz, 1750.0), 0.85);
      roarLp.frequency.setValueAtTime(clampFreq(ctx, Math.min(airHz, 1750.0)), p2);
      safeExpRamp(roarLp.frequency, clampFreq(ctx, Math.min(airHz, 210.0)), p2 + faeDur * 0.9);
      const roarGain = addGain(voice, 0.0);
      roarGain.gain.setValueAtTime(0.0001, p2);
      roarGain.gain.linearRampToValueAtTime(baseAmp * 0.88, p2 + 0.025);
      safeExpRamp(roarGain.gain, 0.0001, p2 + faeDur);
      roarSrc.connect(roarLp);
      roarPink.connect(roarLp);
      roarLp.connect(roarGain);
      roarGain.connect(voice.voiceGain);

      const subOsc = addOscSource(voice, 'sine', 56.0 * microPitch, 29.0 * microPitch, p2, 1.35 * stretch);
      const subGain = addGain(voice, 0.0);
      subGain.gain.setValueAtTime(0.0001, p2);
      subGain.gain.linearRampToValueAtTime(baseAmp * 0.86, p2 + 0.018);
      safeExpRamp(subGain.gain, 0.0001, p2 + 1.32 * stretch);
      subOsc.connect(subGain);
      subGain.connect(voice.voiceGain);

      // Pulse 3 (+0.48 s): Vacuum Negative-Phase Suck-Back Thump
      const vacStart = startTime + 0.48 * stretch;
      const vacDur = 0.88 * stretch;
      const vacNoise = addNoiseSource(voice, banks.pink, vacStart, vacDur, 0.82 * microPitch, rng() * 3.0, false);
      const vacBp = addFilter(voice, 'bandpass', 260.0, 1.3);
      vacBp.frequency.setValueAtTime(160.0, vacStart);
      safeExpRamp(vacBp.frequency, clampFreq(ctx, Math.min(airHz, 440.0)), vacStart + 0.34 * stretch);
      safeExpRamp(vacBp.frequency, 120.0, vacStart + vacDur);
      const vacGain = addGain(voice, 0.0);
      vacGain.gain.setValueAtTime(0.0001, vacStart);
      vacGain.gain.linearRampToValueAtTime(baseAmp * 0.46, vacStart + 0.34 * stretch);
      safeExpRamp(vacGain.gain, 0.0001, vacStart + vacDur);
      vacNoise.connect(vacBp);
      vacBp.connect(vacGain);
      vacGain.connect(voice.voiceGain);

      const vacThump = addOscSource(voice, 'sine', 44.0 * microPitch, 27.0 * microPitch, vacStart + 0.30 * stretch, 0.55 * stretch);
      const vacThumpG = addGain(voice, 0.0);
      vacThumpG.gain.setValueAtTime(0.0001, vacStart + 0.30 * stretch);
      vacThumpG.gain.linearRampToValueAtTime(baseAmp * 0.44, vacStart + 0.35 * stretch);
      safeExpRamp(vacThumpG.gain, 0.0001, vacStart + 0.84 * stretch);
      vacThump.connect(vacThumpG);
      vacThumpG.connect(voice.voiceGain);
      return;
    }

    if (typeId === 'he') {
      const totalDur = 2.45 * stretch;
      const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 6);

      // 1. Sharp Percussive Transient Crack
      const nSrc = addNoiseSource(voice, banks.nWave, startTime, 0.085 * stretch, 1.15 * microPitch, 0.0, false);
      const nLp = addFilter(voice, 'lowpass', airHz, 0.72);
      const nGain = addGain(voice, 0.0);
      nGain.gain.setValueAtTime(0.0001, startTime);
      nGain.gain.linearRampToValueAtTime(baseAmp * 1.05, startTime + 0.0012);
      safeExpRamp(nGain.gain, 0.0001, startTime + 0.082 * stretch);
      nSrc.connect(nLp);
      nLp.connect(nGain);
      nGain.connect(voice.voiceGain);

      const punchOsc = addOscSource(voice, 'sine', 112.0 * microPitch, 36.0 * microPitch, startTime, 0.42 * stretch);
      const punchG = addGain(voice, 0.0);
      punchG.gain.setValueAtTime(0.0001, startTime);
      punchG.gain.linearRampToValueAtTime(baseAmp * 0.78, startTime + 0.004);
      safeExpRamp(punchG.gain, 0.0001, startTime + 0.40 * stretch);
      punchOsc.connect(punchG);
      punchG.connect(voice.voiceGain);

      // 2. Rolling Earth/Water Roar
      const roarDur = 2.0 * stretch;
      const roarSrc = addNoiseSource(voice, banks.pink, startTime, roarDur, 0.96 * microPitch, rng() * 3.0, true);
      const roarBrown = addNoiseSource(voice, banks.brown, startTime, roarDur, 0.9 * microPitch, rng() * 3.0, true);
      const roarLp = addFilter(voice, 'lowpass', Math.min(airHz, 2600.0), 0.78);
      roarLp.frequency.setValueAtTime(clampFreq(ctx, Math.min(airHz, 2600.0)), startTime);
      safeExpRamp(roarLp.frequency, clampFreq(ctx, Math.min(airHz, 230.0)), startTime + roarDur * 0.92);
      const roarG = addGain(voice, 0.0);
      roarG.gain.setValueAtTime(0.0001, startTime);
      roarG.gain.linearRampToValueAtTime(baseAmp * 0.76, startTime + 0.008);
      safeExpRamp(roarG.gain, 0.0001, startTime + roarDur);
      roarSrc.connect(roarLp);
      roarBrown.connect(roarLp);
      roarLp.connect(roarG);
      roarG.connect(voice.voiceGain);

      // 3. Crisp Falling Gravel / Debris / Water-Spray Patter
      if (surface !== 'air') {
        const patStart = startTime + 0.28 * stretch;
        const patDur = 1.95 * stretch;
        const patSrc = addNoiseSource(voice, banks.crackle, patStart, patDur, surface === 'sea' ? 0.85 : 1.12, rng() * 1.5, true);
        const patBp = addFilter(
          voice,
          'bandpass',
          Math.min(airHz, surface === 'sea' ? 1900.0 : 3400.0),
          surface === 'sea' ? 0.9 : 1.35
        );
        const patG = addGain(voice, 0.0);
        patG.gain.setValueAtTime(0.0001, patStart);
        patG.gain.linearRampToValueAtTime(baseAmp * 0.34, patStart + 0.24 * stretch);
        safeExpRamp(patG.gain, 0.0001, patStart + patDur);
        patSrc.connect(patBp);
        patBp.connect(patG);
        patG.connect(voice.voiceGain);
      }
      return;
    }

    if (typeId === 'cluster') {
      const count = clamp(Math.round(finiteOr(subCount, 8)), 4, 12);
      const spreadSec = 0.68 * stretch;
      const totalDur = spreadSec + 1.45 * stretch;
      const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 6);

      // Shared coalesced low-mid blast bed
      const bedDur = spreadSec + 1.25 * stretch;
      const bedSrc = addNoiseSource(voice, banks.brown, startTime, bedDur, 0.94 * microPitch, rng() * 3.0, true);
      const bedLp = addFilter(voice, 'lowpass', Math.min(airHz, 920.0), 0.75);
      const bedG = addGain(voice, 0.0);
      bedG.gain.setValueAtTime(0.0001, startTime);
      bedG.gain.linearRampToValueAtTime(baseAmp * 0.56, startTime + 0.08 * stretch);
      bedG.gain.linearRampToValueAtTime(baseAmp * 0.48, startTime + spreadSec);
      safeExpRamp(bedG.gain, 0.0001, startTime + bedDur);
      bedSrc.connect(bedLp);
      bedLp.connect(bedG);
      bedG.connect(voice.voiceGain);

      // Staccato rapid-fire ripple of distinct submunition cracks
      let accTime = 0.0;
      for (let i = 0; i < count; i++) {
        const tSub = startTime + accTime;
        const step = (spreadSec / count) * (0.55 + rng() * 0.95);
        accTime += step;

        const subAmp = baseAmp * (0.56 + rng() * 0.34);
        const subPitch = (0.88 + rng() * 0.28) * microPitch;
        const subPanOffset = clamp(pan + (rng() * 2.0 - 1.0) * 0.16, -0.95, 0.95);
        const subPan = createStereoPannerSafe(ctx, subPanOffset);
        subPan.connect(detonationBus);
        voice.nodes.push(subPan);

        const crack = addNoiseSource(voice, banks.nWave, tSub, 0.075 * stretch, 1.25 * subPitch, 0.0, false);
        const bp = addFilter(voice, 'lowpass', Math.min(airHz, 5200.0 * (0.8 + rng() * 0.4)), 0.8);
        const cg = addGain(voice, 0.0);
        cg.gain.setValueAtTime(0.0001, tSub);
        cg.gain.linearRampToValueAtTime(subAmp, tSub + 0.0012);
        safeExpRamp(cg.gain, 0.0001, tSub + 0.072 * stretch);
        crack.connect(bp);
        bp.connect(cg);
        cg.connect(subPan);

        const pop = addOscSource(voice, 'sine', 125.0 * subPitch, 48.0 * subPitch, tSub, 0.14 * stretch);
        const pg = addGain(voice, 0.0);
        pg.gain.setValueAtTime(0.0001, tSub);
        pg.gain.linearRampToValueAtTime(subAmp * 0.55, tSub + 0.003);
        safeExpRamp(pg.gain, 0.0001, tSub + 0.135 * stretch);
        pop.connect(pg);
        pg.connect(subPan);
      }
      return;
    }

    if (typeId === 'incendiary') {
      const totalDur = 3.85 * stretch;
      const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 5);

      // 1. Crisp Canister Burst Pop
      const popOsc = addOscSource(voice, 'triangle', 155.0 * microPitch, 54.0 * microPitch, startTime, 0.24 * stretch);
      const popG = addGain(voice, 0.0);
      popG.gain.setValueAtTime(0.0001, startTime);
      popG.gain.linearRampToValueAtTime(baseAmp * 0.68, startTime + 0.003);
      safeExpRamp(popG.gain, 0.0001, startTime + 0.23 * stretch);
      popOsc.connect(popG);
      popG.connect(voice.voiceGain);

      const burstSrc = addNoiseSource(voice, banks.pink, startTime, 0.42 * stretch, 1.15 * microPitch, rng() * 3.0, false);
      const burstBp = addFilter(voice, 'bandpass', Math.min(airHz, 920.0), 1.0);
      const burstG = addGain(voice, 0.0);
      burstG.gain.setValueAtTime(0.0001, startTime);
      burstG.gain.linearRampToValueAtTime(baseAmp * 0.72, startTime + 0.004);
      safeExpRamp(burstG.gain, 0.0001, startTime + 0.40 * stretch);
      burstSrc.connect(burstBp);
      burstBp.connect(burstG);
      burstG.connect(voice.voiceGain);

      // 2. Lingering Sizzling White-Phosphorus Chemical Hiss & Crackle
      const hissDur = 3.65 * stretch;
      const hissSrc = addNoiseSource(voice, banks.white, startTime + 0.02, hissDur, 1.08 * microPitch, rng() * 3.0, true);
      const hissHp = addFilter(voice, 'highpass', 2350.0, 0.85);
      const hissLp = addFilter(voice, 'lowpass', Math.max(2800.0, airHz), 0.75);
      const hissG = addGain(voice, 0.0);
      hissG.gain.setValueAtTime(0.0001, startTime + 0.02);
      hissG.gain.linearRampToValueAtTime(baseAmp * 0.34, startTime + 0.14 * stretch);
      hissG.gain.linearRampToValueAtTime(baseAmp * 0.22, startTime + 1.45 * stretch);
      safeExpRamp(hissG.gain, 0.0001, startTime + 0.02 + hissDur);
      hissSrc.connect(hissHp);
      hissHp.connect(hissLp);
      hissLp.connect(hissG);
      hissG.connect(voice.voiceGain);

      const crackleDur = 3.55 * stretch;
      const crackleSrc = addNoiseSource(voice, banks.crackle, startTime + 0.05, crackleDur, 1.28 * microPitch, rng() * 2.0, true);
      const crackleBp = addFilter(voice, 'bandpass', Math.min(airHz, 4400.0), 1.4);
      const crackleG = addGain(voice, 0.0);
      crackleG.gain.setValueAtTime(0.0001, startTime + 0.05);
      crackleG.gain.linearRampToValueAtTime(baseAmp * 0.42, startTime + 0.18 * stretch);
      safeExpRamp(crackleG.gain, 0.0001, startTime + 0.05 + crackleDur);
      crackleSrc.connect(crackleBp);
      crackleBp.connect(crackleG);
      crackleG.connect(voice.voiceGain);
      return;
    }

    if (typeId === 'focused') {
      const totalDur = 2.05 * stretch;
      const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 7);

      // 1. Precursor Charge Tight Snap (t = 0)
      const preOsc = addOscSource(voice, 'triangle', 220.0 * microPitch, 68.0 * microPitch, startTime, 0.10 * stretch);
      const preG = addGain(voice, 0.0);
      preG.gain.setValueAtTime(0.0001, startTime);
      preG.gain.linearRampToValueAtTime(baseAmp * 0.48, startTime + 0.0015);
      safeExpRamp(preG.gain, 0.0001, startTime + 0.095 * stretch);
      preOsc.connect(preG);
      preG.connect(voice.voiceGain);

      // 2. Piercing High-Voltage Metallic Plasma SNAP + Supersonic Whip (+0.16 s tandem cadence)
      const lanceT = startTime + 0.16 * stretch;
      const whipOsc = addOscSource(voice, 'sawtooth', 3400.0 * microPitch, 290.0 * microPitch, lanceT, 0.11 * stretch);
      const whipBp = addFilter(voice, 'bandpass', Math.min(airHz, 2100.0), 3.6);
      const whipG = addGain(voice, 0.0);
      whipG.gain.setValueAtTime(0.0001, lanceT);
      whipG.gain.linearRampToValueAtTime(baseAmp * 0.72, lanceT + 0.0015);
      safeExpRamp(whipG.gain, 0.0001, lanceT + 0.105 * stretch);
      whipOsc.connect(whipBp);
      whipBp.connect(whipG);
      whipG.connect(voice.voiceGain);

      // Metallic plasma resonance ring + supersonic N-wave crack
      const snapSrc = addNoiseSource(voice, banks.nWave, lanceT, 0.09 * stretch, 1.45 * microPitch, 0.0, false);
      const snapHp = addFilter(voice, 'highpass', 520.0, 0.8);
      const snapLp = addFilter(voice, 'lowpass', airHz, 0.8);
      const snapG = addGain(voice, 0.0);
      snapG.gain.setValueAtTime(0.0001, lanceT);
      snapG.gain.linearRampToValueAtTime(baseAmp * 1.02, lanceT + 0.001);
      safeExpRamp(snapG.gain, 0.0001, lanceT + 0.085 * stretch);
      snapSrc.connect(snapHp);
      snapHp.connect(snapLp);
      snapLp.connect(snapG);
      snapG.connect(voice.voiceGain);

      const ringOsc = addOscSource(voice, 'sine', 1840.0 * microPitch, 1420.0 * microPitch, lanceT, 0.24 * stretch);
      const ringG = addGain(voice, 0.0);
      ringG.gain.setValueAtTime(0.0001, lanceT);
      ringG.gain.linearRampToValueAtTime(baseAmp * 0.24, lanceT + 0.002);
      safeExpRamp(ringG.gain, 0.0001, lanceT + 0.23 * stretch);
      ringOsc.connect(ringG);
      ringG.connect(voice.voiceGain);

      const bodyOsc = addOscSource(voice, 'sine', 84.0 * microPitch, 34.0 * microPitch, lanceT, 0.34 * stretch);
      const bodyG = addGain(voice, 0.0);
      bodyG.gain.setValueAtTime(0.0001, lanceT);
      bodyG.gain.linearRampToValueAtTime(baseAmp * 0.72, lanceT + 0.003);
      safeExpRamp(bodyG.gain, 0.0001, lanceT + 0.33 * stretch);
      bodyOsc.connect(bodyG);
      bodyG.connect(voice.voiceGain);

      // 3. Molten Impact Hiss
      const hissT = lanceT + 0.04 * stretch;
      const hissDur = 1.65 * stretch;
      const hissSrc = addNoiseSource(voice, banks.crackle, hissT, hissDur, 1.35 * microPitch, rng() * 1.8, true);
      const hissBp = addFilter(voice, 'bandpass', Math.min(airHz, 3200.0), 1.5);
      const hissG = addGain(voice, 0.0);
      hissG.gain.setValueAtTime(0.0001, hissT);
      hissG.gain.linearRampToValueAtTime(baseAmp * 0.36, hissT + 0.045 * stretch);
      safeExpRamp(hissG.gain, 0.0001, hissT + hissDur);
      hissSrc.connect(hissBp);
      hissBp.connect(hissG);
      hissG.connect(voice.voiceGain);
      return;
    }

    // BLEVE: Deep pressurized steel tank rupture groan -> roaring fuel-air fireball whoosh
    const totalDur = 3.55 * stretch;
    const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 8);

    // 1. Pressurized Steel Tank Rupture Groan + High-Pressure Vapor Tear
    const groanOsc = addOscSource(voice, 'sawtooth', 148.0 * microPitch, 62.0 * microPitch, startTime, 0.38 * stretch);
    const groanBp = addFilter(voice, 'bandpass', 410.0, 4.2);
    const groanG = addGain(voice, 0.0);
    groanG.gain.setValueAtTime(0.0001, startTime);
    groanG.gain.linearRampToValueAtTime(baseAmp * 0.56, startTime + 0.045 * stretch);
    safeExpRamp(groanG.gain, 0.0001, startTime + 0.37 * stretch);
    groanOsc.connect(groanBp);
    groanBp.connect(groanG);
    groanG.connect(voice.voiceGain);

    const tearSrc = addNoiseSource(voice, banks.white, startTime, 0.36 * stretch, 1.1 * microPitch, rng() * 2.5, false);
    const tearHp = addFilter(voice, 'highpass', 1800.0, 1.2);
    const tearLp = addFilter(voice, 'lowpass', airHz, 0.8);
    const tearG = addGain(voice, 0.0);
    tearG.gain.setValueAtTime(0.0001, startTime);
    tearG.gain.linearRampToValueAtTime(baseAmp * 0.42, startTime + 0.025 * stretch);
    safeExpRamp(tearG.gain, 0.0001, startTime + 0.35 * stretch);
    tearSrc.connect(tearHp);
    tearHp.connect(tearLp);
    tearLp.connect(tearG);
    tearG.connect(voice.voiceGain);

    // 2. Roaring Fuel-Air Fireball Whoosh + Sub-Boom (+0.20 s)
    const fbT = startTime + 0.20 * stretch;
    const fbDur = 3.2 * stretch;
    const fbSub = addOscSource(voice, 'sine', 54.0 * microPitch, 25.0 * microPitch, fbT, 1.55 * stretch);
    const fbSubG = addGain(voice, 0.0);
    fbSubG.gain.setValueAtTime(0.0001, fbT);
    fbSubG.gain.linearRampToValueAtTime(baseAmp * 0.86, fbT + 0.03 * stretch);
    safeExpRamp(fbSubG.gain, 0.0001, fbT + 1.52 * stretch);
    fbSub.connect(fbSubG);
    fbSubG.connect(voice.voiceGain);

    const whooshPink = addNoiseSource(voice, banks.pink, fbT, fbDur, 0.88 * microPitch, rng() * 3.0, true);
    const whooshBrown = addNoiseSource(voice, banks.brown, fbT, fbDur, 0.84 * microPitch, rng() * 3.0, true);
    const whooshBp = addFilter(voice, 'lowpass', Math.min(airHz, 320.0), 1.15);
    whooshBp.frequency.setValueAtTime(clampFreq(ctx, 210.0), fbT);
    safeExpRamp(whooshBp.frequency, clampFreq(ctx, Math.min(airHz, 1280.0)), fbT + 0.42 * stretch);
    safeExpRamp(whooshBp.frequency, clampFreq(ctx, Math.min(airHz, 220.0)), fbT + fbDur * 0.94);

    const whooshG = addGain(voice, 0.0);
    whooshG.gain.setValueAtTime(0.0001, fbT);
    whooshG.gain.linearRampToValueAtTime(baseAmp * 0.88, fbT + 0.26 * stretch);
    whooshG.gain.linearRampToValueAtTime(baseAmp * 0.56, fbT + 1.25 * stretch);
    safeExpRamp(whooshG.gain, 0.0001, fbT + fbDur);
    whooshPink.connect(whooshBp);
    whooshBrown.connect(whooshBp);
    whooshBp.connect(whooshG);
    whooshG.connect(voice.voiceGain);
  }

  // --------------------------------------------------------------------------
  // Structural Destruction Signatures ('concrete' | 'metal' | 'mast' | 'ship')
  // --------------------------------------------------------------------------

  function synthesizeDestruction({ kind, intensity, seed, distM, cutoffHz, pan, startTime }) {
    if (!ctx || !banks || !destructionBus) return;
    if (kind === 'bleve') {
      synthesizeDetonation({
        typeId: 'bleve',
        surface: 'land',
        yieldScale: intensity,
        tier: 1,
        subCount: 8,
        seed,
        distM,
        cutoffHz,
        pan,
        startTime,
      });
      return;
    }

    const rng = mulberry32(hashUint32(sessionSeed, hashString(`dest:${kind}`) ^ (seed | 0), triggerCounter + 7));
    const microPitch = 0.97 + rng() * 0.06;
    const stretch = getDurationStretch();
    const distGain = computeDistanceGain(distM, kind === 'ship' ? 135.0 : 115.0);
    const amp = clamp(distGain * clamp(finiteOr(intensity, 1.0), 0.25, 1.6), 0.06, 0.95);
    const airHz = clampFreq(ctx, cutoffHz);

    if (kind === 'concrete') {
      const dur = 1.05 * stretch;
      const voice = createVoiceTracker(destructionBus, pan, startTime, dur, 4);

      const thud = addOscSource(voice, 'sine', 118.0 * microPitch, 38.0 * microPitch, startTime, 0.24 * stretch);
      const thudG = addGain(voice, 0.0);
      thudG.gain.setValueAtTime(0.0001, startTime);
      thudG.gain.linearRampToValueAtTime(amp * 0.92, startTime + 0.003);
      safeExpRamp(thudG.gain, 0.0001, startTime + 0.23 * stretch);
      thud.connect(thudG);
      thudG.connect(voice.voiceGain);

      const crunch = addNoiseSource(voice, banks.pink, startTime, 0.55 * stretch, 0.92 * microPitch, rng() * 3.0, false);
      const crunchBp = addFilter(voice, 'bandpass', Math.min(airHz, 840.0), 0.95);
      const crunchG = addGain(voice, 0.0);
      crunchG.gain.setValueAtTime(0.0001, startTime);
      crunchG.gain.linearRampToValueAtTime(amp * 0.95, startTime + 0.006);
      safeExpRamp(crunchG.gain, 0.0001, startTime + 0.52 * stretch);
      crunch.connect(crunchBp);
      crunchBp.connect(crunchG);
      crunchG.connect(voice.voiceGain);

      const rubble = addNoiseSource(voice, banks.crackle, startTime + 0.06, 0.95 * stretch, 1.05 * microPitch, rng() * 2.0, false);
      const rubbleBp = addFilter(voice, 'bandpass', Math.min(airHz, 2100.0), 1.15);
      const rubbleG = addGain(voice, 0.0);
      rubbleG.gain.setValueAtTime(0.0001, startTime + 0.06);
      rubbleG.gain.linearRampToValueAtTime(amp * 0.62, startTime + 0.14 * stretch);
      safeExpRamp(rubbleG.gain, 0.0001, startTime + 0.98 * stretch);
      rubble.connect(rubbleBp);
      rubbleBp.connect(rubbleG);
      rubbleG.connect(voice.voiceGain);
      return;
    }

    if (kind === 'metal') {
      const dur = 1.15 * stretch;
      const voice = createVoiceTracker(destructionBus, pan, startTime, dur, 4);

      // Inharmonic corrugated steel container modes
      const modes = [312, 588, 1140];
      for (let i = 0; i < modes.length; i++) {
        const mDur = (0.62 - i * 0.14) * stretch;
        const osc = addOscSource(
          voice,
          i === 0 ? 'sawtooth' : 'triangle',
          modes[i] * microPitch,
          modes[i] * 0.94 * microPitch,
          startTime,
          mDur
        );
        const bp = addFilter(voice, 'bandpass', Math.min(airHz, modes[i] * 1.05), 4.6);
        const mg = addGain(voice, 0.0);
        mg.gain.setValueAtTime(0.0001, startTime);
        mg.gain.linearRampToValueAtTime(amp * (0.52 / (i + 1)), startTime + 0.002);
        safeExpRamp(mg.gain, 0.0001, startTime + mDur);
        osc.connect(bp);
        bp.connect(mg);
        mg.connect(voice.voiceGain);
      }

      const crash = addNoiseSource(voice, banks.white, startTime, 0.42 * stretch, 1.0 * microPitch, rng() * 3.0, false);
      const crashBp = addFilter(voice, 'bandpass', Math.min(airHz, 1450.0), 1.45);
      const crashG = addGain(voice, 0.0);
      crashG.gain.setValueAtTime(0.0001, startTime);
      crashG.gain.linearRampToValueAtTime(amp * 0.88, startTime + 0.003);
      safeExpRamp(crashG.gain, 0.0001, startTime + 0.40 * stretch);
      crash.connect(crashBp);
      crashBp.connect(crashG);
      crashG.connect(voice.voiceGain);
      return;
    }

    if (kind === 'mast') {
      const dur = 0.88 * stretch;
      const voice = createVoiceTracker(destructionBus, pan, startTime, dur, 4);

      // Taut guy-wire snap + lattice steel ring
      const snapOsc = addOscSource(voice, 'sawtooth', 940.0 * microPitch, 270.0 * microPitch, startTime, 0.14 * stretch);
      const snapBp = addFilter(voice, 'bandpass', Math.min(airHz, 1300.0), 3.0);
      const snapG = addGain(voice, 0.0);
      snapG.gain.setValueAtTime(0.0001, startTime);
      snapG.gain.linearRampToValueAtTime(amp * 0.92, startTime + 0.0015);
      safeExpRamp(snapG.gain, 0.0001, startTime + 0.135 * stretch);
      snapOsc.connect(snapBp);
      snapBp.connect(snapG);
      snapG.connect(voice.voiceGain);

      const ring = addOscSource(voice, 'sine', 1520.0 * microPitch, 1480.0 * microPitch, startTime, 0.55 * stretch);
      const ringG = addGain(voice, 0.0);
      ringG.gain.setValueAtTime(0.0001, startTime);
      ringG.gain.linearRampToValueAtTime(amp * 0.36, startTime + 0.002);
      safeExpRamp(ringG.gain, 0.0001, startTime + 0.54 * stretch);
      ring.connect(ringG);
      ringG.connect(voice.voiceGain);

      const clatter = addNoiseSource(voice, banks.crackle, startTime + 0.14, 0.7 * stretch, 1.2 * microPitch, rng() * 2.0, false);
      const clatBp = addFilter(voice, 'bandpass', Math.min(airHz, 2600.0), 1.6);
      const clatG = addGain(voice, 0.0);
      clatG.gain.setValueAtTime(0.0001, startTime + 0.14);
      clatG.gain.linearRampToValueAtTime(amp * 0.48, startTime + 0.22 * stretch);
      safeExpRamp(clatG.gain, 0.0001, startTime + 0.82 * stretch);
      clatter.connect(clatBp);
      clatBp.connect(clatG);
      clatG.connect(voice.voiceGain);
      return;
    }

    if (kind === 'cookoff') {
      // Metallic armored turret-pop + pressurized propellant jet + rapid ammo cook-off crackle
      const dur = 2.85 * stretch;
      const voice = createVoiceTracker(destructionBus, pan, startTime, dur, 6);

      // 1. Armored turret-ring pressure pop + forged steel clang
      const popSrc = addNoiseSource(voice, banks.nWave, startTime, 0.095 * stretch, 1.18 * microPitch, 0.0, false);
      const popLp = addFilter(voice, 'lowpass', Math.min(airHz, 5600.0), 0.78);
      const popG = addGain(voice, 0.0);
      popG.gain.setValueAtTime(0.0001, startTime);
      popG.gain.linearRampToValueAtTime(amp * 0.92, startTime + 0.0015);
      safeExpRamp(popG.gain, 0.0001, startTime + 0.09 * stretch);
      popSrc.connect(popLp);
      popLp.connect(popG);
      popG.connect(voice.voiceGain);

      const breachSub = addOscSource(voice, 'sine', 132.0 * microPitch, 40.0 * microPitch, startTime, 0.32 * stretch);
      const breachG = addGain(voice, 0.0);
      breachG.gain.setValueAtTime(0.0001, startTime);
      breachG.gain.linearRampToValueAtTime(amp * 0.76, startTime + 0.004);
      safeExpRamp(breachG.gain, 0.0001, startTime + 0.30 * stretch);
      breachSub.connect(breachG);
      breachG.connect(voice.voiceGain);

      const armorModes = [428, 892, 1615];
      for (let i = 0; i < armorModes.length; i++) {
        const mDur = (0.52 - i * 0.11) * stretch;
        const osc = addOscSource(
          voice,
          i === 0 ? 'sawtooth' : 'triangle',
          armorModes[i] * microPitch,
          armorModes[i] * 0.96 * microPitch,
          startTime,
          mDur
        );
        const bp = addFilter(voice, 'bandpass', Math.min(airHz, armorModes[i] * 1.02), 5.8);
        const mg = addGain(voice, 0.0);
        mg.gain.setValueAtTime(0.0001, startTime);
        mg.gain.linearRampToValueAtTime(amp * (0.30 / (i + 1)), startTime + 0.002);
        safeExpRamp(mg.gain, 0.0001, startTime + mDur);
        osc.connect(bp);
        bp.connect(mg);
        mg.connect(voice.voiceGain);
      }

      // 2. Pressurized propellant flame-jet roar
      const jetDur = 2.35 * stretch;
      const jetSrc = addNoiseSource(voice, banks.pink, startTime + 0.03, jetDur, 1.06 * microPitch, rng() * 3.0, true);
      const jetBp = addFilter(voice, 'bandpass', Math.min(airHz, 980.0), 1.1);
      jetBp.frequency.setValueAtTime(clampFreq(ctx, Math.min(airHz, 980.0)), startTime + 0.03);
      safeExpRamp(jetBp.frequency, clampFreq(ctx, Math.min(airHz, 1780.0)), startTime + 0.38 * stretch);
      safeExpRamp(jetBp.frequency, clampFreq(ctx, Math.min(airHz, 580.0)), startTime + 0.03 + jetDur * 0.95);
      const jetG = addGain(voice, 0.0);
      jetG.gain.setValueAtTime(0.0001, startTime + 0.03);
      jetG.gain.linearRampToValueAtTime(amp * 0.44, startTime + 0.16 * stretch);
      safeExpRamp(jetG.gain, 0.0001, startTime + 0.03 + jetDur);
      jetSrc.connect(jetBp);
      jetBp.connect(jetG);
      jetG.connect(voice.voiceGain);

      // 3. Rapid staccato secondary ammo cook-off snaps + crackle bed
      const crackleDur = 2.55 * stretch;
      const crkSrc = addNoiseSource(voice, banks.crackle, startTime + 0.08, crackleDur, 1.32 * microPitch, rng() * 2.0, true);
      const crkBp = addFilter(voice, 'bandpass', Math.min(airHz, 3400.0), 1.45);
      const crkG = addGain(voice, 0.0);
      crkG.gain.setValueAtTime(0.0001, startTime + 0.08);
      crkG.gain.linearRampToValueAtTime(amp * 0.46, startTime + 0.20 * stretch);
      safeExpRamp(crkG.gain, 0.0001, startTime + 0.08 + crackleDur);
      crkSrc.connect(crkBp);
      crkBp.connect(crkG);
      crkG.connect(voice.voiceGain);

      let popCursor = 0.14 * stretch;
      for (let i = 0; i < 7; i++) {
        const tPop = startTime + popCursor;
        popCursor += (0.14 + rng() * 0.34) * stretch;
        const pAmp = amp * (0.34 + rng() * 0.32);
        const pSrc = addNoiseSource(voice, banks.white, tPop, 0.055 * stretch, (1.1 + rng() * 0.35) * microPitch, rng() * 3.0, false);
        const pBp = addFilter(voice, 'bandpass', Math.min(airHz, 1850.0 + rng() * 2100.0), 1.6);
        const pG = addGain(voice, 0.0);
        pG.gain.setValueAtTime(0.0001, tPop);
        pG.gain.linearRampToValueAtTime(pAmp, tPop + 0.0012);
        safeExpRamp(pG.gain, 0.0001, tPop + 0.052 * stretch);
        pSrc.connect(pBp);
        pBp.connect(pG);
        pG.connect(voice.voiceGain);
      }
      return;
    }

    // 'ship': Deep hollow naval hull impact shudder & bulkhead groan
    const dur = 1.48 * stretch;
    const voice = createVoiceTracker(destructionBus, pan, startTime, dur, 5);

    const hullSub = addOscSource(voice, 'sine', 66.0 * microPitch, 28.0 * microPitch, startTime, 1.15 * stretch);
    const hullG = addGain(voice, 0.0);
    hullG.gain.setValueAtTime(0.0001, startTime);
    hullG.gain.linearRampToValueAtTime(amp * 0.82, startTime + 0.012);
    safeExpRamp(hullG.gain, 0.0001, startTime + 1.12 * stretch);
    hullSub.connect(hullG);
    hullG.connect(voice.voiceGain);

    const plateOsc = addOscSource(voice, 'triangle', 198.0 * microPitch, 142.0 * microPitch, startTime, 0.85 * stretch);
    const plateBp = addFilter(voice, 'bandpass', 240.0, 3.8);
    const plateG = addGain(voice, 0.0);
    plateG.gain.setValueAtTime(0.0001, startTime);
    plateG.gain.linearRampToValueAtTime(amp * 0.42, startTime + 0.008);
    safeExpRamp(plateG.gain, 0.0001, startTime + 0.82 * stretch);
    plateOsc.connect(plateBp);
    plateBp.connect(plateG);
    plateG.connect(voice.voiceGain);

    const surge = addNoiseSource(voice, banks.brown, startTime, 1.38 * stretch, 0.88 * microPitch, rng() * 3.0, false);
    const surgeLp = addFilter(voice, 'lowpass', Math.min(airHz, 560.0), 0.9);
    const surgeG = addGain(voice, 0.0);
    surgeG.gain.setValueAtTime(0.0001, startTime);
    surgeG.gain.linearRampToValueAtTime(amp * 0.56, startTime + 0.03);
    safeExpRamp(surgeG.gain, 0.0001, startTime + 1.35 * stretch);
    surge.connect(surgeLp);
    surgeLp.connect(surgeG);
    surgeG.connect(voice.voiceGain);
  }

  // --------------------------------------------------------------------------
  // Forked Storm Lightning Thunderbolt & Baker-Shot Water Cascade Signatures
  // --------------------------------------------------------------------------

  function synthesizeThunderBolt({ distM, pan, intensity, seed, startTime }) {
    if (!ctx || !banks || !detonationBus) return;
    const rng = mulberry32(hashUint32(sessionSeed, 0x7107 ^ (seed | 0), triggerCounter + 13));
    const microPitch = 0.96 + rng() * 0.08;
    const stretch = getDurationStretch();
    const d = Math.max(0.0, finiteOr(distM, 260.0));
    const airHz = clampFreq(
      ctx,
      clamp(AIR_CUTOFF_BASE_HZ * Math.exp(-d / AIR_ABSORPTION_SCALE_M), AIR_CUTOFF_MIN_HZ, AIR_CUTOFF_MAX_HZ)
    );
    const distGain = computeDistanceGain(d, 320.0);
    const amp = clamp(distGain * clamp(finiteOr(intensity, 1.0), 0.3, 1.35), 0.06, 0.92);
    const totalDur = 3.95 * stretch;
    const voice = createVoiceTracker(detonationBus, clamp(finiteOr(pan, 0.0), -0.92, 0.92), startTime, totalDur, 7);

    // 1. Crisp double-forked electric lightning leader crack (two rapid return-stroke snaps)
    const leaderOffsets = [0.0, 0.044 * stretch, 0.105 * stretch];
    const leaderWeights = [1.0, 0.72, 0.45];
    for (let i = 0; i < leaderOffsets.length; i++) {
      const tL = startTime + leaderOffsets[i];
      const wSrc = addNoiseSource(voice, banks.nWave, tL, 0.08 * stretch, (1.32 - i * 0.12) * microPitch, 0.0, false);
      const wHp = addFilter(voice, 'highpass', 360.0, 0.75);
      const wLp = addFilter(voice, 'lowpass', airHz, 0.8);
      const wG = addGain(voice, 0.0);
      wG.gain.setValueAtTime(0.0001, tL);
      wG.gain.linearRampToValueAtTime(amp * 0.96 * leaderWeights[i], tL + 0.0012);
      safeExpRamp(wG.gain, 0.0001, tL + 0.075 * stretch);
      wSrc.connect(wHp);
      wHp.connect(wLp);
      wLp.connect(wG);
      wG.connect(voice.voiceGain);
    }

    // High-voltage air-channel tear snap
    const tearSrc = addNoiseSource(voice, banks.white, startTime, 0.24 * stretch, 1.1 * microPitch, rng() * 3.0, false);
    const tearBp = addFilter(voice, 'bandpass', Math.min(airHz, 2100.0), 1.0);
    const tearG = addGain(voice, 0.0);
    tearG.gain.setValueAtTime(0.0001, startTime);
    tearG.gain.linearRampToValueAtTime(amp * 0.62, startTime + 0.002);
    safeExpRamp(tearG.gain, 0.0001, startTime + 0.23 * stretch);
    tearSrc.connect(tearBp);
    tearBp.connect(tearG);
    tearG.connect(voice.voiceGain);

    // 2. Sub-bass thunderclap pressure thump
    const clapSub = addOscSource(voice, 'sine', 64.0 * microPitch, 26.0 * microPitch, startTime, 1.35 * stretch);
    const clapG = addGain(voice, 0.0);
    clapG.gain.setValueAtTime(0.0001, startTime);
    clapG.gain.linearRampToValueAtTime(amp * 0.78, startTime + 0.015);
    safeExpRamp(clapG.gain, 0.0001, startTime + 1.32 * stretch);
    clapSub.connect(clapG);
    clapG.connect(voice.voiceGain);

    // 3. Rolling atmospheric thunder with multi-peaked cloud/sea canyon echoes
    const rollDur = 3.85 * stretch;
    const rollBrown = addNoiseSource(voice, banks.brown, startTime + 0.02, rollDur, 0.85 * microPitch, rng() * 3.5, true);
    const rollPink = addNoiseSource(voice, banks.pink, startTime + 0.02, rollDur * 0.9, 0.92 * microPitch, rng() * 3.5, true);
    const rollLp = addFilter(voice, 'lowpass', Math.min(airHz, 960.0), 0.82);
    rollLp.frequency.setValueAtTime(clampFreq(ctx, Math.min(airHz, 960.0)), startTime + 0.02);
    safeExpRamp(rollLp.frequency, clampFreq(ctx, Math.min(airHz, 140.0)), startTime + 0.02 + rollDur * 0.94);

    const rollG = addGain(voice, 0.0);
    rollG.gain.setValueAtTime(0.0001, startTime + 0.02);
    rollG.gain.linearRampToValueAtTime(amp * 0.74, startTime + 0.08 * stretch);
    rollG.gain.linearRampToValueAtTime(amp * 0.44, startTime + 0.56 * stretch);
    rollG.gain.linearRampToValueAtTime(amp * 0.58, startTime + 0.96 * stretch);
    rollG.gain.linearRampToValueAtTime(amp * 0.30, startTime + 1.85 * stretch);
    rollG.gain.linearRampToValueAtTime(amp * 0.36, startTime + 2.28 * stretch);
    safeExpRamp(rollG.gain, 0.0001, startTime + 0.02 + rollDur);
    rollG.gain.linearRampToValueAtTime(0.0, startTime + 0.04 + rollDur);

    rollBrown.connect(rollLp);
    rollPink.connect(rollLp);
    rollLp.connect(rollG);
    rollG.connect(voice.voiceGain);
  }

  function synthesizeWaterCascade({ scale, seed, distM, cutoffHz, pan, startTime }) {
    if (!ctx || !banks || !detonationBus) return;
    const rng = mulberry32(hashUint32(sessionSeed, 0x5ea5 ^ (seed | 0), triggerCounter + 19));
    const microPitch = 0.97 + rng() * 0.06;
    const stretch = getDurationStretch();
    const s = clamp(finiteOr(scale, 1.0), 0.35, 2.5);
    const durScale = clamp(0.78 + s * 0.28, 0.85, 1.38);
    const distGain = computeDistanceGain(distM, 175.0);
    const amp = clamp(distGain * Math.pow(s, 0.32), 0.06, 0.92);
    const airHz = clampFreq(ctx, cutoffHz);
    const totalDur = 4.35 * durScale * stretch;
    const voice = createVoiceTracker(detonationBus, pan, startTime, totalDur, 6);

    // 1. Towering Baker-shot liquid hydro-column cavitation upheaval
    const upDur = 1.85 * durScale * stretch;
    const upSub = addOscSource(voice, 'sine', 76.0 * microPitch, 32.0 * microPitch, startTime, upDur * 0.85);
    const upSubG = addGain(voice, 0.0);
    upSubG.gain.setValueAtTime(0.0001, startTime);
    upSubG.gain.linearRampToValueAtTime(amp * 0.62, startTime + 0.08 * stretch);
    safeExpRamp(upSubG.gain, 0.0001, startTime + upDur * 0.82);
    upSub.connect(upSubG);
    upSubG.connect(voice.voiceGain);

    const upBrown = addNoiseSource(voice, banks.brown, startTime, upDur, 0.92 * microPitch, rng() * 3.0, true);
    const upLp = addFilter(voice, 'lowpass', Math.min(airHz, 420.0), 0.95);
    upLp.frequency.setValueAtTime(clampFreq(ctx, 180.0), startTime);
    safeExpRamp(upLp.frequency, clampFreq(ctx, Math.min(airHz, 680.0)), startTime + 0.32 * stretch);
    safeExpRamp(upLp.frequency, clampFreq(ctx, 210.0), startTime + upDur * 0.95);
    const upG = addGain(voice, 0.0);
    upG.gain.setValueAtTime(0.0001, startTime);
    upG.gain.linearRampToValueAtTime(amp * 0.70, startTime + 0.16 * stretch);
    safeExpRamp(upG.gain, 0.0001, startTime + upDur);
    upBrown.connect(upLp);
    upLp.connect(upG);
    upG.connect(voice.voiceGain);

    // 2. Cascading heavy sea-water fallback curtain roar
    const fallStart = startTime + 0.24 * stretch;
    const fallDur = 3.95 * durScale * stretch;
    const fallPink = addNoiseSource(voice, banks.pink, fallStart, fallDur, 0.94 * microPitch, rng() * 3.0, true);
    const fallBody = addFilter(voice, 'bandpass', Math.min(airHz, 620.0), 0.72);
    const fallBodyG = addGain(voice, 0.0);
    fallBodyG.gain.setValueAtTime(0.0001, fallStart);
    fallBodyG.gain.linearRampToValueAtTime(amp * 0.64, fallStart + 0.55 * durScale * stretch);
    fallBodyG.gain.linearRampToValueAtTime(amp * 0.46, fallStart + 1.85 * durScale * stretch);
    safeExpRamp(fallBodyG.gain, 0.0001, fallStart + fallDur);
    fallPink.connect(fallBody);
    fallBody.connect(fallBodyG);
    fallBodyG.connect(voice.voiceGain);

    // Aerated frothy sea-spray curtain hiss
    const frothSrc = addNoiseSource(voice, banks.white, fallStart + 0.08 * stretch, fallDur * 0.92, 1.0 * microPitch, rng() * 3.0, true);
    const frothBp = addFilter(voice, 'bandpass', Math.min(airHz, 1950.0), 0.88);
    frothBp.frequency.setValueAtTime(clampFreq(ctx, Math.min(airHz, 2400.0)), fallStart + 0.08 * stretch);
    safeExpRamp(frothBp.frequency, clampFreq(ctx, Math.min(airHz, 920.0)), fallStart + fallDur * 0.92);
    const frothG = addGain(voice, 0.0);
    frothG.gain.setValueAtTime(0.0001, fallStart + 0.08 * stretch);
    frothG.gain.linearRampToValueAtTime(amp * 0.34, fallStart + 0.72 * durScale * stretch);
    safeExpRamp(frothG.gain, 0.0001, fallStart + fallDur * 0.95);
    frothSrc.connect(frothBp);
    frothBp.connect(frothG);
    frothG.connect(voice.voiceGain);

    // 3. Heavy slapping spray droplets & falling column patter
    const patStart = startTime + 0.48 * stretch;
    const patDur = 3.5 * durScale * stretch;
    const patSrc = addNoiseSource(voice, banks.crackle, patStart, patDur, 0.82 * microPitch, rng() * 2.0, true);
    const patBp = addFilter(voice, 'bandpass', Math.min(airHz, 2450.0), 1.05);
    const patG = addGain(voice, 0.0);
    patG.gain.setValueAtTime(0.0001, patStart);
    patG.gain.linearRampToValueAtTime(amp * 0.36, patStart + 0.65 * durScale * stretch);
    safeExpRamp(patG.gain, 0.0001, patStart + patDur);
    patSrc.connect(patBp);
    patBp.connect(patG);
    patG.connect(voice.voiceGain);
  }

  // --------------------------------------------------------------------------
  // Subtle Ambient Bed (<= -26 dBFS, Zero Per-Frame Alloc, Instant Mute)
  // --------------------------------------------------------------------------

  function ensureAmbienceRig() {
    if (ambienceRig || !ctx || !banks || !ambienceBus) return ambienceRig;
    const t0 = ctx.currentTime;

    // Layer 1: Sea surf / Land wind / Air slipstream continuous filtered pink noise
    const bedSrc = ctx.createBufferSource();
    bedSrc.buffer = banks.pink;
    bedSrc.loop = true;

    const bedFilter = ctx.createBiquadFilter();
    bedFilter.type = 'lowpass';
    bedFilter.frequency.value = 340.0;
    bedFilter.Q.value = 0.72;

    const bedGain = ctx.createGain();
    bedGain.gain.value = 0.0;

    // Deterministic gentle 0.11 Hz swell modulation for natural surf/wind breath
    const swellLfo = ctx.createOscillator();
    swellLfo.type = 'sine';
    swellLfo.frequency.value = 0.11;
    const swellDepth = ctx.createGain();
    swellDepth.gain.value = 75.0;
    swellLfo.connect(swellDepth);
    swellDepth.connect(bedFilter.frequency);

    bedSrc.connect(bedFilter);
    bedFilter.connect(bedGain);
    bedGain.connect(ambienceBus);

    // Layer 2: Storm rain shimmer (high-passed pink/white blend, silent when storm=0)
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = banks.white;
    rainSrc.loop = true;

    const rainHp = ctx.createBiquadFilter();
    rainHp.type = 'highpass';
    rainHp.frequency.value = 2200.0;
    rainHp.Q.value = 0.7;

    const rainLp = ctx.createBiquadFilter();
    rainLp.type = 'lowpass';
    rainLp.frequency.value = 6200.0;
    rainLp.Q.value = 0.7;

    const rainGain = ctx.createGain();
    rainGain.gain.value = 0.0;

    rainSrc.connect(rainHp);
    rainHp.connect(rainLp);
    rainLp.connect(rainGain);
    rainGain.connect(ambienceBus);

    bedSrc.start(t0, 0.0);
    swellLfo.start(t0);
    rainSrc.start(t0, 0.5);

    ambienceRig = {
      bedSrc,
      bedFilter,
      bedGain,
      swellLfo,
      swellDepth,
      rainSrc,
      rainHp,
      rainLp,
      rainGain,
    };
    return ambienceRig;
  }

  function applyAmbienceTargets(immediate = false) {
    if (!ctx || !ambienceBus) return;
    const now = ctx.currentTime;
    const active = enabled && !paused && !ambienceState.paused && !disposed;
    const tau = immediate ? 0.008 : 0.25;

    if (!active) {
      if (immediate) {
        safeRampParamToZero(ambienceBus.gain, now, MUTE_RAMP_SEC, ambienceBus.gain.value);
      } else {
        ambienceBus.gain.setTargetAtTime(0.0, now, 0.035);
      }
      return;
    }

    const rig = ensureAmbienceRig();
    if (!rig) return;

    const surf = ambienceState.surface;
    const storm = clamp(ambienceState.stormIntensity, 0.0, 1.0);
    const windNorm = clamp((ambienceState.windSpeed - 4.0) / 28.0, 0.0, 1.0);

    // Master ambience bus strictly capped <= AMBIENCE_MAX_GAIN (0.042 => <= -27.5 dBFS)
    const targetBus = clamp(0.022 + storm * 0.014 + windNorm * 0.006, 0.015, AMBIENCE_MAX_GAIN);
    if (offlineMode) {
      ambienceBus.gain.setValueAtTime(targetBus, now);
    } else {
      ambienceBus.gain.setTargetAtTime(targetBus, now, tau);
    }

    if (surf === 'sea') {
      rig.bedFilter.type = 'lowpass';
      const cut = 260.0 + windNorm * 240.0 + storm * 180.0;
      rig.bedFilter.frequency.setTargetAtTime(clampFreq(ctx, cut), now, tau);
      rig.bedFilter.Q.setTargetAtTime(0.75, now, tau);
      rig.swellDepth.gain.setTargetAtTime(65.0 + windNorm * 45.0, now, tau);
      rig.bedGain.gain.setTargetAtTime(0.72, now, tau);
    } else if (surf === 'land') {
      rig.bedFilter.type = 'bandpass';
      const cut = 340.0 + windNorm * 320.0 + storm * 140.0;
      rig.bedFilter.frequency.setTargetAtTime(clampFreq(ctx, cut), now, tau);
      rig.bedFilter.Q.setTargetAtTime(1.45, now, tau);
      rig.swellDepth.gain.setTargetAtTime(55.0 + windNorm * 50.0, now, tau);
      rig.bedGain.gain.setTargetAtTime(0.62, now, tau);
    } else {
      rig.bedFilter.type = 'bandpass';
      const cut = 480.0 + windNorm * 360.0;
      rig.bedFilter.frequency.setTargetAtTime(clampFreq(ctx, cut), now, tau);
      rig.bedFilter.Q.setTargetAtTime(1.15, now, tau);
      rig.swellDepth.gain.setTargetAtTime(40.0, now, tau);
      rig.bedGain.gain.setTargetAtTime(0.45, now, tau);
    }

    const rainTarget = storm > 0.04 ? clamp(storm * 0.42, 0.0, 0.42) : 0.0;
    if (offlineMode) {
      rig.rainGain.gain.setValueAtTime(rainTarget, now);
    } else {
      rig.rainGain.gain.setTargetAtTime(rainTarget, now, tau);
    }

    // Subtle deterministic distant storm thunder rumble (strictly <= -30 dBFS)
    if (!offlineMode && storm >= 0.45) {
      const nowMs = getClockMs();
      const intervalMs = 11500 - storm * 4500;
      if (nowMs - lastThunderAtMs > intervalMs && activeVoices.size < MAX_VOICES - 2) {
        lastThunderAtMs = nowMs;
        const rng = mulberry32(hashUint32(sessionSeed, 0x7711, Math.floor(nowMs / 1000)));
        const tPan = (rng() * 2.0 - 1.0) * 0.72;
        const dur = 2.6 + rng() * 1.1;
        const voice = createVoiceTracker(ambienceBus, tPan, now, dur, 1);
        const tSrc = addNoiseSource(voice, banks.brown, now, dur, 0.8, rng() * 3.0, false);
        const tLp = addFilter(voice, 'lowpass', 155.0 + rng() * 75.0, 0.8);
        const tG = addGain(voice, 0.0);
        tG.gain.setValueAtTime(0.0001, now);
        tG.gain.linearRampToValueAtTime(0.52 * storm, now + 0.35);
        safeExpRamp(tG.gain, 0.0001, now + dur);
        tSrc.connect(tLp);
        tLp.connect(tG);
        tG.connect(voice.voiceGain);
      }
    }
  }

  function destroyAmbienceRig() {
    if (!ambienceRig) return;
    safeStopSource(ambienceRig.bedSrc);
    safeStopSource(ambienceRig.swellLfo);
    safeStopSource(ambienceRig.rainSrc);
    safeDisconnect(ambienceRig.bedSrc);
    safeDisconnect(ambienceRig.bedFilter);
    safeDisconnect(ambienceRig.bedGain);
    safeDisconnect(ambienceRig.swellLfo);
    safeDisconnect(ambienceRig.swellDepth);
    safeDisconnect(ambienceRig.rainSrc);
    safeDisconnect(ambienceRig.rainHp);
    safeDisconnect(ambienceRig.rainLp);
    safeDisconnect(ambienceRig.rainGain);
    ambienceRig = null;
  }

  // --------------------------------------------------------------------------
  // Cross-Tab Sync, Visibility & Safari Interruption Recovery
  // --------------------------------------------------------------------------

  function handleStorageEvent(ev) {
    if (disposed || !ev || ev.key !== storageKey) return;
    const remoteEnabled = ev.newValue === '1' || ev.newValue === 'true';
    if (remoteEnabled === enabled) return;
    if (!remoteEnabled) {
      setEnabled(false, { persist: false, preview: false, fromGesture: false });
    } else {
      // Enable preference silently in background tab without unauthorized AudioContext creation
      setEnabled(true, { persist: false, preview: false, fromGesture: false });
    }
  }

  function handleVisibilityChange() {
    if (disposed || !hasDocument) return;
    if (document.visibilityState === 'visible' && enabled && !paused && ctx && !offlineMode) {
      if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        try {
          const p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {
          // ignore
        }
      }
    }
  }

  function handleUserGestureRecovery() {
    if (disposed || !enabled || paused || offlineMode) return;
    if (!ctx) {
      const created = ensureContext(true);
      if (created) {
        applyAmbienceTargets(false);
        emitChange();
      }
    } else if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
      try {
        const p = ctx.resume();
        if (p && typeof p.then === 'function') {
          p.then(() => emitChange()).catch(() => {});
        }
      } catch (_) {
        // ignore
      }
    }
  }

  if (hasWindow && !injectedCtx) {
    window.addEventListener('storage', handleStorageEvent);
    window.addEventListener('pointerdown', handleUserGestureRecovery, { passive: true, capture: true });
    window.addEventListener('keydown', handleUserGestureRecovery, { passive: true, capture: true });
  }
  if (hasDocument && !injectedCtx) {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  // --------------------------------------------------------------------------
  // Public Control & Synthesis API
  // --------------------------------------------------------------------------

  function isEnabled() {
    return enabled;
  }

  function setEnabled(nextEnabled, options = {}) {
    if (disposed) return false;
    const target = Boolean(nextEnabled);
    const shouldPersist = options.persist !== false;
    const fromGesture = options.fromGesture !== false;
    const shouldPreview = options.preview !== undefined ? Boolean(options.preview) : (target && !enabled && fromGesture);

    if (shouldPersist) {
      writeStoredEnabled(target);
    }

    if (!target) {
      enabled = false;
      muteEpoch++;
      cancelAllPendingTimers();

      if (ctx && masterOutputGain) {
        const muteAt = finiteOr(options.atTime, ctx.currentTime);
        safeRampParamToZero(masterOutputGain.gain, muteAt, MUTE_RAMP_SEC, masterOutputGain.gain.value);
        if (ambienceBus) {
          safeRampParamToZero(ambienceBus.gain, muteAt, MUTE_RAMP_SEC, ambienceBus.gain.value);
        }
        for (const voice of Array.from(activeVoices)) {
          stopVoiceImmediately(voice, muteAt);
        }
      }
      emitChange();
      return enabled;
    }

    // Enabling audio
    enabled = true;
    const audioCtx = ensureContext(fromGesture);
    if (audioCtx && masterOutputGain) {
      const now = finiteOr(options.atTime, audioCtx.currentTime);
      masterOutputGain.gain.cancelScheduledValues(now);
      if (paused) {
        masterOutputGain.gain.setValueAtTime(0.0, now);
      } else {
        masterOutputGain.gain.setValueAtTime(finiteOr(masterOutputGain.gain.value, 0.0), now);
        masterOutputGain.gain.linearRampToValueAtTime(1.0, now + 0.003);
      }
      if (shouldPreview && !paused) {
        playOptInPreviewPulse(now);
      }
      applyAmbienceTargets(false);
    }

    emitChange();
    return enabled;
  }

  function toggle(options = {}) {
    return setEnabled(!enabled, {
      fromGesture: true,
      persist: true,
      ...options,
    });
  }

  async function unlock() {
    if (disposed || !enabled) return false;
    const audioCtx = ensureContext(true);
    if (!audioCtx) return false;
    if (offlineMode) return true;
    if (audioCtx.state === 'suspended' || audioCtx.state === 'interrupted') {
      try {
        await audioCtx.resume();
      } catch (_) {
        return false;
      }
    }
    emitChange();
    return audioCtx.state === 'running';
  }

  function setListener({ cameraPos, cameraRight, cameraForward, cameraTarget } = {}) {
    if (cameraPos) listenerPos = readVec3(cameraPos, listenerPos.x, listenerPos.y, listenerPos.z);
    if (cameraRight) listenerRight = readVec3(cameraRight, 1, 0, 0);
    if (cameraForward !== undefined) listenerForward = cameraForward ? readVec3(cameraForward, 0, 0, -1) : null;
    if (cameraTarget !== undefined) listenerTarget = cameraTarget ? readVec3(cameraTarget, 0, 0, 0) : null;
  }

  function triggerDetonation({
    typeId = 'he',
    pos,
    cameraPos,
    cameraRight,
    cameraForward,
    cameraTarget,
    surface = 'sea',
    yieldScale = 1.0,
    tier = 1,
    subCount = 8,
    seed = 1,
    isBleve = false,
    atTime,
  } = {}) {
    const resolvedType = normalizeTypeId(typeId, isBleve);
    const resolvedSurface = normalizeSurface(surface);
    const prop = computeAcousticPropagation({
      pos,
      cameraPos: cameraPos || listenerPos,
      cameraRight: cameraRight || listenerRight,
      cameraForward: cameraForward !== undefined ? cameraForward : listenerForward,
      cameraTarget: cameraTarget !== undefined ? cameraTarget : listenerTarget,
    });

    if (disposed || !enabled || paused) {
      return { scheduled: false, ...prop, reason: !enabled ? 'muted' : paused ? 'paused' : 'disposed' };
    }
    if (!ctx) {
      return { scheduled: false, ...prop, reason: 'locked' };
    }

    const nowMs = getClockMs();
    if (!offlineMode && !checkCoalesceCooldown(`det:${resolvedType}`, nowMs)) {
      return { scheduled: false, ...prop, reason: 'coalesced' };
    }

    const epochAtTrigger = muteEpoch;
    const baseTime = finiteOr(atTime, ctx.currentTime);

    scheduleCue(prop.delaySec, (offsetSec) => {
      if (disposed || !enabled || paused || epochAtTrigger !== muteEpoch || !ctx) return;
      const startTime = offlineMode ? baseTime + offsetSec : ctx.currentTime + offsetSec;
      synthesizeDetonation({
        typeId: resolvedType,
        surface: resolvedSurface,
        yieldScale,
        tier,
        subCount,
        seed,
        distM: prop.distM,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        startTime,
      });
    });

    return { scheduled: true, ...prop };
  }

  function triggerDestruction({
    kind = 'concrete',
    pos,
    cameraPos,
    cameraRight,
    cameraForward,
    cameraTarget,
    intensity = 1.0,
    delaySec = 0.0,
    speedOfSound = false,
    seed = 1,
    atTime,
  } = {}) {
    const resolvedKind = String(kind || 'concrete').toLowerCase();
    const prop = computeAcousticPropagation({
      pos,
      cameraPos: cameraPos || listenerPos,
      cameraRight: cameraRight || listenerRight,
      cameraForward: cameraForward !== undefined ? cameraForward : listenerForward,
      cameraTarget: cameraTarget !== undefined ? cameraTarget : listenerTarget,
    });
    const effectiveDelay = speedOfSound
      ? clamp(finiteOr(delaySec, 0.0) + prop.delaySec, 0.0, MAX_DELAY_SEC)
      : clamp(finiteOr(delaySec, 0.0), 0.0, MAX_DELAY_SEC);

    if (disposed || !enabled || paused) {
      return {
        scheduled: false,
        distM: prop.distM,
        delaySec: effectiveDelay,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        reason: !enabled ? 'muted' : paused ? 'paused' : 'disposed',
      };
    }
    if (!ctx) {
      return {
        scheduled: false,
        distM: prop.distM,
        delaySec: effectiveDelay,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        reason: 'locked',
      };
    }

    const nowMs = getClockMs();
    if (!offlineMode && !checkCoalesceCooldown(`dest:${resolvedKind}`, nowMs)) {
      return {
        scheduled: false,
        distM: prop.distM,
        delaySec: effectiveDelay,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        reason: 'coalesced',
      };
    }

    const epochAtTrigger = muteEpoch;
    const baseTime = finiteOr(atTime, ctx.currentTime);

    scheduleCue(effectiveDelay, (offsetSec) => {
      if (disposed || !enabled || paused || epochAtTrigger !== muteEpoch || !ctx) return;
      const startTime = offlineMode ? baseTime + offsetSec : ctx.currentTime + offsetSec;
      synthesizeDestruction({
        kind: resolvedKind,
        intensity,
        seed,
        distM: prop.distM,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        startTime,
      });
    });

    return {
      scheduled: true,
      distM: prop.distM,
      delaySec: effectiveDelay,
      cutoffHz: prop.cutoffHz,
      pan: prop.pan,
    };
  }

  function triggerThunderBolt({
    distM,
    pan,
    pos,
    cameraPos,
    cameraRight,
    cameraForward,
    cameraTarget,
    intensity = 1.0,
    delaySec,
    seed = 1,
    atTime,
  } = {}) {
    let resolvedDist = Number.isFinite(distM) ? Math.max(0.0, distM) : 280.0;
    let resolvedPan = Number.isFinite(pan) ? clamp(pan, -0.92, 0.92) : 0.0;
    if (pos) {
      const prop = computeAcousticPropagation({
        pos,
        cameraPos: cameraPos || listenerPos,
        cameraRight: cameraRight || listenerRight,
        cameraForward: cameraForward !== undefined ? cameraForward : listenerForward,
        cameraTarget: cameraTarget !== undefined ? cameraTarget : listenerTarget,
      });
      if (!Number.isFinite(distM)) resolvedDist = prop.distM;
      if (!Number.isFinite(pan)) resolvedPan = prop.pan;
    }
    const effectiveDelay = Number.isFinite(delaySec)
      ? clamp(delaySec, 0.0, MAX_DELAY_SEC)
      : clamp(resolvedDist / SPEED_OF_SOUND_MPS, 0.0, MAX_DELAY_SEC);
    const cutoffHz = clamp(
      AIR_CUTOFF_BASE_HZ * Math.exp(-resolvedDist / AIR_ABSORPTION_SCALE_M),
      AIR_CUTOFF_MIN_HZ,
      AIR_CUTOFF_MAX_HZ
    );

    if (disposed || !enabled || paused) {
      return {
        scheduled: false,
        distM: resolvedDist,
        delaySec: effectiveDelay,
        cutoffHz,
        pan: resolvedPan,
        reason: !enabled ? 'muted' : paused ? 'paused' : 'disposed',
      };
    }
    if (!ctx) {
      return {
        scheduled: false,
        distM: resolvedDist,
        delaySec: effectiveDelay,
        cutoffHz,
        pan: resolvedPan,
        reason: 'locked',
      };
    }

    const nowMs = getClockMs();
    if (!offlineMode && !checkCoalesceCooldown('thunder', nowMs)) {
      return {
        scheduled: false,
        distM: resolvedDist,
        delaySec: effectiveDelay,
        cutoffHz,
        pan: resolvedPan,
        reason: 'coalesced',
      };
    }

    const epochAtTrigger = muteEpoch;
    const baseTime = finiteOr(atTime, ctx.currentTime);
    scheduleCue(effectiveDelay, (offsetSec) => {
      if (disposed || !enabled || paused || epochAtTrigger !== muteEpoch || !ctx) return;
      const startTime = offlineMode ? baseTime + offsetSec : ctx.currentTime + offsetSec;
      synthesizeThunderBolt({
        distM: resolvedDist,
        pan: resolvedPan,
        intensity,
        seed,
        startTime,
      });
    });

    return {
      scheduled: true,
      distM: resolvedDist,
      delaySec: effectiveDelay,
      cutoffHz,
      pan: resolvedPan,
    };
  }

  function triggerWaterCascade({
    pos,
    cameraPos,
    cameraRight,
    cameraForward,
    cameraTarget,
    scale = 1.0,
    delaySec,
    seed = 1,
    atTime,
  } = {}) {
    const prop = computeAcousticPropagation({
      pos,
      cameraPos: cameraPos || listenerPos,
      cameraRight: cameraRight || listenerRight,
      cameraForward: cameraForward !== undefined ? cameraForward : listenerForward,
      cameraTarget: cameraTarget !== undefined ? cameraTarget : listenerTarget,
    });
    const effectiveDelay = Number.isFinite(delaySec)
      ? clamp(delaySec, 0.0, MAX_DELAY_SEC)
      : prop.delaySec;

    if (disposed || !enabled || paused) {
      return {
        scheduled: false,
        distM: prop.distM,
        delaySec: effectiveDelay,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        reason: !enabled ? 'muted' : paused ? 'paused' : 'disposed',
      };
    }
    if (!ctx) {
      return {
        scheduled: false,
        distM: prop.distM,
        delaySec: effectiveDelay,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        reason: 'locked',
      };
    }

    const nowMs = getClockMs();
    if (!offlineMode && !checkCoalesceCooldown('water_cascade', nowMs)) {
      return {
        scheduled: false,
        distM: prop.distM,
        delaySec: effectiveDelay,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        reason: 'coalesced',
      };
    }

    const epochAtTrigger = muteEpoch;
    const baseTime = finiteOr(atTime, ctx.currentTime);
    scheduleCue(effectiveDelay, (offsetSec) => {
      if (disposed || !enabled || paused || epochAtTrigger !== muteEpoch || !ctx) return;
      const startTime = offlineMode ? baseTime + offsetSec : ctx.currentTime + offsetSec;
      synthesizeWaterCascade({
        scale,
        seed,
        distM: prop.distM,
        cutoffHz: prop.cutoffHz,
        pan: prop.pan,
        startTime,
      });
    });

    return {
      scheduled: true,
      distM: prop.distM,
      delaySec: effectiveDelay,
      cutoffHz: prop.cutoffHz,
      pan: prop.pan,
    };
  }

  function updateAmbience({ surface = 'sea', stormIntensity = 0.0, windSpeed = 8.0, paused: ambPaused = false } = {}) {
    ambienceState = {
      surface: normalizeSurface(surface),
      stormIntensity: clamp(finiteOr(stormIntensity, 0.0), 0.0, 1.0),
      windSpeed: clamp(finiteOr(windSpeed, 8.0), 0.0, 45.0),
      paused: Boolean(ambPaused),
    };
    if (!disposed && ctx) {
      applyAmbienceTargets(false);
    }
  }

  function setTimeScale(scale) {
    timeScale = clamp(finiteOr(scale, 1.0), 0.1, 2.5);
    if (ctx && !disposed) {
      const now = ctx.currentTime;
      const pScale = getPitchScale();
      for (const voice of activeVoices) {
        for (let i = 0; i < voice.rateSources.length; i++) {
          const item = voice.rateSources[i];
          try {
            item.src.playbackRate.setTargetAtTime(clamp(item.baseRate * pScale, 0.15, 4.0), now, 0.04);
          } catch (_) {
            // ignore stopped source
          }
        }
      }
    }
    return timeScale;
  }

  function setPaused(nextPaused) {
    const target = Boolean(nextPaused);
    if (target === paused) return paused;
    paused = target;
    if (paused) {
      pausePendingTimers();
      if (ctx && masterOutputGain) {
        const now = ctx.currentTime;
        safeRampParamToZero(masterOutputGain.gain, now, 0.02, masterOutputGain.gain.value);
        applyAmbienceTargets(true);
      }
    } else {
      resumePendingTimers();
      if (ctx && masterOutputGain && enabled) {
        const now = ctx.currentTime;
        masterOutputGain.gain.cancelScheduledValues(now);
        masterOutputGain.gain.setValueAtTime(finiteOr(masterOutputGain.gain.value, 0.0), now);
        masterOutputGain.gain.linearRampToValueAtTime(1.0, now + 0.02);
        applyAmbienceTargets(false);
      }
    }
    emitChange();
    return paused;
  }

  function cancelPending() {
    muteEpoch++;
    return cancelAllPendingTimers();
  }

  function onChange(cb) {
    if (typeof cb !== 'function') return () => {};
    subscribers.add(cb);
    return () => {
      subscribers.delete(cb);
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    muteEpoch++;
    cancelAllPendingTimers();

    if (hasWindow && !injectedCtx) {
      window.removeEventListener('storage', handleStorageEvent);
      window.removeEventListener('pointerdown', handleUserGestureRecovery, { capture: true });
      window.removeEventListener('keydown', handleUserGestureRecovery, { capture: true });
    }
    if (hasDocument && !injectedCtx) {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }

    for (const voice of Array.from(activeVoices)) {
      cleanupVoiceNodes(voice);
    }
    destroyAmbienceRig();

    if (ctx) {
      if (!offlineMode && typeof ctx.removeEventListener === 'function') {
        ctx.removeEventListener('statechange', handleContextStateChange);
      }
      safeDisconnect(detonationBus);
      safeDisconnect(destructionBus);
      safeDisconnect(ambienceBus);
      safeDisconnect(previewBus);
      safeDisconnect(masterPreGain);
      safeDisconnect(dcBlocker);
      safeDisconnect(safetyCompressor);
      safeDisconnect(softCeiling);
      safeDisconnect(masterOutputGain);
      if (ownsCtx && !offlineMode && typeof ctx.close === 'function') {
        try {
          const p = ctx.close();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {
          // ignore
        }
      }
      ctx = null;
    }

    subscribers.clear();
  }

  return {
    isEnabled,
    setEnabled,
    toggle,
    unlock,
    setListener,
    triggerDetonation,
    triggerDestruction,
    triggerThunderBolt,
    triggerWaterCascade,
    updateAmbience,
    setTimeScale,
    setPaused,
    cancelPending,
    onChange,
    getState,
    dispose,
  };
}

// ============================================================================
// Pure OfflineAudioContext Verification & PCM-16 WAV Export Helpers
// ============================================================================

export function encodeWavPcm16(audioBuffer) {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const numFrames = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  function writeAscii(offset, text) {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  }

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const s = clamp(finiteOr(channels[ch][i], 0.0), -1.0, 1.0);
      view.setInt16(offset, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
      offset += 2;
    }
  }
  return buffer;
}

export function analyzeRenderedBuffer(audioBuffer, onsetThreshold = 0.004) {
  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  let nanCount = 0;
  let peak = 0.0;
  let sumSqL = 0.0;
  let sumSqR = 0.0;
  let onsetFrame = -1;

  const chL = audioBuffer.getChannelData(0);
  const chR = numChannels > 1 ? audioBuffer.getChannelData(1) : chL;

  for (let i = 0; i < length; i++) {
    const l = chL[i];
    const r = chR[i];
    if (!Number.isFinite(l)) nanCount++;
    if (!Number.isFinite(r)) nanCount++;
    const al = Number.isFinite(l) ? Math.abs(l) : 0;
    const ar = Number.isFinite(r) ? Math.abs(r) : 0;
    const m = al > ar ? al : ar;
    if (m > peak) peak = m;
    if (onsetFrame === -1 && m >= onsetThreshold) onsetFrame = i;
    sumSqL += al * al;
    sumSqR += ar * ar;
  }

  const rmsL = Math.sqrt(sumSqL / Math.max(1, length));
  const rmsR = Math.sqrt(sumSqR / Math.max(1, length));
  const rmsTotal = Math.sqrt(0.5 * (rmsL * rmsL + rmsR * rmsR));
  const peakDb = peak > 1e-9 ? 20.0 * Math.log10(peak) : -Infinity;
  const rmsDb = rmsTotal > 1e-9 ? 20.0 * Math.log10(rmsTotal) : -Infinity;
  const onsetSec = onsetFrame >= 0 ? onsetFrame / sampleRate : null;

  return {
    sampleRate,
    durationSec: length / sampleRate,
    nanCount,
    peak,
    peakDb: Number.isFinite(peakDb) ? Math.round(peakDb * 100) / 100 : -Infinity,
    rmsDb: Number.isFinite(rmsDb) ? Math.round(rmsDb * 100) / 100 : -Infinity,
    rmsL: Math.round(rmsL * 100000) / 100000,
    rmsR: Math.round(rmsR * 100000) / 100000,
    onsetSec: onsetSec !== null ? Math.round(onsetSec * 10000) / 10000 : null,
  };
}

/**
 * Renders a deterministic single-event scenario through OfflineAudioContext
 * and returns the rendered AudioBuffer, PCM-16 WAV ArrayBuffer, and DSP metrics.
 */
export async function renderOfflineVerificationWav({
  mode = 'detonation',
  typeId = 'nuclear',
  kind = 'concrete',
  pos = { x: 0, y: 0, z: 0 },
  cameraPos = { x: 0, y: 0, z: 343 },
  cameraRight = { x: 1, y: 0, z: 0 },
  distM = 280,
  pan = 0.0,
  scale = 1.0,
  surface = 'sea',
  yieldScale = 1.0,
  tier = 1,
  intensity = 1.0,
  stormIntensity = 0.5,
  windSpeed = 16.0,
  durationSec = 3.0,
  sampleRate = 48000,
  muteAtSec = null,
  seed = 42,
} = {}) {
  const OfflineCtor = typeof OfflineAudioContext !== 'undefined'
    ? OfflineAudioContext
    : (typeof window !== 'undefined' ? window.webkitOfflineAudioContext : null);
  if (typeof OfflineCtor !== 'function') {
    throw new Error('OfflineAudioContext is unavailable in this environment');
  }

  const frames = Math.max(128, Math.ceil(durationSec * sampleRate));
  const offlineCtx = new OfflineCtor(2, frames, sampleRate);
  const engine = createShockwaveAudioEngine({
    audioContext: offlineCtx,
    initialEnabled: mode !== 'preview',
    sessionSeed: 0x53484b57,
  });

  if (mode === 'preview') {
    engine.setEnabled(true, { preview: true, persist: false, fromGesture: true, atTime: 0.0 });
  } else if (mode === 'ambience') {
    engine.updateAmbience({ surface, stormIntensity, windSpeed, paused: false });
  } else if (mode === 'destruction') {
    engine.triggerDestruction({ kind, pos, cameraPos, cameraRight, intensity, delaySec: 0.0, seed, atTime: 0.0 });
  } else if (mode === 'thunder') {
    engine.triggerThunderBolt({ distM, pan, intensity, seed, atTime: 0.0 });
  } else if (mode === 'waterCascade') {
    engine.triggerWaterCascade({ pos, cameraPos, cameraRight, scale, seed, atTime: 0.0 });
  } else {
    engine.triggerDetonation({ typeId, pos, cameraPos, cameraRight, surface, yieldScale, tier, seed, atTime: 0.0 });
  }

  if (typeof muteAtSec === 'number' && Number.isFinite(muteAtSec)) {
    engine.setEnabled(false, { persist: false, atTime: muteAtSec });
  }

  const audioBuffer = await offlineCtx.startRendering();
  const metrics = analyzeRenderedBuffer(audioBuffer);
  const wavBuffer = encodeWavPcm16(audioBuffer);
  engine.dispose();
  return { audioBuffer, wavBuffer, metrics };
}

/**
 * Automated comprehensive OfflineAudioContext verification suite covering:
 *  - All 6 warheads + BLEVE + all 4 destruction signatures
 *  - Opt-in preview pulse (-18 dBFS) & Ambience ceiling (<= -26 dBFS)
 *  - Speed-of-sound delay accuracy (dist = 343 m -> ~1.00 s)
 *  - Stereo panning polarity (Right vs Left ear RMS)
 *  - Immediate mute cancellation (0 sound after mute cutoff)
 *  - Peak <= -0.5 dBFS & 0 NaN across worst-case overload stress test
 */
export async function testAcousticSynthesis({ sampleRate = 48000 } = {}) {
  const results = {};

  // 1. Speed-of-sound onset delay test: dist = 343 m -> ~1.00 s
  const sos = await renderOfflineVerificationWav({
    mode: 'detonation',
    typeId: 'nuclear',
    pos: { x: 0, y: 0, z: 0 },
    cameraPos: { x: 0, y: 0, z: 343 },
    durationSec: 2.5,
    sampleRate,
  });
  results.speedOfSound343m = sos.metrics;

  // 2. Stereo pan polarity (Right vs Left)
  const panRight = await renderOfflineVerificationWav({
    mode: 'detonation',
    typeId: 'he',
    pos: { x: 120, y: 0, z: 0 },
    cameraPos: { x: 0, y: 0, z: 80 },
    cameraRight: { x: 1, y: 0, z: 0 },
    durationSec: 1.4,
    sampleRate,
  });
  const panLeft = await renderOfflineVerificationWav({
    mode: 'detonation',
    typeId: 'he',
    pos: { x: -120, y: 0, z: 0 },
    cameraPos: { x: 0, y: 0, z: 80 },
    cameraRight: { x: 1, y: 0, z: 0 },
    durationSec: 1.4,
    sampleRate,
  });
  results.panRight = panRight.metrics;
  results.panLeft = panLeft.metrics;

  // 3. Immediate mute cancellation: dist = 343 m (delay 1.0 s), muted at 0.20 s -> 0 sound
  const muteTest = await renderOfflineVerificationWav({
    mode: 'detonation',
    typeId: 'nuclear',
    pos: { x: 0, y: 0, z: 0 },
    cameraPos: { x: 0, y: 0, z: 343 },
    durationSec: 2.0,
    muteAtSec: 0.2,
    sampleRate,
  });
  results.immediateMuteCancel = muteTest.metrics;

  // 4. All 6 warheads + BLEVE at close-range (peak safety & distinctness)
  const warheads = ['nuclear', 'thermobaric', 'he', 'cluster', 'incendiary', 'focused', 'bleve'];
  results.warheads = {};
  for (let i = 0; i < warheads.length; i++) {
    const id = warheads[i];
    const r = await renderOfflineVerificationWav({
      mode: 'detonation',
      typeId: id,
      pos: { x: 0, y: 0, z: 0 },
      cameraPos: { x: 0, y: 12, z: 60 },
      surface: id === 'bleve' ? 'land' : 'sea',
      durationSec: id === 'nuclear' ? 4.6 : 2.6,
      sampleRate,
      seed: 100 + i,
    });
    results.warheads[id] = r.metrics;
  }

  // 5. All 5 structural destruction kinds (concrete, metal, mast, ship, cookoff)
  const kinds = ['concrete', 'metal', 'mast', 'ship', 'cookoff'];
  results.destruction = {};
  for (let i = 0; i < kinds.length; i++) {
    const k = kinds[i];
    const r = await renderOfflineVerificationWav({
      mode: 'destruction',
      kind: k,
      pos: { x: 20, y: 0, z: -20 },
      cameraPos: { x: 0, y: 15, z: 50 },
      durationSec: k === 'cookoff' ? 3.0 : 1.6,
      sampleRate,
      seed: 200 + i,
    });
    results.destruction[k] = r.metrics;
  }

  // 5b. Forked Lightning ThunderBolt & Baker-Shot Water Cascade
  const thunderRes = await renderOfflineVerificationWav({
    mode: 'thunder',
    distM: 343,
    pan: -0.55,
    durationSec: 4.5,
    sampleRate,
    seed: 310,
  });
  results.thunderBolt343m = thunderRes.metrics;

  const waterCascadeRes = await renderOfflineVerificationWav({
    mode: 'waterCascade',
    pos: { x: 40, y: 0, z: 0 },
    cameraPos: { x: 0, y: 20, z: 120 },
    scale: 1.4,
    durationSec: 4.5,
    sampleRate,
    seed: 320,
  });
  results.waterCascade = waterCascadeRes.metrics;

  // 6. Opt-in preview pulse (~ -18 dBFS) & Storm Ambience (<= -26 dBFS)
  const preview = await renderOfflineVerificationWav({
    mode: 'preview',
    durationSec: 0.25,
    sampleRate,
  });
  results.previewPulse = preview.metrics;

  const ambienceStorm = await renderOfflineVerificationWav({
    mode: 'ambience',
    surface: 'sea',
    stormIntensity: 1.0,
    windSpeed: 30.0,
    durationSec: 1.5,
    sampleRate,
  });
  results.ambienceStorm = ambienceStorm.metrics;

  // 7. Worst-case overload limiter stress test (8 stacked point-blank nuclear blasts)
  const OfflineCtor = typeof OfflineAudioContext !== 'undefined'
    ? OfflineAudioContext
    : window.webkitOfflineAudioContext;
  const stressCtx = new OfflineCtor(2, Math.ceil(1.5 * sampleRate), sampleRate);
  const stressEng = createShockwaveAudioEngine({ audioContext: stressCtx, initialEnabled: true });
  for (let i = 0; i < 8; i++) {
    stressEng.triggerDetonation({
      typeId: i % 2 === 0 ? 'nuclear' : 'thermobaric',
      pos: { x: 0, y: 0, z: 0 },
      cameraPos: { x: 0, y: 2, z: 2 },
      yieldScale: 2.5,
      tier: 2,
      seed: 500 + i,
      atTime: 0.0,
    });
  }
  const stressBuf = await stressCtx.startRendering();
  stressEng.dispose();
  results.overloadStress = analyzeRenderedBuffer(stressBuf);

  // Aggregate pass checks
  const allMetrics = [
    results.speedOfSound343m,
    results.panRight,
    results.panLeft,
    results.immediateMuteCancel,
    ...Object.values(results.warheads),
    ...Object.values(results.destruction),
    results.thunderBolt343m,
    results.waterCascade,
    results.previewPulse,
    results.ambienceStorm,
    results.overloadStress,
  ];
  const totalNaNs = allMetrics.reduce((acc, m) => acc + (m.nanCount || 0), 0);
  const maxPeakDb = Math.max(...allMetrics.map((m) => (Number.isFinite(m.peakDb) ? m.peakDb : -120)));

  const checks = {
    zeroNaN: totalNaNs === 0,
    peakBelowMinusHalfDb: maxPeakDb <= -0.5,
    sosDelayAccurate:
      results.speedOfSound343m.onsetSec !== null &&
      Math.abs(results.speedOfSound343m.onsetSec - 1.0) <= 0.025,
    thunderDelayAccurate:
      results.thunderBolt343m.onsetSec !== null &&
      Math.abs(results.thunderBolt343m.onsetSec - 1.0) <= 0.025,
    thunderPanLeftLouder: results.thunderBolt343m.rmsL > results.thunderBolt343m.rmsR * 1.25,
    waterCascadeAudible: results.waterCascade.peakDb > -24.0 && results.waterCascade.peakDb <= -0.5,
    cookoffAudible: results.destruction.cookoff.peakDb > -24.0 && results.destruction.cookoff.peakDb <= -0.5,
    panRightLouderRight: results.panRight.rmsR > results.panRight.rmsL * 1.4,
    panLeftLouderLeft: results.panLeft.rmsL > results.panLeft.rmsR * 1.4,
    muteCancelsCompletely: results.immediateMuteCancel.peak === 0,
    previewPulseRestrained:
      results.previewPulse.peakDb <= -15.5 && results.previewPulse.peakDb >= -22.5,
    ambienceBelowMinus26Db: results.ambienceStorm.peakDb <= -26.0,
  };

  return {
    pass: Object.values(checks).every(Boolean),
    totalNaNs,
    maxPeakDb: Math.round(maxPeakDb * 100) / 100,
    checks,
    results,
  };
}

// Shockwave Cross-Repo Dynamic Loader for Live Apogee Runtime Bridge
// Deterministic multi-origin resolution (query -> local sibling -> GitHub Pages same-origin
// -> canonical Pages remote -> offline fallback) with strict timeout guard and ZERO unhandled
// promise rejections.

const CANONICAL_APOGEE_BASE = 'https://iddictive.github.io/Apogee/';
const BRIDGE_FILENAME = 'apogee_runtime_bridge.js';

function normalizeBaseUrl(rawBase, version) {
  if (!rawBase || typeof rawBase !== 'string') return null;
  const trimmed = rawBase.trim();
  if (!trimmed) return null;
  try {
    const baseHref = typeof window !== 'undefined' && window.location ? window.location.href : import.meta.url;
    const resolved = new URL(trimmed, baseHref);
    if (!resolved.pathname.endsWith('.js')) {
      if (!resolved.pathname.endsWith('/')) {
        resolved.pathname += '/';
      }
      resolved.pathname += BRIDGE_FILENAME;
    }
    if (version && !resolved.searchParams.has('v')) {
      resolved.searchParams.set('v', String(version));
    }
    return resolved.href;
  } catch {
    return null;
  }
}

function readQueryOverride(paramName) {
  if (typeof window === 'undefined' || !window.location || !window.location.search) return null;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get(paramName);
  } catch {
    return null;
  }
}

function resolveCandidateUrl(relativePath) {
  try {
    return new URL(relativePath, import.meta.url).href;
  } catch {
    return null;
  }
}

function isValidApogeeBridge(mod) {
  return Boolean(
    mod &&
    typeof mod === 'object' &&
    typeof mod.APOGEE_BRIDGE_VERSION === 'string' &&
    typeof mod.createApogeeInboundStrikePool === 'function'
  );
}

function importWithTimeout(url, timeoutMs) {
  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 50 ? timeoutMs : 2600;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Timed out after ${safeTimeout} ms loading ${url}`));
    }, safeTimeout);

    import(/* @vite-ignore */ url)
      .then((mod) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!isValidApogeeBridge(mod)) {
          reject(new Error(`Invalid Apogee runtime bridge contract at ${url}`));
          return;
        }
        resolve(mod);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}

/**
 * Dynamically imports Apogee's live runtime bridge (`apogee_runtime_bridge.js`)
 * in strict deterministic candidate order:
 *   1. `?apogeeBase=...` query param override (if present)
 *   2. Local sibling checkout `../../Apogee/demo/apogee_runtime_bridge.js?v=${version}`
 *   3. Same-origin GitHub Pages sibling `../Apogee/apogee_runtime_bridge.js?v=${version}`
 *   4. Canonical GitHub Pages fallback `https://iddictive.github.io/Apogee/apogee_runtime_bridge.js?v=${version}`
 *
 * Never throws unhandled rejections; returns `{ linked: false, mode: 'offline-fallback', ... }`
 * cleanly when offline or unavailable.
 */
export async function loadApogeeBridge({ version = '27', timeoutMs = 2600 } = {}) {
  const safeVersion = encodeURIComponent(String(version || '27'));
  const candidates = [];
  const seenUrls = new Set();

  const pushCandidate = (mode, url) => {
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    candidates.push({ mode, url });
  };

  // 1. Explicit query parameter override (?apogeeBase=...)
  const queryBase = readQueryOverride('apogeeBase');
  if (queryBase) {
    pushCandidate('query', normalizeBaseUrl(queryBase, safeVersion));
  }

  let parsedBase = null;
  try {
    parsedBase = new URL(import.meta.url);
  } catch {
    parsedBase = null;
  }
  const isGithubPages = Boolean(parsedBase && /\.github\.io$/i.test(parsedBase.hostname));
  const isDemoSubdir = Boolean(parsedBase && /\/demo\//i.test(parsedBase.pathname));

  // 2. Local sibling checkout (e.g. serving /Users/md/05_Repo/ over local HTTP under /demo/)
  if (!isGithubPages || isDemoSubdir) {
    pushCandidate('local-sibling', resolveCandidateUrl(`../../Apogee/demo/${BRIDGE_FILENAME}?v=${safeVersion}`));
  }

  // 3. Same-origin GitHub Pages sibling (https://iddictive.github.io/Shockwave/ -> ../Apogee/)
  pushCandidate('pages-same-origin', resolveCandidateUrl(`../Apogee/${BRIDGE_FILENAME}?v=${safeVersion}`));

  // 4. Canonical GitHub Pages fallback
  pushCandidate('pages-remote', `${CANONICAL_APOGEE_BASE}${BRIDGE_FILENAME}?v=${safeVersion}`);

  const errors = [];
  for (let i = 0; i < candidates.length; i++) {
    const { mode, url } = candidates[i];
    try {
      const bridge = await importWithTimeout(url, timeoutMs);
      return {
        linked: true,
        mode,
        sourceUrl: url,
        bridge,
        version: bridge.APOGEE_BRIDGE_VERSION,
        repo: bridge.APOGEE_BRIDGE_REPO || 'iddictive/Apogee',
        error: null,
      };
    } catch (err) {
      errors.push(`[${mode}] ${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    linked: false,
    mode: 'offline-fallback',
    sourceUrl: null,
    bridge: null,
    version: null,
    repo: null,
    error: errors.join(' | ') || 'No Apogee runtime bridge candidate succeeded',
  };
}

/**
 * Zero-dependency locale bundle resolver for the UI preview pipeline.
 *
 * Vite's staticLocaleBundlesPlugin emits tiered locale bundles at:
 *   /locales/<lang>/core.json
 *   /locales/<lang>/deferred.json
 * Each tiered bundle is a JSON object keyed by namespace name.
 *
 * Older PR branches (before tiered locale bundling) served individual
 * namespace files at /locales/<lang>/<ns>.json. When tiered bundles return
 * HTTP 404 or do not contain a requested namespace, this resolver falls back
 * to /locales/<lang>/<ns>.json.
 *
 * IMPORTANT: Keep this module zero-dependency (never import `playwright`),
 * because `npm run test:node` runs unit tests without installing
 * `scripts/ui-preview/node_modules`.
 */

export const LOCALE_TIERS = ['core', 'deferred'];
export const DEFAULT_LOCALE = 'zh';

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Fetch a JSON object from the preview server.
 * @param {string} url - Absolute URL to fetch.
 * @param {typeof fetch} fetchImpl - Fetch implementation to use.
 * @returns {Promise<{ ok: true, data: Record<string, unknown> } | { ok: false, status: number }>}
 */
async function fetchJsonObject(url, fetchImpl) {
  try {
    const response = await fetchImpl(url);
    if (!response.ok) return { ok: false, status: response.status };
    const data = await response.json();
    if (!isPlainObject(data)) return { ok: false, status: response.status };
    return { ok: true, data };
  } catch {
    return { ok: false, status: 0 };
  }
}

/**
 * Extract unique namespace names from "<ns>:<dotted.key>" locale key strings.
 * @param {Iterable<string>} keys - Namespace-qualified locale keys.
 * @returns {string[]} Deduplicated namespace names in sorted order.
 */
export function collectLocaleNamespaces(keys) {
  const namespaces = new Set();
  for (const nsKey of keys) {
    if (typeof nsKey !== 'string') continue;
    const sep = nsKey.indexOf(':');
    if (sep > 0) namespaces.add(nsKey.slice(0, sep));
  }
  return [...namespaces].sort();
}

/**
 * Create a cached locale resolver bound to a preview server URL.
 * @param {string} baseUrl - Base preview server URL (e.g. "http://127.0.0.1:4173").
 * @param {{ locale?: string, fetchImpl?: typeof fetch }} [options] - Resolver options.
 */
export function createLocaleResolver(baseUrl, options = {}) {
  const locale = options.locale ?? DEFAULT_LOCALE;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  /** @type {Promise<{ loadedTiers: string[], namespaces: Map<string, Record<string, unknown>> }> | null} */
  let tiersPromise = null;
  /** @type {Map<string, Promise<Record<string, unknown> | null>>} */
  const fallbackCache = new Map();

  function loadTiers() {
    if (!tiersPromise) {
      tiersPromise = (async () => {
        const namespaces = new Map();
        const loadedTiers = [];
        const results = await Promise.all(
          LOCALE_TIERS.map(async (tier) => {
            const url = new URL(`/locales/${encodeURIComponent(locale)}/${tier}.json`, baseUrl)
              .href;
            const res = await fetchJsonObject(url, fetchImpl);
            return { tier, res };
          }),
        );
        for (const { tier, res } of results) {
          if (!res.ok) continue;
          loadedTiers.push(tier);
          for (const ns of Object.keys(res.data)) {
            const bundle = res.data[ns];
            if (isPlainObject(bundle)) namespaces.set(ns, bundle);
          }
        }
        return { loadedTiers, namespaces };
      })();
    }
    return tiersPromise;
  }

  /**
   * Load a single namespace object from cached tiered bundles, falling back to
   * /locales/<locale>/<ns>.json when absent from the tiered bundles.
   * @param {string} ns - Locale namespace name.
   * @returns {Promise<Record<string, unknown> | null>}
   */
  async function loadNamespace(ns) {
    if (typeof ns !== 'string' || !ns) return null;
    const { namespaces } = await loadTiers();
    if (namespaces.has(ns)) return namespaces.get(ns);

    if (!fallbackCache.has(ns)) {
      const url = new URL(
        `/locales/${encodeURIComponent(locale)}/${encodeURIComponent(ns)}.json`,
        baseUrl,
      ).href;
      fallbackCache.set(
        ns,
        fetchJsonObject(url, fetchImpl).then((res) => (res.ok ? res.data : null)),
      );
    }
    return fallbackCache.get(ns);
  }

  /**
   * Resolve a namespace-qualified locale key ("<ns>:<dotted.key.path>") to its
   * non-empty string value, or null when missing.
   * @param {string} nsKey - Namespace-qualified locale key.
   * @returns {Promise<string | null>}
   */
  async function resolveLocaleText(nsKey) {
    if (typeof nsKey !== 'string') return null;
    const sep = nsKey.indexOf(':');
    if (sep <= 0) return null;
    const ns = nsKey.slice(0, sep);
    const keyPath = nsKey.slice(sep + 1).split('.');
    const data = await loadNamespace(ns);
    if (!data) return null;
    let node = data;
    for (const key of keyPath) {
      if (!isPlainObject(node) || !Object.hasOwn(node, key)) return null;
      node = node[key];
    }
    return typeof node === 'string' && node.trim() ? node : null;
  }

  /**
   * Preflight check verifying that locale bundle data is reachable from the
   * preview server. When `requiredNamespaces` is provided, every listed
   * namespace must resolve via either tiered bundles or per-namespace fallback.
   * When omitted/empty, at least one tiered bundle (or fallback `app.json`)
   * must be served.
   * @param {Iterable<string>} [requiredNamespaces] - Namespaces needed by variants.
   * @returns {Promise<{ loadedTiers: string[], namespaces: string[] }>}
   */
  async function assertLocaleBundlesReachable(requiredNamespaces = []) {
    const { loadedTiers, namespaces } = await loadTiers();
    const required = [...new Set(requiredNamespaces)].filter(Boolean);

    if (required.length === 0) {
      if (loadedTiers.length > 0 && namespaces.size > 0) {
        return { loadedTiers, namespaces: [...namespaces.keys()].sort() };
      }
      const fallbackApp = await loadNamespace('app');
      if (fallbackApp) {
        return { loadedTiers, namespaces: ['app'] };
      }
      throw new Error(
        `Locale preflight failed: no ${locale} locale bundles are reachable at ${baseUrl} ` +
          `(checked /locales/${locale}/{${LOCALE_TIERS.join(',')}}.json and /locales/${locale}/app.json)`,
      );
    }

    const missing = [];
    for (const ns of required) {
      const data = await loadNamespace(ns);
      if (!data) missing.push(ns);
    }
    if (missing.length > 0) {
      const tierSummary =
        loadedTiers.length > 0
          ? `loaded tiers: [${loadedTiers.join(', ')}]`
          : 'no tiered bundles served';
      throw new Error(
        `Locale preflight failed: missing ${locale} locale namespace(s) [${missing.join(', ')}] at ${baseUrl} ` +
          `(${tierSummary}; checked /locales/${locale}/{${LOCALE_TIERS.join(',')}}.json and /locales/${locale}/<ns>.json)`,
      );
    }

    return { loadedTiers, namespaces: required };
  }

  return {
    loadNamespace,
    resolveLocaleText,
    assertLocaleBundlesReachable,
  };
}

'use strict';

/**
 * Managed proxy configuration cache, URL builder, and undici ProxyAgent pool
 * for the Electron main process.
 *
 * Keeps proxy-config.json in memory after the initial read so outbound fetches
 * never block the main thread with synchronous disk I/O, and reuses a single
 * pooled ProxyAgent keyed by the resolved proxy URL.
 */

const DEFAULT_PROXY_CONFIG = Object.freeze({
  enabled: false,
  type: 'http',
  host: '',
  port: 7890,
});

const ENV_PROXY_KEYS = Object.freeze([
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
]);

/**
 * Assemble a proxy URL from a saved proxy config object.
 * Returns null when proxy is disabled or missing host/port.
 * @param {object | null | undefined} config
 * @returns {string | null}
 */
function buildProxyUrl(config) {
  if (!config || !config.enabled || !config.host || !config.port) {
    return null;
  }
  let auth = '';
  if (config.username) {
    auth = config.password
      ? `${encodeURIComponent(config.username)}:${encodeURIComponent(config.password)}@`
      : `${encodeURIComponent(config.username)}@`;
  }
  const protocol = config.type === 'socks5' ? 'socks5://' : 'http://';
  return `${protocol}${auth}${config.host}:${config.port}`;
}

/**
 * Redact embedded credentials in a proxy URL or error message.
 * @param {string} value
 * @returns {string}
 */
function redactProxyUrl(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\/\/[^@/\s]+@/g, '//***:***@');
}

/**
 * Resolve the active proxy target, checking configured settings before
 * standard environment variables.
 * @param {object | null | undefined} config
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ url: string, source: 'configured' | 'environment' } | null}
 */
function resolveProxyTarget(config, env = process.env) {
  const configuredUrl = buildProxyUrl(config);
  if (configuredUrl) {
    return { url: configuredUrl, source: 'configured' };
  }
  if (env) {
    for (const key of ENV_PROXY_KEYS) {
      const envProxy = env[key];
      if (envProxy) {
        return { url: envProxy, source: 'environment' };
      }
    }
  }
  return null;
}

function safeCloseAgent(agent) {
  if (!agent || typeof agent.close !== 'function') return;
  try {
    const result = agent.close();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // Cleanup must never throw or block shutdown.
  }
}

/**
 * Create a managed proxy config cache and ProxyAgent pool.
 * @param {object} options
 * @param {string} options.configPath
 * @param {object} options.fs
 * @param {new (uri: string) => { close?: () => any }} options.ProxyAgent
 * @param {Record<string, string | undefined>} [options.env]
 * @param {(message: string, err: unknown) => void} [options.onError]
 */
function createProxyDispatcher({
  configPath,
  fs,
  ProxyAgent,
  env = process.env,
  onError = (message, err) => console.error(message, err),
}) {
  let configLoaded = false;
  let cachedConfig = { ...DEFAULT_PROXY_CONFIG };
  let cachedAgent = null;
  let cachedAgentUrl = null;

  function loadProxyConfig() {
    if (!configLoaded) {
      configLoaded = true;
      try {
        if (fs.existsSync(configPath)) {
          const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
          cachedConfig = parsed && typeof parsed === 'object'
            ? { ...parsed }
            : { ...DEFAULT_PROXY_CONFIG };
        } else {
          cachedConfig = { ...DEFAULT_PROXY_CONFIG };
        }
      } catch (e) {
        onError('Failed to load proxy config:', e);
        cachedConfig = { ...DEFAULT_PROXY_CONFIG };
      }
    }
    return { ...cachedConfig };
  }

  function close() {
    const agent = cachedAgent;
    cachedAgent = null;
    cachedAgentUrl = null;
    safeCloseAgent(agent);
  }

  function saveProxyConfig(config) {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    cachedConfig = config && typeof config === 'object'
      ? { ...config }
      : { ...DEFAULT_PROXY_CONFIG };
    configLoaded = true;

    const nextTarget = resolveProxyTarget(cachedConfig, env);
    const nextUrl = nextTarget ? nextTarget.url : null;
    if (cachedAgent && cachedAgentUrl !== nextUrl) {
      close();
    }
  }

  function getFetchDispatcher() {
    const config = loadProxyConfig();
    const target = resolveProxyTarget(config, env);
    if (!target) {
      if (cachedAgent) {
        close();
      }
      return undefined;
    }

    if (cachedAgent && cachedAgentUrl === target.url) {
      return cachedAgent;
    }

    if (cachedAgent) {
      close();
    }

    try {
      const nextAgent = new ProxyAgent(target.url);
      cachedAgent = nextAgent;
      cachedAgentUrl = target.url;
      return nextAgent;
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = redactProxyUrl(rawMessage);
      const label = target.source === 'configured' ? 'configured' : 'environment';
      throw new Error(`Failed to initialize ${label} proxy agent: ${safeMessage}`, { cause: err });
    }
  }

  return {
    loadProxyConfig,
    saveProxyConfig,
    getFetchDispatcher,
    close,
  };
}

module.exports = {
  DEFAULT_PROXY_CONFIG,
  ENV_PROXY_KEYS,
  buildProxyUrl,
  redactProxyUrl,
  resolveProxyTarget,
  createProxyDispatcher,
};

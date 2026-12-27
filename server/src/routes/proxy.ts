import { Router, type RequestHandler } from 'express';
import { getDb } from '../db/connection.js';
import { encrypt, decrypt } from '../services/crypto.js';
import { config } from '../config.js';
import {
  proxyRequest,
  ProxyConfig,
  validateUrl,
  isPrivateOrLoopback,
  clearSocksProxyAgents,
} from '../services/proxyService.js';
import { logger } from '../services/logger.js';
import { bumpSyncRevisions, runInTransaction } from '../services/syncRevisions.js';

function getProxyConfig(): ProxyConfig | null {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('proxy_config') as
      { value: string } | undefined;
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value);
    if (parsed && parsed.enabled && parsed.host && parsed.port) {
      // Decrypt password if encrypted - fail closed on decrypt error
      if (parsed.password_encrypted) {
        parsed.password = decrypt(parsed.password_encrypted, config.encryptionKey);
        delete parsed.password_encrypted;
      }
      return parsed as ProxyConfig;
    }
    return null;
  } catch {
    return null;
  }
}

const router = Router();

// 透传上游与限流相关的响应头，供前端（含直连模式）统一识别 Retry-After 与剩余配额。
const UPSTREAM_RATE_LIMIT_HEADERS = new Set([
  'retry-after',
  'retry-after-ms',
  'x-ratelimit-remaining-requests',
  'x-ratelimit-remaining-tokens',
  'x-ratelimit-reset-requests',
  'x-ratelimit-reset-tokens',
  'x-ratelimit-limit-requests',
  'x-ratelimit-limit-tokens',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-limit',
  'ratelimit-remaining',
  'ratelimit-reset',
  'ratelimit-limit',
  'anthropic-ratelimit-requests-remaining',
  'anthropic-ratelimit-requests-reset',
  'anthropic-ratelimit-input-tokens-remaining',
  'anthropic-ratelimit-input-tokens-reset',
  'anthropic-ratelimit-output-tokens-remaining',
  'anthropic-ratelimit-output-tokens-reset',
  'x-should-retry',
  'etag',
]);

function relayRateLimitHeaders(
  res: import('express').Response,
  headers: Record<string, string> | undefined,
): void {
  if (!headers) return;
  for (const [key, value] of Object.entries(headers)) {
    if (UPSTREAM_RATE_LIMIT_HEADERS.has(key.toLowerCase()) && typeof value === 'string' && value) {
      try {
        res.setHeader(key, value);
      } catch {
        /* ignore invalid header name */
      }
    }
  }
}

// Helper: build API URL handling base already ending in version prefix
function buildApiUrl(baseUrl: string, pathWithVersion: string): string {
  const baseUrlWithSlash = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const versionPrefix = pathWithVersion.split('/')[0] || '';

  try {
    const base = new URL(baseUrlWithSlash);
    const basePath = base.pathname.replace(/\/$/, '');

    // 检测 baseUrl 是否已经以任何版本号结尾（v1, v2, v3, v1beta, v1alpha 等）
    // 这样可以兼容火山引擎（/v3）、OpenAI（/v1）、Gemini（/v1beta）等不同版本号
    const anyVersionPattern = /\/v\d+(?:beta|alpha)?$/;
    const hasVersionInBase = anyVersionPattern.test(basePath);

    if (hasVersionInBase) {
      // baseUrl 已包含版本号，只补全端点路径（去掉版本号部分）
      const endpointPath = pathWithVersion.includes('/')
        ? pathWithVersion.split('/').slice(1).join('/')
        : pathWithVersion;
      return new URL(endpointPath, baseUrlWithSlash).toString();
    }

    if (versionPrefix) {
      if (
        basePath.endsWith(`/${versionPrefix}`) &&
        pathWithVersion.startsWith(`${versionPrefix}/`)
      ) {
        const rest = pathWithVersion.slice(versionPrefix.length + 1);
        return new URL(rest, baseUrlWithSlash).toString();
      }
    }

    return new URL(pathWithVersion, baseUrlWithSlash).toString();
  } catch {
    return `${baseUrlWithSlash}${pathWithVersion}`;
  }
}

// openai-compatible 与前端 buildFinalApiUrl 保持同一补全规则：仅当 baseUrl
// 正好是版本根地址（https://host/v1）时补全 /chat/completions，更长路径视为
// 完整端点保持原样，避免直连与代理请求不同地址。
function completeOpenAiCompatibleUrl(baseUrl: string): string {
  // `/\/+$/` 这类带量词的正则会被 CodeQL 判为对不可控输入的多项式回溯。
  let trimmed = baseUrl;
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);
  try {
    const url = new URL(trimmed);
    const pathname = url.pathname.replace(/\/$/, '');
    if (/^\/v\d+(?:beta|alpha)?$/i.test(pathname)) {
      url.pathname = `${pathname}/chat/completions`;
      return url.toString();
    }
  } catch {
    // 非 URL 形式保持原样，由请求阶段报错。
  }
  return trimmed;
}

function resolveGitHubToken(res: import('express').Response): string | null {
  const db = getDb();
  const tokenRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('github_token') as
    { value: string } | undefined;
  if (!tokenRow?.value) {
    res
      .status(400)
      .json({ error: 'GitHub token not configured', code: 'GITHUB_TOKEN_NOT_CONFIGURED' });
    return null;
  }

  try {
    return decrypt(tokenRow.value, config.encryptionKey);
  } catch {
    res
      .status(500)
      .json({ error: 'Failed to decrypt GitHub token', code: 'GITHUB_TOKEN_DECRYPT_FAILED' });
    return null;
  }
}

function createGitHubSearchHandler(githubPath: string, errorMessage: string): RequestHandler {
  return async (req, res) => {
    try {
      const { query_params } = req.body as { query_params?: Record<string, string> };

      const token = resolveGitHubToken(res);
      if (token === null) return;

      // Accept both URL query parameters and the JSON body form used by the
      // backend search client. Body values win when a key appears in both.
      const searchParams = new URLSearchParams();
      for (const [key, value] of new URL(req.url, 'http://localhost').searchParams) {
        searchParams.set(key, value);
      }
      if (query_params) {
        for (const [key, value] of new URLSearchParams(query_params)) {
          searchParams.set(key, value);
        }
      }
      const queryString = searchParams.toString() ? `?${searchParams.toString()}` : '';
      const targetUrl = `https://api.github.com/${githubPath}${queryString}`;

      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.v3+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GithubStarsManager-Backend',
      };

      const proxyConfig = getProxyConfig();
      const result = await proxyRequest({ url: targetUrl, method: 'GET', headers, proxyConfig });
      relayRateLimitHeaders(res, result.headers);
      res.status(result.status).json(result.data);
    } catch (err) {
      logger.errorFromError('proxy.github.search', errorMessage, err);
      res
        .status(500)
        .json({ error: 'GitHub search proxy failed', code: 'GITHUB_SEARCH_PROXY_FAILED' });
    }
  };
}

// POST /api/proxy/github/search/repositories
// Must be registered before the generic /api/proxy/github/* route: Express
// dispatches to the first matching route, which would otherwise shadow these
// handlers and drop their body.query_params payload.
router.post(
  '/api/proxy/github/search/repositories',
  createGitHubSearchHandler('search/repositories', 'GitHub search repositories proxy error'),
);

// POST /api/proxy/github/*
router.post(/^\/api\/proxy\/github\/(.*)/, async (req, res) => {
  try {
    const rawPath = (req.params as Record<string, string>)[0];
    const githubPath = Array.isArray(rawPath) ? rawPath.join('/') : (rawPath ?? '');

    // Prevent path traversal
    if (typeof githubPath !== 'string' || githubPath.includes('..') || githubPath.includes('\\')) {
      res.status(400).json({ error: 'Invalid target path', code: 'INVALID_TARGET_PATH' });
      return;
    }

    // Read and decrypt GitHub token from settings
    const token = resolveGitHubToken(res);
    if (token === null) return;

    const cleanPath = githubPath.replace(/^\/+/, '');
    const safeSegments = cleanPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const searchParams = new URL(req.url, 'http://localhost').searchParams;
    const safeSearchParams = new URLSearchParams();
    for (const [key, value] of searchParams.entries()) {
      // URLSearchParams already decoded the incoming values; set them raw so
      // toString() performs exactly one round of encoding.
      safeSearchParams.set(key, value);
    }
    const safeQuery = safeSearchParams.toString() ? `?${safeSearchParams.toString()}` : '';

    const targetUrl = `https://api.github.com/${safeSegments}${safeQuery}`;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      res.status(400).json({ error: 'Invalid target path', code: 'INVALID_TARGET_PATH' });
      return;
    }

    if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== 'api.github.com') {
      res.status(400).json({ error: 'Host not allowed', code: 'HOST_NOT_ALLOWED' });
      return;
    }
    validateUrl(targetUrl);

    const body = req.body as {
      method?: string;
      headers?: Record<string, string>;
      body?: string | object;
    };
    const method = body.method || 'GET';

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: body.headers?.Accept || 'application/vnd.github.v3+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'GithubStarsManager-Backend',
    };
    const contentType = body.headers?.['Content-Type'] || body.headers?.['content-type'];
    if (contentType) {
      headers['Content-Type'] = contentType;
    }
    const ifNoneMatch = body.headers?.['If-None-Match'] || body.headers?.['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim()) {
      headers['If-None-Match'] = ifNoneMatch.replace(/[\r\n]+/g, ' ').trim();
    }

    const proxyConfig = getProxyConfig();
    const result = await proxyRequest({
      url: targetUrl,
      method,
      headers,
      body: body.body,
      proxyConfig,
    });
    relayRateLimitHeaders(res, result.headers);
    if (result.status === 304) {
      res.status(304).end();
      return;
    }
    res.status(result.status).json(result.data);
  } catch (err) {
    logger.errorFromError('proxy.github', 'GitHub proxy error', err);
    res.status(500).json({ error: 'GitHub proxy failed', code: 'GITHUB_PROXY_FAILED' });
  }
});

// POST /api/proxy/github-raw
// Proxies requests to gist.githubusercontent.com (or other allowed GitHub raw-content hosts).
// Used for fetching individual gist file content (raw_url) when the gist API marks files as truncated.
router.post('/api/proxy/github-raw', async (req, res) => {
  try {
    const token = resolveGitHubToken(res);
    if (token === null) return;

    const body = req.body as { url?: string; method?: string; headers?: Record<string, string> };
    if (!body.url || typeof body.url !== 'string') {
      res.status(400).json({ error: 'Missing url', code: 'MISSING_URL' });
      return;
    }

    // Whitelist: only allow known GitHub raw-content hosts
    let parsed: URL;
    try {
      parsed = new URL(body.url);
    } catch {
      res.status(400).json({ error: 'Invalid URL format', code: 'INVALID_URL' });
      return;
    }

    if (parsed.protocol !== 'https:') {
      res
        .status(400)
        .json({ error: `Protocol ${parsed.protocol} not allowed`, code: 'PROTOCOL_NOT_ALLOWED' });
      return;
    }

    const allowedHosts = new Set(['gist.githubusercontent.com', 'raw.githubusercontent.com']);
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
      res
        .status(400)
        .json({ error: `Host ${parsed.hostname} not allowed`, code: 'HOST_NOT_ALLOWED' });
      return;
    }
    validateUrl(body.url);

    const method = body.method || 'GET';
    const safeForwardHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(body.headers || {})) {
      const lowerKey = key.toLowerCase();
      if (
        lowerKey === 'authorization' ||
        lowerKey === 'proxy-authorization' ||
        lowerKey === 'host' ||
        lowerKey === 'content-length'
      ) {
        continue;
      }
      safeForwardHeaders[key] = value;
    }

    const headers: Record<string, string> = {
      ...safeForwardHeaders,
      Authorization: `Bearer ${token}`,
      'User-Agent': 'GithubStarsManager-Backend',
      Accept: 'application/vnd.github.v3+json',
    };

    const proxyConfig = getProxyConfig();
    const result = await proxyRequest({
      url: body.url,
      method,
      headers,
      proxyConfig,
      preserveRawResponse: true,
    });

    // Raw content is text/plain, forward as-is (not JSON-wrapped)
    const contentType = String(result.headers['content-type'] || 'text/plain');
    relayRateLimitHeaders(res, result.headers);
    res
      .status(result.status)
      .type(contentType)
      .send(typeof result.data === 'string' ? result.data : JSON.stringify(result.data));
  } catch (err) {
    logger.errorFromError('proxy.github-raw', 'GitHub raw proxy error', err);
    res.status(500).json({ error: 'GitHub raw proxy failed', code: 'GITHUB_RAW_PROXY_FAILED' });
  }
});

function normalizeReasoningEffort(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value === 'minimal' ? 'low' : value;
}

// POST /api/proxy/ai
// Accepts either { configId, body } (lookup from DB) or { config, body } (inline config for one-time requests)
router.post('/api/proxy/ai', async (req, res) => {
  try {
    const db = getDb();
    const {
      configId,
      config: inlineConfig,
      body: requestBody,
    } = req.body as {
      configId?: string;
      config?: {
        apiType?: string;
        baseUrl: string;
        apiKey: string;
        model: string;
        reasoningEffort?: string;
      };
      body: Record<string, unknown>;
    };

    let apiKey: string;
    let apiType: string;
    let baseUrl: string;
    let model: string;
    let reasoningEffort: string | null;

    if (inlineConfig && !configId) {
      // Inline config path (for form tests without a saved config ID)
      apiKey = inlineConfig.apiKey;
      apiType = inlineConfig.apiType || 'openai';
      baseUrl = inlineConfig.baseUrl;
      model = inlineConfig.model;
      reasoningEffort = normalizeReasoningEffort(inlineConfig.reasoningEffort);
      if (!baseUrl || !apiKey || !model) {
        res
          .status(400)
          .json({ error: 'baseUrl, apiKey, and model are required', code: 'INVALID_REQUEST' });
        return;
      }
      // Warn if API key is transmitted over non-HTTPS connection
      try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol !== 'https:' && !isPrivateOrLoopback(parsed.hostname)) {
          logger.warn(
            'proxy.ai',
            `AI API key transmitted over ${parsed.protocol} (not HTTPS). Consider using HTTPS for security.`,
          );
        }
      } catch {
        /* invalid URL, will be caught by validateUrl later */
      }
    } else if (configId) {
      // DB lookup path (for saved configs)
      const aiConfig = db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(configId) as
        Record<string, unknown> | undefined;
      if (!aiConfig) {
        res.status(404).json({ error: 'AI config not found', code: 'AI_CONFIG_NOT_FOUND' });
        return;
      }
      apiKey = decrypt(aiConfig.api_key_encrypted as string, config.encryptionKey);
      apiType = (aiConfig.api_type as string) || 'openai';
      baseUrl = aiConfig.base_url as string;
      model = aiConfig.model as string;
      reasoningEffort = normalizeReasoningEffort(aiConfig.reasoning_effort);
      try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol !== 'https:' && !isPrivateOrLoopback(parsed.hostname)) {
          logger.warn(
            'proxy.ai',
            `AI API key transmitted over ${parsed.protocol} (not HTTPS). Consider using HTTPS for security.`,
          );
        }
      } catch {
        /* invalid URL, will be caught by validateUrl later */
      }
    } else {
      res.status(400).json({ error: 'configId or config required', code: 'CONFIG_ID_REQUIRED' });
      return;
    }

    let targetUrl: string;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    if (
      apiType === 'openai' ||
      apiType === 'openai-responses' ||
      apiType === 'openai-compatible' ||
      apiType === 'deepseek' ||
      apiType === 'mimo'
    ) {
      // openai-compatible 类型与前端使用同一套版本根地址补全规则
      targetUrl =
        apiType === 'openai-compatible'
          ? completeOpenAiCompatibleUrl(baseUrl)
          : buildApiUrl(
              baseUrl,
              apiType === 'openai-responses' ? 'v1/responses' : 'v1/chat/completions',
            );
      headers['Authorization'] = `Bearer ${apiKey}`;
    } else if (apiType === 'claude') {
      targetUrl = buildApiUrl(baseUrl, 'v1/messages');
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      // gemini
      const rawModel = model.trim();
      const modelName = rawModel.startsWith('models/')
        ? rawModel.slice('models/'.length)
        : rawModel;
      const path = `v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
      targetUrl = buildApiUrl(baseUrl, path);
      const urlObj = new URL(targetUrl);
      urlObj.searchParams.set('key', apiKey);
      targetUrl = urlObj.toString();
    }

    // DeepSeek Reasoner does not support the reasoning parameter
    const isDeepSeekReasoner = model.trim() === 'deepseek-reasoner';
    const effectiveRequestBody =
      reasoningEffort &&
      !isDeepSeekReasoner &&
      typeof requestBody === 'object' &&
      requestBody !== null &&
      (apiType === 'openai' ||
        apiType === 'openai-responses' ||
        apiType === 'openai-compatible' ||
        apiType === 'deepseek' ||
        apiType === 'mimo') &&
      !('reasoning' in requestBody)
        ? { ...requestBody, reasoning: { effort: reasoningEffort } }
        : requestBody;

    const timeout = apiType === 'openai-responses' || !!reasoningEffort ? 600000 : 60000;

    // 用户配置的 AI 服务（无论为已保存的 configId 还是测试连接的内联 config）均来自受信任的用户输入，
    // 放行回环/私有网段（如本地 Ollama 127.0.0.1、局域网服务等），支持 HTTP 与 HTTPS。
    const allowPrivate = true;

    const proxyConfig = getProxyConfig();
    const result = await proxyRequest({
      url: targetUrl,
      method: 'POST',
      headers,
      body: effectiveRequestBody,
      timeout,
      proxyConfig,
      allowPrivate,
    });

    relayRateLimitHeaders(res, result.headers);
    res.status(result.status).json(result.data);
  } catch (err) {
    logger.errorFromError('proxy.ai', 'AI proxy error', err);
    res.status(500).json({ error: 'AI proxy failed', code: 'AI_PROXY_FAILED' });
  }
});

// POST /api/proxy/webdav
router.post('/api/proxy/webdav', async (req, res) => {
  try {
    const db = getDb();
    const {
      configId,
      method,
      path,
      body: requestBody,
      headers: extraHeaders,
      inlineUrl,
      inlineUsername,
      inlinePassword,
      timeoutMs,
    } = req.body as {
      configId?: string;
      method: string;
      path: string;
      body?: string;
      headers?: Record<string, string>;
      inlineUrl?: string;
      inlineUsername?: string;
      inlinePassword?: string;
      timeoutMs?: number;
    };

    // path 必须是同源相对路径：否则 `https://dav.example.com` + `@evil.com/x`
    // 会拼出 userinfo 形式的跨主机 URL。
    if (typeof path !== 'string' || !path.startsWith('/')) {
      res.status(400).json({ error: 'path must be an absolute path', code: 'WEBDAV_PATH_INVALID' });
      return;
    }

    const webdavConfig = configId
      ? (db.prepare('SELECT * FROM webdav_configs WHERE id = ?').get(configId) as
          Record<string, unknown> | undefined)
      : undefined;

    let password: string;
    let username: string;
    let baseUrl: string;

    if (webdavConfig) {
      password = decrypt(webdavConfig.password_encrypted as string, config.encryptionKey);
      username = webdavConfig.username as string;
      baseUrl = webdavConfig.url as string;
    } else if (inlineUrl && inlineUsername !== undefined && inlinePassword !== undefined) {
      // 配置尚未同步到后端（例如"测试连接"发生在保存之前）时，使用请求携带的凭据
      baseUrl = inlineUrl;
      username = inlineUsername;
      password = inlinePassword;
    } else if (!configId) {
      // 既没有已保存配置也没有内联凭据：属于请求参数缺失，而非"配置不存在"
      res.status(400).json({ error: 'configId required', code: 'CONFIG_ID_REQUIRED' });
      return;
    } else {
      res.status(404).json({ error: 'WebDAV config not found', code: 'WEBDAV_CONFIG_NOT_FOUND' });
      return;
    }

    // path 恒以 / 开头：拼接前剥掉 baseUrl 的尾斜杠，避免 URL 带尾斜杠的配置
    // （如备份导入）产生 /dav//backup 这样的双斜杠请求，服务器按原样返回
    // href 时前端的多状态体比对会匹配不到目标条目。
    // `/\/+$/` 这类带量词的正则会被 CodeQL 判为对不可控输入的多项式回溯，
    // 与 completeOpenAiCompatibleUrl 一致改用线性扫描。
    let trimmedBaseUrl = baseUrl;
    while (trimmedBaseUrl.endsWith('/')) trimmedBaseUrl = trimmedBaseUrl.slice(0, -1);
    const targetUrl = `${trimmedBaseUrl}${path}`;
    const credentials = Buffer.from(`${username}:${password}`).toString('base64');

    const safeHeaders = { ...(extraHeaders || {}) };
    for (const key of Object.keys(safeHeaders)) {
      if (key.toLowerCase() === 'authorization') {
        delete safeHeaders[key];
      }
    }
    const headers: Record<string, string> = {
      ...safeHeaders,
      Authorization: `Basic ${credentials}`,
    };

    if (method === 'PROPFIND') {
      headers['Content-Type'] = headers['Content-Type'] || 'application/xml';
    }

    const proxyConfig = getProxyConfig();
    // 大文件上传的客户端超时可达 300s，服务端必须不早于客户端超时，
    // 否则代理会先于客户端 abort，上传被服务端单方面掐断。
    const effectiveTimeout =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)
        ? Math.min(Math.max(Math.trunc(timeoutMs), 1000), 300000)
        : 60000;
    const result = await proxyRequest({
      url: targetUrl,
      method,
      headers,
      body: requestBody,
      timeout: effectiveTimeout,
      proxyConfig,
      // 用户自有配置来源的 WebDAV 地址：放行回环/私有网段（局域网 NAS 等）
      allowPrivate: true,
      // PROPFIND 返回 XML、错误返回 HTML：必须原样透传，
      // 否则 res.json() 会二次编码，listFiles() 拿到的 XML 无法解析。
      preserveRawResponse: true,
    });

    relayRateLimitHeaders(res, result.headers);

    // 204/304 不允许带 body；HEAD 的响应体本身为空
    const bodyless = result.status === 204 || result.status === 304 || method === 'HEAD';
    const contentType = result.headers['content-type'];
    if (contentType && !bodyless) {
      res.setHeader('Content-Type', contentType);
    }
    res.status(result.status);
    if (bodyless) {
      res.end();
    } else {
      res.send(typeof result.data === 'string' ? result.data : String(result.data ?? ''));
    }
  } catch (err) {
    logger.errorFromError('proxy.webdav', 'WebDAV proxy error', err);
    res.status(500).json({ error: 'WebDAV proxy failed', code: 'WEBDAV_PROXY_FAILED' });
  }
});

// GET /api/settings/proxy
router.get('/api/settings/proxy', (_req, res) => {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('proxy_config') as
      { value: string } | undefined;
    if (!row?.value) {
      res.json({ enabled: false, type: 'http', host: '', port: 7890 });
      return;
    }
    const parsed = JSON.parse(row.value);
    // Mask password - don't expose encrypted value
    if (parsed.password_encrypted) {
      parsed.hasPassword = true;
    }
    delete parsed.password_encrypted;
    delete parsed.password;
    res.json(parsed);
  } catch {
    res.json({ enabled: false, type: 'http', host: '', port: 7890 });
  }
});

// PUT /api/settings/proxy
router.put('/api/settings/proxy', (req, res) => {
  try {
    const db = getDb();
    const { enabled, type, host, port, username, password } = req.body;
    const passwordProvided = 'password' in req.body;

    const configToStore: Record<string, unknown> = { enabled, type, host, port, username };
    if (passwordProvided && password) {
      // New password provided - encrypt and store
      configToStore.password_encrypted = encrypt(password, config.encryptionKey);
    } else if (passwordProvided && !password) {
      // Explicitly empty password - clear stored secret
      // No password_encrypted field = no password
    } else {
      // Password field omitted - preserve existing encrypted password
      const existing = db
        .prepare('SELECT value FROM settings WHERE key = ?')
        .get('proxy_config') as { value: string } | undefined;
      if (existing?.value) {
        try {
          const parsed = JSON.parse(existing.value);
          if (parsed.password_encrypted) {
            configToStore.password_encrypted = parsed.password_encrypted;
          }
        } catch {
          /* ignore */
        }
      }
    }

    runInTransaction(db, () => {
      const result = db
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run('proxy_config', JSON.stringify(configToStore));
      if (result && result.changes > 0) {
        bumpSyncRevisions(db, 'settings');
      }
    });

    clearSocksProxyAgents();

    res.json({ success: true });
  } catch (err) {
    logger.errorFromError('proxy.settings', 'Failed to save proxy config', err);
    res.status(500).json({ error: 'Failed to save proxy config' });
  }
});

// POST /api/settings/proxy/test
router.post('/api/settings/proxy/test', async (req, res) => {
  try {
    const { host, port, type, username, password } = req.body;
    if (!host || !port) {
      res.json({ success: false, error: 'Host and port are required' });
      return;
    }

    const net = await import('node:net');
    type NetSocket = import('node:net').Socket;

    const connectToProxy = (): Promise<NetSocket> =>
      new Promise((resolve, reject) => {
        const socket = new net.Socket();
        socket.setTimeout(5000);
        socket.on('connect', () => resolve(socket));
        socket.on('timeout', () => {
          socket.destroy();
          reject(new Error('Connection timeout'));
        });
        socket.on('error', (err: Error) => reject(err));
        // codeql[js/request-forgery] 目标是用户在设置中自填的自有代理服务器，按业务必须支持内网/回环地址。
        socket.connect(port, host);
      });

    let result: { success: boolean; error?: string };

    if (type === 'socks5') {
      // SOCKS5 protocol handshake test
      try {
        const socket = await connectToProxy();
        result = await new Promise((resolve) => {
          // Step 1: Send SOCKS5 greeting (version 5, 1 method, no-auth)
          const greeting = username
            ? Buffer.from([0x05, 0x02, 0x00, 0x02]) // no-auth + username/password
            : Buffer.from([0x05, 0x01, 0x00]); // no-auth only

          socket.setTimeout(5000);
          socket.write(greeting);

          let step = 0;
          socket.on('data', (data: Buffer) => {
            if (step === 0) {
              // Step 2: Server selects auth method
              if (data[0] !== 0x05) {
                socket.destroy();
                resolve({ success: false, error: `Invalid SOCKS5 version: ${data[0]}` });
                return;
              }
              if (data[1] === 0xff) {
                socket.destroy();
                resolve({ success: false, error: 'SOCKS5 server: no acceptable auth method' });
                return;
              }
              if (data[1] === 0x02 && username && password) {
                // Username/password auth
                step = 1;
                const userBuf = Buffer.from(username, 'utf8');
                const passBuf = Buffer.from(password, 'utf8');
                const authReq = Buffer.alloc(3 + userBuf.length + passBuf.length);
                authReq[0] = 0x01; // auth version
                authReq[1] = userBuf.length;
                userBuf.copy(authReq, 2);
                authReq[2 + userBuf.length] = passBuf.length;
                passBuf.copy(authReq, 3 + userBuf.length);
                socket.write(authReq);
              } else {
                // No-auth accepted, test passed
                socket.destroy();
                resolve({ success: true });
              }
            } else if (step === 1) {
              // Step 3: Auth response
              socket.destroy();
              if (data[0] === 0x01 && data[1] === 0x00) {
                resolve({ success: true });
              } else {
                resolve({ success: false, error: 'SOCKS5 authentication failed' });
              }
            }
          });

          socket.on('timeout', () => {
            socket.destroy();
            resolve({ success: false, error: 'SOCKS5 handshake timeout' });
          });
          socket.on('error', (err: Error) => {
            resolve({ success: false, error: err.message });
          });
        });
      } catch (err) {
        result = {
          success: false,
          error: err instanceof Error ? err.message : 'Connection failed',
        };
      }
    } else {
      // HTTP proxy: send CONNECT request to verify it's a working proxy
      try {
        const socket = await connectToProxy();
        result = await new Promise((resolve) => {
          socket.setTimeout(5000);
          const authHeader =
            username && password
              ? `Proxy-Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}\r\n`
              : '';
          const connectReq = `CONNECT httpbin.org:443 HTTP/1.1\r\nHost: httpbin.org:443\r\n${authHeader}\r\n`;
          socket.write(connectReq);

          let responseData = '';
          socket.on('data', (data: Buffer) => {
            responseData += data.toString();
            // Wait for end of HTTP headers
            if (responseData.includes('\r\n\r\n')) {
              socket.destroy();
              if (responseData.includes('200')) {
                resolve({ success: true });
              } else if (responseData.includes('407')) {
                resolve({ success: false, error: 'Proxy authentication required' });
              } else {
                const statusLine = responseData.split('\r\n')[0] || 'Unknown';
                resolve({ success: false, error: `Proxy rejected CONNECT: ${statusLine}` });
              }
            }
          });

          socket.on('timeout', () => {
            socket.destroy();
            resolve({ success: false, error: 'HTTP proxy handshake timeout' });
          });
          socket.on('error', (err: Error) => {
            resolve({ success: false, error: err.message });
          });
        });
      } catch (err) {
        result = {
          success: false,
          error: err instanceof Error ? err.message : 'Connection failed',
        };
      }
    }

    res.json(result);
  } catch (err) {
    res.json({ success: false, error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// --- RPC Download endpoints ---

// aria2 RPC 的 host/port 直接拼进 `http://${host}:${port}/jsonrpc`。host 中出现
// 路径分隔、查询、锚点、userinfo、百分号编码或空白字符都会改变 URL 的解析结构
// （如 `1.2.3.4/#x`、`a%2fb@`），一律拒绝；其余字符（含 IDN 主机名、IPv6）保持
// 放行（裸 IPv6 在构造 URL 时自动补方括号），端口必须是 1-65535 的整数。
function isSafeRpcHost(host: unknown): boolean {
  return typeof host === 'string' && host.length > 0 && !/[/\\?#@%\s]/.test(host);
}

function isSafeRpcPort(port: unknown): boolean {
  if (typeof port === 'number') return Number.isInteger(port) && port >= 1 && port <= 65535;
  if (typeof port === 'string') {
    if (!/^\d+$/.test(port)) return false;
    const n = Number(port);
    return n >= 1 && n <= 65535;
  }
  return false;
}

function normalizeRpcHost(host: unknown): string | null {
  if (typeof host !== 'string') return null;
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    return inner || null;
  }
  return trimmed;
}

function normalizeRpcPort(port: unknown): number | null {
  if (typeof port === 'number') {
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  }
  if (typeof port === 'string') {
    const trimmed = port.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return n >= 1 && n <= 65535 ? n : null;
  }
  return null;
}

function isSameRpcTarget(hostA: unknown, portA: unknown, hostB: unknown, portB: unknown): boolean {
  const normHostA = normalizeRpcHost(hostA);
  const normHostB = normalizeRpcHost(hostB);
  const normPortA = normalizeRpcPort(portA);
  const normPortB = normalizeRpcPort(portB);
  return (
    normHostA !== null && normHostA === normHostB && normPortA !== null && normPortA === normPortB
  );
}

// URL 标准要求 IPv6 主机使用方括号：把裸 IPv6（如 `::1`）规范化为 `[::1]`，
// 已带方括号或普通主机名/IPv4 原样返回。测试连接与下载两条路径共用。
function buildRpcUrl(host: string, port: number | string): string {
  const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${hostPart}:${port}/jsonrpc`;
}

function invalidRpcTarget(res: import('express').Response): void {
  res.status(400).json({
    success: false,
    error: 'Invalid RPC host or port',
    code: 'INVALID_RPC_TARGET',
    errorCode: 'invalid_target',
  });
}

function classifyAria2RpcError(
  message: string | undefined,
  httpStatus?: number,
): { errorCode: string; errorDetail?: string } {
  const normalized = (message || '').toLowerCase();
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    normalized.includes('unauthorized') ||
    normalized.includes('invalid secret') ||
    normalized.includes('auth')
  ) {
    return { errorCode: 'auth_failed', ...(message ? { errorDetail: message } : {}) };
  }
  if (httpStatus && httpStatus >= 400) {
    return { errorCode: 'aria2_http_error', ...(message ? { errorDetail: message } : {}) };
  }
  return { errorCode: 'aria2_rpc_error', ...(message ? { errorDetail: message } : {}) };
}

function getRpcDownloadConfig(): { host: string; port: number; secret: string } | null {
  try {
    const db = getDb();
    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('rpc_download_config') as { value: string } | undefined;
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value);
    if (parsed && parsed.enabled && parsed.host && parsed.port) {
      // 存量配置可能写入于入库校验之前：读取时同样校验（fail-closed，非法即视为未配置）
      if (!isSafeRpcHost(parsed.host) || !isSafeRpcPort(parsed.port)) {
        logger.warn(
          'rpc.config',
          'Stored rpc_download_config has invalid host/port; treating as unconfigured',
        );
        return null;
      }
      let secret = '';
      if (parsed.secret_encrypted) {
        secret = decrypt(parsed.secret_encrypted, config.encryptionKey);
      }
      return { host: parsed.host, port: parsed.port, secret };
    }
    return null;
  } catch {
    return null;
  }
}

// GET /api/settings/rpc-download
router.get('/api/settings/rpc-download', (_req, res) => {
  try {
    const db = getDb();
    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('rpc_download_config') as { value: string } | undefined;
    if (!row?.value) {
      res.json({ enabled: false, host: '', port: 6800 });
      return;
    }
    const parsed = JSON.parse(row.value);
    if (parsed.secret_encrypted) {
      parsed.hasSecret = true;
    }
    delete parsed.secret_encrypted;
    delete parsed.secret;
    res.json(parsed);
  } catch {
    res.json({ enabled: false, host: '', port: 6800 });
  }
});

// PUT /api/settings/rpc-download
router.put('/api/settings/rpc-download', (req, res) => {
  try {
    const db = getDb();
    const { enabled, host, port, secret } = req.body;
    const secretProvided = 'secret' in req.body;

    // 空字符串沿用原有行为（未配置时允许空串）；其余任何值都要求先通过字符串
    // 类型与 URL 结构字符校验，防止数字 0 等非字符串值绕过（`host &&` 的假值陷阱）。
    if (host !== undefined && host !== '' && !isSafeRpcHost(host)) {
      invalidRpcTarget(res);
      return;
    }
    if (port !== undefined && port !== '' && !isSafeRpcPort(port)) {
      invalidRpcTarget(res);
      return;
    }

    const configToStore: Record<string, unknown> = { enabled, host, port };
    if (secretProvided && secret) {
      configToStore.secret_encrypted = encrypt(secret, config.encryptionKey);
    } else if (secretProvided && !secret) {
      // Explicitly empty secret - clear stored secret
    } else {
      // Secret field omitted - preserve existing encrypted secret only if target host/port is unchanged
      const existing = db
        .prepare('SELECT value FROM settings WHERE key = ?')
        .get('rpc_download_config') as { value: string } | undefined;
      if (existing?.value) {
        try {
          const parsed = JSON.parse(existing.value);
          if (parsed.secret_encrypted && isSameRpcTarget(host, port, parsed.host, parsed.port)) {
            configToStore.secret_encrypted = parsed.secret_encrypted;
          }
        } catch {
          /* ignore */
        }
      }
    }

    runInTransaction(db, () => {
      const result = db
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run('rpc_download_config', JSON.stringify(configToStore));
      if (result && result.changes > 0) {
        bumpSyncRevisions(db, 'settings');
      }
    });

    res.json({ success: true });
  } catch (err) {
    logger.errorFromError('rpc.settings', 'Failed to save RPC download config', err);
    res.status(500).json({ error: 'Failed to save RPC download config' });
  }
});

// Helper: fetch with timeout using AbortController (compatible with older Node)
async function fetchWithTimeout(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = 5000, ...fetchInit } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // codeql[js/request-forgery] 目标是用户配置的自有 aria2 RPC（典型为内网 NAS），按业务必须支持 http 内网地址；host/port 已做 URL 结构字符校验。
    return await fetch(url, { ...fetchInit, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// POST /api/settings/rpc-download/test
router.post('/api/settings/rpc-download/test', async (req, res) => {
  const { host, port, secret: requestSecret } = req.body;
  if (!host || !port) {
    res.json({
      success: false,
      error: 'Host and port are required',
      errorCode: 'not_configured',
    });
    return;
  }
  // host/port 直接拼进 jsonrpc URL，先挡掉能改变 URL 解析结构的字符
  if (!isSafeRpcHost(host) || !isSafeRpcPort(port)) {
    invalidRpcTarget(res);
    return;
  }

  // Fall back to stored secret only when field is omitted and target host/port matches stored config
  const secretProvided = Object.hasOwn(req.body, 'secret');
  let secret = secretProvided ? requestSecret : undefined;
  if (!secretProvided) {
    const stored = getRpcDownloadConfig();
    if (stored && stored.secret && isSameRpcTarget(host, port, stored.host, stored.port)) {
      secret = stored.secret;
    }
  }

  const target = `${host}:${port}`;

  try {
    const rpcUrl = buildRpcUrl(host, port);
    const params = secret ? [`token:${secret}`] : [];

    logger.info('rpc.test', `Testing connection to ${target}`);

    const response = await fetchWithTimeout(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'test',
        method: 'aria2.getVersion',
        params,
      }),
      timeoutMs: 5000,
    });

    if (!response.ok) {
      let rpcErrMsg: string | undefined;
      try {
        const errBody = (await response.json()) as { error?: { message?: string } };
        rpcErrMsg = errBody?.error?.message;
      } catch {
        /* ignore non-JSON body */
      }
      const classified = classifyAria2RpcError(rpcErrMsg, response.status);
      logger.warn('rpc.test', `aria2 returned HTTP ${response.status}`);
      res.json({
        success: false,
        error: rpcErrMsg || `aria2 returned HTTP ${response.status}`,
        errorCode: classified.errorCode,
        ...(classified.errorDetail ? { errorDetail: classified.errorDetail } : {}),
        target,
        httpStatus: response.status,
      });
      return;
    }

    const data = (await response.json()) as Record<string, unknown>;
    if (data.error) {
      const error = data.error as { message?: string };
      const classified = classifyAria2RpcError(error.message);
      logger.warn('rpc.test', 'aria2 RPC error', error);
      res.json({
        success: false,
        error: error.message || 'RPC error',
        errorCode: classified.errorCode,
        ...(classified.errorDetail ? { errorDetail: classified.errorDetail } : {}),
        target,
      });
      return;
    }
    const result = data.result as Record<string, unknown> | undefined;
    logger.info('rpc.test', `Connected to aria2 v${result?.version || 'unknown'}`);
    res.json({
      success: true,
      version: result?.version || 'unknown',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Connection failed';
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const isConnRefused =
      message.includes('ECONNREFUSED') ||
      message.includes('fetch failed') ||
      message.includes('ENOTFOUND') ||
      message.includes('EHOSTUNREACH');
    const errorCode = isAbort ? 'timeout' : isConnRefused ? 'service_unreachable' : 'unknown';
    const errorMsg = isAbort
      ? `Connection timeout (${target})`
      : isConnRefused
        ? 'RPC service not running'
        : message;
    logger.errorFromError('rpc.test', `Test connection failed: ${errorMsg}`, err, { host, port });
    res.json({
      success: false,
      error: errorMsg,
      errorCode,
      errorDetail: message,
      target,
    });
  }
});

function sanitizeRpcFilename(
  raw: unknown,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Invalid filename: must be a string' };
  }
  if (/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(raw) || raw.includes('..')) {
    return { ok: false, error: 'Invalid filename: path traversal is not allowed' };
  }
  const sanitized = raw
    // eslint-disable-next-line no-control-regex -- intentionally strip ASCII control characters
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_')
    .trim();
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    return { ok: true, value: undefined };
  }
  return { ok: true, value: sanitized };
}

// POST /api/download/rpc
router.post('/api/download/rpc', async (req, res) => {
  const rpcConfig = getRpcDownloadConfig();
  if (!rpcConfig) {
    res.status(400).json({
      success: false,
      error: 'RPC download not configured or disabled',
      errorCode: 'not_configured',
    });
    return;
  }

  const target = `${rpcConfig.host}:${rpcConfig.port}`;

  try {
    const { url, filename } = req.body;
    if (!url) {
      res.status(400).json({
        success: false,
        error: 'URL is required',
        errorCode: 'invalid_url',
      });
      return;
    }

    const sanitizedFilenameResult = sanitizeRpcFilename(filename);
    if (!sanitizedFilenameResult.ok) {
      res.status(400).json({
        success: false,
        error: sanitizedFilenameResult.error,
        errorCode: 'invalid_filename',
      });
      return;
    }
    const safeFilename = sanitizedFilenameResult.value;

    // SSRF protection: validate the download URL (allow user-owned private/loopback targets)
    try {
      validateUrl(url, { allowPrivate: true });
    } catch (e) {
      const detail = e instanceof Error ? e.message : 'Invalid URL';
      res.status(400).json({
        success: false,
        error: detail,
        errorCode: 'invalid_url',
        errorDetail: detail,
      });
      return;
    }

    const rpcUrl = buildRpcUrl(rpcConfig.host, rpcConfig.port);
    const params: unknown[] = rpcConfig.secret ? [`token:${rpcConfig.secret}`, [url]] : [[url]];
    if (safeFilename) {
      params.push({ out: safeFilename });
    }

    logger.info('rpc.download', `Sending to aria2: ${safeFilename || url}`);

    const response = await fetchWithTimeout(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'download',
        method: 'aria2.addUri',
        params,
      }),
      timeoutMs: 10000,
    });

    if (!response.ok) {
      let rpcErrMsg: string | undefined;
      try {
        const errBody = (await response.json()) as { error?: { message?: string } };
        rpcErrMsg = errBody?.error?.message;
      } catch {
        /* ignore non-JSON body */
      }
      const classified = classifyAria2RpcError(rpcErrMsg, response.status);
      logger.warn('rpc.download', `aria2 returned HTTP ${response.status}`);
      res.json({
        success: false,
        error: rpcErrMsg || `aria2 returned HTTP ${response.status}`,
        errorCode: classified.errorCode,
        ...(classified.errorDetail ? { errorDetail: classified.errorDetail } : {}),
        target,
        httpStatus: response.status,
      });
      return;
    }

    const data = (await response.json()) as Record<string, unknown>;
    if (data.error) {
      const error = data.error as { message?: string };
      const classified = classifyAria2RpcError(error.message);
      logger.warn('rpc.download', 'aria2 RPC error', error);
      res.json({
        success: false,
        error: error.message || 'RPC error',
        errorCode: classified.errorCode,
        ...(classified.errorDetail ? { errorDetail: classified.errorDetail } : {}),
        target,
      });
      return;
    }
    logger.info('rpc.download', `Download queued, GID: ${data.result}`);
    res.json({ success: true, gid: data.result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Connection failed';
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const isConnRefused =
      message.includes('ECONNREFUSED') ||
      message.includes('fetch failed') ||
      message.includes('ENOTFOUND') ||
      message.includes('EHOSTUNREACH');
    const errorCode = isAbort ? 'timeout' : isConnRefused ? 'service_unreachable' : 'unknown';
    const errorMsg = isAbort
      ? `Connection timeout (${target})`
      : isConnRefused
        ? 'RPC service not running'
        : message;
    logger.errorFromError('rpc.download', `Download failed: ${errorMsg}`, err);
    res.json({
      success: false,
      error: errorMsg,
      errorCode,
      errorDetail: message,
      target,
    });
  }
});

export default router;

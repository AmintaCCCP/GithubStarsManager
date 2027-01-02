import { translateBackendError } from '../utils/backendErrors';
import { normalizeBackendUrl } from '../utils/backendUrl';
import { logger } from './logger';
import { getProfileHeader, isDefaultProfile } from './profileStorage';
import { setBackendAvailability, setBackendProbed } from './scrapeSupport';

import {
  Repository,
  Release,
  AIConfig,
  WebDAVConfig,
  EmbeddingConfig,
  VectorSearchConfig,
} from '../types';
import { useAppStore } from '../store/useAppStore';
import { isReadmeCandidateItem, type GitHubReadmeCandidateItem } from '../utils/readmeVariants';

export type SyncSlice =
  'repos' | 'releases' | 'ai' | 'webdav' | 'embedding' | 'vectorSearch' | 'settings';

export type SyncRevisions = Record<SyncSlice, number>;

export type SyncRevisionsResult =
  | { status: 'ok'; revisions: SyncRevisions; etag: string | null }
  | { status: 'not_modified'; etag: string | null }
  | { status: 'unsupported' };

interface GitHubContentResponse {
  content?: string;
  encoding?: string;
}

interface GitHubTreeResponse {
  tree?: GitHubReadmeCandidateItem[];
  truncated?: boolean;
}

const BACKEND_URL_STORAGE_KEY = 'github-stars-manager-backend-url';

const JSON_ARRAY_SETTING_KEYS = new Set([
  'hiddenDefaultCategoryIds',
  'categoryOrder',
  'customCategories',
  'assetFilters',
]);
const JSON_OBJECT_SETTING_KEYS = new Set(['releaseSourceSettings', 'defaultCategoryOverrides']);

/**
 * Parse a SQLite TEXT setting back into an object or array.
 * Typed values and malformed JSON are returned unchanged.
 */
const parseJsonSetting = (value: unknown, expect: 'object' | 'array'): unknown => {
  if (typeof value !== 'string') return value;
  try {
    const parsed = JSON.parse(value);
    if (expect === 'array' && Array.isArray(parsed)) return parsed;
    if (
      expect === 'object' &&
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed)
    ) {
      return parsed;
    }
  } catch {
    return value;
  }
  return value;
};

/**
 * Hydrate backend settings whose object/array values were stored as JSON TEXT.
 */
const hydrateBackendSettings = (settings: Record<string, unknown>): Record<string, unknown> => {
  const next = { ...settings };
  for (const key of JSON_ARRAY_SETTING_KEYS) {
    if (key in next) next[key] = parseJsonSetting(next[key], 'array');
  }
  for (const key of JSON_OBJECT_SETTING_KEYS) {
    if (key in next) next[key] = parseJsonSetting(next[key], 'object');
  }
  if (typeof next.collapsedSidebarCategoryCount === 'string') {
    const parsed = Number(next.collapsedSidebarCategoryCount);
    if (Number.isFinite(parsed) && parsed >= 1) next.collapsedSidebarCategoryCount = parsed;
  }
  return next;
};

/**
 * 共享 helper：构造后端 API 鉴权头（fullstack Web 模式下 API_SECRET 的
 * `Authorization: Bearer ...`）。服务端 `authMiddleware` 对所有 `/api/*`
 * （除 health）要求该头，直接 `fetch(backendUrl/...)` 的传输层必须复用它，
 * 否则在配置 API_SECRET 时一律 401。
 */
export const getBackendAuthHeaders = (): Record<string, string> => {
  let secret = '';
  try {
    secret = useAppStore.getState().backendApiSecret || '';
  } catch {
    secret = '';
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...getProfileHeader(),
  };
  if (secret) {
    headers['Authorization'] = `Bearer ${secret}`;
  }
  return headers;
};

export interface BackendInitOptions {
  allowAutoDetect?: boolean;
}

const isBackendAutoDetectEnabled = (): boolean =>
  import.meta.env?.VITE_BACKEND_AUTO_DETECT === 'true';

const readStoredBackendUrl = (): string | null => {
  try {
    return normalizeBackendUrl(localStorage.getItem(BACKEND_URL_STORAGE_KEY) || '');
  } catch {
    return null;
  }
};

class BackendAdapter {
  private _backendUrl: string | null = null;
  private _authRequired = true;
  private _profilesSupported = false;
  private _profilesUnsupportedWarning = false;
  private _availabilityListeners = new Set<() => void>();
  private _beforeInitHook: (() => Promise<void>) | null = null;

  registerBeforeInitHook(fn: () => Promise<void>): void {
    this._beforeInitHook = fn;
  }

  /**
   * 订阅可用性结论变化（init 探测结束或可用性翻转时触发）。返回取消订阅
   * 函数，供 useSyncExternalStore 等 UI 侧响应式使用。
   */
  subscribeAvailability(listener: () => void): () => void {
    this._availabilityListeners.add(listener);
    return () => this._availabilityListeners.delete(listener);
  }

  private commitBackendUrl(url: string | null): void {
    if (this._backendUrl === url) return;
    this._backendUrl = url;
    setBackendAvailability(url !== null);
  }

  async init(preferredUrl?: string, options?: BackendInitOptions): Promise<void> {
    if (this._beforeInitHook) {
      try {
        await this._beforeInitHook();
      } catch {
        // Ignore hook errors so init can proceed
      }
    }
    try {
      const configuredUrl = preferredUrl
        ? normalizeBackendUrl(preferredUrl)
        : readStoredBackendUrl();
      const shouldAutoDetect = options?.allowAutoDetect === true || isBackendAutoDetectEnabled();
      // Same-origin probing only makes sense when the UI itself is served over
      // HTTP(S) (nginx fullstack image / vite dev server) AND auto-detection is
      // explicitly opted in. The desktop client loads from `file://`, where
      // `${origin}/api` becomes `file:///api`, and local-only browser launches
      // should not emit noisy `/api/health` 404/connection errors on startup.
      const sameOriginApiUrl = (() => {
        const { protocol, origin } = window.location;
        return protocol === 'http:' || protocol === 'https:' ? `${origin}/api` : null;
      })();
      const urls: string[] = [];
      if (preferredUrl) {
        if (configuredUrl) urls.push(configuredUrl);
      } else if (configuredUrl) {
        urls.push(configuredUrl);
      } else if (shouldAutoDetect) {
        if (sameOriginApiUrl) urls.push(sameOriginApiUrl);
        if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
          const localhostApiUrl = 'http://localhost:3000/api';
          if (!urls.includes(localhostApiUrl)) {
            urls.push(localhostApiUrl);
          }
        }
      }

      for (const baseUrl of urls) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        try {
          // redirect: 'error' — a 307/308 must never bounce the probe (or any
          // later authenticated request) to a different, possibly plaintext,
          // destination.
          const res = await fetch(`${baseUrl}/health`, {
            signal: controller.signal,
            redirect: 'error',
          });

          if (res.ok) {
            const data = await res.json();
            if (data.status === 'ok') {
              const supportsProfiles = data.profilesSupported === true;
              if (!isDefaultProfile() && !supportsProfiles) {
                // Old backend server does not support X-GSM-Profile isolation.
                // Refuse connection to stay local-only and never push isFullSync: true
                // into the default account's server database.
                this._profilesSupported = false;
                this._profilesUnsupportedWarning = true;
                this.commitBackendUrl(null);
                logger.warn(
                  'backendAdapter',
                  'Backend does not support multi-account profiles; staying local-only for non-default profile',
                  { url: baseUrl },
                );
                return;
              }
              this._authRequired = data.authRequired !== false;
              this._profilesSupported = supportsProfiles;
              this._profilesUnsupportedWarning = false;
              // In-memory commit only. Persistence is an explicit caller
              // decision (rememberActiveUrl) after its own auth checks, so a
              // candidate that later fails authentication is never remembered.
              this.commitBackendUrl(baseUrl);
              logger.info('backendAdapter', 'Backend connected', {
                url: baseUrl,
                profilesSupported: supportsProfiles,
              });
              return;
            }
          }
        } catch {
          // Try next URL
        } finally {
          clearTimeout(timeoutId);
        }
      }

      this._authRequired = true;
      this._profilesSupported = false;
      this._profilesUnsupportedWarning = false;
      this.commitBackendUrl(null);
      logger.info('backendAdapter', 'Backend not available, using local-only mode');
    } catch {
      this._authRequired = true;
      this._profilesSupported = false;
      this._profilesUnsupportedWarning = false;
      this.commitBackendUrl(null);
      logger.info('backendAdapter', 'Backend not available, using local-only mode');
    } finally {
      // 探测结束：标记结论已落定并通知订阅者。即使可用性没有翻转
      // （如纯浏览器模式保持 null），订阅方也需要重新取值。
      setBackendProbed();
      for (const listener of this._availabilityListeners) listener();
    }
  }

  get isAvailable(): boolean {
    return this._backendUrl !== null;
  }

  get authRequired(): boolean {
    return this._authRequired;
  }

  get profilesSupported(): boolean {
    return this._profilesSupported;
  }

  get profilesUnsupportedWarning(): boolean {
    return this._profilesUnsupportedWarning;
  }

  get backendUrl(): string | null {
    return this._backendUrl;
  }

  /** 供直接 fetch 后端路由的传输层复用（公开版 getAuthHeaders）。 */
  get backendAuthHeaders(): Record<string, string> {
    return getBackendAuthHeaders();
  }

  get configuredUrl(): string | null {
    return this._backendUrl || readStoredBackendUrl();
  }

  /**
   * Persist the active backend URL (the same storage the login screen prefills
   * from). Call only after caller-side checks — auth, session restore — have
   * fully succeeded; init() itself never persists candidate URLs.
   */
  rememberActiveUrl(): void {
    if (!this._backendUrl) return;
    try {
      localStorage.setItem(BACKEND_URL_STORAGE_KEY, this._backendUrl);
    } catch {
      // A restricted browser may block storage; keep this session connected.
    }
  }

  /**
   * Explicitly persist a configured backend URL (even when currently offline),
   * or pass `null` / empty string to unbind and clear the stored URL.
   */
  saveConfiguredUrl(url: string | null): string | null {
    const trimmed = typeof url === 'string' ? url.trim() : '';
    if (!trimmed) {
      try {
        localStorage.removeItem(BACKEND_URL_STORAGE_KEY);
      } catch {
        // Ignore storage errors in restricted environments.
      }
      this._authRequired = true;
      this._profilesSupported = false;
      this._profilesUnsupportedWarning = false;
      this.commitBackendUrl(null);
      for (const listener of this._availabilityListeners) listener();
      return null;
    }

    const normalized = normalizeBackendUrl(trimmed);
    if (!normalized) return null;
    try {
      localStorage.setItem(BACKEND_URL_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage errors in restricted environments.
    }
    return normalized;
  }

  /**
   * Side-effect-free connection & auth probe for settings form testing.
   * Never mutates `_backendUrl`, `localStorage`, or global store auth state,
   * so concurrent sync requests are unaffected during probing.
   */
  async probeConnection(
    candidateUrl: string | undefined,
    candidateSecret: string,
    options?: BackendInitOptions,
  ): Promise<
    | { ok: true; url: string; health: { status: string; version: string; timestamp: string } }
    | {
        ok: false;
        code: 'BACKEND_UNAVAILABLE' | 'AUTH_NOT_CONFIGURED' | 'UNAUTHORIZED';
      }
  > {
    const trimmed = candidateUrl?.trim();
    const configuredUrl = trimmed ? normalizeBackendUrl(trimmed) : readStoredBackendUrl();
    const shouldAutoDetect = options?.allowAutoDetect === true || isBackendAutoDetectEnabled();
    const sameOriginApiUrl = (() => {
      const { protocol, origin } = window.location;
      return protocol === 'http:' || protocol === 'https:' ? `${origin}/api` : null;
    })();

    const urls: string[] = [];
    if (trimmed) {
      if (configuredUrl) urls.push(configuredUrl);
    } else if (configuredUrl) {
      urls.push(configuredUrl);
    } else if (shouldAutoDetect) {
      if (sameOriginApiUrl) urls.push(sameOriginApiUrl);
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        const localhostApiUrl = 'http://localhost:3000/api';
        if (!urls.includes(localhostApiUrl)) {
          urls.push(localhostApiUrl);
        }
      }
    }

    let matchedUrl: string | null = null;
    let matchedHealth: { status: string; version: string; timestamp: string } | null = null;

    for (const baseUrl of urls) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      try {
        const res = await fetch(`${baseUrl}/health`, {
          signal: controller.signal,
          redirect: 'error',
        });
        if (res.ok) {
          const data = (await res.json()) as {
            status?: string;
            version?: string;
            timestamp?: string;
            profilesSupported?: boolean;
          };
          if (data.status === 'ok') {
            const supportsProfiles = data.profilesSupported === true;
            if (!isDefaultProfile() && !supportsProfiles) {
              return { ok: false, code: 'BACKEND_UNAVAILABLE' };
            }
            matchedUrl = baseUrl;
            matchedHealth = {
              status: data.status,
              version: data.version || '',
              timestamp: data.timestamp || '',
            };
            break;
          }
        }
      } catch {
        // Try next URL
      } finally {
        clearTimeout(timeoutId);
      }
    }

    if (!matchedUrl || !matchedHealth) {
      return { ok: false, code: 'BACKEND_UNAVAILABLE' };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...getProfileHeader(),
    };
    if (candidateSecret) {
      headers.Authorization = `Bearer ${candidateSecret}`;
    }

    try {
      const res = await this.fetchWithTimeout(`${matchedUrl}/settings`, { headers }, 5000);
      if (res.ok) {
        return { ok: true, url: matchedUrl, health: matchedHealth };
      }
      if (res.status === 401 || res.status === 403) {
        let code: string | undefined;
        try {
          const body = (await res.json()) as { code?: unknown } | null;
          if (typeof body?.code === 'string') code = body.code;
        } catch {
          // Non-JSON auth response still counts as credential failure.
        }
        return {
          ok: false,
          code: code === 'AUTH_NOT_CONFIGURED' ? 'AUTH_NOT_CONFIGURED' : 'UNAUTHORIZED',
        };
      }
      return { ok: false, code: 'BACKEND_UNAVAILABLE' };
    } catch {
      return { ok: false, code: 'BACKEND_UNAVAILABLE' };
    }
  }

  private getAuthHeaders(): Record<string, string> {
    return getBackendAuthHeaders();
  }
  private async fetchWithTimeout(
    url: string,
    options?: RequestInit,
    timeoutMs = 30000,
  ): Promise<Response> {
    const startTime = Date.now();
    const method = (options?.method || 'GET').toUpperCase();
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    // If the caller provides a signal, forward its abort to our internal controller
    const callerSignal = options?.signal;
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort();
      } else {
        callerSignal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    // Capture request details for debug logging
    let requestHeaders: Record<string, string> | undefined;
    let requestBody: string | undefined;
    if (logger.isDebugMode()) {
      if (options?.headers) {
        if (options.headers instanceof Headers) {
          requestHeaders = {};
          options.headers.forEach((v, k) => {
            requestHeaders![k] = k.toLowerCase() === 'authorization' ? '***' : v;
          });
        } else if (Array.isArray(options.headers)) {
          requestHeaders = {};
          for (const [k, v] of options.headers) {
            requestHeaders[k] = k.toLowerCase() === 'authorization' ? '***' : v;
          }
        } else {
          requestHeaders = {};
          for (const [k, v] of Object.entries(options.headers as Record<string, string>)) {
            requestHeaders[k] = k.toLowerCase() === 'authorization' ? '***' : v;
          }
        }
      }
      if (typeof options?.body === 'string') {
        try {
          const parsed = JSON.parse(options.body);
          // Mask any apiKey/password fields recursively
          requestBody = JSON.stringify(
            parsed,
            (key, val) => {
              if (/api[_-]?key|password|secret|token|authorization|mcp/i.test(key)) return '***';
              if (typeof val === 'string' && val.startsWith('gsm_mcp_')) return '***';
              return val;
            },
            2,
          );
        } catch {
          requestBody = options.body.slice(0, 2000);
        }
      }
    }

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        redirect: 'error',
      });
      if (logger.isDebugMode()) {
        // Capture response headers
        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((v, k) => {
          responseHeaders[k] = v;
        });
        // Capture response body preview (clone to avoid consuming)
        let responseBody: string | undefined;
        try {
          const cloned = response.clone();
          const text = await cloned.text();
          if (text.length > 0) {
            const preview = text.length > 4000 ? text.slice(0, 4000) + '...[truncated]' : text;
            // Redact secrets inside JSON (e.g. /mcp/status returns { token: "gsm_mcp_…" })
            try {
              const parsed = JSON.parse(
                preview.endsWith('...[truncated]') ? text.slice(0, 4000) : preview,
              );
              responseBody = JSON.stringify(
                parsed,
                (key, val) => {
                  if (/api[_-]?key|password|secret|token|authorization|mcp/i.test(key))
                    return '***';
                  if (typeof val === 'string' && val.startsWith('gsm_mcp_')) return '***';
                  return val;
                },
                2,
              );
              if (text.length > 4000) responseBody += '\n...[truncated]';
            } catch {
              // Non-JSON: strip gsm_mcp_ tokens if present
              responseBody = preview.replace(/gsm_mcp_[A-Za-z0-9_-]+/g, 'gsm_mcp_***');
            }
          }
        } catch {
          /* body not readable */
        }
        logger.debug('backendAdapter', 'Backend request', {
          method,
          path,
          status: response.status,
          durationMs: Date.now() - startTime,
          requestHeaders,
          requestBody,
          responseHeaders,
          responseBody,
        });
      }
      return response;
    } catch (err) {
      if (logger.isDebugMode()) {
        logger.debug('backendAdapter', 'Backend request', {
          method,
          path,
          error: 'timeout/network error',
          durationMs: Date.now() - startTime,
          requestHeaders,
          requestBody,
        });
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Retry wrapper with exponential backoff for transient network errors.
   * Covers browser fetch (Chrome/Firefox/Safari) and Node.js undici fetch.
   */
  private async fetchWithRetry(
    url: string,
    options?: RequestInit,
    timeoutMs = 30000,
    maxRetries = 3,
  ): Promise<Response> {
    const retryStartTime = Date.now();
    const method = (options?.method || 'GET').toUpperCase();
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await this.fetchWithTimeout(url, options, timeoutMs);
      } catch (err) {
        lastError = err as Error;
        const isRetryable =
          lastError.name === 'AbortError' ||
          // Browser messages: Chrome/Edge "Failed to fetch", Firefox "NetworkError...", Safari "Load failed"
          lastError.message?.includes('Failed to fetch') ||
          lastError.message?.includes('NetworkError') ||
          lastError.message?.includes('Load failed') ||
          // Node.js undici: message is "fetch failed", real code is in error.cause
          lastError.message === 'fetch failed' ||
          (lastError as { cause?: { code?: string } }).cause?.code === 'ECONNRESET' ||
          (lastError as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED' ||
          (lastError as { cause?: { code?: string } }).cause?.code === 'UND_ERR_SOCKET' ||
          (lastError as { cause?: { code?: string } }).cause?.code === 'UND_ERR_CONNECT_TIMEOUT' ||
          (lastError as { cause?: { code?: string } }).cause?.code === 'UND_ERR_HEADERS_TIMEOUT';
        if (!isRetryable || attempt === maxRetries) throw lastError;
        // Exponential backoff: 1s, 2s, 4s
        const delay = Math.min(1000 * Math.pow(2, attempt), 4000);
        logger.warn('backendAdapter', 'Sync request failed, retrying', {
          attempt: attempt + 1,
          maxRetries: maxRetries + 1,
          delayMs: delay,
          durationMs: Date.now() - retryStartTime,
          method,
          path,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw lastError!;
  }
  private async throwTranslatedError(res: Response, fallbackPrefix: string): Promise<never> {
    let code: string | undefined;
    let detail = '';
    try {
      const data = await res.json();
      code = data.code;
      // Extract nested error details (e.g., DeepSeek returns { error: { message, type, code } })
      if (data.error) {
        const err = data.error;
        detail = typeof err === 'string' ? err : err.message || JSON.stringify(err);
      } else if (data.message) {
        detail = data.message;
      }
    } catch {
      /* body not JSON */
    }
    const translated = translateBackendError(code, `${fallbackPrefix}: ${res.status}`);
    const error = new Error(detail ? `${translated} - ${detail}` : translated) as Error & {
      statusCode?: number;
      code?: string;
      retryAfterMs?: number;
    };
    error.statusCode = res.status;
    if (code) error.code = code;
    // 后端透传上游 Retry-After 头后，这里解析成毫秒供限流器使用（retry-after-ms 为毫秒，retry-after 为秒）
    if (res.status === 429) {
      const retryAfterMsHeader = res.headers.get('retry-after-ms');
      if (retryAfterMsHeader) {
        const v = Number(retryAfterMsHeader);
        if (Number.isFinite(v) && v > 0) error.retryAfterMs = Math.round(v);
      } else {
        const retryAfter = res.headers.get('retry-after');
        if (retryAfter) {
          // Retry-After 可能是「秒数」或「HTTP-date」；数值解析失败时按日期计算剩余时长
          const numeric = Number(retryAfter);
          if (Number.isFinite(numeric) && numeric > 0) {
            error.retryAfterMs = Math.round(numeric * 1000);
          } else {
            const parsedDate = Date.parse(retryAfter);
            if (!Number.isNaN(parsedDate)) {
              const remaining = parsedDate - Date.now();
              if (remaining > 0) error.retryAfterMs = Math.round(remaining);
            }
          }
        }
      }
    }
    throw error;
  }

  // === GitHub Proxy ===

  async getCurrentUser(): Promise<Record<string, unknown>> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/user`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ method: 'GET' }),
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    return res.json() as Promise<Record<string, unknown>>;
  }

  private decodeContentResponse(data: GitHubContentResponse): string {
    if (data.encoding === 'base64' && data.content) {
      const binaryStr = atob(data.content.replace(/\s/g, ''));
      const bytes = Uint8Array.from(binaryStr, (c) => c.charCodeAt(0));
      return new TextDecoder('utf-8').decode(bytes);
    }
    return data.content || '';
  }

  private encodeContentPath(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
  }

  async getRepositoryReadme(owner: string, repo: string, signal?: AbortSignal): Promise<string> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/proxy/github/repos/${owner}/${repo}/readme`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ method: 'GET' }),
        signal,
      },
    );
    if (res.status === 404) return '';
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    const data = (await res.json()) as GitHubContentResponse;
    return this.decodeContentResponse(data);
  }

  async listRepositoryReadmeCandidates(
    owner: string,
    repo: string,
    defaultBranch?: string,
    signal?: AbortSignal,
  ): Promise<GitHubReadmeCandidateItem[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const fetchRootContents = async (): Promise<GitHubReadmeCandidateItem[]> => {
      const res = await this.fetchWithTimeout(
        `${this._backendUrl}/proxy/github/repos/${owner}/${repo}/contents`,
        {
          method: 'POST',
          headers: this.getAuthHeaders(),
          body: JSON.stringify({ method: 'GET' }),
          signal,
        },
      );
      if (!res.ok) return [];
      const data = (await res.json()) as GitHubReadmeCandidateItem[];
      return data.filter(isReadmeCandidateItem);
    };

    let branch = defaultBranch;
    if (!branch) {
      try {
        const repoRes = await this.fetchWithTimeout(
          `${this._backendUrl}/proxy/github/repos/${owner}/${repo}`,
          {
            method: 'POST',
            headers: this.getAuthHeaders(),
            body: JSON.stringify({ method: 'GET' }),
            signal,
          },
        );
        if (repoRes.ok) {
          const repoDetails = (await repoRes.json()) as { default_branch?: string };
          branch = repoDetails.default_branch;
        }
      } catch {
        // Fall back to root contents below
      }
    }

    if (!branch) {
      try {
        return await fetchRootContents();
      } catch {
        return [];
      }
    }

    try {
      const res = await this.fetchWithTimeout(
        `${this._backendUrl}/proxy/github/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
        {
          method: 'POST',
          headers: this.getAuthHeaders(),
          body: JSON.stringify({ method: 'GET' }),
          signal,
        },
      );
      if (!res.ok) return await fetchRootContents();
      const data = (await res.json()) as GitHubTreeResponse;
      const candidates = (data.tree || []).filter(isReadmeCandidateItem);
      if (data.truncated) {
        logger.warn('backendAdapter', 'README candidate tree was truncated', { owner, repo });
        if (candidates.length === 0) return await fetchRootContents();
      }
      return candidates;
    } catch {
      try {
        return await fetchRootContents();
      } catch {
        return [];
      }
    }
  }

  async getRepositoryReadmeByPath(
    owner: string,
    repo: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/proxy/github/repos/${owner}/${repo}/contents/${this.encodeContentPath(path)}`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ method: 'GET' }),
        signal,
      },
    );
    if (res.status === 404) return '';
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    const data = (await res.json()) as GitHubContentResponse;
    return this.decodeContentResponse(data);
  }

  async getRepositoryReleases(
    owner: string,
    repo: string,
    page = 1,
    perPage = 30,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/proxy/github/repos/${owner}/${repo}/releases?page=${page}&per_page=${perPage}`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ method: 'GET' }),
        signal,
      },
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');

    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) {
      throw new Error('Backend proxy returned an invalid releases response');
    }
    return data as Record<string, unknown>[];
  }

  async downloadGitHubResource(path: string, signal?: AbortSignal): Promise<Blob> {
    if (!this._backendUrl) throw new Error('Backend not available');
    if (!path.startsWith('/repos/')) throw new Error('Invalid GitHub resource path');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github${path}`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({
        method: 'GET',
        headers: { Accept: 'application/octet-stream' },
      }),
      signal,
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy download error');
    return res.blob();
  }

  // === AI Proxy ===

  async proxyAIRequestWithConfig(
    aiConfig: {
      apiType?: string;
      baseUrl: string;
      apiKey: string;
      model: string;
      reasoningEffort?: string;
    },
    body: object,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/proxy/ai`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ config: aiConfig, body }),
        signal,
      },
      120000,
    );
    if (!res.ok) await this.throwTranslatedError(res, 'AI proxy error');
    return res.json();
  }

  async proxyAIRequestWithFallback(
    configId: string,
    aiConfig: {
      apiType?: string;
      baseUrl: string;
      apiKey: string;
      model: string;
      reasoningEffort?: string;
    },
    body: object,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this._backendUrl) throw new Error('Backend not available');

    // Try configId lookup first to avoid sending API key inline
    if (configId) {
      try {
        const res = await this.fetchWithTimeout(
          `${this._backendUrl}/proxy/ai`,
          {
            method: 'POST',
            headers: this.getAuthHeaders(),
            body: JSON.stringify({ configId, body }),
            signal,
          },
          120000,
        );
        if (res.ok) return res.json();
        // Fall through to inline config on 404 (config not synced yet)
        if (res.status !== 404) await this.throwTranslatedError(res, 'AI proxy error');
      } catch (err) {
        // Rethrow non-404 errors; fall through to inline config on config-not-found
        const e = err as Error & { statusCode?: number; code?: string };
        if (e.statusCode !== 404 && e.code !== 'AI_CONFIG_NOT_FOUND') throw err;
      }
    }

    // Fallback: send full config inline
    return this.proxyAIRequestWithConfig(aiConfig, body, signal);
  }

  // === WebDAV Proxy ===

  async proxyWebDAV(
    configId: string,
    method: string,
    path: string,
    body?: string,
    headers?: Record<string, string>,
    inlineConfig?: { url: string; username: string; password: string },
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<Response> {
    if (!this._backendUrl) throw new Error('Backend not available');

    return this.fetchWithTimeout(
      `${this._backendUrl}/proxy/webdav`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({
          configId,
          method,
          path,
          body,
          headers,
          // WebDAV 大文件上传可达 300s；不放宽的话代理会先于调用方超时。
          ...(timeoutMs ? { timeoutMs } : {}),
          // 配置尚未同步到后端时（例如"测试连接"发生在保存之前），由前端直接带上凭据
          ...(inlineConfig
            ? {
                inlineUrl: inlineConfig.url,
                inlineUsername: inlineConfig.username,
                inlinePassword: inlineConfig.password,
              }
            : {}),
        }),
        ...(signal ? { signal } : {}),
        // 调用方自带的 AbortController 负责业务级超时；这里只兜底一个硬上限，
        // 避免 signal 缺失时请求无限挂起。
      },
      timeoutMs ?? 300000,
    );
  }

  // === Data Sync ===

  async fetchSyncRevisions(ifNoneMatch?: string): Promise<SyncRevisionsResult> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const headers = this.getAuthHeaders();
    if (ifNoneMatch) {
      headers['If-None-Match'] = ifNoneMatch;
    }

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/sync/revisions`,
      {
        headers,
        // The manifest is tiny and drives conditional requests explicitly; bypass
        // the browser HTTP cache so 200/304 status codes reach this code directly.
        cache: 'no-store',
      },
      15000,
    );

    if (res.status === 404) {
      return { status: 'unsupported' };
    }
    const etag = res.headers?.get?.('etag') ?? null;
    if (res.status === 304) {
      return { status: 'not_modified', etag };
    }
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch sync revisions error');

    const data = (await res.json()) as Partial<SyncRevisions> | null;
    if (!data || typeof data !== 'object') {
      throw new Error('Invalid sync revisions response');
    }

    const revisions: SyncRevisions = {
      repos: typeof data.repos === 'number' ? data.repos : 0,
      releases: typeof data.releases === 'number' ? data.releases : 0,
      ai: typeof data.ai === 'number' ? data.ai : 0,
      webdav: typeof data.webdav === 'number' ? data.webdav : 0,
      embedding: typeof data.embedding === 'number' ? data.embedding : 0,
      vectorSearch: typeof data.vectorSearch === 'number' ? data.vectorSearch : 0,
      settings: typeof data.settings === 'number' ? data.settings : 0,
    };
    return { status: 'ok', revisions, etag };
  }

  async syncRepositories(
    repos: Repository[],
    options: { isFullSync?: boolean } = {},
  ): Promise<void> {
    if (!this._backendUrl) return;
    const isFullSync = options.isFullSync ?? true;

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/repositories`,
      {
        method: 'PUT',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ repositories: repos, isFullSync }),
      },
      120000,
      3,
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Sync repositories error');
  }

  async deleteRepository(id: number): Promise<void> {
    if (!this._backendUrl) return;

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/repositories/${encodeURIComponent(String(id))}`,
      {
        method: 'DELETE',
        headers: this.getAuthHeaders(),
      },
      30000,
      3,
    );
    if (res.status === 404) return;
    if (!res.ok) await this.throwTranslatedError(res, 'Delete repository error');
  }

  async deleteRepositories(ids: number[]): Promise<{ status: 'ok' } | { status: 'unsupported' }> {
    if (!this._backendUrl || ids.length === 0) return { status: 'ok' };

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/repositories/batch-delete`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ ids }),
      },
      30000,
      3,
    );
    if (res.status === 404) return { status: 'unsupported' };
    if (!res.ok) await this.throwTranslatedError(res, 'Batch delete repositories error');
    return { status: 'ok' };
  }

  async fetchRepositories(): Promise<{ repositories: Repository[]; total: number }> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/repositories?limit=10000`,
      {
        headers: this.getAuthHeaders(),
      },
      120000,
      3,
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch error');
    return res.json() as Promise<{ repositories: Repository[]; total: number }>;
  }

  async syncReleases(releases: Release[]): Promise<void> {
    if (!this._backendUrl) return;

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/releases`,
      {
        method: 'PUT',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ releases }),
      },
      120000,
      3,
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Sync releases error');
  }

  async updateReleaseReadStatus(id: number, isRead: boolean): Promise<boolean> {
    if (!this._backendUrl) return true;

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/releases/${encodeURIComponent(String(id))}`,
      {
        method: 'PATCH',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ is_read: isRead }),
      },
      30000,
      3,
    );
    if (res.status === 404) return false;
    if (!res.ok) await this.throwTranslatedError(res, 'Update release read status error');
    return true;
  }

  async updateReleasesReadStatus(
    updates: Array<{ id: number; is_read: boolean }>,
  ): Promise<{ status: 'ok'; missingIds: number[] } | { status: 'unsupported' }> {
    if (!this._backendUrl || updates.length === 0) return { status: 'ok', missingIds: [] };

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/releases/batch-read`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ updates }),
      },
      30000,
      3,
    );
    if (res.status === 404) return { status: 'unsupported' };
    if (!res.ok) await this.throwTranslatedError(res, 'Batch update release read status error');
    const data = (await res.json()) as { missingIds?: unknown } | null;
    const missingIds = Array.isArray(data?.missingIds)
      ? data.missingIds.filter((id): id is number => typeof id === 'number')
      : [];
    return { status: 'ok', missingIds };
  }

  async markAllReleasesAsRead(): Promise<{ updated: number }> {
    if (!this._backendUrl) return { updated: 0 };

    const res = await this.fetchWithRetry(`${this._backendUrl}/releases/mark-all-read`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Mark all read error');
    return res.json() as Promise<{ updated: number }>;
  }

  async fetchReleases(): Promise<{ releases: Release[]; total: number }> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/releases?limit=10000`,
      {
        headers: this.getAuthHeaders(),
      },
      120000,
      3,
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch error');
    return res.json() as Promise<{ releases: Release[]; total: number }>;
  }

  private async syncEncryptedConfigs<T>(
    endpointSegment: 'ai' | 'webdav' | 'embedding',
    label: 'AI' | 'WebDAV' | 'embedding',
    configs: T[],
    beforeSync?: (configs: T[]) => void,
  ): Promise<void> {
    if (!this._backendUrl) return;

    beforeSync?.(configs);

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/configs/${endpointSegment}/bulk`,
      {
        method: 'PUT',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ configs }),
      },
      30000,
      3,
    );
    if (!res.ok) await this.throwTranslatedError(res, `Sync ${label} configs error`);

    // Parse response and throw on partial failure so callers don't clear pending changes
    const partialFailurePrefix = `Sync ${label} configs partial failure`;
    try {
      const data = (await res.json()) as {
        synced?: number;
        skipped?: number;
        errors?: Array<{ id: string; name: string; reason: string }>;
      };
      if (data.skipped && data.skipped > 0) {
        const reasons = data.errors?.map((e) => `${e.name}: ${e.reason}`).join('; ') ?? '';
        throw new Error(
          `${partialFailurePrefix}: ${data.skipped} skipped${reasons ? ` (${reasons})` : ''}`,
        );
      }
    } catch (err) {
      // Re-throw our own errors; ignore JSON parse errors from empty responses
      if (err instanceof Error && err.message.startsWith(partialFailurePrefix)) throw err;
    }
  }

  private async fetchEncryptedConfigs<T>(
    endpointSegment: 'ai' | 'webdav' | 'embedding',
    label: 'AI' | 'WebDAV' | 'embedding',
  ): Promise<T[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/configs/${endpointSegment}?decrypt=true`,
      {
        headers: this.getAuthHeaders(),
      },
    );
    if (!res.ok) await this.throwTranslatedError(res, `Fetch ${label} configs error`);
    return res.json() as Promise<T[]>;
  }

  async syncAIConfigs(configs: AIConfig[]): Promise<void> {
    return this.syncEncryptedConfigs('ai', 'AI', configs, (items) => {
      // Pre-sync validation: warn about configs that will likely be skipped
      for (const c of items) {
        if (!c.apiKey) {
          logger.warn('backendAdapter', 'AI config has empty apiKey, will be skipped', {
            name: c.name,
            id: c.id,
          });
        }
      }
    });
  }

  async fetchAIConfigs(): Promise<AIConfig[]> {
    return this.fetchEncryptedConfigs<AIConfig>('ai', 'AI');
  }

  async syncWebDAVConfigs(configs: WebDAVConfig[]): Promise<void> {
    return this.syncEncryptedConfigs('webdav', 'WebDAV', configs, (items) => {
      // Pre-sync validation: warn about configs that will likely be skipped
      for (const c of items) {
        if (!c.password) {
          logger.warn('backendAdapter', 'WebDAV config has empty password, will be skipped', {
            name: c.name,
            id: c.id,
          });
        }
      }
    });
  }

  async fetchWebDAVConfigs(): Promise<WebDAVConfig[]> {
    return this.fetchEncryptedConfigs<WebDAVConfig>('webdav', 'WebDAV');
  }

  // === Embedding Configs ===

  async syncEmbeddingConfigs(configs: EmbeddingConfig[]): Promise<void> {
    return this.syncEncryptedConfigs('embedding', 'embedding', configs);
  }

  async fetchEmbeddingConfigs(): Promise<EmbeddingConfig[]> {
    return this.fetchEncryptedConfigs<EmbeddingConfig>('embedding', 'embedding');
  }

  // === Vector Search Config ===

  async syncVectorSearchConfig(config: VectorSearchConfig): Promise<void> {
    if (!this._backendUrl) return;

    const res = await this.fetchWithRetry(
      `${this._backendUrl}/configs/vector-search`,
      {
        method: 'PUT',
        headers: this.getAuthHeaders(),
        body: JSON.stringify(config),
      },
      30000,
      3,
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Sync vector search config error');
  }

  async fetchVectorSearchConfig(): Promise<VectorSearchConfig> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/configs/vector-search?decrypt=true`,
      {
        headers: this.getAuthHeaders(),
      },
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch vector search config error');
    return res.json() as Promise<VectorSearchConfig>;
  }

  // === Settings (active selections) ===

  /**
   * Upsert frontend settings in the backend.
   *
   * An optional signal lets startup-only synchronization stop without delaying
   * the rest of application initialization when the backend is unreachable.
   */
  async syncSettings(settings: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    if (!this._backendUrl) return;

    const res = await this.fetchWithTimeout(`${this._backendUrl}/settings`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(settings),
      signal,
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Sync settings error');
  }

  /**
   * Fetch frontend settings from the backend and hydrate JSON TEXT values.
   */
  async fetchSettings(): Promise<Record<string, unknown>> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/settings`, {
      headers: this.getAuthHeaders(),
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch settings error');
    const settings = await res.json();
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('invalid settings response');
    }
    return hydrateBackendSettings(settings as Record<string, unknown>);
  }

  // === Health ===

  async checkHealth(): Promise<{ status: string; version: string; timestamp: string } | null> {
    if (!this._backendUrl) return null;

    try {
      const res = await this.fetchWithTimeout(`${this._backendUrl}/health`, undefined, 5000);
      if (res.ok)
        return res.json() as Promise<{ status: string; version: string; timestamp: string }>;
      return null;
    } catch {
      return null;
    }
  }

  async verifyAuth(): Promise<boolean> {
    return (await this.verifyAuthDetails()).ok;
  }

  /**
   * Verifies the API secret while distinguishing rejected credentials from
   * transient connectivity or server failures.
   */
  async verifyAuthDetails(): Promise<{
    ok: boolean;
    code?: 'AUTH_NOT_CONFIGURED' | 'UNAUTHORIZED' | 'BACKEND_UNAVAILABLE';
  }> {
    if (!this._backendUrl) return { ok: false, code: 'BACKEND_UNAVAILABLE' };

    try {
      const res = await this.fetchWithTimeout(
        `${this._backendUrl}/settings`,
        {
          headers: this.getAuthHeaders(),
        },
        5000,
      );
      if (res.ok) return { ok: true };
      if (res.status === 401 || res.status === 403) {
        let code: string | undefined;
        try {
          const body = (await res.json()) as { code?: unknown } | null;
          if (typeof body?.code === 'string') code = body.code;
        } catch {
          // Non-JSON auth responses still count as credential failures.
        }
        return {
          ok: false,
          code: code === 'AUTH_NOT_CONFIGURED' ? 'AUTH_NOT_CONFIGURED' : 'UNAUTHORIZED',
        };
      }
      return { ok: false, code: 'BACKEND_UNAVAILABLE' };
    } catch {
      return { ok: false, code: 'BACKEND_UNAVAILABLE' };
    }
  }

  /**
   * Restore the GitHub token stored on the backend for cross-browser/device
   * session recovery. Only callable when the backend is reachable AND this
   * client already authenticates (Bearer API_SECRET) — the backend never hands
   * it out to unauthenticated callers.
   */
  async restoreAuth(): Promise<{ github_token: string | null } | null> {
    if (!this._backendUrl) return null;

    try {
      const res = await this.fetchWithTimeout(
        `${this._backendUrl}/sync/auth`,
        {
          method: 'POST',
          headers: this.getAuthHeaders(),
        },
        8000,
      );
      if (!res.ok) return null;
      return res.json() as Promise<{ github_token: string | null }>;
    } catch {
      return null;
    }
  }

  // === GitHub Search Proxy ===

  async searchRepositories(queryParams: Record<string, string>): Promise<{ items: Repository[] }> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/proxy/github/search/repositories`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ query_params: queryParams }),
      },
    );
    if (!res.ok) await this.throwTranslatedError(res, 'Search repositories proxy error');
    return res.json() as Promise<{ items: Repository[] }>;
  }

  // === MCP admin (backend-hosted Streamable HTTP / SSE) ===

  async getMcpStatus(): Promise<{
    enabled: boolean;
    token: string;
    redactSensitive?: boolean;
    domains?: import('../types').McpToolDomainConfig;
    writePolicy?: import('../types').McpWriteApprovalPolicy;
    supportedWritePolicies?: import('../types').BackendMcpWriteApprovalPolicy[];
    endpoints: { streamableHttp: string; sse: string; messages: string };
    vectorAvailable: boolean;
    vectorReason: string | null;
  }> {
    if (!this._backendUrl) throw new Error('Backend not available');
    const res = await this.fetchWithTimeout(`${this._backendUrl}/mcp/status`, {
      headers: this.getAuthHeaders(),
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch MCP status error');
    return res.json();
  }

  async updateMcpConfig(body: {
    enabled?: boolean;
    resetToken?: boolean;
    redactSensitive?: boolean;
    domains?: Partial<import('../types').McpToolDomainConfig>;
    writePolicy?: import('../types').BackendMcpWriteApprovalPolicy;
  }): Promise<{
    enabled: boolean;
    token: string;
    redactSensitive?: boolean;
    domains?: import('../types').McpToolDomainConfig;
    writePolicy?: import('../types').McpWriteApprovalPolicy;
    supportedWritePolicies?: import('../types').BackendMcpWriteApprovalPolicy[];
    endpoints: { streamableHttp: string; sse: string; messages: string };
  }> {
    if (!this._backendUrl) throw new Error('Backend not available');
    const res = await this.fetchWithTimeout(`${this._backendUrl}/mcp/config`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Update MCP config error');
    return res.json();
  }

  // === Multi-account profile management ===

  async listServerProfiles(
    timeoutMs = 10000,
  ): Promise<Array<{ id: string; login?: string; avatarUrl?: string; name?: string }>> {
    if (!this._backendUrl || !this._profilesSupported) return [];
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('listServerProfiles timed out'));
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        this.fetchWithTimeout(
          `${this._backendUrl}/profiles`,
          {
            headers: this.getAuthHeaders(),
            signal: controller.signal,
          },
          timeoutMs,
        ),
        deadline,
      ]);
      if (!res.ok) return [];
      const data = await Promise.race([
        res.json() as Promise<{
          profiles?: Array<{ id: string; login?: string; avatarUrl?: string; name?: string }>;
        }>,
        deadline,
      ]);
      return Array.isArray(data?.profiles) ? data.profiles : [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async deleteServerProfile(id: string): Promise<boolean> {
    if (!this._backendUrl || !this._profilesSupported) return false;
    const res = await this.fetchWithTimeout(
      `${this._backendUrl}/profiles/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        headers: this.getAuthHeaders(),
      },
    );
    // 404 means the server profile is already gone (e.g. a retry after a local
    // cleanup failure), so treat it as success instead of blocking removal.
    return res.ok || res.status === 404;
  }
}

export const backend = new BackendAdapter();

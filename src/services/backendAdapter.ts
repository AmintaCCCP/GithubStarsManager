import { translateBackendError } from '../utils/backendErrors';
import { normalizeBackendUrl } from '../utils/backendUrl';
import { logger } from './logger';
import { getProfileHeader, isDefaultProfile } from './profileStorage';
import { setBackendAvailability, setBackendProbed } from './scrapeSupport';

import { Repository, Release, AIConfig, WebDAVConfig, EmbeddingConfig, VectorSearchConfig, ProxyConfig } from '../types';
import { useAppStore } from '../store/useAppStore';
import { isReadmeCandidateItem, type GitHubReadmeCandidateItem } from '../utils/readmeVariants';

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
const JSON_OBJECT_SETTING_KEYS = new Set([
  'releaseSourceSettings',
  'defaultCategoryOverrides',
]);

/**
 * Parse a SQLite TEXT setting back into an object or array.
 * Typed values and malformed JSON are returned unchanged.
 */
const parseJsonSetting = (value: unknown, expect: 'object' | 'array'): unknown => {
  if (typeof value !== 'string') return value;
  try {
    const parsed = JSON.parse(value);
    if (expect === 'array' && Array.isArray(parsed)) return parsed;
    if (expect === 'object' && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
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

  async init(preferredUrl?: string): Promise<void> {
    if (this._beforeInitHook) {
      try {
        await this._beforeInitHook();
      } catch {
        // Ignore hook errors so init can proceed
      }
    }
    try {
      const configuredUrl = preferredUrl ? normalizeBackendUrl(preferredUrl) : readStoredBackendUrl();
      // Same-origin probing only makes sense when the UI itself is served over
      // HTTP(S) (nginx fullstack image / vite dev server). The desktop client
      // loads the bundle from `file://`, where `location.origin` is `file://`
      // and `${origin}/api` becomes `file:///api` — Chromium logs every probe
      // as `net::ERR_FILE_NOT_FOUND` before falling back to local-only mode.
      const sameOriginApiUrl = (() => {
        const { protocol, origin } = window.location;
        return protocol === 'http:' || protocol === 'https:' ? `${origin}/api` : null;
      })();
      const urls = preferredUrl
        ? (configuredUrl ? [configuredUrl] : [])
        : (configuredUrl ? [configuredUrl] : (sameOriginApiUrl ? [sameOriginApiUrl] : []));
      if (!preferredUrl && !configuredUrl && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
        urls.push('http://localhost:3000/api');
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
                logger.warn('backendAdapter', 'Backend does not support multi-account profiles; staying local-only for non-default profile', { url: baseUrl });
                return;
              }
              this._authRequired = data.authRequired !== false;
              this._profilesSupported = supportsProfiles;
              this._profilesUnsupportedWarning = false;
              // In-memory commit only. Persistence is an explicit caller
              // decision (rememberActiveUrl) after its own auth checks, so a
              // candidate that later fails authentication is never remembered.
              this.commitBackendUrl(baseUrl);
              logger.info('backendAdapter', 'Backend connected', { url: baseUrl, profilesSupported: supportsProfiles });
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

  private getAuthHeaders(): Record<string, string> {
    return getBackendAuthHeaders();
  }
  private async fetchWithTimeout(url: string, options?: RequestInit, timeoutMs = 30000): Promise<Response> {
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
          options.headers.forEach((v, k) => { requestHeaders![k] = k.toLowerCase() === 'authorization' ? '***' : v; });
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
          requestBody = JSON.stringify(parsed, (key, val) => {
            if (/api[_-]?key|password|secret|token|authorization|mcp/i.test(key)) return '***';
            if (typeof val === 'string' && val.startsWith('gsm_mcp_')) return '***';
            return val;
          }, 2);
        } catch {
          requestBody = options.body.slice(0, 2000);
        }
      }
    }

    try {
      const response = await fetch(url, { ...options, signal: controller.signal, redirect: 'error' });
      if (logger.isDebugMode()) {
        // Capture response headers
        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((v, k) => { responseHeaders[k] = v; });
        // Capture response body preview (clone to avoid consuming)
        let responseBody: string | undefined;
        try {
          const cloned = response.clone();
          const text = await cloned.text();
          if (text.length > 0) {
            const preview = text.length > 4000 ? text.slice(0, 4000) + '...[truncated]' : text;
            // Redact secrets inside JSON (e.g. /mcp/status returns { token: "gsm_mcp_…" })
            try {
              const parsed = JSON.parse(preview.endsWith('...[truncated]') ? text.slice(0, 4000) : preview);
              responseBody = JSON.stringify(parsed, (key, val) => {
                if (/api[_-]?key|password|secret|token|authorization|mcp/i.test(key)) return '***';
                if (typeof val === 'string' && val.startsWith('gsm_mcp_')) return '***';
                return val;
              }, 2);
              if (text.length > 4000) responseBody += '\n...[truncated]';
            } catch {
              // Non-JSON: strip gsm_mcp_ tokens if present
              responseBody = preview.replace(/gsm_mcp_[A-Za-z0-9_-]+/g, 'gsm_mcp_***');
            }
          }
        } catch { /* body not readable */ }
        logger.debug('backendAdapter', 'Backend request', {
          method, path, status: response.status, durationMs: Date.now() - startTime,
          requestHeaders, requestBody, responseHeaders, responseBody,
        });
      }
      return response;
    } catch (err) {
      if (logger.isDebugMode()) {
        logger.debug('backendAdapter', 'Backend request', {
          method, path, error: 'timeout/network error', durationMs: Date.now() - startTime,
          requestHeaders, requestBody,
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
  private async fetchWithRetry(url: string, options?: RequestInit, timeoutMs = 30000, maxRetries = 3): Promise<Response> {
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
        logger.warn('backendAdapter', 'Sync request failed, retrying', { attempt: attempt + 1, maxRetries: maxRetries + 1, delayMs: delay, durationMs: Date.now() - retryStartTime, method, path });
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
    throw lastError!;
  }
  private buildTranslatedError(
    res: Response,
    data: unknown,
    fallbackPrefix: string,
  ): TranslatedBackendError {
    let code: string | undefined;
    let detail = '';
    let conflicts: CategoryEditConflictItem[] | undefined;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const record = data as Record<string, unknown>;
      if (typeof record.code === 'string' && record.code.trim()) {
        code = record.code;
      }
      // Extract nested error details (e.g., DeepSeek returns { error: { message, type, code } })
      if (record.error) {
        const err = record.error;
        detail = typeof err === 'string' ? err : ((err as { message?: string }).message || JSON.stringify(err));
      } else if (typeof record.message === 'string') {
        detail = record.message;
      }
      if (res.status === 409 && code === 'CATEGORY_EDIT_CONFLICT' && Array.isArray(record.conflicts)) {
        conflicts = record.conflicts
          .filter((item): item is Record<string, unknown> => (
            Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'number')
          ))
          .map((item) => ({
            id: item.id as number,
            ...(typeof item.full_name === 'string' ? { full_name: item.full_name } : {}),
            server_custom_category: typeof item.server_custom_category === 'string' ? item.server_custom_category : null,
            server_category_locked: Boolean(item.server_category_locked),
            server_category_edited_at: typeof item.server_category_edited_at === 'string' ? item.server_category_edited_at : null,
          }));
      }
    }
    const translated = translateBackendError(code, `${fallbackPrefix}: ${res.status}`);
    const error = new Error(detail ? `${translated} - ${detail}` : translated) as TranslatedBackendError;
    error.status = res.status;
    error.statusCode = res.status;
    if (code) error.code = code;
    if (conflicts) error.conflicts = conflicts;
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
    return error;
  }

  private async throwTranslatedError(res: Response, fallbackPrefix: string): Promise<never> {
    let data: unknown = null;
    try {
      data = await res.json();
    } catch { /* body not JSON */ }
    throw this.buildTranslatedError(res, data, fallbackPrefix);
  }

  // === GitHub Proxy ===

  async fetchStarredRepos(page = 1, perPage = 100): Promise<Repository[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/user/starred?page=${page}&per_page=${perPage}&sort=updated`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({
        method: 'GET',
        headers: { 'Accept': 'application/vnd.github.star+json' }
      })
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    const data = await res.json();
    return (data as Record<string, unknown>[]).map((item) =>
      (item as { starred_at?: string; repo?: Repository }).starred_at && (item as { repo?: Repository }).repo
        ? { ...((item as { repo: Repository }).repo), starred_at: (item as { starred_at: string }).starred_at }
        : item as unknown as Repository
    );
  }

  async getCurrentUser(): Promise<Record<string, unknown>> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/user`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ method: 'GET' })
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    return res.json() as Promise<Record<string, unknown>>;
  }

  private decodeContentResponse(data: GitHubContentResponse): string {
    if (data.encoding === 'base64' && data.content) {
      const binaryStr = atob(data.content.replace(/\s/g, ''));
      const bytes = Uint8Array.from(binaryStr, c => c.charCodeAt(0));
      return new TextDecoder('utf-8').decode(bytes);
    }
    return data.content || '';
  }

  private encodeContentPath(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
  }

  async getRepositoryReadme(owner: string, repo: string, signal?: AbortSignal): Promise<string> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/repos/${owner}/${repo}/readme`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ method: 'GET' }),
      signal,
    });
    if (res.status === 404) return '';
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    const data = await res.json() as GitHubContentResponse;
    return this.decodeContentResponse(data);
  }

  async listRepositoryReadmeCandidates(owner: string, repo: string, defaultBranch?: string, signal?: AbortSignal): Promise<GitHubReadmeCandidateItem[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const fetchRootContents = async (): Promise<GitHubReadmeCandidateItem[]> => {
      const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/repos/${owner}/${repo}/contents`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ method: 'GET' }),
        signal,
      });
      if (!res.ok) return [];
      const data = await res.json() as GitHubReadmeCandidateItem[];
      return data.filter(isReadmeCandidateItem);
    };

    let branch = defaultBranch;
    if (!branch) {
      try {
        const repoRes = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/repos/${owner}/${repo}`, {
          method: 'POST',
          headers: this.getAuthHeaders(),
          body: JSON.stringify({ method: 'GET' }),
          signal,
        });
        if (repoRes.ok) {
          const repoDetails = await repoRes.json() as { default_branch?: string };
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
      const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify({ method: 'GET' }),
        signal,
      });
      if (!res.ok) return await fetchRootContents();
      const data = await res.json() as GitHubTreeResponse;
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

  async getRepositoryReadmeByPath(owner: string, repo: string, path: string, signal?: AbortSignal): Promise<string> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/repos/${owner}/${repo}/contents/${this.encodeContentPath(path)}`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ method: 'GET' }),
      signal,
    });
    if (res.status === 404) return '';
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    const data = await res.json() as GitHubContentResponse;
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

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/repos/${owner}/${repo}/releases?page=${page}&per_page=${perPage}`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ method: 'GET' }),
      signal,
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');

    const data = await res.json() as unknown;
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

  async checkRateLimit(): Promise<{ remaining: number; reset: number }> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/rate_limit`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ method: 'GET' })
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Backend proxy error');
    const data = await res.json() as { rate: { remaining: number; reset: number } };
    return { remaining: data.rate.remaining, reset: data.rate.reset };
  }

  // === AI Proxy ===

  async proxyAIRequest(configId: string, body: object, signal?: AbortSignal): Promise<unknown> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/ai`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ configId, body }),
      signal,
    }, 120000);
    if (!res.ok) await this.throwTranslatedError(res, 'AI proxy error');
    return res.json();
  }

  async proxyAIRequestWithConfig(aiConfig: { apiType?: string; baseUrl: string; apiKey: string; model: string; reasoningEffort?: string }, body: object, signal?: AbortSignal): Promise<unknown> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/ai`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ config: aiConfig, body }),
      signal,
    }, 120000);
    if (!res.ok) await this.throwTranslatedError(res, 'AI proxy error');
    return res.json();
  }

  async proxyAIRequestWithFallback(configId: string, aiConfig: { apiType?: string; baseUrl: string; apiKey: string; model: string; reasoningEffort?: string }, body: object, signal?: AbortSignal): Promise<unknown> {
    if (!this._backendUrl) throw new Error('Backend not available');

    // Try configId lookup first to avoid sending API key inline
    if (configId) {
      try {
        const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/ai`, {
          method: 'POST',
          headers: this.getAuthHeaders(),
          body: JSON.stringify({ configId, body }),
          signal,
        }, 120000);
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

    return this.fetchWithTimeout(`${this._backendUrl}/proxy/webdav`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({
        configId, method, path, body, headers,
        // WebDAV 大文件上传可达 300s；不放宽的话代理会先于调用方超时。
        ...(timeoutMs ? { timeoutMs } : {}),
        // 配置尚未同步到后端时（例如"测试连接"发生在保存之前），由前端直接带上凭据
        ...(inlineConfig ? {
          inlineUrl: inlineConfig.url,
          inlineUsername: inlineConfig.username,
          inlinePassword: inlineConfig.password,
        } : {}),
      }),
      ...(signal ? { signal } : {}),
      // 调用方自带的 AbortController 负责业务级超时；这里只兜底一个硬上限，
      // 避免 signal 缺失时请求无限挂起。
    }, timeoutMs ?? 300000);
  }

  // === Data Sync ===

  async syncRepositories(repos: Repository[], options?: { isFullSync?: boolean }): Promise<void> {
    if (!this._backendUrl) return;
    const isFullSync = options?.isFullSync ?? true;

    const res = await this.fetchWithRetry(`${this._backendUrl}/repositories`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ repositories: repos, isFullSync })
    }, 120000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Sync repositories error');
  }

  async fetchRepositories(): Promise<{ repositories: Repository[]; total: number }> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithRetry(`${this._backendUrl}/repositories?limit=10000`, {
      headers: this.getAuthHeaders()
    }, 120000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch error');
    return res.json() as Promise<{ repositories: Repository[]; total: number }>;
  }

  async syncReleases(releases: Release[]): Promise<void> {
    if (!this._backendUrl) return;

    const res = await this.fetchWithRetry(`${this._backendUrl}/releases`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ releases })
    }, 120000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Sync releases error');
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

    const res = await this.fetchWithRetry(`${this._backendUrl}/releases?limit=10000`, {
      headers: this.getAuthHeaders()
    }, 120000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch error');
    return res.json() as Promise<{ releases: Release[]; total: number }>;
  }

  async syncAIConfigs(configs: AIConfig[]): Promise<void> {
    if (!this._backendUrl) return;

    // Pre-sync validation: warn about configs that will likely be skipped
    for (const c of configs) {
      if (!c.apiKey) {
        logger.warn('backendAdapter', 'AI config has empty apiKey, will be skipped', { name: c.name, id: c.id });
      }
    }

    const res = await this.fetchWithRetry(`${this._backendUrl}/configs/ai/bulk`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ configs })
    }, 30000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Sync AI configs error');

    // Parse response and throw on partial failure so callers don't clear pending changes
    try {
      const data = await res.json() as { synced?: number; skipped?: number; errors?: Array<{ id: string; name: string; reason: string }> };
      if (data.skipped && data.skipped > 0) {
        const reasons = data.errors?.map(e => `${e.name}: ${e.reason}`).join('; ') ?? '';
        throw new Error(`Sync AI configs partial failure: ${data.skipped} skipped${reasons ? ` (${reasons})` : ''}`);
      }
    } catch (err) {
      // Re-throw our own errors; ignore JSON parse errors from empty responses
      if (err instanceof Error && err.message.startsWith('Sync AI configs partial failure')) throw err;
    }
  }

  async fetchAIConfigs(): Promise<AIConfig[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/configs/ai?decrypt=true`, {
      headers: this.getAuthHeaders()
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch AI configs error');
    return res.json() as Promise<AIConfig[]>;
  }

  async syncWebDAVConfigs(configs: WebDAVConfig[]): Promise<void> {
    if (!this._backendUrl) return;

    // Pre-sync validation: warn about configs that will likely be skipped
    for (const c of configs) {
      if (!c.password) {
        logger.warn('backendAdapter', 'WebDAV config has empty password, will be skipped', { name: c.name, id: c.id });
      }
    }

    const res = await this.fetchWithRetry(`${this._backendUrl}/configs/webdav/bulk`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ configs })
    }, 30000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Sync WebDAV configs error');

    // Parse response and throw on partial failure so callers don't clear pending changes
    try {
      const data = await res.json() as { synced?: number; skipped?: number; errors?: Array<{ id: string; name: string; reason: string }> };
      if (data.skipped && data.skipped > 0) {
        const reasons = data.errors?.map(e => `${e.name}: ${e.reason}`).join('; ') ?? '';
        throw new Error(`Sync WebDAV configs partial failure: ${data.skipped} skipped${reasons ? ` (${reasons})` : ''}`);
      }
    } catch (err) {
      // Re-throw our own errors; ignore JSON parse errors from empty responses
      if (err instanceof Error && err.message.startsWith('Sync WebDAV configs partial failure')) throw err;
    }
  }

  async fetchWebDAVConfigs(): Promise<WebDAVConfig[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/configs/webdav?decrypt=true`, {
      headers: this.getAuthHeaders()
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch WebDAV configs error');
    return res.json() as Promise<WebDAVConfig[]>;
  }

  // === Embedding Configs ===

  async syncEmbeddingConfigs(configs: EmbeddingConfig[]): Promise<void> {
    if (!this._backendUrl) return;

    const res = await this.fetchWithRetry(`${this._backendUrl}/configs/embedding/bulk`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ configs })
    }, 30000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Sync embedding configs error');

    try {
      const data = await res.json() as { synced?: number; skipped?: number; errors?: Array<{ id: string; name: string; reason: string }> };
      if (data.skipped && data.skipped > 0) {
        const reasons = data.errors?.map(e => `${e.name}: ${e.reason}`).join('; ') ?? '';
        throw new Error(`Sync embedding configs partial failure: ${data.skipped} skipped${reasons ? ` (${reasons})` : ''}`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Sync embedding configs partial failure')) throw err;
    }
  }

  async fetchEmbeddingConfigs(): Promise<EmbeddingConfig[]> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/configs/embedding?decrypt=true`, {
      headers: this.getAuthHeaders()
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch embedding configs error');
    return res.json() as Promise<EmbeddingConfig[]>;
  }

  // === Vector Search Config ===

  async syncVectorSearchConfig(config: VectorSearchConfig): Promise<void> {
    if (!this._backendUrl) return;

    const res = await this.fetchWithRetry(`${this._backendUrl}/configs/vector-search`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(config)
    }, 30000, 3);
    if (!res.ok) await this.throwTranslatedError(res, 'Sync vector search config error');
  }

  async fetchVectorSearchConfig(): Promise<VectorSearchConfig> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/configs/vector-search?decrypt=true`, {
      headers: this.getAuthHeaders()
    });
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

  async syncProxyConfig(config: ProxyConfig): Promise<void> {
    if (!this._backendUrl) return;

    const payload: Record<string, unknown> = {
      enabled: config.enabled,
      type: config.type,
      host: config.host,
      port: config.port,
      username: config.username,
    };
    if (config.password !== undefined) {
      payload.password = config.password;
    }

    const res = await this.fetchWithTimeout(`${this._backendUrl}/settings/proxy`, {
      method: 'PUT',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Sync proxy config error');
  }

  /**
   * Fetch frontend settings from the backend and hydrate JSON TEXT values.
   */
  async fetchSettings(): Promise<Record<string, unknown>> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/settings`, {
      headers: this.getAuthHeaders()
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Fetch settings error');
    const settings = await res.json();
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('invalid settings response');
    }
    return hydrateBackendSettings(settings as Record<string, unknown>);
  }

  async exportData(): Promise<Record<string, unknown>> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/sync/export`, {
      method: 'POST',
      headers: this.getAuthHeaders()
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Export error');
    return res.json() as Promise<Record<string, unknown>>;
  }

  async importData(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/sync/import`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify(data)
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Import error');
    return res.json() as Promise<Record<string, unknown>>;
  }

  // === Health ===

  async checkHealth(): Promise<{ status: string; version: string; timestamp: string } | null> {
    if (!this._backendUrl) return null;

    try {
      const res = await this.fetchWithTimeout(`${this._backendUrl}/health`, undefined, 5000);
      if (res.ok) return res.json() as Promise<{ status: string; version: string; timestamp: string }>;
      return null;
    } catch {
      return null;
    }
  }

  async verifyAuth(): Promise<boolean> {
    if (!this._backendUrl) return false;

    try {
      const res = await this.fetchWithTimeout(`${this._backendUrl}/settings`, {
        headers: this.getAuthHeaders(),
      }, 5000);
      return res.ok;
    } catch {
      return false;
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
      const res = await this.fetchWithTimeout(`${this._backendUrl}/sync/auth`, {
        method: 'POST',
        headers: this.getAuthHeaders(),
      }, 8000);
      if (!res.ok) return null;
      return res.json() as Promise<{ github_token: string | null }>;
    } catch {
      return null;
    }
  }

  // === GitHub Search Proxy ===

  async searchRepositories(queryParams: Record<string, string>): Promise<{ items: Repository[] }> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/search/repositories`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ query_params: queryParams })
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Search repositories proxy error');
    return res.json() as Promise<{ items: Repository[] }>;
  }

  async searchUsers(queryParams: Record<string, string>): Promise<{ items: Array<{
    login: string;
    avatar_url: string;
    html_url: string;
    name: string | null;
    bio: string | null;
    public_repos: number;
    followers: number;
  }> }> {
    if (!this._backendUrl) throw new Error('Backend not available');

    const res = await this.fetchWithTimeout(`${this._backendUrl}/proxy/github/search/users`, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: JSON.stringify({ query_params: queryParams })
    });
    if (!res.ok) await this.throwTranslatedError(res, 'Search users proxy error');
    return res.json() as Promise<{ items: Array<{
      login: string;
      avatar_url: string;
      html_url: string;
      name: string | null;
      bio: string | null;
      public_repos: number;
      followers: number;
    }> }>;
  }

  // === MCP admin (backend-hosted Streamable HTTP / SSE) ===

  async getMcpStatus(): Promise<{
    enabled: boolean;
    token: string;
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
  }): Promise<{
    enabled: boolean;
    token: string;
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

  async listServerProfiles(timeoutMs = 10000): Promise<Array<{ id: string; login?: string; avatarUrl?: string; name?: string }>> {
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
        res.json() as Promise<{ profiles?: Array<{ id: string; login?: string; avatarUrl?: string; name?: string }> }>,
        deadline,
      ]);
      return Array.isArray(data?.profiles) ? data.profiles : [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async deleteServerProfile(id: string): Promise<boolean> {
    if (!this._backendUrl || !this._profilesSupported) return false;
    const res = await this.fetchWithTimeout(`${this._backendUrl}/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: this.getAuthHeaders(),
    });
    // 404 means the server profile is already gone (e.g. a retry after a local
    // cleanup failure), so treat it as success instead of blocking removal.
    return res.ok || res.status === 404;
  }

  // === Backend batch AI analysis job ===

  private async fetchBatchAnalysisResponse(
    url: string,
    options: RequestInit,
    timeoutMs: number,
  ): Promise<{ res: Response; data: unknown; parseError: unknown }> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const abortError = new Error('Batch analysis request timed out');
        abortError.name = 'AbortError';
        reject(abortError);
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        this.fetchWithTimeout(
          url,
          { ...options, signal: controller.signal },
          timeoutMs,
        ),
        deadline,
      ]);
      let data: unknown = null;
      let parseError: unknown = null;
      try {
        if (typeof res.text === 'function') {
          const text = await Promise.race([res.text(), deadline]);
          data = JSON.parse(text);
        } else {
          data = await Promise.race([res.json(), deadline]);
        }
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw err;
        }
        parseError = err;
      }
      return { res, data, parseError };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async getBatchAnalysisStatus(): Promise<{
    supported: boolean;
    job: BackendBatchAnalysisJob | null;
  }> {
    if (!this._backendUrl) return { supported: false, job: null };
    const { res, data, parseError } = await this.fetchBatchAnalysisResponse(
      `${this._backendUrl}/ai/batch-analysis/current`,
      { headers: this.getAuthHeaders() },
      8000,
    );
    if (res.status === 404) {
      if (data && typeof data === 'object' && !Array.isArray(data)
        && typeof (data as Record<string, unknown>).code === 'string'
        && ((data as Record<string, unknown>).code as string).trim()) {
        throw this.buildTranslatedError(res, data, 'Start batch AI analysis error');
      }
      return { supported: false, job: null };
    }
    if (!res.ok) throw this.buildTranslatedError(res, data, 'Fetch batch AI analysis status error');
    if (parseError) throw parseError;
    const typedData = (data ?? {}) as { job?: BackendBatchAnalysisJob | null };
    return { supported: true, job: typedData.job ?? null };
  }

  async startBatchAnalysis(payload: StartBackendBatchAnalysisPayload): Promise<{
    supported: boolean;
    job: BackendBatchAnalysisJob | null;
    alreadyRunning?: boolean;
  }> {
    if (!this._backendUrl) return { supported: false, job: null };
    const { res, data, parseError } = await this.fetchBatchAnalysisResponse(
      `${this._backendUrl}/ai/batch-analysis/start`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
        body: JSON.stringify(payload),
      },
      15000,
    );
    if (res.status === 404) {
      if (data && typeof data === 'object' && !Array.isArray(data)
        && typeof (data as Record<string, unknown>).code === 'string'
        && ((data as Record<string, unknown>).code as string).trim()) {
        throw this.buildTranslatedError(res, data, 'Start batch AI analysis error');
      }
      return { supported: false, job: null };
    }
    if (res.status === 409) {
      const conflictData = (data && typeof data === 'object' ? data : {}) as { job?: BackendBatchAnalysisJob | null };
      return { supported: true, job: conflictData.job ?? null, alreadyRunning: true };
    }
    if (!res.ok) throw this.buildTranslatedError(res, data, 'Start batch AI analysis error');
    if (parseError) throw parseError;
    const typedData = (data ?? {}) as { job?: BackendBatchAnalysisJob | null };
    return { supported: true, job: typedData.job ?? null };
  }

  async pauseBatchAnalysis(jobId: string): Promise<BackendBatchAnalysisJob | null> {
    if (!this._backendUrl) throw new Error('Backend not available');
    const { res, data, parseError } = await this.fetchBatchAnalysisResponse(
      `${this._backendUrl}/ai/batch-analysis/${encodeURIComponent(jobId)}/pause`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
      },
      8000,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw this.buildTranslatedError(res, data, 'Pause batch AI analysis error');
    if (parseError) throw parseError;
    const typedData = (data ?? {}) as { job?: BackendBatchAnalysisJob | null };
    return typedData.job ?? null;
  }

  async resumeBatchAnalysis(jobId: string): Promise<BackendBatchAnalysisJob | null> {
    if (!this._backendUrl) throw new Error('Backend not available');
    const { res, data, parseError } = await this.fetchBatchAnalysisResponse(
      `${this._backendUrl}/ai/batch-analysis/${encodeURIComponent(jobId)}/resume`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
      },
      8000,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw this.buildTranslatedError(res, data, 'Resume batch AI analysis error');
    if (parseError) throw parseError;
    const typedData = (data ?? {}) as { job?: BackendBatchAnalysisJob | null };
    return typedData.job ?? null;
  }

  async stopBatchAnalysis(jobId: string): Promise<BackendBatchAnalysisJob | null> {
    if (!this._backendUrl) throw new Error('Backend not available');
    const { res, data, parseError } = await this.fetchBatchAnalysisResponse(
      `${this._backendUrl}/ai/batch-analysis/${encodeURIComponent(jobId)}/stop`,
      {
        method: 'POST',
        headers: this.getAuthHeaders(),
      },
      8000,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw this.buildTranslatedError(res, data, 'Stop batch AI analysis error');
    if (parseError) throw parseError;
    const typedData = (data ?? {}) as { job?: BackendBatchAnalysisJob | null };
    return typedData.job ?? null;
  }
}

export interface CategoryEditConflictItem {
  id: number;
  full_name?: string;
  server_custom_category: string | null;
  server_category_locked: boolean;
  server_category_edited_at: string | null;
}

export type TranslatedBackendError = Error & {
  status?: number;
  statusCode?: number;
  code?: string;
  retryAfterMs?: number;
  conflicts?: CategoryEditConflictItem[];
};

export type BackendBatchAnalysisScope = 'all' | 'unanalyzed' | 'failed' | 'selected';
export type BackendBatchAnalysisStatus = 'running' | 'paused' | 'completed' | 'stopped' | 'failed';

export interface BackendBatchAnalysisJob {
  jobId: string;
  clientRequestId?: string;
  status: BackendBatchAnalysisStatus;
  scope: BackendBatchAnalysisScope;
  configId: string;
  language: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  concurrency: number;
  currentRepoFullName: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  lastError: string | null;
}

export interface StartBackendBatchAnalysisPayload {
  repositoryIds: number[];
  configId: string;
  clientRequestId?: string;
  scope?: BackendBatchAnalysisScope;
  language?: string;
  concurrency?: number;
  requestsPerMinute?: number;
  categories?: Array<{ id?: string; name: string; keywords?: string[]; isCustom?: boolean }>;
}

export type StartBatchAnalysisRequest = StartBackendBatchAnalysisPayload;

export const backend = new BackendAdapter();

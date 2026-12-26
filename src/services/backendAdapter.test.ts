import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AIConfig, EmbeddingConfig, WebDAVConfig } from '../types';
import { backend } from './backendAdapter';
import { logger } from './logger';

vi.mock('../store/useAppStore', () => ({
  useAppStore: { getState: () => ({ backendApiSecret: '' }) },
}));

function make429Response(headers: Record<string, string>): Response {
  return {
    ok: false,
    status: 429,
    statusText: 'Too Many Requests',
    json: async () => ({ message: 'rate limited' }),
    headers: {
      get: (name: string) => headers[name] ?? headers[name.toLowerCase()] ?? null,
    },
  } as unknown as Response;
}

type BackendAdapterLike = { _backendUrl: string | null };

describe('backendAdapter 429 Retry-After 解析', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
  });

  it('解析 retry-after-ms（毫秒，优先于 retry-after）', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(
      make429Response({ 'retry-after-ms': '60000', 'retry-after': '5' }),
    );

    await expect(backend.fetchRepositories()).rejects.toMatchObject({
      statusCode: 429,
      retryAfterMs: 60000,
    });
  });

  it('解析数值型 retry-after（秒 → 毫秒）', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(make429Response({ 'retry-after': '120' }));

    await expect(backend.fetchRepositories()).rejects.toMatchObject({
      statusCode: 429,
      retryAfterMs: 120000,
    });
  });

  it('解析 HTTP-date 型 retry-after', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    vi.mocked(window.fetch).mockResolvedValue(
      make429Response({ 'retry-after': future.toUTCString() }),
    );

    const err = (await backend.fetchRepositories().catch((e: Error) => e)) as Error & {
      statusCode?: number;
      retryAfterMs?: number;
    };
    expect(err.statusCode).toBe(429);
    expect(typeof err.retryAfterMs).toBe('number');
    expect(err.retryAfterMs!).toBeGreaterThan(0);
    expect(err.retryAfterMs!).toBeLessThanOrEqual(2 * 60 * 60 * 1000);
  });

  it('无法解析的 retry-after 不设置 retryAfterMs', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(make429Response({ 'retry-after': 'bogus-value' }));

    const err = (await backend.fetchRepositories().catch((e: Error) => e)) as Error & {
      statusCode?: number;
      retryAfterMs?: number;
    };
    expect(err.statusCode).toBe(429);
    expect(err.retryAfterMs).toBeUndefined();
  });
});

function makeHealthOkResponse(): Response {
  return {
    ok: true,
    json: async () => ({ status: 'ok' }),
  } as unknown as Response;
}

function makeJsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    headers: { forEach: () => {} },
    clone: () => ({ text: async () => '' }),
  } as unknown as Response;
}

describe('backendAdapter settings hydration', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
  });

  it('parses JSON-serialized object and array settings from SQLite TEXT values', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(
      makeJsonResponse({
        customCategories:
          '[{"id":"custom-1","name":"Custom","icon":"folder","keywords":["custom"]}]',
        hiddenDefaultCategoryIds: '["hidden-default"]',
        categoryOrder: '["custom-1","hidden-default"]',
        assetFilters: '[{"id":"zip","name":"Archives","keywords":["zip"]}]',
        releaseSourceSettings: '{"source":"github"}',
        defaultCategoryOverrides: '{"web":{"name":"Web Apps","keywords":["web"]}}',
        collapsedSidebarCategoryCount: '34',
      }),
    );

    await expect(backend.fetchSettings()).resolves.toEqual({
      customCategories: [{ id: 'custom-1', name: 'Custom', icon: 'folder', keywords: ['custom'] }],
      hiddenDefaultCategoryIds: ['hidden-default'],
      categoryOrder: ['custom-1', 'hidden-default'],
      assetFilters: [{ id: 'zip', name: 'Archives', keywords: ['zip'] }],
      releaseSourceSettings: { source: 'github' },
      defaultCategoryOverrides: { web: { name: 'Web Apps', keywords: ['web'] } },
      collapsedSidebarCategoryCount: 34,
    });
  });

  it('keeps already typed settings unchanged', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    const customCategories = [{ id: 'custom-1' }];
    const defaultCategoryOverrides = { web: { name: 'Web' } };
    vi.mocked(window.fetch).mockResolvedValue(
      makeJsonResponse({
        customCategories,
        defaultCategoryOverrides,
        collapsedSidebarCategoryCount: 20,
      }),
    );

    const settings = await backend.fetchSettings();
    expect(settings.customCategories).toBe(customCategories);
    expect(settings.defaultCategoryOverrides).toBe(defaultCategoryOverrides);
    expect(settings.collapsedSidebarCategoryCount).toBe(20);
  });

  it('leaves malformed JSON strings unchanged', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    const response = {
      defaultCategoryOverrides: '{not-json',
      customCategories: '[]oops',
      collapsedSidebarCategoryCount: '0',
    };
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse(response));

    await expect(backend.fetchSettings()).resolves.toEqual(response);
  });

  it.each([null, [], 'settings', 1])(
    'rejects invalid top-level settings payloads: %j',
    async (payload) => {
      adapter._backendUrl = 'http://localhost:3000/api';
      vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse(payload));

      await expect(backend.fetchSettings()).rejects.toThrow('invalid settings response');
    },
  );
});

describe('backendAdapter 后端 URL 安全策略', () => {
  const adapter = backend as unknown as BackendAdapterLike;
  const STORAGE_KEY = 'github-stars-manager-backend-url';

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
    localStorage.removeItem(STORAGE_KEY);
  });

  it('拒绝远程 HTTP 后端：不发起探测请求，也不写入本地存储', async () => {
    await backend.init('http://backend.example.com');

    expect(window.fetch).not.toHaveBeenCalled();
    expect(backend.isAvailable).toBe(false);
    expect(backend.configuredUrl).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('拒绝伪装成 loopback 的远程主机（如 127.example.com）', async () => {
    await backend.init('http://127.example.com');

    expect(window.fetch).not.toHaveBeenCalled();
    expect(backend.isAvailable).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('放行 HTTPS 后端；rememberActiveUrl 之前不写入本地存储', async () => {
    vi.mocked(window.fetch).mockResolvedValue(makeHealthOkResponse());

    await backend.init('https://backend.example.com');

    expect(window.fetch).toHaveBeenCalledWith(
      'https://backend.example.com/api/health',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(backend.isAvailable).toBe(true);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    backend.rememberActiveUrl();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('https://backend.example.com/api');
  });

  it('认证请求同样禁止自动重定向', async () => {
    adapter._backendUrl = 'https://backend.example.com/api';
    vi.mocked(window.fetch).mockResolvedValue({ ok: true, status: 200 } as unknown as Response);

    await backend.verifyAuth();

    expect(window.fetch).toHaveBeenCalledWith(
      'https://backend.example.com/api/settings',
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  it('loopback HTTP 后端仍可用于本地开发', async () => {
    vi.mocked(window.fetch).mockResolvedValue(makeHealthOkResponse());

    await backend.init('http://localhost:3000');

    expect(window.fetch).toHaveBeenCalledWith(
      'http://localhost:3000/api/health',
      expect.anything(),
    );
    expect(backend.isAvailable).toBe(true);

    vi.mocked(window.fetch).mockClear();
    adapter._backendUrl = null;
    localStorage.removeItem(STORAGE_KEY);

    await backend.init('http://127.0.0.2:8080');

    expect(window.fetch).toHaveBeenCalledWith(
      'http://127.0.0.2:8080/api/health',
      expect.anything(),
    );
    expect(backend.isAvailable).toBe(true);
  });
});

describe('backendAdapter 探测源协议与自动探测开关', () => {
  const adapter = backend as unknown as BackendAdapterLike;
  const STORAGE_KEY = 'github-stars-manager-backend-url';
  const originalLocation = window.location;

  // jsdom 的 Location 实例属性不可重定义，但 `window.location` 本身可替换。
  const setLocation = (protocol: string, origin: string, hostname: string): void => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { protocol, origin, hostname },
    });
  };

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    });
    vi.unstubAllEnvs();
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
    localStorage.removeItem(STORAGE_KEY);
  });

  it('桌面端 file:// 页面：即使启用自动探测也不发起 file:///api/health 探测', async () => {
    setLocation('file:', 'file://', '');
    vi.stubEnv('VITE_BACKEND_AUTO_DETECT', 'true');

    await backend.init();

    expect(window.fetch).not.toHaveBeenCalled();
    expect(backend.isAvailable).toBe(false);
  });

  it('HTTP(S) 页面无存储地址且未开启自动探测：不发起任何 fetch 探测', async () => {
    setLocation('https:', 'https://app.example.com', 'app.example.com');

    await backend.init();

    expect(window.fetch).not.toHaveBeenCalled();
    expect(backend.isAvailable).toBe(false);
  });

  it('localhost HTTP 页面无存储地址且未开启自动探测：不发起任何 fetch 探测', async () => {
    setLocation('http:', 'http://localhost:5173', 'localhost');

    await backend.init();

    expect(window.fetch).not.toHaveBeenCalled();
    expect(backend.isAvailable).toBe(false);
  });

  it('HTTP(S) 页面存在已存储后端地址时：正常探测并连接', async () => {
    setLocation('https:', 'https://app.example.com', 'app.example.com');
    localStorage.setItem(STORAGE_KEY, 'https://saved.example.com/api');
    vi.mocked(window.fetch).mockResolvedValue(makeHealthOkResponse());

    await backend.init();

    expect(window.fetch).toHaveBeenCalledWith(
      'https://saved.example.com/api/health',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(backend.isAvailable).toBe(true);
  });

  it('HTTP(S) 页面开启 VITE_BACKEND_AUTO_DETECT=true：保留同源 /api 探测', async () => {
    setLocation('https:', 'https://app.example.com', 'app.example.com');
    vi.stubEnv('VITE_BACKEND_AUTO_DETECT', 'true');
    vi.mocked(window.fetch).mockResolvedValue(makeHealthOkResponse());

    await backend.init();

    expect(window.fetch).toHaveBeenCalledWith(
      'https://app.example.com/api/health',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(backend.isAvailable).toBe(true);
  });

  it('HTTP(S) 页面传入 allowAutoDetect: true：显式触发同源 /api 探测', async () => {
    setLocation('https:', 'https://app.example.com', 'app.example.com');
    vi.mocked(window.fetch).mockResolvedValue(makeHealthOkResponse());

    await backend.init(undefined, { allowAutoDetect: true });

    expect(window.fetch).toHaveBeenCalledWith(
      'https://app.example.com/api/health',
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(backend.isAvailable).toBe(true);
  });
});

describe('backendAdapter fetchSyncRevisions', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
  });

  it('returns revisions and ETag on 200 OK', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    const payload = {
      repos: 2,
      releases: 1,
      ai: 0,
      webdav: 0,
      embedding: 0,
      vectorSearch: 0,
      settings: 3,
    };
    vi.mocked(window.fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => payload,
      headers: {
        get: (k: string) => (k.toLowerCase() === 'etag' ? 'W/"revisions:2-1-0-0-0-0-3"' : null),
        forEach: () => {},
      },
      clone: () => ({ text: async () => JSON.stringify(payload) }),
    } as unknown as Response);

    await expect(backend.fetchSyncRevisions()).resolves.toEqual({
      status: 'ok',
      revisions: payload,
      etag: 'W/"revisions:2-1-0-0-0-0-3"',
    });
  });

  it('sends If-None-Match and returns not_modified on 304', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    const etag = 'W/"revisions:2-1-0-0-0-0-3"';
    vi.mocked(window.fetch).mockResolvedValue({
      ok: false,
      status: 304,
      headers: {
        get: (k: string) => (k.toLowerCase() === 'etag' ? etag : null),
        forEach: () => {},
      },
      clone: () => ({ text: async () => '' }),
    } as unknown as Response);

    await expect(backend.fetchSyncRevisions(etag)).resolves.toEqual({
      status: 'not_modified',
      etag,
    });
    expect(window.fetch).toHaveBeenCalledWith(
      'http://localhost:3000/api/sync/revisions',
      expect.objectContaining({
        headers: expect.objectContaining({ 'If-None-Match': etag }),
      }),
    );
  });

  it('returns unsupported on 404 for older server fallback', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue({
      ok: false,
      status: 404,
      headers: { get: () => null, forEach: () => {} },
      clone: () => ({ text: async () => '' }),
    } as unknown as Response);

    await expect(backend.fetchSyncRevisions()).resolves.toEqual({
      status: 'unsupported',
    });
  });
});

describe('backendAdapter encrypted config bulk sync & fetch', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    vi.restoreAllMocks();
    adapter._backendUrl = null;
  });

  const makeEmptyBodyResponse = (): Response =>
    ({
      ok: true,
      status: 204,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
      headers: { forEach: () => {} },
      clone: () => ({ text: async () => '' }),
    }) as unknown as Response;

  const makeErrorResponse = (status: number, statusText: string, message: string): Response =>
    ({
      ok: false,
      status,
      statusText,
      json: async () => ({ error: message }),
      headers: { get: () => null, forEach: () => {} },
      clone: () => ({ text: async () => JSON.stringify({ error: message }) }),
    }) as unknown as Response;

  const aiConfigs = [
    { id: 'ai-1', name: 'OpenAI', apiKey: '' } as AIConfig,
    { id: 'ai-2', name: 'Anthropic', apiKey: 'sk-test' } as AIConfig,
  ];
  const webdavConfigs = [
    { id: 'wd-1', name: 'Nextcloud', password: '' } as WebDAVConfig,
    { id: 'wd-2', name: 'OwnCloud', password: 'secret' } as WebDAVConfig,
  ];
  const embeddingConfigs = [
    { id: 'emb-1', name: 'TextEmbedding', apiKey: 'emb-key' } as EmbeddingConfig,
  ];

  it.each([
    {
      name: 'AI',
      endpoint: 'ai',
      label: 'AI',
      configs: aiConfigs,
      sync: () => backend.syncAIConfigs(aiConfigs),
      fetch: () => backend.fetchAIConfigs(),
      expectedWarning: {
        message: 'AI config has empty apiKey, will be skipped',
        meta: { name: 'OpenAI', id: 'ai-1' },
      },
    },
    {
      name: 'WebDAV',
      endpoint: 'webdav',
      label: 'WebDAV',
      configs: webdavConfigs,
      sync: () => backend.syncWebDAVConfigs(webdavConfigs),
      fetch: () => backend.fetchWebDAVConfigs(),
      expectedWarning: {
        message: 'WebDAV config has empty password, will be skipped',
        meta: { name: 'Nextcloud', id: 'wd-1' },
      },
    },
    {
      name: 'embedding',
      endpoint: 'embedding',
      label: 'embedding',
      configs: embeddingConfigs,
      sync: () => backend.syncEmbeddingConfigs(embeddingConfigs),
      fetch: () => backend.fetchEmbeddingConfigs(),
      expectedWarning: null,
    },
  ])(
    '$name: syncs bulk payload, logs pre-sync warnings, and fetches decrypted configs',
    async ({ endpoint, configs, sync, fetch, expectedWarning }) => {
      adapter._backendUrl = 'http://localhost:3000/api';
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      vi.mocked(window.fetch).mockResolvedValueOnce(
        makeJsonResponse({ synced: configs.length, skipped: 0 }),
      );

      await sync();

      expect(window.fetch).toHaveBeenCalledWith(
        `http://localhost:3000/api/configs/${endpoint}/bulk`,
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ configs }),
        }),
      );
      if (expectedWarning) {
        expect(warnSpy).toHaveBeenCalledWith(
          'backendAdapter',
          expectedWarning.message,
          expectedWarning.meta,
        );
      } else {
        expect(warnSpy).not.toHaveBeenCalled();
      }

      vi.mocked(window.fetch).mockResolvedValueOnce(makeJsonResponse(configs));
      await expect(fetch()).resolves.toEqual(configs);
      expect(window.fetch).toHaveBeenLastCalledWith(
        `http://localhost:3000/api/configs/${endpoint}?decrypt=true`,
        expect.objectContaining({ headers: expect.any(Object) }),
      );
    },
  );

  it.each([
    {
      label: 'AI',
      sync: () => backend.syncAIConfigs(aiConfigs),
      fetch: () => backend.fetchAIConfigs(),
    },
    {
      label: 'WebDAV',
      sync: () => backend.syncWebDAVConfigs(webdavConfigs),
      fetch: () => backend.fetchWebDAVConfigs(),
    },
    {
      label: 'embedding',
      sync: () => backend.syncEmbeddingConfigs(embeddingConfigs),
      fetch: () => backend.fetchEmbeddingConfigs(),
    },
  ])(
    '$label: throws partial failure with exact casing, tolerates empty body, and translates HTTP errors',
    async ({ label, sync, fetch }) => {
      adapter._backendUrl = 'http://localhost:3000/api';

      vi.mocked(window.fetch).mockResolvedValueOnce(
        makeJsonResponse({
          synced: 1,
          skipped: 1,
          errors: [{ id: '1', name: 'Broken', reason: 'missing secret' }],
        }),
      );
      await expect(sync()).rejects.toThrow(
        `Sync ${label} configs partial failure: 1 skipped (Broken: missing secret)`,
      );

      vi.mocked(window.fetch).mockResolvedValueOnce(makeEmptyBodyResponse());
      await expect(sync()).resolves.toBeUndefined();

      vi.mocked(window.fetch).mockResolvedValueOnce(
        makeErrorResponse(400, 'Bad Request', 'invalid payload'),
      );
      await expect(sync()).rejects.toThrow(`Sync ${label} configs error: 400 - invalid payload`);

      vi.mocked(window.fetch).mockResolvedValueOnce(
        makeErrorResponse(500, 'Internal Server Error', 'boom'),
      );
      await expect(fetch()).rejects.toThrow(`Fetch ${label} configs error: 500 - boom`);
    },
  );

  it('no-ops bulk sync and throws on decrypted fetch when backend URL is unavailable', async () => {
    adapter._backendUrl = null;

    await expect(backend.syncAIConfigs(aiConfigs)).resolves.toBeUndefined();
    await expect(backend.syncWebDAVConfigs(webdavConfigs)).resolves.toBeUndefined();
    await expect(backend.syncEmbeddingConfigs(embeddingConfigs)).resolves.toBeUndefined();
    expect(window.fetch).not.toHaveBeenCalled();

    await expect(backend.fetchAIConfigs()).rejects.toThrow('Backend not available');
    await expect(backend.fetchWebDAVConfigs()).rejects.toThrow('Backend not available');
    await expect(backend.fetchEmbeddingConfigs()).rejects.toThrow('Backend not available');
  });
});

describe('backendAdapter saveConfiguredUrl & read-only probeConnection', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    localStorage.removeItem('github-stars-manager-backend-url');
    adapter._backendUrl = null;
  });

  it('persists and clears backend_url in localStorage via saveConfiguredUrl', () => {
    const saved = backend.saveConfiguredUrl('https://nas.example.com:3000/');
    expect(saved).toBe('https://nas.example.com:3000/api');
    expect(localStorage.getItem('github-stars-manager-backend-url')).toBe(
      'https://nas.example.com:3000/api',
    );
    expect(backend.configuredUrl).toBe('https://nas.example.com:3000/api');

    backend.saveConfiguredUrl(null);
    expect(localStorage.getItem('github-stars-manager-backend-url')).toBeNull();
    expect(backend.configuredUrl).toBeNull();
  });

  it('probeConnection verifies health and auth read-only without mutating backendUrl or configuredUrl', async () => {
    adapter._backendUrl = 'https://existing.example.com:3000/api';
    backend.saveConfiguredUrl('https://existing.example.com:3000');

    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse({
          status: 'ok',
          version: '1.2.3',
          timestamp: '2026-08-19T00:00:00Z',
          authRequired: true,
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse({ ok: true }));

    const result = await backend.probeConnection('https://probe.example.com:4000', 'draft-secret');

    expect(result).toEqual({
      ok: true,
      url: 'https://probe.example.com:4000/api',
      health: { status: 'ok', version: '1.2.3', timestamp: '2026-08-19T00:00:00Z' },
    });
    // Runtime URL and persisted configuredUrl remain untouched
    expect(backend.backendUrl).toBe('https://existing.example.com:3000/api');
    expect(backend.configuredUrl).toBe('https://existing.example.com:3000/api');
    // Auth header used the draft secret
    const authCallInit = vi.mocked(window.fetch).mock.calls[1][1] as RequestInit;
    expect((authCallInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer draft-secret',
    );
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { backend } from './backendAdapter';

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
    vi.mocked(window.fetch).mockResolvedValue(make429Response({ 'retry-after-ms': '60000', 'retry-after': '5' }));

    await expect(backend.checkRateLimit()).rejects.toMatchObject({
      statusCode: 429,
      retryAfterMs: 60000,
    });
  });

  it('解析数值型 retry-after（秒 → 毫秒）', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(make429Response({ 'retry-after': '120' }));

    await expect(backend.checkRateLimit()).rejects.toMatchObject({
      statusCode: 429,
      retryAfterMs: 120000,
    });
  });

  it('解析 HTTP-date 型 retry-after', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    vi.mocked(window.fetch).mockResolvedValue(make429Response({ 'retry-after': future.toUTCString() }));

    const err = (await backend.checkRateLimit().catch((e: Error) => e)) as Error & { statusCode?: number; retryAfterMs?: number };
    expect(err.statusCode).toBe(429);
    expect(typeof err.retryAfterMs).toBe('number');
    expect(err.retryAfterMs!).toBeGreaterThan(0);
    expect(err.retryAfterMs!).toBeLessThanOrEqual(2 * 60 * 60 * 1000);
  });

  it('无法解析的 retry-after 不设置 retryAfterMs', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(make429Response({ 'retry-after': 'bogus-value' }));

    const err = (await backend.checkRateLimit().catch((e: Error) => e)) as Error & { statusCode?: number; retryAfterMs?: number };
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
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse({
      customCategories: '[{"id":"custom-1","name":"Custom","icon":"folder","keywords":["custom"]}]',
      hiddenDefaultCategoryIds: '["hidden-default"]',
      categoryOrder: '["custom-1","hidden-default"]',
      assetFilters: '[{"id":"zip","name":"Archives","keywords":["zip"]}]',
      releaseSourceSettings: '{"source":"github"}',
      defaultCategoryOverrides: '{"web":{"name":"Web Apps","keywords":["web"]}}',
      collapsedSidebarCategoryCount: '34',
    }));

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
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse({
      customCategories,
      defaultCategoryOverrides,
      collapsedSidebarCategoryCount: 20,
    }));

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

  it.each([null, [], 'settings', 1])('rejects invalid top-level settings payloads: %j', async payload => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse(payload));

    await expect(backend.fetchSettings()).rejects.toThrow('invalid settings response');
  });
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
      expect.objectContaining({ redirect: 'error' })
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
      expect.objectContaining({ redirect: 'error' })
    );
  });

  it('loopback HTTP 后端仍可用于本地开发', async () => {
    vi.mocked(window.fetch).mockResolvedValue(makeHealthOkResponse());

    await backend.init('http://localhost:3000');

    expect(window.fetch).toHaveBeenCalledWith('http://localhost:3000/api/health', expect.anything());
    expect(backend.isAvailable).toBe(true);

    vi.mocked(window.fetch).mockClear();
    adapter._backendUrl = null;
    localStorage.removeItem(STORAGE_KEY);

    await backend.init('http://127.0.0.2:8080');

    expect(window.fetch).toHaveBeenCalledWith('http://127.0.0.2:8080/api/health', expect.anything());
    expect(backend.isAvailable).toBe(true);
  });
});

describe('backendAdapter 探测源协议（file:// 桌面端不探测同源 /api）', () => {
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
    Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
    localStorage.removeItem(STORAGE_KEY);
  });

  it('桌面端 file:// 页面：不发起 file:///api/health 探测', async () => {
    setLocation('file:', 'file://', '');

    await backend.init();

    expect(window.fetch).not.toHaveBeenCalled();
    expect(backend.isAvailable).toBe(false);
  });

  it('HTTP(S) 页面：保留同源 /api 探测', async () => {
    setLocation('https:', 'https://app.example.com', 'app.example.com');
    vi.mocked(window.fetch).mockResolvedValue(makeHealthOkResponse());

    await backend.init();

    expect(window.fetch).toHaveBeenCalledWith(
      'https://app.example.com/api/health',
      expect.objectContaining({ redirect: 'error' })
    );
    expect(backend.isAvailable).toBe(true);
  });
});

describe('backendAdapter startBatchAnalysis 404 handling', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
  });

  it('returns { supported: false, job: null } when 404 has no business error code', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: 'Not Found' }),
      headers: { get: () => null },
    } as unknown as Response);

    await expect(backend.startBatchAnalysis({ repositoryIds: [1], configId: 'cfg-1' })).resolves.toEqual({
      supported: false,
      job: null,
    });
  });

  it('throws translated error instead of returning unsupported on business 404 (e.g. AI_CONFIG_NOT_FOUND)', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: 'AI configuration not found', code: 'AI_CONFIG_NOT_FOUND' }),
      headers: { get: () => null },
    } as unknown as Response);

    await expect(backend.startBatchAnalysis({ repositoryIds: [1], configId: 'missing-cfg' })).rejects.toMatchObject({
      statusCode: 404,
      code: 'AI_CONFIG_NOT_FOUND',
      message: expect.stringContaining('AI configuration not found'),
    });
  });
});

describe('backendAdapter syncRepositories conflict & isFullSync metadata', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
  });

  it('preserves structured 409 CATEGORY_EDIT_CONFLICT status, code, and conflicts', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    const conflicts = [
      {
        id: 42,
        full_name: 'owner/repo-42',
        server_custom_category: 'AI Tools',
        server_category_locked: true,
        server_category_edited_at: '2026-12-07T10:00:00.000Z',
      },
    ];
    vi.mocked(window.fetch).mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        error: 'Unversioned category change conflicts with a versioned category edit on the server',
        code: 'CATEGORY_EDIT_CONFLICT',
        conflicts,
      }),
      headers: { get: () => null },
    } as unknown as Response);

    await expect(backend.syncRepositories([])).rejects.toMatchObject({
      status: 409,
      statusCode: 409,
      code: 'CATEGORY_EDIT_CONFLICT',
      conflicts,
    });
  });

  it('defaults isFullSync to true and forwards explicit isFullSync: false', async () => {
    adapter._backendUrl = 'http://localhost:3000/api';
    vi.mocked(window.fetch).mockResolvedValue(makeJsonResponse({ upserted: 0 }));

    await backend.syncRepositories([]);
    expect(JSON.parse(String(vi.mocked(window.fetch).mock.calls[0][1]?.body))).toEqual({
      repositories: [],
      isFullSync: true,
    });

    await backend.syncRepositories([], { isFullSync: false });
    expect(JSON.parse(String(vi.mocked(window.fetch).mock.calls[1][1]?.body))).toEqual({
      repositories: [],
      isFullSync: false,
    });
  });
});

describe('backendAdapter batch analysis body-read timeout & clientRequestId', () => {
  const adapter = backend as unknown as BackendAdapterLike;

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(window.fetch).mockReset();
    adapter._backendUrl = null;
  });

  it('forwards clientRequestId on startBatchAnalysis and rejects when body read hangs past timeout', async () => {
    vi.useFakeTimers();
    adapter._backendUrl = 'http://localhost:3000/api';
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(window.fetch).mockImplementation((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null, forEach: () => {} },
        text: () => new Promise<string>(() => {}),
      } as unknown as Response);
    });

    const promise = backend.startBatchAnalysis({
      repositoryIds: [1],
      configId: 'cfg-1',
      clientRequestId: 'req-123',
    });
    const assertion = expect(promise).rejects.toMatchObject({ name: 'AbortError' });

    const sentBody = JSON.parse(String(vi.mocked(window.fetch).mock.calls[0][1]?.body));
    expect(sentBody.clientRequestId).toBe('req-123');
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(15000);
    await assertion;
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('aborts and rejects get/pause/resume/stop batch endpoints when body read stalls past 8s', async () => {
    vi.useFakeTimers();
    adapter._backendUrl = 'http://localhost:3000/api';

    const calls: Array<() => Promise<unknown>> = [
      () => backend.getBatchAnalysisStatus(),
      () => backend.pauseBatchAnalysis('job-1'),
      () => backend.resumeBatchAnalysis('job-1'),
      () => backend.stopBatchAnalysis('job-1'),
    ];

    for (const call of calls) {
      let capturedSignal: AbortSignal | undefined;
      vi.mocked(window.fetch).mockImplementationOnce((_url, init) => {
        capturedSignal = init?.signal ?? undefined;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: () => null, forEach: () => {} },
          text: () => new Promise<string>(() => {}),
        } as unknown as Response);
      });

      const pending = call();
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(8000);
      await assertion;
      expect(capturedSignal?.aborted).toBe(true);
    }
  });

  it('parses response body and preserves clientRequestId when body completes before timeout', async () => {
    vi.useFakeTimers();
    adapter._backendUrl = 'http://localhost:3000/api';
    const job = {
      jobId: 'job-ok',
      clientRequestId: 'req-ok',
      status: 'running',
      scope: 'selected',
      configId: 'cfg-1',
      language: 'en',
      total: 1,
      completed: 0,
      succeeded: 0,
      failed: 0,
      concurrency: 1,
      currentRepoFullName: null,
      startedAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z',
      finishedAt: null,
      lastError: null,
    };
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(window.fetch).mockImplementationOnce((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null, forEach: () => {} },
        text: () => new Promise<string>((resolve) => {
          setTimeout(() => resolve(JSON.stringify({ job })), 2000);
        }),
      } as unknown as Response);
    });

    const promise = backend.startBatchAnalysis({
      repositoryIds: [1],
      configId: 'cfg-1',
      clientRequestId: 'req-ok',
    });

    await vi.advanceTimersByTimeAsync(2000);
    await expect(promise).resolves.toEqual({ supported: true, job });
    expect(capturedSignal?.aborted).toBe(false);

    // Advancing past 15s should not abort after timer was cleared in finally
    await vi.advanceTimersByTimeAsync(15000);
    expect(capturedSignal?.aborted).toBe(false);
  });
});
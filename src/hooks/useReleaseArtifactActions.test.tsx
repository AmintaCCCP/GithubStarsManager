import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_CACHE_SETTINGS, type AICacheSettings, type Release } from '../types';
import type { AppLanguage } from '../i18n/languages';
import {
  hashReleaseBody,
  releaseSummaryCacheStorage,
} from '../services/releaseSummaryCacheStorage';
import {
  computeReleaseRangeSummaryKey,
  computeRpcDownloadKey,
  resolveExpectedSha256DetailsForAsset,
  useDesktopReleaseDownloads,
  useReleaseArtifactActions,
} from './useReleaseArtifactActions';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  sendToRpcDownload: vi.fn(),
  analyzeReleaseSummary: vi.fn(),
  analyzeReleaseRangeSummary: vi.fn(),
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: vi.fn() }),
}));

vi.mock('../services/rpcDownloadService', () => ({
  sendToRpcDownload: mocks.sendToRpcDownload,
}));

vi.mock('../services/aiService', () => ({
  AIService: class {
    analyzeReleaseSummary = mocks.analyzeReleaseSummary;
    analyzeReleaseRangeSummary = mocks.analyzeReleaseRangeSummary;
  },
}));

const createStoreState = () => ({
  language: 'zh' as AppLanguage,
  backendApiSecret: 'secret-1' as string | null,
  aiConfigs: [
    {
      id: 'ai-config',
      name: 'Test AI',
      baseUrl: 'https://example.com/v1',
      apiKey: 'ai-key',
      model: 'ai-model',
    },
  ] as Array<{
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    apiKeyStatus?: 'ok' | 'decrypt_failed' | 'empty';
  }>,
  activeAIConfig: 'ai-config' as string | null,
  aiCacheSettings: {
    releaseSummary: { ...DEFAULT_AI_CACHE_SETTINGS.releaseSummary },
    discoveryAnalysis: { ...DEFAULT_AI_CACHE_SETTINGS.discoveryAnalysis },
  } as AICacheSettings,
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(mocks.useAppStore);
mockUseAppStore.mockImplementation((selector?: (state: typeof storeState) => unknown) =>
  selector ? selector(storeState) : storeState,
);
(mockUseAppStore as unknown as { getState: () => typeof storeState }).getState = () => storeState;

const release: Release = {
  id: 100,
  tag_name: 'v1.0.0',
  name: 'Version 1.0.0',
  body: 'Notes body',
  published_at: '2026-01-02T00:00:00.000Z',
  html_url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
  assets: [],
  prerelease: false,
  repository: { id: 9, full_name: 'owner/repo', name: 'repo' },
};

const makeReleaseAsset = (id: number, name: string) => ({
  id,
  name,
  size: 128,
  download_count: 0,
  browser_download_url: `https://github.com/owner/repo/releases/download/v1.0.0/${name}`,
  content_type: 'application/octet-stream',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
});

describe('computeRpcDownloadKey', () => {
  it('versions the key with updatedAt', () => {
    expect(
      computeRpcDownloadKey({ url: 'https://x/a.zip', updatedAt: '2026-01-01T00:00:00.000Z' }),
    ).toBe('https://x/a.zip@2026-01-01T00:00:00.000Z');
    expect(computeRpcDownloadKey({ url: 'https://x/a.zip' })).toBe('https://x/a.zip@');
    expect(computeRpcDownloadKey({ url: 'https://x/a.zip', updatedAt: undefined })).toBe(
      'https://x/a.zip@',
    );
  });
});

describe('resolveExpectedSha256DetailsForAsset', () => {
  it('rejects streamed checksum manifests over 512 KB and continues to the next candidate', async () => {
    const hash = 'a'.repeat(64);
    const oversizedChunk = new Uint8Array(300 * 1024);
    let oversizedBodyCanceled = false;
    const oversizedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversizedChunk);
        controller.enqueue(oversizedChunk);
      },
      cancel() {
        oversizedBodyCanceled = true;
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(oversizedBody, { status: 200 }))
      .mockResolvedValueOnce(new Response(`${hash}  app.dmg\n`, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    try {
      const releaseWithManifests: Release = {
        ...release,
        body: '',
        assets: [makeReleaseAsset(1, 'SHA256SUMS'), makeReleaseAsset(2, 'checksums.txt')],
      };

      await expect(
        resolveExpectedSha256DetailsForAsset(
          releaseWithManifests,
          { name: 'app.dmg' },
          { concurrency: 1 },
        ),
      ).resolves.toEqual({ expectedSha256: hash, fetchFailed: false });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(oversizedBodyCanceled).toBe(true);
  });

  it('fetches checksum manifests in parallel and aborts slower candidates on first hit', async () => {
    const hash = 'b'.repeat(64);
    let slowAborted = false;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('SHA256SUMS')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            slowAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      return Promise.resolve(new Response(`${hash}  app.dmg\n`, { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const releaseWithManifests: Release = {
        ...release,
        body: '',
        assets: [makeReleaseAsset(1, 'SHA256SUMS'), makeReleaseAsset(2, 'checksums.txt')],
      };

      await expect(
        resolveExpectedSha256DetailsForAsset(releaseWithManifests, { name: 'app.dmg' }),
      ).resolves.toEqual({ expectedSha256: hash, fetchFailed: false });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(slowAborted).toBe(true);
  });

  it('respects external AbortSignal without reporting fetchFailed', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    try {
      const releaseWithManifests: Release = {
        ...release,
        body: '',
        assets: [makeReleaseAsset(1, 'SHA256SUMS')],
      };
      const promise = resolveExpectedSha256DetailsForAsset(
        releaseWithManifests,
        { name: 'app.dmg' },
        { signal: controller.signal },
      );
      controller.abort();
      await expect(promise).resolves.toEqual({ expectedSha256: undefined, fetchFailed: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('settles promptly on first hit even when another Electron manifest IPC is still pending', async () => {
    const hash = 'c'.repeat(64);
    const pending = new Promise<{ success: boolean; text?: string }>(() => {});
    const fetchChecksumManifest = vi.fn((request: { url: string }) => {
      if (request.url.includes('SHA256SUMS')) return pending;
      return Promise.resolve({ success: true, text: `${hash}  app.dmg\n` });
    });
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      downloads: { fetchChecksumManifest },
    };
    try {
      const releaseWithManifests: Release = {
        ...release,
        body: '',
        assets: [makeReleaseAsset(1, 'SHA256SUMS'), makeReleaseAsset(2, 'checksums.txt')],
      };
      const started = Date.now();
      await expect(
        resolveExpectedSha256DetailsForAsset(releaseWithManifests, { name: 'app.dmg' }),
      ).resolves.toEqual({ expectedSha256: hash, fetchFailed: false });
      expect(Date.now() - started).toBeLessThan(1000);
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
  });

  it('settles at the shared deadline when an Electron manifest IPC never resolves', async () => {
    const fetchChecksumManifest = vi.fn(() => new Promise(() => {}));
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      downloads: { fetchChecksumManifest },
    };
    try {
      const releaseWithManifests: Release = {
        ...release,
        body: '',
        assets: [makeReleaseAsset(1, 'SHA256SUMS')],
      };
      const started = Date.now();
      await expect(
        resolveExpectedSha256DetailsForAsset(
          releaseWithManifests,
          { name: 'app.dmg' },
          { totalTimeoutMs: 50 },
        ),
      ).resolves.toEqual({ expectedSha256: undefined, fetchFailed: true });
      expect(Date.now() - started).toBeLessThan(1000);
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    }
  });
});

describe('useReleaseArtifactActions.sendRpcDownload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
  });

  it('passes url, name and the backend secret through and records the sent state', async () => {
    mocks.sendToRpcDownload.mockResolvedValue({ success: true });
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.sendRpcDownload({
        url: 'https://x/a.zip',
        name: 'a.zip',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    });
    expect(mocks.sendToRpcDownload).toHaveBeenCalledWith('https://x/a.zip', 'a.zip', 'secret-1');
    expect(result.current.rpcDownloadStates['https://x/a.zip@2026-01-01T00:00:00.000Z']).toBe(
      'sent',
    );
    expect(mocks.toast).toHaveBeenCalledWith('已发送到远程下载器', 'success');
  });

  it('omits the secret when the store has none', async () => {
    storeState.backendApiSecret = null;
    mocks.sendToRpcDownload.mockResolvedValue({ success: true });
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.sendRpcDownload({ url: 'https://x/a.zip', name: 'a.zip' });
    });
    expect(mocks.sendToRpcDownload).toHaveBeenCalledWith('https://x/a.zip', 'a.zip', undefined);
  });

  it('shows the dedicated toast when the RPC service is not running and resets the state', async () => {
    mocks.sendToRpcDownload.mockResolvedValue({ success: false, error: 'RPC service not running' });
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.sendRpcDownload({ url: 'https://x/a.zip', name: 'a.zip' });
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      '无法连接到 RPC 下载服务',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({ label: '打开网络设置' }),
      }),
    );
    expect(result.current.rpcDownloadStates['https://x/a.zip@']).toBe('idle');
  });

  it('shows localized fallback toast with Network settings shortcut on other failures', async () => {
    mocks.sendToRpcDownload.mockResolvedValue({ success: false, error: 'quota exceeded' });
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.sendRpcDownload({ url: 'https://x/a.zip', name: 'a.zip' });
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      'RPC 下载请求失败',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({ label: '打开网络设置' }),
      }),
    );

    mocks.sendToRpcDownload.mockResolvedValue({ success: false });
    await act(async () => {
      await result.current.sendRpcDownload({ url: 'https://x/b.zip', name: 'b.zip' });
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      'RPC 下载请求失败',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({ label: '打开网络设置' }),
      }),
    );
  });

  it('toasts the unreachable message on a thrown error', async () => {
    mocks.sendToRpcDownload.mockRejectedValue(new Error('socket hang up'));
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.sendRpcDownload({ url: 'https://x/a.zip', name: 'a.zip' });
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      '无法连接到 RPC 下载服务',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({ label: '打开网络设置' }),
      }),
    );
    expect(result.current.rpcDownloadStates['https://x/a.zip@']).toBe('idle');
  });

  it('short-circuits while sending and clears the sent state on retry', async () => {
    let resolveSend!: (value: { success: boolean }) => void;
    mocks.sendToRpcDownload.mockImplementation(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          resolveSend = resolve;
        }),
    );

    const { result } = renderHook(() => useReleaseArtifactActions());
    const link = { url: 'https://x/a.zip', name: 'a.zip' };
    let first!: Promise<void>;
    act(() => {
      first = result.current.sendRpcDownload(link);
    });
    expect(result.current.rpcDownloadStates['https://x/a.zip@']).toBe('sending');

    // 发送中重复点击被短路：第二次调用不会发起新请求
    await act(async () => {
      await result.current.sendRpcDownload(link);
    });
    expect(mocks.sendToRpcDownload).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSend({ success: true });
      await first;
    });
    expect(result.current.rpcDownloadStates['https://x/a.zip@']).toBe('sent');

    // 重试：清除旧的成功态再发送
    mocks.sendToRpcDownload.mockResolvedValue({ success: true });
    await act(async () => {
      await result.current.sendRpcDownload(link);
    });
    expect(mocks.sendToRpcDownload).toHaveBeenCalledTimes(2);
    expect(result.current.rpcDownloadStates['https://x/a.zip@']).toBe('sent');
  });
});

describe('useReleaseArtifactActions.generateSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    releaseSummaryCacheStorage.__resetForTests();
    storeState = createStoreState();
  });

  it('toasts without writing state when no AI config is active', async () => {
    storeState.aiConfigs = [];
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      '请先在设置中配置AI服务。',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: '打开 AI 设置',
          onClick: expect.any(Function),
        }),
      }),
    );
    expect(result.current.summaries[100]).toBeUndefined();
    expect(mocks.analyzeReleaseSummary).not.toHaveBeenCalled();
  });

  it('blocks decrypt_failed, empty, and incomplete AI configs before setting loading state or calling AIService', async () => {
    storeState.aiConfigs = [
      {
        id: 'ai-config',
        name: 'Broken Key',
        baseUrl: 'https://example.com/v1',
        apiKey: '',
        model: 'ai-model',
        apiKeyStatus: 'decrypt_failed',
      },
    ];
    const { result, rerender } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      'AI服务的API密钥无法解密或为空，请在设置中重新输入并保存该配置。',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: '打开 AI 设置',
          onClick: expect.any(Function),
        }),
      }),
    );
    expect(result.current.summaries[100]).toBeUndefined();
    expect(mocks.analyzeReleaseSummary).not.toHaveBeenCalled();

    storeState.aiConfigs = [
      {
        id: 'ai-config',
        name: 'Incomplete',
        baseUrl: 'https://example.com/v1',
        apiKey: '',
        model: 'ai-model',
      },
    ];
    rerender();
    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      'AI服务配置不完整，请检查API端点、密钥和模型名称。',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: '打开 AI 设置',
          onClick: expect.any(Function),
        }),
      }),
    );
    expect(result.current.summaries[100]).toBeUndefined();
    expect(mocks.analyzeReleaseSummary).not.toHaveBeenCalled();
  });

  it('stores loading → done with the generated content', async () => {
    mocks.analyzeReleaseSummary.mockResolvedValue('# Summary');
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledWith(
      'Notes body',
      { repoName: 'owner/repo', tagName: 'v1.0.0', releaseName: 'Version 1.0.0' },
      expect.any(AbortSignal),
    );
    expect(result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Summary',
      fromCache: false,
      model: 'ai-model',
    });
    expect(result.current.summaries[100]?.cachedAt).toEqual(expect.any(Number));
  });

  it('skips regeneration while loading or when a done summary exists', async () => {
    mocks.analyzeReleaseSummary.mockResolvedValue('# Summary');
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });

    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledTimes(1);

    // loading 态同样短路
    let resolveSummary!: (value: string) => void;
    mocks.analyzeReleaseSummary.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveSummary = resolve;
        }),
    );
    const second: Release = { ...release, id: 101 };
    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.generateSummary(second);
      await Promise.resolve();
    });
    await act(async () => {
      await result.current.generateSummary(second);
    });
    expect(result.current.summaries[101]?.status).toBe('loading');
    resolveSummary('# late');
    await act(async () => {
      await pending;
    });
  });

  it('collapses same-tick consecutive generateSummary calls into a single request', async () => {
    // loading 守卫读渲染快照：同一事件循环内（同步双调用）第二次仍看到旧快照，
    // 依赖 summaryAbortRefs 的同步门卫去重（包含异步缓存读取窗口）。
    mocks.analyzeReleaseSummary.mockImplementation(() => new Promise<string>(() => undefined));
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      void result.current.generateSummary(release);
      void result.current.generateSummary(release);
      await Promise.resolve();
    });
    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledTimes(1);
    expect(result.current.summaries[100]?.status).toBe('loading');
  });

  it('stores the error state and toasts on failure', async () => {
    mocks.analyzeReleaseSummary.mockRejectedValue(new Error('model offline'));
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(result.current.summaries[100]).toMatchObject({
      status: 'error',
      error: '网络连接失败，请检查网络设置后重试。',
      errorInfo: { kind: 'unknown', detail: 'model offline' },
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      '总结生成失败：网络连接失败，请检查网络设置后重试。',
      'error',
    );
  });

  it('stays silent on AbortError', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    mocks.analyzeReleaseSummary.mockRejectedValue(abortError);
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(result.current.summaries[100]).toEqual({ status: 'loading' });
  });

  it('aborts all in-flight summary requests on unmount', async () => {
    const signals: AbortSignal[] = [];
    mocks.analyzeReleaseSummary.mockImplementation(
      (_body: string, _meta: unknown, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<string>(() => undefined);
      },
    );
    const { result, unmount } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      void result.current.generateSummary(release);
      await Promise.resolve();
    });
    expect(signals[0].aborted).toBe(false);
    unmount();
    expect(signals[0].aborted).toBe(true);
  });

  it('cancelSummaryRequests aborts in-flight requests without unmounting', async () => {
    const signals: AbortSignal[] = [];
    mocks.analyzeReleaseSummary.mockImplementation(
      (_body: string, _meta: unknown, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<string>(() => undefined);
      },
    );
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      void result.current.generateSummary(release);
      await Promise.resolve();
    });
    act(() => {
      result.current.cancelSummaryRequests();
    });
    expect(signals[0].aborted).toBe(true);
  });

  it('reset cancels in-flight summaries so they cannot write back after clearing', async () => {
    // abort 感知 mock：真实 fetch 在 signal 中止时会以 AbortError 拒绝
    const resolvers: Array<(value: string) => void> = [];
    mocks.analyzeReleaseSummary.mockImplementation(
      (_b: string, _m: unknown, signal: AbortSignal) =>
        new Promise<string>((resolve, reject) => {
          resolvers.push((value: string) => {
            if (signal.aborted) {
              const abortError = new Error('Aborted');
              abortError.name = 'AbortError';
              reject(abortError);
            } else {
              resolve(value);
            }
          });
        }),
    );
    const { result } = renderHook(() => useReleaseArtifactActions());

    await act(async () => {
      void result.current.generateSummary(release);
      await Promise.resolve();
    });
    expect(result.current.summaries[100]?.status).toBe('loading');

    act(() => {
      result.current.reset();
    });
    expect(result.current.summaries).toEqual({});

    // 模拟迟到的完成：请求已被 reset 取消，结果不得回写
    resolvers[0]('# stale');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(result.current.summaries).toEqual({});
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('reset discards late results even when the service ignores the abort signal', async () => {
    // H1 回归：resolve 型 mock（忽略 signal，不抛 AbortError）——修复前会把迟到
    // 的 done 回写进刚清空的状态；修复后由 post-await aborted 守卫丢弃。
    let resolveSummary!: (value: string) => void;
    mocks.analyzeReleaseSummary.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveSummary = resolve;
        }),
    );
    const { result } = renderHook(() => useReleaseArtifactActions());

    await act(async () => {
      void result.current.generateSummary(release);
      await Promise.resolve();
    });
    expect(result.current.summaries[100]?.status).toBe('loading');

    act(() => {
      result.current.reset();
    });
    expect(result.current.summaries).toEqual({});

    resolveSummary('# stale');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(result.current.summaries).toEqual({});
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('reset clears summaries and rpc download states', async () => {
    mocks.sendToRpcDownload.mockResolvedValue({ success: true });
    mocks.analyzeReleaseSummary.mockResolvedValue('# Summary');
    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.sendRpcDownload({ url: 'https://x/a.zip', name: 'a.zip' });
      await result.current.generateSummary(release);
    });
    expect(result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Summary',
      fromCache: false,
      model: 'ai-model',
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.summaries).toEqual({});
    expect(result.current.rpcDownloadStates).toEqual({});
  });

  it('hits cached summary across hook remount without calling AI again', async () => {
    mocks.analyzeReleaseSummary.mockResolvedValue('# Cached summary');
    const firstMount = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await firstMount.result.current.generateSummary(release);
    });
    expect(firstMount.result.current.summaries[100]?.fromCache).toBe(false);
    firstMount.unmount();

    const secondMount = renderHook(() => useReleaseArtifactActions());
    expect(secondMount.result.current.summaries).toEqual({});
    await act(async () => {
      await secondMount.result.current.generateSummary(release);
    });

    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledTimes(1);
    expect(secondMount.result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Cached summary',
      fromCache: true,
      model: 'ai-model',
    });
    expect(secondMount.result.current.summaries[100]?.cachedAt).toEqual(expect.any(Number));
  });

  it('serves cached summary even when no active AI config is present', async () => {
    const cachedAt = Date.now() - 60_000;
    await releaseSummaryCacheStorage.set({
      releaseId: release.id,
      repoFullName: release.repository.full_name,
      tagName: release.tag_name,
      language: 'zh',
      bodyHash: hashReleaseBody(release.body || ''),
      content: '# Pre-cached',
      model: 'cached-model',
      configName: 'Saved AI',
      updatedAt: cachedAt,
    });
    storeState.aiConfigs = [];
    storeState.activeAIConfig = null;

    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });

    expect(mocks.analyzeReleaseSummary).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(result.current.summaries[100]).toEqual({
      status: 'done',
      content: '# Pre-cached',
      fromCache: true,
      cachedAt,
      model: 'cached-model',
    });
  });

  it('force: true regenerates and overwrites cached summary, while missing config preserves displayed summary', async () => {
    mocks.analyzeReleaseSummary.mockResolvedValueOnce('# First');
    mocks.analyzeReleaseSummary.mockResolvedValueOnce('# Regenerated');

    const { result, rerender, unmount } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(result.current.summaries[100]?.content).toBe('# First');

    // Missing config on force must toast without wiping existing displayed summary
    storeState.activeAIConfig = null;
    act(() => {
      rerender();
    });
    await act(async () => {
      await result.current.generateSummary(release, { force: true });
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      '请先在设置中配置AI服务。',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: '打开 AI 设置',
          onClick: expect.any(Function),
        }),
      }),
    );
    expect(result.current.summaries[100]?.content).toBe('# First');

    // Restore config and force regenerate
    storeState.activeAIConfig = 'ai-config';
    act(() => {
      rerender();
    });
    await act(async () => {
      await result.current.generateSummary(release, { force: true });
    });
    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledTimes(2);
    expect(result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Regenerated',
      fromCache: false,
      model: 'ai-model',
    });
    unmount();

    // Fresh mount reads overwritten cache entry
    const secondMount = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await secondMount.result.current.generateSummary(release);
    });
    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledTimes(2);
    expect(secondMount.result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Regenerated',
      fromCache: true,
    });
  });

  it('preserves previous cached entry in storage when force: true regeneration fails, and explicit retry bypasses cache', async () => {
    mocks.analyzeReleaseSummary.mockResolvedValueOnce('# Stable cached');
    mocks.analyzeReleaseSummary.mockRejectedValueOnce(new Error('upstream timeout'));
    mocks.analyzeReleaseSummary.mockResolvedValueOnce('# Retried fresh');

    const firstMount = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await firstMount.result.current.generateSummary(release);
    });
    await act(async () => {
      await firstMount.result.current.generateSummary(release, { force: true });
    });
    expect(firstMount.result.current.summaries[100]).toMatchObject({
      status: 'error',
      error: '请求超时，请检查网络连接后重试。',
      retryForce: true,
      errorInfo: { kind: 'timeout', detail: 'upstream timeout' },
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      '总结生成失败：请求超时，请检查网络连接后重试。',
      'error',
    );

    // Clicking "Retry" (calls generateSummary without force) must bypass the old cache and invoke AI
    await act(async () => {
      await firstMount.result.current.generateSummary(release);
    });
    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledTimes(3);
    expect(firstMount.result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Retried fresh',
      fromCache: false,
    });
    firstMount.unmount();

    // If a forced failure is NOT retried and the user remounts, the previous cached entry still recovers
    mocks.analyzeReleaseSummary.mockRejectedValueOnce(new Error('second failure'));
    const secondMount = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await secondMount.result.current.generateSummary(release, { force: true });
    });
    expect(secondMount.result.current.summaries[100]?.status).toBe('error');
    secondMount.unmount();

    const thirdMount = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await thirdMount.result.current.generateSummary(release);
    });
    expect(thirdMount.result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Retried fresh',
      fromCache: true,
    });
  });

  it('skips cache reads and writes when releaseSummary cache is disabled', async () => {
    storeState.aiCacheSettings.releaseSummary.enabled = false;
    mocks.analyzeReleaseSummary.mockResolvedValueOnce('# Live 1');
    mocks.analyzeReleaseSummary.mockResolvedValueOnce('# Live 2');

    const firstMount = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await firstMount.result.current.generateSummary(release);
    });
    expect(firstMount.result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Live 1',
      fromCache: false,
    });
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(0);
    firstMount.unmount();

    const secondMount = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await secondMount.result.current.generateSummary(release);
    });
    expect(mocks.analyzeReleaseSummary).toHaveBeenCalledTimes(2);
    expect(secondMount.result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# Live 2',
      fromCache: false,
    });
  });

  it('removes non-loading summaries on cache clear event while keeping loading entries', async () => {
    mocks.analyzeReleaseSummary.mockResolvedValueOnce('# Done summary');
    mocks.analyzeReleaseSummary.mockImplementationOnce(() => new Promise<string>(() => undefined));

    const { result } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    const secondRelease: Release = { ...release, id: 101 };
    await act(async () => {
      void result.current.generateSummary(secondRelease);
      await Promise.resolve();
    });
    expect(result.current.summaries[100]?.status).toBe('done');
    expect(result.current.summaries[101]?.status).toBe('loading');

    await act(async () => {
      await releaseSummaryCacheStorage.clearAll();
    });

    expect(result.current.summaries[100]).toBeUndefined();
    expect(result.current.summaries[101]?.status).toBe('loading');
  });

  it('cancels in-flight requests and clears summaries when UI language changes', async () => {
    const signals: AbortSignal[] = [];
    mocks.analyzeReleaseSummary
      .mockResolvedValueOnce('# 中文总结')
      .mockImplementationOnce((_body: string, _meta: unknown, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<string>(() => undefined);
      })
      .mockResolvedValueOnce('# English summary');

    const { result, rerender } = renderHook(() => useReleaseArtifactActions());
    await act(async () => {
      await result.current.generateSummary(release);
    });
    const secondRelease: Release = { ...release, id: 101 };
    await act(async () => {
      void result.current.generateSummary(secondRelease);
      await Promise.resolve();
    });
    expect(result.current.summaries[100]?.content).toBe('# 中文总结');
    expect(signals[0].aborted).toBe(false);

    storeState.language = 'en';
    act(() => {
      rerender();
    });

    expect(signals[0].aborted).toBe(true);
    expect(result.current.summaries).toEqual({});

    await act(async () => {
      await result.current.generateSummary(release);
    });
    expect(result.current.summaries[100]).toMatchObject({
      status: 'done',
      content: '# English summary',
      fromCache: false,
    });
  });
});

describe('useReleaseArtifactActions.generateRangeSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.analyzeReleaseRangeSummary.mockReset();
    storeState = createStoreState();
  });

  it('does not reuse a cached range summary after the combined changelog changes', async () => {
    mocks.analyzeReleaseRangeSummary
      .mockResolvedValueOnce('# Range summary A')
      .mockResolvedValueOnce('# Range summary B');

    const request = {
      repoFullName: 'owner/repo',
      fromTag: 'v1.0.0',
      toTag: 'v1.1.0',
      versionCount: 2,
      combinedChangelog: '## v1.1.0\n- Initial changelog content',
      breakingChanges: [],
    };
    const rangeKey = computeReleaseRangeSummaryKey(
      request.repoFullName,
      request.fromTag,
      request.toTag,
    );
    const { result } = renderHook(() => useReleaseArtifactActions());

    await act(async () => {
      await result.current.generateRangeSummary(request);
    });
    expect(result.current.rangeSummaries[rangeKey]?.content).toBe('# Range summary A');

    act(() => {
      result.current.reset();
    });
    await act(async () => {
      await result.current.generateRangeSummary({
        ...request,
        combinedChangelog: '## v1.1.0\n- Updated changelog content',
      });
    });

    expect(mocks.analyzeReleaseRangeSummary).toHaveBeenCalledTimes(2);
    expect(result.current.rangeSummaries[rangeKey]).toMatchObject({
      status: 'done',
      content: '# Range summary B',
      fromCache: false,
    });
  });
});

describe('useDesktopReleaseDownloads', () => {
  const makeBridge = (overrides: Record<string, unknown> = {}) => ({
    start: vi.fn(),
    cancel: vi.fn().mockResolvedValue({ success: true }),
    retry: vi.fn(),
    updateChecksum: vi.fn().mockResolvedValue({
      success: true,
      task: { id: 'dl-1', checksumStatus: 'verified' },
    }),
    list: vi.fn().mockResolvedValue([]),
    onUpdated: vi.fn(() => () => {}),
    ...overrides,
  });

  const setBridge = (bridge: Record<string, unknown>) => {
    (window as unknown as { electronAPI?: unknown }).electronAPI = { downloads: bridge };
  };

  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('cancels the in-flight download when preparing is canceled after start was requested', async () => {
    let resolveStart!: (value: unknown) => void;
    const startPromise = new Promise((resolve) => {
      resolveStart = resolve;
    });
    const bridge = makeBridge({ start: vi.fn(() => startPromise) });
    setBridge(bridge);

    const { result } = renderHook(() => useDesktopReleaseDownloads());
    const preparing = result.current.prepareAndStartDownload('asset-key', () => ({
      url: 'https://github.com/o/r/releases/download/v1/app.dmg',
      fileName: 'app.dmg',
      key: 'asset-key',
    }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.preparingKeys.has('asset-key')).toBe(true);

    act(() => {
      result.current.cancelPreparing('asset-key');
    });
    expect(result.current.preparingKeys.has('asset-key')).toBe(false);

    await act(async () => {
      resolveStart({ success: true, task: { id: 'dl-race', key: 'asset-key' } });
      await preparing;
    });
    expect(bridge.cancel).toHaveBeenCalledWith('dl-race');
  });

  it('starts without checksum when skipping and backfills the resolved checksum afterwards', async () => {
    const bridge = makeBridge({
      start: vi.fn().mockResolvedValue({ success: true, task: { id: 'dl-skip' } }),
    });
    setBridge(bridge);
    const { result } = renderHook(() => useDesktopReleaseDownloads());

    const buildRequest = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<null>((resolve) => {
          signal.addEventListener('abort', () => resolve(null));
        }),
    );
    const preparing = result.current.prepareAndStartDownload('asset-key', buildRequest);
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.preparingKeys.has('asset-key')).toBe(true);

    const hash = 'b'.repeat(64);
    await act(async () => {
      await result.current.skipChecksumAndStart(
        'asset-key',
        {
          url: 'https://github.com/o/r/releases/download/v1/app.dmg',
          fileName: 'app.dmg',
          key: 'asset-key',
        },
        async () => ({ expectedSha256: hash, fetchFailed: false }),
      );
      await preparing;
    });

    expect(bridge.start).toHaveBeenCalledTimes(1);
    expect(bridge.start.mock.calls[0][0]).toMatchObject({ key: 'asset-key' });
    expect(bridge.start.mock.calls[0][0].expectedSha256).toBeUndefined();
    await vi.waitFor(() =>
      expect(bridge.updateChecksum).toHaveBeenCalledWith('dl-skip', {
        expectedSha256: hash,
        checksumFetchFailed: false,
      }),
    );
  });
});

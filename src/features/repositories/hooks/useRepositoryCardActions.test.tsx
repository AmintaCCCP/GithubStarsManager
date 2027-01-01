import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import { GitHubArchivedRepositoryError } from '../../../services/githubApi';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
} from '../../../utils/releaseSources';
import { useRepositoryCardActions } from './useRepositoryCardActions';
import { cancelActiveSimilarSearch } from './useSimilarRepositorySearch';
import { useAppStore } from '../../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  analyzeRepository: vi.fn(),
  createFailedAnalysisResult: vi.fn((error: string) => ({
    analyzed_at: '2026-08-25T00:00:00.000Z',
    analysis_error: error,
  })),
  runSimilarRepositoryPipeline: vi.fn(),
  aiServiceConstructor: vi.fn(),
  crossEncoderConstructor: vi.fn(),
  isAbortError: vi.fn((error: unknown) =>
    Boolean(error && typeof error === 'object' && 'name' in error && error.name === 'AbortError'),
  ),
  forceSyncToBackend: vi.fn(),
  unstarRepository: vi.fn(),
  getRepositoryReadme: vi.fn(),
  loggerInfo: vi.fn(),
  safeWriteText: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../../services/aiAnalysisHelper', () => ({
  analyzeRepository: mocks.analyzeRepository,
  createFailedAnalysisResult: mocks.createFailedAnalysisResult,
}));

vi.mock('../../../services/vectorSearchService', () => ({
  EmbeddingClient: vi.fn(),
  VectorSearchService: vi.fn(),
  createEmbeddingClient: vi.fn(() => ({})),
  createVectorStore: vi.fn(() => ({})),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: mocks.aiServiceConstructor,
  isAbortError: mocks.isAbortError,
}));

vi.mock('../../../services/crossEncoderReranker', () => ({
  CrossEncoderReranker: mocks.crossEncoderConstructor,
  createCrossEncoderReranker: (...args: unknown[]) => new mocks.crossEncoderConstructor(...args),
}));

vi.mock('../../../services/similarRepositoryPipeline', () => ({
  runSimilarRepositoryPipeline: mocks.runSimilarRepositoryPipeline,
}));

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: mocks.forceSyncToBackend,
}));

vi.mock('../../../services/githubApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/githubApi')>();
  return {
    ...actual,
    GitHubApiService: class {
      unstarRepository = mocks.unstarRepository;
      getRepositoryReadme = mocks.getRepositoryReadme;
    },
  };
});

vi.mock('../../../services/logger', () => ({
  logger: { info: mocks.loggerInfo },
}));

vi.mock('../../../utils/clipboardUtils', () => ({
  safeWriteText: mocks.safeWriteText,
}));

const repository: Repository = {
  id: 1,
  name: 'example-repository',
  full_name: 'owner/example-repository',
  description: 'Repository description',
  html_url: 'https://github.com/owner/example-repository',
  stargazers_count: 128,
  forks_count: 3,
  forks: 3,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  topics: ['test'],
};

const createStoreState = () => ({
  releaseSubscriptions: new Set<number>(),
  releaseSourceSettings: {
    enabledSourceIds: [STARRED_RELEASE_SOURCE_ID],
    watchCustomReleaseRepos: [] as ReturnType<typeof createCustomReleaseRepository>[],
    customReleaseRepos: [] as ReturnType<typeof createCustomReleaseRepository>[],
  },
  analyzingRepositoryIds: new Set<number>(),
  githubToken: 'github-token',
  activeAIConfig: 'ai-config',
  setAnalyzingRepository: vi.fn(),
  language: 'zh' as const,
  updateRepository: vi.fn(),
  deleteRepository: vi.fn(),
  vectorSearchConfig: {
    enabled: true,
    workerUrl: 'https://worker.example.com',
    authToken: 'worker-token',
    embeddingConfigId: 'embedding-config',
    indexMode: 'readme' as const,
    readmeMaxChars: 6000,
  },
  vectorSearchStatus: { connected: true, vectorCount: 1, dimensions: 1536 },
  embeddingConfigs: [
    {
      id: 'embedding-config',
      name: 'Test embedding',
      apiType: 'openai-compatible' as const,
      baseUrl: 'https://example.com/v1',
      apiKey: 'embedding-key',
      model: 'embedding-model',
      dimensions: 1536,
      isActive: true,
    },
  ],
  activeEmbeddingConfig: 'embedding-config',
  repositories: [repository],
  similarView: null as import('../../../types').SimilarViewState | null,
  startSimilarView: vi.fn(),
  enterSimilarView: vi.fn(),
  failSimilarView: vi.fn(),
  aiConfigs: [
    {
      id: 'ai-config',
      name: 'Test AI',
      baseUrl: 'https://example.com/v1',
      apiKey: 'ai-key',
      model: 'ai-model',
    },
  ],
  toggleReleaseSubscription: vi.fn(),
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(useAppStore);
const allCategories: [] = [];

const renderActions = (targetRepository = repository) =>
  renderHook(() => useRepositoryCardActions({ repository: targetRepository, allCategories }));

describe('useRepositoryCardActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: () => storeState,
    });
    mocks.confirm.mockResolvedValue(true);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    mocks.unstarRepository.mockResolvedValue(undefined);
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((callback: FrameRequestCallback) => {
        callback(performance.now());
        return 1;
      }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cancelActiveSimilarSearch();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns a stable view API while its dependencies are unchanged', () => {
    const { result, rerender } = renderActions();
    const actions = result.current;

    rerender();

    expect(result.current).toBe(actions);
  });

  it('aborts an in-flight analysis and clears the store marker on unmount', async () => {
    let capturedSignal: AbortSignal | undefined;
    mocks.analyzeRepository.mockImplementation(({ signal }: { signal: AbortSignal }) => {
      capturedSignal = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const { result, unmount } = renderActions();

    let analysisPromise!: Promise<void>;
    await act(async () => {
      analysisPromise = result.current.analyze();
    });
    await waitFor(() => expect(mocks.analyzeRepository).toHaveBeenCalledTimes(1));

    unmount();
    await expect(analysisPromise).resolves.toBeUndefined();

    expect(capturedSignal?.aborted).toBe(true);
    expect(storeState.setAnalyzingRepository).toHaveBeenCalledWith(repository.id, true);
    expect(storeState.setAnalyzingRepository).toHaveBeenLastCalledWith(repository.id, false);
  });

  it('does not start re-analysis when the confirmation is cancelled', async () => {
    mocks.confirm.mockResolvedValue(false);
    const analyzedRepository = {
      ...repository,
      analyzed_at: '2026-08-24T00:00:00.000Z',
    };
    const { result } = renderActions(analyzedRepository);

    await act(async () => {
      await result.current.analyze();
    });

    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.analyzeRepository).not.toHaveBeenCalled();
    expect(storeState.setAnalyzingRepository).not.toHaveBeenCalled();
  });

  it('reports an unavailable vector search without creating a search request', async () => {
    storeState.vectorSearchConfig.enabled = false;
    const { result } = renderActions();

    expect(result.current.vectorSearchAvailable).toBe(false);
    await act(async () => {
      await result.current.findSimilar();
    });

    expect(mocks.runSimilarRepositoryPipeline).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      '向量搜索未就绪：请先在设置中开启向量搜索并完成索引。',
      'error',
    );
  });

  it('stores the PR-03 failure patch and preserves the failure toast on AI errors', async () => {
    mocks.analyzeRepository.mockRejectedValue(new Error('model unavailable'));
    const { result } = renderActions();

    await act(async () => {
      await result.current.analyze();
    });

    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: repository.id,
        analyzed_at: '2026-08-25T00:00:00.000Z',
        analysis_failed: true,
        analysis_error: 'model unavailable',
      }),
    );
    expect(mocks.toast).toHaveBeenCalledWith('AI分析失败，请检查AI配置和网络连接。', 'error');
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
  });

  it('stores the PR-03 success patch without triggering a backend sync', async () => {
    mocks.analyzeRepository.mockResolvedValue({
      summary: 'AI summary',
      tags: ['ai-tag'],
      platforms: ['web'],
      custom_category: 'Tools',
      category_locked: true,
      analyzed_at: '2026-08-25T00:00:00.000Z',
    });
    const { result } = renderActions();

    await act(async () => {
      await result.current.analyze();
    });

    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: repository.id,
        ai_summary: 'AI summary',
        ai_tags: ['ai-tag'],
        analysis_failed: false,
      }),
    );
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
  });

  it('enters the similar view with a README-symmetric card query and without triggering a backend sync', async () => {
    mocks.runSimilarRepositoryPipeline.mockResolvedValue({
      repositories: [],
      diagnostics: {},
    });
    const { result } = renderActions();

    await act(async () => {
      await result.current.findSimilar();
    });

    expect(storeState.startSimilarView).toHaveBeenCalledWith(repository, expect.any(String));
    const requestId = storeState.startSimilarView.mock.calls[0][1] as string;
    expect(mocks.runSimilarRepositoryPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        source: repository,
        repositories: storeState.repositories,
        vectorConfig: storeState.vectorSearchConfig,
        aiService: expect.anything(),
        crossEncoder: expect.anything(),
        readmeFetcher: expect.any(Function),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(storeState.enterSimilarView).toHaveBeenCalledWith([], repository, requestId);
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('未找到相似的仓库。', 'info');
  });

  it('immediately enters loading state and blocks duplicate concurrent findSimilar triggers', async () => {
    let resolvePipeline!: (value: {
      repositories: Repository[];
      diagnostics: Record<string, unknown>;
    }) => void;
    mocks.runSimilarRepositoryPipeline.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipeline = resolve;
        }),
    );
    const similarRepo: Repository = {
      ...repository,
      id: 2,
      name: 'peer-repo',
      full_name: 'owner/peer-repo',
    };
    const { result } = renderActions();

    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.findSimilar();
    });

    // 同步点击后立即进入加载反馈态
    expect(storeState.startSimilarView).toHaveBeenCalledTimes(1);
    expect(storeState.startSimilarView).toHaveBeenCalledWith(repository, expect.any(String));
    expect(result.current.isFindingSimilar).toBe(true);

    // 重复点击应被防重入拦截，不触发并发请求
    await act(async () => {
      await result.current.findSimilar();
    });
    await waitFor(() => expect(mocks.runSimilarRepositoryPipeline).toHaveBeenCalledTimes(1));
    expect(storeState.startSimilarView).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvePipeline({ repositories: [similarRepo], diagnostics: {} });
      await firstPromise;
    });

    const requestId = storeState.startSimilarView.mock.calls[0][1] as string;
    expect(storeState.enterSimilarView).toHaveBeenCalledWith([similarRepo], repository, requestId);
    expect(result.current.isFindingSimilar).toBe(false);
  });

  it('records error state and restores interactive state when findSimilar fails', async () => {
    mocks.runSimilarRepositoryPipeline.mockRejectedValue(new Error('Vector worker timeout'));
    const { result } = renderActions();

    await act(async () => {
      await result.current.findSimilar();
    });

    const requestId = storeState.startSimilarView.mock.calls[0][1] as string;
    expect(storeState.failSimilarView).toHaveBeenCalledWith('Vector worker timeout', requestId);
    expect(storeState.enterSimilarView).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('Vector worker timeout', 'error');
    expect(result.current.isFindingSimilar).toBe(false);
  });

  it('reads the latest repositories snapshot via getState in findSimilar without subscribing to repositories', async () => {
    mocks.runSimilarRepositoryPipeline.mockResolvedValue({
      repositories: [],
      diagnostics: {},
    });
    const { result } = renderActions();

    // Update repositories in storeState without rerendering the hook
    const updatedRepositories = [
      repository,
      { ...repository, id: 2, name: 'second-repo', full_name: 'owner/second-repo' },
    ];
    storeState = { ...storeState, repositories: updatedRepositories };

    await act(async () => {
      await result.current.findSimilar();
    });

    expect(mocks.runSimilarRepositoryPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        source: repository,
        repositories: updatedRepositories,
      }),
    );
  });

  it('survives source card unmount and aborts cleanly when cancelled explicitly', async () => {
    let capturedSignal: AbortSignal | undefined;
    mocks.runSimilarRepositoryPipeline.mockImplementation(({ signal }: { signal: AbortSignal }) => {
      capturedSignal = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const { result, unmount } = renderActions();

    let promise!: Promise<void>;
    await act(async () => {
      promise = result.current.findSimilar();
    });
    await waitFor(() => expect(mocks.runSimilarRepositoryPipeline).toHaveBeenCalledTimes(1));

    // 进入相似视图加载态会卸载源卡片，不能因此误中止请求
    unmount();
    expect(capturedSignal?.aborted).toBe(false);

    // 用户点击取消或重置相似视图时才中止在途请求
    cancelActiveSimilarSearch();
    await expect(promise).resolves.toBeUndefined();

    expect(capturedSignal?.aborted).toBe(true);
    expect(storeState.enterSimilarView).not.toHaveBeenCalled();
    expect(storeState.failSimilarView).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('does not delete local data or trigger a backend sync when remote unstar fails', async () => {
    mocks.unstarRepository.mockRejectedValue(new Error('GitHub unavailable'));
    const { result } = renderActions();

    await act(async () => {
      await result.current.unstar();
    });

    expect(storeState.deleteRepository).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('取消 Star 失败，请检查网络连接或重新登录。', 'error');
  });

  it('syncs only after a successful remote unstar and local deletion', async () => {
    const { result } = renderActions();

    await act(async () => {
      await result.current.unstar();
    });

    expect(mocks.unstarRepository).toHaveBeenCalledWith('owner', 'example-repository');
    expect(storeState.deleteRepository).toHaveBeenCalledWith(repository.id);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledWith('已成功取消 Star', 'success');
  });

  it('exposes strict tri-state isArchived and blocks unstar before confirm when repository is archived', async () => {
    const { result: unknownResult } = renderActions({ ...repository, archived: undefined });
    expect(unknownResult.current.isArchived).toBe(false);

    const { result: unarchivedResult } = renderActions({ ...repository, archived: false });
    expect(unarchivedResult.current.isArchived).toBe(false);

    const { result: archivedResult } = renderActions({ ...repository, archived: true });
    expect(archivedResult.current.isArchived).toBe(true);

    await act(async () => {
      await archivedResult.current.unstar();
    });

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.unstarRepository).not.toHaveBeenCalled();
    expect(storeState.deleteRepository).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作。',
      'warning',
    );
  });

  it('shows the archived restriction toast when remote unstar rejects with GitHubArchivedRepositoryError', async () => {
    mocks.unstarRepository.mockRejectedValue(new GitHubArchivedRepositoryError());
    const { result } = renderActions({ ...repository, archived: undefined });

    await act(async () => {
      await result.current.unstar();
    });

    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(storeState.deleteRepository).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作。',
      'warning',
    );
  });

  it('treats external watch/custom sources as tracked and shows a soft toast when removing starred subscription while external sources remain active', () => {
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [
        createCustomReleaseRepository('owner/example-repository', WATCH_CUSTOM_RELEASE_SOURCE_ID)!,
      ],
      customReleaseRepos: [],
    };
    const { result, rerender } = renderActions();

    expect(result.current.isSubscribed).toBe(true);
    expect(result.current.isStarredSubscribed).toBe(false);
    expect(result.current.externalReleaseSources).toEqual([WATCH_CUSTOM_RELEASE_SOURCE_ID]);

    act(() => {
      result.current.toggleReleaseSubscription();
    });
    expect(storeState.toggleReleaseSubscription).toHaveBeenCalledWith(repository.id);
    expect(mocks.toast).not.toHaveBeenCalled();

    storeState.releaseSubscriptions = new Set([repository.id]);
    rerender();
    expect(result.current.isStarredSubscribed).toBe(true);
    expect(result.current.activeReleaseSources).toEqual([
      STARRED_RELEASE_SOURCE_ID,
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    ]);

    act(() => {
      result.current.toggleReleaseSubscription();
    });
    expect(storeState.toggleReleaseSubscription).toHaveBeenLastCalledWith(repository.id);
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('Watch 仓库'), 'info');
  });

  it('treats starred subscription as inactive and shows an info toast without mutating store when starred release source is disabled', () => {
    storeState.releaseSubscriptions = new Set([repository.id]);
    storeState.releaseSourceSettings = {
      enabledSourceIds: [WATCH_CUSTOM_RELEASE_SOURCE_ID],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [],
    };
    const { result } = renderActions();

    expect(result.current.isStarredSourceEnabled).toBe(false);
    expect(result.current.isStarredSubscribed).toBe(false);
    expect(result.current.isSubscribed).toBe(false);

    act(() => {
      result.current.toggleReleaseSubscription();
    });

    expect(storeState.toggleReleaseSubscription).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      '星标订阅来源已关闭，请在 Release 来源设置中启用后再订阅。',
      'info',
    );
  });

  it('copies repository html_url, sets temporary isLinkCopied state, and shows success toast', async () => {
    vi.useFakeTimers();
    try {
      mocks.safeWriteText.mockResolvedValue({ success: true });
      const { result } = renderHook(() => useRepositoryCardActions({ repository, allCategories }));

      let copied = false;
      await act(async () => {
        copied = await result.current.copyLink();
      });

      expect(copied).toBe(true);
      expect(mocks.safeWriteText).toHaveBeenCalledWith(
        'https://github.com/owner/example-repository',
      );
      expect(mocks.toast).toHaveBeenCalledWith('已复制仓库链接', 'success');
      expect(result.current.isLinkCopied).toBe(true);

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(result.current.isLinkCopied).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to https://github.com/${full_name} when html_url is missing or blank', async () => {
    mocks.safeWriteText.mockResolvedValue({ success: true });
    const repoWithoutUrl: Repository = {
      ...repository,
      html_url: '',
      full_name: 'octocat/hello-world',
    };
    const { result } = renderHook(() =>
      useRepositoryCardActions({ repository: repoWithoutUrl, allCategories }),
    );

    await act(async () => {
      await result.current.copyLink();
    });

    expect(mocks.safeWriteText).toHaveBeenCalledWith('https://github.com/octocat/hello-world');
    expect(mocks.toast).toHaveBeenCalledWith('已复制仓库链接', 'success');
  });

  it('shows error toast and keeps isLinkCopied false when clipboard write fails', async () => {
    mocks.safeWriteText.mockResolvedValue({
      success: false,
      error: '剪贴板写入被拒绝',
    });
    const { result } = renderHook(() => useRepositoryCardActions({ repository, allCategories }));

    let copied = true;
    await act(async () => {
      copied = await result.current.copyLink();
    });

    expect(copied).toBe(false);
    expect(result.current.isLinkCopied).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('剪贴板写入被拒绝', 'error');
  });

  it('falls back to localized copy-link-failed toast when clipboard fails without a message', async () => {
    mocks.safeWriteText.mockResolvedValue({ success: false });
    const { result } = renderHook(() => useRepositoryCardActions({ repository, allCategories }));

    await act(async () => {
      await result.current.copyLink();
    });

    expect(mocks.toast).toHaveBeenCalledWith('复制仓库链接失败', 'error');
  });
});

describe('useRepositoryCardActions cold lazy pipeline import', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    Object.assign(mockUseAppStore, { getState: () => storeState });
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((callback: FrameRequestCallback) => {
        callback(performance.now());
        return 1;
      }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('drops a similar search aborted while the cold lazy pipeline module import is still pending', async () => {
    // A fresh module instance has an empty lazy-import cache, so the first search
    // must yield to the dynamic import before the pipeline can run.
    vi.resetModules();
    const fresh = await import('./useRepositoryCardActions');
    const freshSearch = await import('./useSimilarRepositorySearch');
    const { result } = renderHook(() =>
      fresh.useRepositoryCardActions({ repository, allCategories }),
    );
    let promise!: Promise<void>;
    act(() => {
      promise = result.current.findSimilar();
      freshSearch.cancelActiveSimilarSearch();
    });
    await act(async () => {
      await promise;
    });

    expect(mocks.runSimilarRepositoryPipeline).not.toHaveBeenCalled();
    expect(storeState.enterSimilarView).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.any(String), 'error');
  });
});

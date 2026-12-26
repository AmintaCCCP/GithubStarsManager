import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NAVIGATE_SETTINGS_TAB_EVENT,
  PENDING_SETTINGS_TAB_KEY,
} from '../../../hooks/useWebHashRouting';
import type { Category, Repository, VectorSearchConfig } from '../../../types';
import {
  applyListsToRepositories,
  countNewStarredRepositories,
  mergeStarredRepositories,
  planListCategories,
  useSearchActions,
} from './useSearchActions';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  embed: vi.fn(),
  vectorQuery: vi.fn(),
  runVectorSearchPipeline: vi.fn(),
  searchRepositoriesWithSelection: vi.fn(),
  getAllStarredRepositories: vi.fn(),
  getUserLists: vi.fn(),
  forceSyncToBackend: vi.fn(),
}));

vi.mock('../../../store/useAppStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../store/useAppStore')>();
  return { ...actual, useAppStore: mocks.useAppStore };
});

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: vi.fn() }),
}));

vi.mock('../../../services/vectorSearchService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/vectorSearchService')>();
  return {
    ...actual,
    EmbeddingClient: class {
      embed = mocks.embed;
    },
    VectorSearchService: class {
      query = mocks.vectorQuery;
    },
  };
});

vi.mock('../../../services/aiService', () => ({
  AIService: class {
    searchRepositoriesWithSelection = mocks.searchRepositoriesWithSelection;
  },
  isAbortError: (error: unknown) =>
    Boolean(
      error &&
      typeof error === 'object' &&
      'name' in error &&
      (error as { name?: unknown }).name === 'AbortError',
    ),
}));

vi.mock('../../../services/githubApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/githubApi')>();
  return {
    ...actual,
    GitHubApiService: class {
      getAllStarredRepositories = mocks.getAllStarredRepositories;
    },
  };
});

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getAllStarredRepositories: mocks.getAllStarredRepositories,
  }),
  createGitHubListsApiService: () => ({
    getUserLists: mocks.getUserLists,
  }),
}));

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: mocks.forceSyncToBackend,
}));

vi.mock('../../../services/vectorSearchPipeline', () => ({
  runVectorSearchPipeline: mocks.runVectorSearchPipeline,
}));

const baseRepo = (
  overrides: Partial<Repository> & { id: number; full_name: string },
): Repository => ({
  name: overrides.full_name.split('/')[1] ?? 'repo',
  description: '',
  html_url: `https://github.com/${overrides.full_name}`,
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/a.png' },
  topics: [],
  ...overrides,
});

const createStoreState = () => ({
  repositories: [] as Repository[],
  aiConfigs: [
    {
      id: 'ai-config',
      name: 'Test AI',
      baseUrl: 'https://example.com/v1',
      apiKey: 'ai-key',
      model: 'ai-model',
    },
  ],
  activeAIConfig: 'ai-config',
  language: 'zh' as const,
  setSearchFilters: vi.fn(),
  setSearchResults: vi.fn(),
  githubToken: 'github-token' as string | null,
  setRepositories: vi.fn(),
  setLastSync: vi.fn(),
  setSyncingStars: vi.fn(),
  setCurrentView: vi.fn(),
  syncMode: 'stars-only' as 'stars-only' | 'stars-and-lists',
  user: { login: 'me' } as { login: string } | null,
  addCustomCategory: vi.fn(),
  customCategories: [] as Category[],
  hiddenDefaultCategoryIds: [] as string[],
  defaultCategoryOverrides: {},
  vectorSearchConfig: {
    enabled: false,
    workerUrl: '',
    authToken: '',
    embeddingConfigId: 'emb',
    indexMode: 'description' as const,
    readmeMaxChars: 6000,
  } as VectorSearchConfig,
  embeddingConfigs: [
    {
      id: 'emb',
      name: 'Test embedding',
      apiType: 'openai-compatible' as const,
      baseUrl: 'https://example.com/v1',
      apiKey: 'emb-key',
      model: 'emb-model',
    },
  ],
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(mocks.useAppStore);

const identity = <T,>(repos: T[]): T[] => repos;

// resetAllMocks 会连同 useAppStore 的 mockImplementation 一起清掉，每次重建。
// 用 resetAllMocks 而非 clearAllMocks：后者不清实现，mockRejectedValue 等会
// 泄漏进后续用例，形成用例顺序依赖。
const setupStoreMocks = () => {
  storeState = createStoreState();
  mocks.runVectorSearchPipeline.mockResolvedValue(null);
  mockUseAppStore.mockImplementation((selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState,
  );
  (mockUseAppStore as unknown as { getState: () => typeof storeState }).getState = () => storeState;
};

describe('useSearchActions.aiSearch (vector pipeline)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setupStoreMocks();
    storeState.vectorSearchConfig = {
      enabled: true,
      workerUrl: 'https://worker.example',
      authToken: 'worker-token',
      embeddingConfigId: 'emb',
      indexMode: 'description',
      readmeMaxChars: 6000,
      enableHyDE: true,
      enableReranking: true,
    };
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/low-star', stargazers_count: 1 }),
      baseRepo({ id: 2, full_name: 'owner/high-star', stargazers_count: 1000 }),
    ];
  });

  it('passes repositories, config and the outer signal to the pipeline, then preserves relevance order', async () => {
    mocks.runVectorSearchPipeline.mockResolvedValue({
      repositories: [storeState.repositories[0], storeState.repositories[1]],
      scoreMap: new Map([
        ['1', 1],
        ['2', 0.5],
      ]),
      diagnostics: {},
    });
    const starSort = (repos: Repository[]) =>
      [...repos].sort((a, b) => b.stargazers_count - a.stargazers_count);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', starSort);
    });

    expect(mocks.runVectorSearchPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'foo',
        repositories: storeState.repositories,
        vectorConfig: storeState.vectorSearchConfig,
        signal: expect.any(AbortSignal),
      }),
    );
    expect(result.current.vectorScoreMapRef.current).toEqual({
      query: 'foo',
      scores: new Map([
        ['1', 1],
        ['2', 0.5],
      ]),
    });
    expect(storeState.setSearchResults).toHaveBeenCalledWith([
      storeState.repositories[0],
      storeState.repositories[1],
    ]);
    expect(result.current.skipNextTextSearchRef.current).toBe(true);
  });

  it('writes a legal empty state without falling back to keyword search', async () => {
    mocks.runVectorSearchPipeline.mockResolvedValue({
      repositories: [],
      scoreMap: new Map(),
      diagnostics: {},
    });

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });

    expect(storeState.setSearchResults).toHaveBeenCalledWith([]);
    expect(mocks.searchRepositoriesWithSelection).not.toHaveBeenCalled();
    expect(result.current.skipNextTextSearchRef.current).toBe(true);
  });

  it('falls back to keyword search only when the pipeline returns null', async () => {
    mocks.runVectorSearchPipeline.mockResolvedValue(null);
    mocks.searchRepositoriesWithSelection.mockResolvedValue([storeState.repositories[1]]);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });

    expect(mocks.searchRepositoriesWithSelection).toHaveBeenCalledTimes(1);
    expect(storeState.setSearchResults).toHaveBeenCalledWith([storeState.repositories[1]]);
  });

  it('does not fall back or write results when the pipeline is aborted', async () => {
    mocks.runVectorSearchPipeline.mockRejectedValue(new DOMException('cancel', 'AbortError'));
    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });

    expect(mocks.searchRepositoriesWithSelection).not.toHaveBeenCalled();
    expect(storeState.setSearchResults).not.toHaveBeenCalled();
    expect(storeState.setSearchFilters).not.toHaveBeenCalled();
  });

  it('aborts a superseded search and prevents its late result from being written', async () => {
    const signals: AbortSignal[] = [];
    mocks.runVectorSearchPipeline.mockImplementation((options: { signal: AbortSignal }) => {
      signals.push(options.signal);
      if (signals.length === 1) {
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () =>
            reject(new DOMException('cancel', 'AbortError')),
          );
        });
      }
      return Promise.resolve({
        repositories: [storeState.repositories[1]],
        scoreMap: new Map([['2', 1]]),
        diagnostics: {},
      });
    });

    const { result } = renderHook(() => useSearchActions());
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.aiSearch('first', identity);
    });
    await act(async () => {
      second = result.current.aiSearch('second', identity);
    });
    await act(async () => {
      await second;
      await first;
    });

    expect(signals[0].aborted).toBe(true);
    expect(storeState.setSearchResults).toHaveBeenCalledTimes(1);
    expect(storeState.setSearchResults).toHaveBeenCalledWith([storeState.repositories[1]]);
  });

  it('returns early for a blank query without touching search state', async () => {
    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('   ', identity);
    });
    expect(mocks.runVectorSearchPipeline).not.toHaveBeenCalled();
    expect(storeState.setSearchResults).not.toHaveBeenCalled();
    expect(storeState.setSearchFilters).not.toHaveBeenCalled();
    expect(result.current.isSearching).toBe(false);
    expect(result.current.searchOutcome).toBeNull();
  });

  it('records vector searchOutcome on healthy vector search and clears it via clearSearchOutcome', async () => {
    mocks.runVectorSearchPipeline.mockResolvedValue({
      repositories: [storeState.repositories[0]],
      scoreMap: new Map([['1', 1]]),
      diagnostics: {},
      degradation: {
        degraded: false,
        fallbackToKeyword: false,
        reason: null,
        rawEmbeddingFailed: false,
        idealEmbeddingFailed: false,
        rawDenseFailed: false,
        idealDenseFailed: false,
        emptyFusedRecall: false,
      },
    });

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });
    expect(result.current.searchOutcome).toEqual({ status: 'vector', reason: null });

    act(() => {
      result.current.clearSearchOutcome();
    });
    expect(result.current.searchOutcome).toBeNull();
  });

  it('records fallback searchOutcome when pipeline returns fallbackToKeyword degradation', async () => {
    mocks.runVectorSearchPipeline.mockResolvedValue({
      repositories: [],
      scoreMap: new Map(),
      diagnostics: {},
      degradation: {
        degraded: true,
        fallbackToKeyword: true,
        reason: 'embedding_failed',
        rawEmbeddingFailed: true,
        idealEmbeddingFailed: false,
        rawDenseFailed: false,
        idealDenseFailed: false,
        emptyFusedRecall: true,
      },
    });
    mocks.searchRepositoriesWithSelection.mockResolvedValue([storeState.repositories[0]]);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });

    expect(mocks.searchRepositoriesWithSelection).toHaveBeenCalledTimes(1);
    expect(result.current.searchOutcome).toEqual({
      status: 'fallback',
      reason: '智能搜索无法连接 AI 服务，已改用关键词匹配结果。',
    });
  });

  it('records fallback searchOutcome when pipeline throws a non-abort error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mocks.runVectorSearchPipeline.mockRejectedValue(new Error('worker 502'));
      mocks.searchRepositoriesWithSelection.mockResolvedValue([storeState.repositories[0]]);

      const { result } = renderHook(() => useSearchActions());
      await act(async () => {
        await result.current.aiSearch('foo', identity);
      });

      expect(result.current.searchOutcome).toEqual({
        status: 'fallback',
        reason: '智能搜索暂不可用，已改用关键词匹配结果。',
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('shows an error toast and records error searchOutcome on unexpected non-abort failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mocks.runVectorSearchPipeline.mockResolvedValue({
        repositories: [storeState.repositories[0]],
        scoreMap: new Map([['1', 1]]),
        diagnostics: {},
      });

      const { result } = renderHook(() => useSearchActions());
      await act(async () => {
        await result.current.aiSearch('foo', () => {
          throw new Error('unexpected filter crash');
        });
      });

      expect(mocks.toast).toHaveBeenCalledWith('搜索遇到意外错误，请重试。', 'error');
      expect(result.current.searchOutcome).toEqual({
        status: 'error',
        reason: '搜索遇到意外错误，请重试。',
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('does not set fallback/error outcome or show error toast when aborted', async () => {
    mocks.runVectorSearchPipeline.mockRejectedValue(new DOMException('cancel', 'AbortError'));
    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });

    expect(result.current.searchOutcome).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});

describe('useSearchActions.keywordSearch', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setupStoreMocks();
  });

  it('falls back to basic text search when AI selection fails and vector search found nothing', async () => {
    storeState.vectorSearchConfig = {
      enabled: true,
      workerUrl: 'https://worker.example',
      authToken: 'worker-token',
      embeddingConfigId: 'emb',
      indexMode: 'description',
      readmeMaxChars: 6000,
      enableHyDE: false,
    };
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/foo-repo' }),
      baseRepo({ id: 2, full_name: 'owner/bar-repo' }),
    ];
    mocks.embed.mockResolvedValue([[0.1]]);
    mocks.vectorQuery.mockResolvedValue([]);
    mocks.searchRepositoriesWithSelection.mockRejectedValue(new Error('ai down'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });
    warnSpy.mockRestore();

    expect(mocks.searchRepositoriesWithSelection).toHaveBeenCalledTimes(1);
    expect(storeState.setSearchResults).toHaveBeenCalledWith([storeState.repositories[0]]);
    expect(storeState.setSearchFilters).toHaveBeenCalledWith({ query: 'foo' });
    // AI 失败走基础文本搜索兜底：顺序非 AI 产物，无需挡 SearchBar 的过滤 effect
    expect(result.current.skipNextTextSearchRef.current).toBe(false);
  });

  it('presents an empty result when AI selection explicitly returns no relevant repositories', async () => {
    storeState.vectorSearchConfig = {
      enabled: true,
      workerUrl: 'https://worker.example',
      authToken: 'worker-token',
      embeddingConfigId: 'emb',
      indexMode: 'description',
      readmeMaxChars: 6000,
      enableHyDE: false,
    };
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/foo-repo' }),
      baseRepo({ id: 2, full_name: 'owner/bar-repo' }),
    ];
    mocks.embed.mockResolvedValue([[0.1]]);
    mocks.vectorQuery.mockResolvedValue([]);
    // 模型明确判断"没有相关仓库"：返回 [] 是合法结果，UI 应呈现空态而非全库噪声
    mocks.searchRepositoriesWithSelection.mockResolvedValue([]);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('完全不相关的东西', identity);
    });

    expect(storeState.setSearchResults).toHaveBeenCalledWith([]);
    expect(storeState.setSearchFilters).toHaveBeenCalledWith({ query: '完全不相关的东西' });
    // 空态是模型的明确判断，同样必须挡住 SearchBar 过滤 effect 的回填
    expect(result.current.skipNextTextSearchRef.current).toBe(true);
  });

  it('keeps the AI-provided ordering instead of the default star ordering', async () => {
    storeState.vectorSearchConfig = {
      enabled: true,
      workerUrl: 'https://worker.example',
      authToken: 'worker-token',
      embeddingConfigId: 'emb',
      indexMode: 'description',
      readmeMaxChars: 6000,
      enableHyDE: false,
    };
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/high-star', stargazers_count: 1000 }),
      baseRepo({ id: 2, full_name: 'owner/low-star', stargazers_count: 3 }),
    ];
    mocks.embed.mockResolvedValue([[0.1]]);
    mocks.vectorQuery.mockResolvedValue([]);
    // LLM 精选把低 star 的排在前面：applyFilters 的 star 降序不能覆盖该顺序
    mocks.searchRepositoriesWithSelection.mockResolvedValue([
      storeState.repositories[1],
      storeState.repositories[0],
    ]);
    // 模拟 SearchBar 真实的 applyFilters：按 star 降序排序
    const starSort = (repos: Repository[]) =>
      [...repos].sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0));

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', starSort);
    });

    expect(storeState.setSearchResults).toHaveBeenCalledWith([
      storeState.repositories[1],
      storeState.repositories[0],
    ]);
    // AI 结果的顺序/子集/空态不能被 SearchBar 的过滤 effect 用基础文本搜索覆盖：
    // keywordSearch 需像向量路径一样置位 skipNextTextSearchRef
    expect(result.current.skipNextTextSearchRef.current).toBe(true);
  });

  it('toasts the fallback reason when AI selection reports a failure', async () => {
    storeState.vectorSearchConfig = {
      enabled: true,
      workerUrl: 'https://worker.example',
      authToken: 'worker-token',
      embeddingConfigId: 'emb',
      indexMode: 'description',
      readmeMaxChars: 6000,
      enableHyDE: false,
    };
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/foo-repo' }),
      baseRepo({ id: 2, full_name: 'owner/bar-repo' }),
    ];
    mocks.embed.mockResolvedValue([[0.1]]);
    mocks.vectorQuery.mockResolvedValue([]);
    // 端点抖动/配置问题：service 回调 ai_failed，词法命中照常返回
    mocks.searchRepositoriesWithSelection.mockImplementation(
      (_repos: Repository[], _query: string, opts?: { onFallback?: (reason: string) => void }) => {
        opts?.onFallback?.('ai_failed');
        return Promise.resolve([storeState.repositories[0]]);
      },
    );

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });

    expect(mocks.toast).toHaveBeenCalledWith('AI 搜索未能完成，已改用关键词匹配结果。', 'warning');
    expect(storeState.setSearchResults).toHaveBeenCalledWith([storeState.repositories[0]]);
    // 兜底结果（加权词法 + CJK bigram 召回）优于过滤 effect 的 AND 整串匹配，
    // 必须置位 skipNextTextSearchRef 防止被其重设（CJK 查询会被重设为空）
    expect(result.current.skipNextTextSearchRef.current).toBe(true);
  });

  it('stops quietly without fallback results when the search is cancelled', async () => {
    storeState.vectorSearchConfig = {
      enabled: true,
      workerUrl: 'https://worker.example',
      authToken: 'worker-token',
      embeddingConfigId: 'emb',
      indexMode: 'description',
      readmeMaxChars: 6000,
      enableHyDE: false,
    };
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/foo-repo' }),
      baseRepo({ id: 2, full_name: 'owner/bar-repo' }),
    ];
    mocks.embed.mockResolvedValue([[0.1]]);
    mocks.vectorQuery.mockResolvedValue([]);
    // service 按契约把 AbortError 向上重抛：取消不是失败，hook 不做基础文本兜底
    mocks.searchRepositoriesWithSelection.mockRejectedValue(
      Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }),
    );

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.aiSearch('foo', identity);
    });

    expect(mocks.toast).not.toHaveBeenCalled();
    expect(storeState.setSearchResults).not.toHaveBeenCalled();
    expect(storeState.setSearchFilters).not.toHaveBeenCalled();
    expect(result.current.isSearching).toBe(false);
  });

  it('does not write results when cancellation races with a completed AI response', async () => {
    const controller = new AbortController();
    storeState.repositories = [baseRepo({ id: 1, full_name: 'owner/foo-repo' })];
    mocks.searchRepositoriesWithSelection.mockImplementation(() => {
      controller.abort();
      return Promise.resolve([storeState.repositories[0]]);
    });

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await expect(
        result.current.keywordSearch('foo', identity, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    expect(storeState.setSearchResults).not.toHaveBeenCalled();
    expect(storeState.setSearchFilters).not.toHaveBeenCalled();
  });

  it('supersedes an in-flight AI search: the previous signal aborts and writes nothing', async () => {
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/foo-repo' }),
      baseRepo({ id: 2, full_name: 'owner/bar-repo' }),
    ];
    const signals: Array<AbortSignal | undefined> = [];
    mocks.searchRepositoriesWithSelection.mockImplementation(
      (_repos: Repository[], _query: string, opts?: { signal?: AbortSignal }) => {
        signals.push(opts?.signal);
        // 模拟真实在途请求：signal abort 时以 AbortError 拒绝
        return new Promise<Repository[]>((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
          });
        });
      },
    );

    const { result } = renderHook(() => useSearchActions());
    let first!: Promise<boolean>;
    await act(async () => {
      first = result.current.aiSearch('first', identity);
    });
    // 第二次搜索（不 await：模拟仍在途）启动时中止第一次
    await act(async () => {
      result.current.aiSearch('second', identity);
    });
    // 第二次搜索的启动即中止第一次的在途 controller
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    await act(async () => {
      await first;
    });

    // 被取代的搜索不得写入结果，也不复位第二次搜索的 isSearching
    expect(storeState.setSearchResults).not.toHaveBeenCalled();
    expect(result.current.isSearching).toBe(true);
  });

  it('uses basic text search directly when no AI config exists', async () => {
    storeState.aiConfigs = [];
    storeState.repositories = [
      baseRepo({ id: 1, full_name: 'owner/foo-repo' }),
      baseRepo({ id: 2, full_name: 'owner/bar-repo' }),
    ];
    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.keywordSearch('foo', identity);
    });

    expect(mocks.searchRepositoriesWithSelection).not.toHaveBeenCalled();
    expect(storeState.setSearchResults).toHaveBeenCalledWith([storeState.repositories[0]]);
  });
});

describe('useSearchActions.syncStars', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setupStoreMocks();
  });

  it('keeps the setRepositories → forceSyncToBackend → setLastSync order and applies lists', async () => {
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    mocks.getUserLists.mockResolvedValue([
      { id: 'l1', name: 'MyList', isPrivate: false, items: ['owner/repo-one'] },
    ]);
    storeState.repositories = [baseRepo({ id: 1, full_name: 'owner/repo-one' })];
    // 预置与 list 同名的本地分类，使本用例不触发新建分类分支
    storeState.customCategories = [
      { id: 'custom-1', name: 'MyList', icon: 'x', isCustom: true, keywords: [] },
    ];

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-and-lists');
    });

    expect(storeState.setRepositories).toHaveBeenCalledTimes(1);
    const written = storeState.setRepositories.mock.calls[0][0] as Repository[];
    expect(written[0].custom_tags).toContain('MyList');
    // list 名命中同名本地分类 → 设分类并加锁
    expect(written[0].custom_category).toBe('MyList');
    expect(written[0].category_locked).toBe(true);
    expect(written[0].last_edited).toEqual(expect.any(String));

    const setOrder = storeState.setRepositories.mock.invocationCallOrder[0];
    const syncOrder = mocks.forceSyncToBackend.mock.invocationCallOrder[0];
    const lastSyncOrder = storeState.setLastSync.mock.invocationCallOrder[0];
    expect(setOrder).toBeLessThan(syncOrder);
    expect(syncOrder).toBeLessThan(lastSyncOrder);

    expect(mocks.toast).toHaveBeenCalledWith(
      '已同步 1 个 list，并应用到 1 个未锁定仓库：MyList(1)',
      'info',
    );
    expect(mocks.toast).toHaveBeenCalledWith('同步完成！所有仓库都是最新的。', 'info');
    expect(storeState.setSyncingStars).toHaveBeenCalledWith(true);
    expect(storeState.setSyncingStars).toHaveBeenLastCalledWith(false);
  });

  it('creates missing categories for cloud lists', async () => {
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    mocks.getUserLists.mockResolvedValue([
      { id: 'l1', name: 'BrandNewList', isPrivate: false, items: ['owner/repo-one'] },
    ]);
    storeState.repositories = [baseRepo({ id: 1, full_name: 'owner/repo-one' })];

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-and-lists');
    });

    expect(storeState.addCustomCategory).toHaveBeenCalledTimes(1);
    const created = storeState.addCustomCategory.mock.calls[0][0];
    expect(created.name).toBe('BrandNewList');
    expect(created.id).toMatch(/^custom-sync-\d+-0$/);
    expect(created.isCustom).toBe(true);
    expect(mocks.toast).toHaveBeenCalledWith(
      '已同步 1 个 list，并应用到 1 个未锁定仓库：BrandNewList(1)（新建 1 个分类）',
      'info',
    );
  });

  it('keeps the starred sync result when the list sync fails', async () => {
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    mocks.getUserLists.mockRejectedValue(new Error('lists unavailable'));
    storeState.repositories = [baseRepo({ id: 1, full_name: 'owner/repo-one' })];

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-and-lists');
    });

    expect(mocks.toast).toHaveBeenCalledWith(
      'List 同步失败，星标仓库已同步。请稍后重试，或检查 GitHub Token 权限（需 user scope）。',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: '重试',
          onClick: expect.any(Function),
        }),
      }),
    );
    expect(storeState.setRepositories).toHaveBeenCalledWith([
      expect.objectContaining({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('同步完成！所有仓库都是最新的。', 'info');
  });

  it('syncs lists when auto mode follows the stars-and-lists config', async () => {
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    mocks.getUserLists.mockResolvedValue([
      { id: 'l1', name: 'MyList', isPrivate: false, items: ['owner/repo-one'] },
    ]);
    storeState.repositories = [baseRepo({ id: 1, full_name: 'owner/repo-one' })];
    storeState.syncMode = 'stars-and-lists';
    storeState.customCategories = [
      { id: 'custom-1', name: 'MyList', icon: 'x', isCustom: true, keywords: [] },
    ];

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars();
    }); // mode 'auto'

    expect(mocks.getUserLists).toHaveBeenCalledTimes(1);
    const written = storeState.setRepositories.mock.calls[0][0] as Repository[];
    expect(written[0].custom_tags).toContain('MyList');
  });

  it('keeps the starred result and toasts the list failure when the user login is missing', async () => {
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    storeState.user = null;

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-and-lists');
    });

    expect(mocks.getUserLists).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      'List 同步失败，星标仓库已同步。请稍后重试，或检查 GitHub Token 权限（需 user scope）。',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: '重试',
          onClick: expect.any(Function),
        }),
      }),
    );
    expect(storeState.setRepositories).toHaveBeenCalledWith([
      expect.objectContaining({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
  });

  it('toasts the created-categories summary when no list item matches a local repo', async () => {
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-one' }),
    ]);
    mocks.getUserLists.mockResolvedValue([
      { id: 'l1', name: 'BrandNewList', isPrivate: false, items: [] },
    ]);
    storeState.repositories = [baseRepo({ id: 1, full_name: 'owner/repo-one' })];

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-and-lists');
    });

    expect(storeState.addCustomCategory).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('已同步 1 个 list（新建 1 个分类）。', 'info');
  });

  it('toasts the new-repositories count when the sync finds unseen repos', async () => {
    storeState.repositories = [baseRepo({ id: 1, full_name: 'owner/repo-one' })];
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-one' }),
      baseRepo({ id: 2, full_name: 'owner/repo-two' }),
    ]);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-only');
    });

    expect(mocks.toast).toHaveBeenCalledWith('同步完成！发现 1 个新仓库。', 'success');
  });

  it('shows the token-expired message with an Update token action that navigates to general settings', async () => {
    mocks.getAllStarredRepositories.mockRejectedValue(new Error('Bad credentials: token expired'));
    const navEvents: string[] = [];
    const onNav = (event: Event) => {
      navEvents.push((event as CustomEvent<{ tab?: string }>).detail?.tab ?? '');
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, onNav);
    sessionStorage.removeItem(PENDING_SETTINGS_TAB_KEY);
    try {
      const { result } = renderHook(() => useSearchActions());
      await act(async () => {
        await result.current.syncStars();
      });

      expect(mocks.toast).toHaveBeenCalledWith(
        'GitHub token 已过期或无效，请重新登录。',
        'error',
        expect.objectContaining({
          action: expect.objectContaining({
            label: expect.any(String),
            onClick: expect.any(Function),
          }),
        }),
      );
      expect(storeState.setRepositories).not.toHaveBeenCalled();

      const action = mocks.toast.mock.calls[0][2]?.action;
      act(() => {
        action?.onClick();
      });
      expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('general');
      expect(storeState.setCurrentView).toHaveBeenCalledWith('settings');
      expect(navEvents).toEqual(['general']);
    } finally {
      window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, onNav);
      sessionStorage.removeItem(PENDING_SETTINGS_TAB_KEY);
    }
  });

  it('exits silently without an error toast when syncStars is aborted', async () => {
    mocks.getAllStarredRepositories.mockRejectedValue(new DOMException('Aborted', 'AbortError'));
    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars();
    });

    expect(mocks.toast).not.toHaveBeenCalled();
    expect(storeState.setSyncingStars).toHaveBeenLastCalledWith(false);
  });

  it('toasts the token-missing message before doing anything', async () => {
    storeState.githubToken = null;
    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars();
    });
    expect(mocks.toast).toHaveBeenCalledWith('GitHub token 未找到，请重新登录。', 'error');
    expect(mocks.getAllStarredRepositories).not.toHaveBeenCalled();
    expect(storeState.setSyncingStars).not.toHaveBeenCalled();
  });
});

describe('useSearchActions pure helpers', () => {
  it('mergeStarredRepositories overwrites syncable fields and backfills license null', () => {
    const storeRepos = [
      baseRepo({
        id: 1,
        full_name: 'owner/one',
        description: 'old',
        license: 'MIT',
        custom_tags: ['keep'],
      }),
      baseRepo({ id: 2, full_name: 'owner/two' }),
    ];
    const newRepos = [
      baseRepo({
        id: 1,
        full_name: 'owner/one',
        description: 'new',
        stargazers_count: 99,
        license: undefined,
      }),
      baseRepo({ id: 3, full_name: 'owner/three' }),
    ];
    const merged = mergeStarredRepositories(newRepos, storeRepos);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({
      id: 1,
      description: 'new',
      stargazers_count: 99,
      custom_tags: ['keep'],
      license: null,
    });
    expect(merged[1]).toMatchObject({ id: 3 });
  });

  it('mergeStarredRepositories keeps AI analysis when a batch-starred repo only matches by full_name', () => {
    // 回归：批量从链接 Star 的仓库曾被分配合成 id，与 GitHub 真实 id 对不上。
    // 仅按 id 匹配会失配并整条采用裸 GitHub 数据，抹掉 AI 分析与分类标签。
    const storeRepos = [
      baseRepo({
        id: 1_700_000_000_123,
        full_name: 'owner/batch-starred',
        ai_summary: 'AI 摘要',
        ai_tags: ['ai-tag'],
        ai_platforms: ['cli'],
        analyzed_at: '2026-02-01T00:00:00.000Z',
        custom_category: '工具',
        category_locked: true,
      }),
    ];
    const newRepos = [
      baseRepo({
        id: 987_654_321,
        full_name: 'owner/batch-starred',
        description: '来自 GitHub 的新描述',
      }),
    ];

    const merged = mergeStarredRepositories(newRepos, storeRepos);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      // 本地 AI 分析与分类标签必须保留
      ai_summary: 'AI 摘要',
      ai_tags: ['ai-tag'],
      ai_platforms: ['cli'],
      analyzed_at: '2026-02-01T00:00:00.000Z',
      custom_category: '工具',
      category_locked: true,
      // GitHub 源元数据仍然刷新
      description: '来自 GitHub 的新描述',
    });
  });

  it('matches the full_name fallback case-insensitively', () => {
    // 合成 id（>=1e11）代表批量 Star 的历史记录，才有资格走名称兜底
    const storeRepos = [
      baseRepo({ id: 1_700_000_000_555, full_name: 'Owner/Mixed-Case', ai_summary: 'AI 摘要' }),
    ];
    const merged = mergeStarredRepositories(
      [baseRepo({ id: 42, full_name: 'owner/mixed-case' })],
      storeRepos,
    );

    expect(merged[0]).toMatchObject({ ai_summary: 'AI 摘要' });
  });

  it('does not let a different repo inherit analysis by reusing a real-id repo name', () => {
    // 回归（CodeRabbit 安全评审）：本地记录带**真实 GitHub id** 时，身份是权威的。
    // 该仓库被改名/删除后，旧名可能被另一个新仓库复用。若仍走名称兜底，
    // 新仓库会继承旧仓库的 AI 分析、锁定分类与订阅状态（身份错误归属）。
    const storeRepos = [
      baseRepo({
        id: 555,
        full_name: 'owner/old',
        ai_summary: '机密分析',
        custom_category: '内部工具',
        category_locked: true,
        subscribed_to_releases: true,
      }),
    ];
    // 另一个恰好复用旧名的新仓库，id 不同
    const newRepos = [baseRepo({ id: 777, full_name: 'owner/old' })];

    const merged = mergeStarredRepositories(newRepos, storeRepos);

    // 新仓库（id: 777）是唯一活跃星标，且绝不能继承旧仓库（id: 555）的任何本地分析或分类
    const active = merged.filter((r) => !r.star_status || r.star_status === 'active');
    const tombstones = merged.filter((r) => r.star_status === 'missing_remote');
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ id: 777, full_name: 'owner/old' });
    expect(active[0].ai_summary).toBeUndefined();
    expect(active[0].custom_category).toBeUndefined();
    expect(active[0].category_locked).toBeUndefined();
    expect(active[0].subscribed_to_releases).toBeUndefined();
    // 旧仓库（id: 555）因带有本地资产（AI 摘要/自定义分类），被安全保留为失联墓碑而非静默丢失
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0]).toMatchObject({
      id: 555,
      full_name: 'owner/old',
      star_status: 'missing_remote',
      ai_summary: '机密分析',
    });
    // 复用旧名的仓库是真正的新增
    expect(countNewStarredRepositories(newRepos, storeRepos)).toBe(1);
  });

  it('still repairs legacy synthetic-id records by name fallback', () => {
    // 兜底的正向场景不能被上面的加固误伤：合成 id 记录仍应被认领并恢复分析结果
    const storeRepos = [
      baseRepo({
        id: 1_700_000_000_999,
        full_name: 'owner/legacy',
        ai_summary: 'AI 摘要',
        custom_category: '工具',
      }),
    ];
    const newRepos = [baseRepo({ id: 321, full_name: 'owner/legacy' })];

    const merged = mergeStarredRepositories(newRepos, storeRepos);

    expect(merged[0]).toMatchObject({
      ai_summary: 'AI 摘要',
      custom_category: '工具',
    });
    expect(countNewStarredRepositories(newRepos, storeRepos)).toBe(0);
  });

  it('assigns each local record to at most one incoming repository', () => {
    // 两条输入都只能靠名称兜底命中同一条本地记录时，必须一对一：
    // 第二条视为新增，不得复制本地记录的 AI 数据。
    const storeRepos = [
      baseRepo({ id: 1_700_000_000_100, full_name: 'owner/legacy', ai_summary: 'AI 摘要' }),
    ];
    const newRepos = [
      baseRepo({ id: 201, full_name: 'owner/legacy' }),
      baseRepo({ id: 202, full_name: 'OWNER/LEGACY' }),
    ];

    const merged = mergeStarredRepositories(newRepos, storeRepos);

    expect(merged).toHaveLength(2);
    const matched = merged.filter((repo) => repo.ai_summary === 'AI 摘要');
    expect(matched).toHaveLength(1);
    expect(countNewStarredRepositories(newRepos, storeRepos)).toBe(1);
  });

  it('counts a full_name-matched legacy repo as existing, not new', () => {
    // 回归：计数若只按 id 匹配，被 full_name 兜底救回的存量仓库会被误报为
    // 「发现 N 个新仓库」。此处锁定与合并一致的口径。
    const storeRepos = [
      baseRepo({ id: 1_700_000_000_123, full_name: 'owner/legacy', ai_summary: 'AI 摘要' }),
      baseRepo({ id: 2, full_name: 'owner/unchanged' }),
    ];
    const newRepos = [
      baseRepo({ id: 987_654_321, full_name: 'owner/legacy' }),
      baseRepo({ id: 2, full_name: 'owner/unchanged' }),
      baseRepo({ id: 3, full_name: 'owner/brand-new' }),
    ];

    expect(countNewStarredRepositories(newRepos, storeRepos)).toBe(1);
    expect(countNewStarredRepositories([], storeRepos)).toBe(0);
    expect(countNewStarredRepositories(newRepos, [])).toBe(3);
  });

  it('does not let a renamed repo and a name-reusing repo share one local record', () => {
    // 回归（CodeRabbit）：GitHub 允许新仓库复用刚改完名的旧仓库名。
    // 本地 { id: 1, owner/old }，输入含改名的 { id: 1, owner/new } 与
    // 复用旧名的 { id: 2, owner/old }。单遍匹配会让两条输入都命中同一条本地
    // 记录 → 产出两条 id:1，并把旧仓库的 AI 字段复制到新仓库上。
    const storeRepos = [
      baseRepo({
        id: 1,
        full_name: 'owner/old',
        ai_summary: '旧仓库的 AI 摘要',
        custom_category: '工具',
      }),
    ];
    const newRepos = [
      baseRepo({ id: 1, full_name: 'owner/new' }),
      baseRepo({ id: 2, full_name: 'owner/old' }),
    ];

    const merged = mergeStarredRepositories(newRepos, storeRepos);

    // id 必须唯一，不能出现两条 id:1
    expect(merged.map((repo) => repo.id)).toEqual([1, 2]);
    // 改名的仓库沿用本地 AI 数据（id 匹配）
    expect(merged[0]).toMatchObject({
      full_name: 'owner/new',
      ai_summary: '旧仓库的 AI 摘要',
      custom_category: '工具',
    });
    // 复用旧名的新仓库是真正的新增，不得继承旧仓库的 AI 数据与分类
    expect(merged[1]).toMatchObject({ id: 2, full_name: 'owner/old' });
    expect(merged[1].ai_summary).toBeUndefined();
    expect(merged[1].custom_category).toBeUndefined();
    // 计数应为 1（复用旧名的新仓库）
    expect(countNewStarredRepositories(newRepos, storeRepos)).toBe(1);
  });

  it('does not depend on input order when resolving name fallbacks', () => {
    const storeRepos = [
      baseRepo({ id: 1, full_name: 'owner/old', ai_summary: '旧仓库的 AI 摘要' }),
    ];
    const renamed = baseRepo({ id: 1, full_name: 'owner/new' });
    const reuse = baseRepo({ id: 2, full_name: 'owner/old' });

    const forward = mergeStarredRepositories([renamed, reuse], storeRepos);
    const reversed = mergeStarredRepositories([reuse, renamed], storeRepos);

    // 无论输入顺序如何，按 id 对齐后的结果必须一致
    const byId = (list: Repository[]) => new Map(list.map((r) => [r.id, r]));
    const f = byId(forward);
    const r = byId(reversed);

    expect(f.get(1)?.full_name).toBe('owner/new');
    expect(f.get(1)?.ai_summary).toBe('旧仓库的 AI 摘要');
    expect(r.get(1)?.full_name).toBe('owner/new');
    expect(r.get(1)?.ai_summary).toBe('旧仓库的 AI 摘要');
    // 两条路径下复用旧名的仓库都不应拿到旧仓库的 AI 数据
    expect(f.get(2)?.ai_summary).toBeUndefined();
    expect(r.get(2)?.ai_summary).toBeUndefined();
    expect(countNewStarredRepositories([reuse, renamed], storeRepos)).toBe(1);
  });

  it('planListCategories skips reserved names and existing categories', () => {
    const { toCreate, categoryByLowerName } = planListCategories(
      [
        { id: 'l1', name: 'fresh', isPrivate: false, items: [] },
        { id: 'l2', name: 'none', isPrivate: false, items: [] },
        { id: 'l3', name: 'existing', isPrivate: false, items: [] },
      ],
      [{ id: 'c1', name: 'Existing', icon: '', isCustom: false, keywords: [] }],
      (idx) => `custom-sync-123-${idx}`,
    );
    expect(toCreate).toEqual([
      { id: 'custom-sync-123-0', name: 'fresh', icon: ' 📋', isCustom: true, keywords: [] },
    ]);
    expect(categoryByLowerName.get('fresh')).toBe('fresh');
    expect(categoryByLowerName.get('existing')).toBe('Existing');
    expect(categoryByLowerName.has('none')).toBe(false);
  });

  it('applyListsToRepositories tags, locks by category and respects pre-existing locks', () => {
    const categoryByLowerName = new Map([['web apps', 'Web Apps']]);
    const repositories = [
      baseRepo({
        id: 1,
        full_name: 'owner/locked-early',
        category_locked: true,
        custom_category: 'Web Apps',
      }),
      baseRepo({ id: 2, full_name: 'owner/normal' }),
    ];
    const lists = [
      {
        id: 'l1',
        name: 'Web Apps',
        isPrivate: false,
        items: ['owner/locked-early', 'owner/normal'],
      },
      { id: 'l2', name: 'Second List', isPrivate: false, items: ['owner/normal'] },
    ];
    const { repositories: mapped, appliedTagsCount } = applyListsToRepositories(
      repositories,
      lists,
      categoryByLowerName,
    );

    // 预存在锁定：仅追加标签，不改分类/锁定
    expect(mapped[0]).toMatchObject({
      custom_tags: ['Web Apps'],
      custom_category: 'Web Apps',
      category_locked: true,
    });
    expect(mapped[0].last_edited).toBeUndefined();
    // 正常仓库：第一个 list 命中分类 → 设分类并加锁；第二个 list 时仓库已被锁定 → 仅追加标签
    expect(mapped[1]).toMatchObject({
      custom_tags: ['Web Apps', 'Second List'],
      custom_category: 'Web Apps',
      category_locked: true,
    });
    expect(mapped[1].last_edited).toEqual(expect.any(String));
    expect(appliedTagsCount).toEqual({ 'Web Apps': 2, 'Second List': 1 });
  });
});

describe('useSearchActions.syncStars failure retry actions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setupStoreMocks();
  });

  it('attaches a Retry action to list sync failure toast that re-runs syncStars with the same mode', async () => {
    storeState.syncMode = 'stars-and-lists';
    mocks.getAllStarredRepositories.mockResolvedValue([
      baseRepo({ id: 1, full_name: 'owner/repo-1' }),
    ]);
    mocks.getUserLists
      .mockRejectedValueOnce(new Error('Lists GraphQL failed'))
      .mockResolvedValueOnce([]);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-and-lists');
    });

    const listErrorCall = mocks.toast.mock.calls.find(
      (call) => call[1] === 'error' && call[2]?.action,
    );
    expect(listErrorCall).toBeDefined();
    expect(listErrorCall?.[2]?.action?.label).toBeTruthy();

    await act(async () => {
      listErrorCall?.[2]?.action?.onClick();
    });

    expect(mocks.getAllStarredRepositories).toHaveBeenCalledTimes(2);
    expect(mocks.getUserLists).toHaveBeenCalledTimes(2);
  });

  it('attaches a Retry action to network sync failure toast that re-runs syncStars', async () => {
    mocks.getAllStarredRepositories
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce([]);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars('stars-only');
    });

    const networkErrorCall = mocks.toast.mock.calls.find(
      (call) => call[1] === 'error' && call[2]?.action,
    );
    expect(networkErrorCall).toBeDefined();

    await act(async () => {
      networkErrorCall?.[2]?.action?.onClick();
    });

    expect(mocks.getAllStarredRepositories).toHaveBeenCalledTimes(2);
  });
});

describe('useSearchActions.syncStars cancellation, progress, rate-limit & session guard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setupStoreMocks();
  });

  it('reports paginated progress and clears progress when sync finishes', async () => {
    const setStarSyncProgress = vi.fn();
    (storeState as Record<string, unknown>).setStarSyncProgress = setStarSyncProgress;
    storeState.syncMode = 'stars-and-lists';
    mocks.getAllStarredRepositories.mockImplementation(
      async (
        _signal?: AbortSignal,
        onProgress?: (progress: { page: number; fetchedCount: number }) => void,
      ) => {
        onProgress?.({ page: 1, fetchedCount: 100 });
        onProgress?.({ page: 2, fetchedCount: 150 });
        return [baseRepo({ id: 1, full_name: 'owner/repo-1' })];
      },
    );
    mocks.getUserLists.mockResolvedValue([]);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars();
    });

    expect(setStarSyncProgress).toHaveBeenCalledWith({ phase: 'stars', page: 0, fetchedCount: 0 });
    expect(setStarSyncProgress).toHaveBeenCalledWith({
      phase: 'stars',
      page: 1,
      fetchedCount: 100,
    });
    expect(setStarSyncProgress).toHaveBeenCalledWith({
      phase: 'stars',
      page: 2,
      fetchedCount: 150,
    });
    expect(setStarSyncProgress).toHaveBeenCalledWith({
      phase: 'lists',
      page: 0,
      fetchedCount: 1,
    });
    expect(setStarSyncProgress).toHaveBeenLastCalledWith(null);
  });

  it('aborts active star sync silently via cancelSync without error toast or writing lastSync', async () => {
    const setStarSyncProgress = vi.fn();
    (storeState as Record<string, unknown>).setStarSyncProgress = setStarSyncProgress;
    let capturedSignal: AbortSignal | undefined;
    mocks.getAllStarredRepositories.mockImplementation(
      (signal?: AbortSignal) =>
        new Promise<Repository[]>((_resolve, reject) => {
          capturedSignal = signal;
          signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        }),
    );

    const { result } = renderHook(() => useSearchActions());
    let syncPromise!: Promise<void>;
    await act(async () => {
      syncPromise = result.current.syncStars();
      await Promise.resolve();
    });

    expect(capturedSignal?.aborted).toBe(false);
    act(() => {
      result.current.cancelSync();
    });
    await act(async () => {
      await syncPromise;
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(storeState.setRepositories).not.toHaveBeenCalled();
    expect(storeState.setLastSync).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(setStarSyncProgress).toHaveBeenLastCalledWith(null);
    expect(storeState.setSyncingStars).toHaveBeenLastCalledWith(false);
  });

  it('classifies 403/429 rate-limit errors to rate-limit-exceeded-toast instead of network error', async () => {
    mocks.getAllStarredRepositories.mockRejectedValue(
      new Error('GitHub API rate limit exceeded. Resets at 12:00:00'),
    );

    const { result } = renderHook(() => useSearchActions());
    await act(async () => {
      await result.current.syncStars();
    });

    expect(mocks.toast).toHaveBeenCalledWith('已达到 GitHub API 速率限制，请稍后再试。', 'error');
  });

  it('aborts and discards stale results when auth session changes mid-sync', async () => {
    let resolveRepos!: (repos: Repository[]) => void;
    let capturedSignal: AbortSignal | undefined;
    mocks.getAllStarredRepositories.mockImplementation(
      (signal?: AbortSignal) =>
        new Promise<Repository[]>((resolve) => {
          capturedSignal = signal;
          resolveRepos = resolve;
        }),
    );

    const { result, rerender } = renderHook(() => useSearchActions());
    let syncPromise!: Promise<void>;
    await act(async () => {
      syncPromise = result.current.syncStars();
      await Promise.resolve();
    });

    // Simulate switching account / logout mid-sync
    storeState.githubToken = 'ghp_other_account';
    storeState.user = { ...storeState.user!, login: 'other-user' };
    rerender();

    expect(capturedSignal?.aborted).toBe(true);

    await act(async () => {
      resolveRepos([baseRepo({ id: 42, full_name: 'stale/repo' })]);
      await syncPromise;
    });

    expect(storeState.setRepositories).not.toHaveBeenCalled();
    expect(storeState.setLastSync).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
  });

  it('returns false from aiSearch when neither AI config nor vector search is configured', async () => {
    storeState.aiConfigs = [];
    (storeState as { activeAIConfig: string | null }).activeAIConfig = null;
    storeState.repositories = [baseRepo({ id: 1, name: 'alpha', full_name: 'owner/alpha' })];

    const { result } = renderHook(() => useSearchActions());
    let ranAi = true;
    await act(async () => {
      ranAi = await result.current.aiSearch('alpha', identity);
    });

    expect(ranAi).toBe(false);
  });
});

describe('useSearchActions cold lazy pipeline import', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setupStoreMocks();
    storeState.vectorSearchConfig = {
      enabled: true,
      workerUrl: 'https://worker.example',
      authToken: 'token',
      embeddingConfigId: 'emb',
      indexMode: 'description',
      readmeMaxChars: 6000,
      enableHyDE: true,
      enableReranking: true,
    };
  });

  it('drops a search aborted while the cold lazy vector module import is still pending', async () => {
    // A fresh module instance has an empty lazy-import cache, so the first search
    // must yield to the dynamic import before the pipeline can run.
    vi.resetModules();
    const fresh = await import('./useSearchActions');
    const { result } = renderHook(() => fresh.useSearchActions());
    let first!: Promise<boolean>;
    act(() => {
      first = result.current.aiSearch('first', identity);
      fresh.cancelActiveAiSearch();
    });
    let outcome = true;
    await act(async () => {
      outcome = await first;
    });

    expect(outcome).toBe(false);
    expect(mocks.runVectorSearchPipeline).not.toHaveBeenCalled();
    expect(storeState.setSearchResults).not.toHaveBeenCalled();
  });
});

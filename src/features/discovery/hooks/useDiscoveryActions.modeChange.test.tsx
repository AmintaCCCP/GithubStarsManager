import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import type { DiscoveryRepo } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import {
  buildDiscoverySearchKey,
  getLastSettledSearchKey,
  useDiscoveryActions,
} from './useDiscoveryActions';

// src/test/setup.ts 把 store 换成了组件级 mock。本用例验证搜索刷新、取消和
// 查询键的真实链路（refreshChannel 读 latestStateRef），需要真实 store。
vi.mock(
  '../../../store/useAppStore',
  async () => await vi.importActual('../../../store/useAppStore'),
);

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  getTrendingRepositories: vi.fn(),
  getHotReleaseRepositories: vi.fn(),
  getMostPopular: vi.fn(),
  searchRepositories: vi.fn(),
  searchSemantically: vi.fn(),
  loadAllAnalyses: vi.fn(),
  purgeExpired: vi.fn(),
  saveAnalysis: vi.fn(),
  prefetchReadmes: vi.fn(),
  analyzeRepositories: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: vi.fn() }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getTrendingRepositories: mocks.getTrendingRepositories,
    getHotReleaseRepositories: mocks.getHotReleaseRepositories,
    getMostPopular: mocks.getMostPopular,
    searchRepositories: mocks.searchRepositories,
  }),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class {},
  isAbortError: (error: unknown) => error instanceof Error && error.name === 'AbortError',
}));

vi.mock('../../../services/semanticRepoSearchService', () => ({
  searchRepositoriesSemantically: mocks.searchSemantically,
}));

vi.mock('../../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    loadAllAnalyses: mocks.loadAllAnalyses,
    purgeExpired: mocks.purgeExpired,
    saveAnalysis: mocks.saveAnalysis,
  },
}));

vi.mock('../../../services/aiAnalysisOptimizer', () => ({
  AIAnalysisOptimizer: class {
    abort = vi.fn();
    isAborted = () => false;
    prefetchReadmes = mocks.prefetchReadmes;
    analyzeRepositories = mocks.analyzeRepositories;
  },
}));

const setupStore = (mode: 'keyword' | 'semantic', query = 'markdown editor') => {
  useAppStore.setState({
    githubToken: 'token-test',
    selectedDiscoveryChannel: 'search',
    discoverySearchQuery: query,
    discoverySearchMode: mode,
    discoveryLanguage: 'All',
    discoveryPlatform: 'All',
    discoverySortBy: 'BestMatch',
    discoverySortOrder: 'Descending',
    activeAIConfig: 'cfg-1',
    aiConfigs: [
      {
        id: 'cfg-1',
        name: 'cfg',
        baseUrl: 'https://api.example.test',
        apiKey: 'key',
        model: 'model-x',
        isActive: true,
      },
    ],
  });
};

const renderActions = () =>
  renderHook(() => useDiscoveryActions({ current: null } as RefObject<HTMLDivElement | null>));

const emptyPage = { repos: [], hasMore: false, nextPageIndex: 2, totalCount: 0 };

describe('useDiscoveryActions — 搜索生命周期', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadAllAnalyses.mockResolvedValue(new Map());
    mocks.purgeExpired.mockResolvedValue(0);
    mocks.saveAnalysis.mockResolvedValue(undefined);
    mocks.prefetchReadmes.mockResolvedValue(new Map());
    mocks.analyzeRepositories.mockResolvedValue([]);
    mocks.searchRepositories.mockResolvedValue(emptyPage);
    mocks.searchSemantically.mockResolvedValue(emptyPage);
    useAppStore.setState({
      aiCacheSettings: {
        releaseSummary: { enabled: true, retentionDays: 30 },
        discoveryAnalysis: { enabled: true, retentionDays: 30 },
      },
    });
  });

  it('刷新完成后记录查询键；模式变化不在 hook 内重复触发搜索', async () => {
    setupStore('keyword');
    const { result } = renderActions();

    await act(async () => {
      await result.current.refreshChannel('search', 1, false);
    });
    expect(mocks.searchRepositories).toHaveBeenCalledTimes(1);
    expect(mocks.searchSemantically).not.toHaveBeenCalled();
    expect(getLastSettledSearchKey()).toBe(
      buildDiscoverySearchKey('markdown editor', 'keyword', {
        owner: useAppStore.getState().githubToken,
        platform: useAppStore.getState().discoveryPlatform,
        language: useAppStore.getState().discoveryLanguage,
        sortBy: useAppStore.getState().discoverySortBy,
        sortOrder: useAppStore.getState().discoverySortOrder,
      }),
    );

    await act(async () => {
      useAppStore.getState().setDiscoverySearchMode('semantic');
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // DiscoveryView 的查询键守卫负责按新模式发起一次搜索；hook 不再保留
    // 旧的 mode-change effect，否则会出现重复请求。
    expect(mocks.searchRepositories).toHaveBeenCalledTimes(1);
    expect(mocks.searchSemantically).not.toHaveBeenCalled();
  });

  it('停止语义搜索会中止请求、清理加载态，并记录已处理键防止重挂载后重跑', async () => {
    let searchSignal: AbortSignal | undefined;
    mocks.searchSemantically.mockImplementation(async (_api, _ai, _query, options) => {
      searchSignal = options.signal;
      await new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          },
          { once: true },
        );
      });
      return emptyPage;
    });
    setupStore('semantic');
    const { result } = renderActions();

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.refreshChannel('search', 1, false);
    });
    await waitFor(() => expect(searchSignal).toBeDefined());

    act(() => {
      result.current.handleAbortSearch();
    });
    await act(async () => {
      await pending;
    });

    expect(searchSignal?.aborted).toBe(true);
    expect(useAppStore.getState().discoveryIsLoading.search).toBe(false);
    expect(getLastSettledSearchKey()).toBe(
      buildDiscoverySearchKey('markdown editor', 'semantic', {
        owner: useAppStore.getState().githubToken,
        platform: useAppStore.getState().discoveryPlatform,
        language: useAppStore.getState().discoveryLanguage,
        sortBy: useAppStore.getState().discoverySortBy,
        sortOrder: useAppStore.getState().discoverySortOrder,
      }),
    );
  });

  it('停止关键词搜索也会中止底层 GitHub 请求', async () => {
    let searchSignal: AbortSignal | undefined;
    mocks.searchRepositories.mockImplementation(
      async (
        _query: string,
        _platform: unknown,
        _language: unknown,
        _sortBy: unknown,
        _sortOrder: unknown,
        _page: number,
        _perPage: number,
        signal?: AbortSignal,
      ) => {
        searchSignal = signal;
        await new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            },
            { once: true },
          );
        });
        return emptyPage;
      },
    );
    setupStore('keyword');
    const { result } = renderActions();

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.refreshChannel('search', 1, false);
    });
    await waitFor(() => expect(searchSignal).toBeDefined());

    act(() => {
      result.current.handleAbortSearch();
    });
    await act(async () => {
      await pending;
    });

    expect(searchSignal?.aborted).toBe(true);
    expect(useAppStore.getState().discoveryIsLoading.search).toBe(false);
  });

  it('查询为空时切换模式不触发重搜', async () => {
    setupStore('keyword', '   ');
    renderActions();

    await act(async () => {
      useAppStore.getState().setDiscoverySearchMode('semantic');
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(mocks.searchSemantically).not.toHaveBeenCalled();
    expect(mocks.searchRepositories).not.toHaveBeenCalled();
  });

  it('搜索键在关键词模式下区分平台与筛选条件，在语义模式下忽略平台变更', () => {
    const keywordBase = buildDiscoverySearchKey('markdown editor', 'keyword', {
      owner: 'token',
      platform: 'All',
      language: 'TypeScript',
      sortBy: 'BestMatch',
      sortOrder: 'Descending',
    });
    const keywordVariants = [
      buildDiscoverySearchKey('markdown editor', 'keyword', {
        owner: 'token',
        platform: 'Macos',
        language: 'TypeScript',
        sortBy: 'BestMatch',
        sortOrder: 'Descending',
      }),
      buildDiscoverySearchKey('markdown editor', 'keyword', {
        owner: 'token',
        platform: 'All',
        language: 'Go',
        sortBy: 'BestMatch',
        sortOrder: 'Descending',
      }),
      buildDiscoverySearchKey('markdown editor', 'keyword', {
        owner: 'token',
        platform: 'All',
        language: 'TypeScript',
        sortBy: 'MostStars',
        sortOrder: 'Descending',
      }),
      buildDiscoverySearchKey('markdown editor', 'keyword', {
        owner: 'token',
        platform: 'All',
        language: 'TypeScript',
        sortBy: 'BestMatch',
        sortOrder: 'Ascending',
      }),
    ];

    expect(new Set([keywordBase, ...keywordVariants]).size).toBe(5);

    const semanticAll = buildDiscoverySearchKey('markdown editor', 'semantic', {
      owner: 'token',
      platform: 'All',
      language: 'TypeScript',
      sortBy: 'BestMatch',
      sortOrder: 'Descending',
    });
    const semanticMacos = buildDiscoverySearchKey('markdown editor', 'semantic', {
      owner: 'token',
      platform: 'Macos',
      language: 'TypeScript',
      sortBy: 'BestMatch',
      sortOrder: 'Descending',
    });
    const semanticGo = buildDiscoverySearchKey('markdown editor', 'semantic', {
      owner: 'token',
      platform: 'Macos',
      language: 'Go',
      sortBy: 'BestMatch',
      sortOrder: 'Descending',
    });

    expect(semanticAll).toBe(semanticMacos);
    expect(semanticGo).not.toBe(semanticAll);
  });

  it('语义搜索在途期间平台状态变化不会作废当前语义请求', async () => {
    const semanticRepo: DiscoveryRepo = {
      id: 201,
      name: 'semantic-hit',
      full_name: 'owner/semantic-hit',
      html_url: 'https://github.com/owner/semantic-hit',
      description: 'semantic hit',
      stargazers_count: 500,
      forks_count: 10,
      forks: 10,
      language: 'Rust',
      topics: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      pushed_at: '2026-01-01T00:00:00Z',
      owner: { login: 'owner', avatar_url: '' },
      rank: 1,
      channel: 'search',
      platform: 'All',
    };
    let resolveSemantic!: (value: {
      repos: DiscoveryRepo[];
      hasMore: boolean;
      nextPageIndex: number;
      totalCount: number;
    }) => void;
    mocks.searchSemantically.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSemantic = resolve;
        }),
    );

    setupStore('semantic');
    const { result } = renderActions();

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.refreshChannel('search', 1, false);
    });
    await waitFor(() => expect(mocks.searchSemantically).toHaveBeenCalledTimes(1));

    // Mutate platform in store while semantic search is still in flight
    act(() => {
      useAppStore.getState().setDiscoveryPlatform('Linux');
    });

    await act(async () => {
      resolveSemantic({
        repos: [semanticRepo],
        hasMore: false,
        nextPageIndex: 2,
        totalCount: 1,
      });
      await pending;
    });

    expect(useAppStore.getState().discoveryRepos.search).toHaveLength(1);
    expect(useAppStore.getState().discoveryRepos.search[0]?.full_name).toBe('owner/semantic-hit');
  });

  it('快速连续切换平台时仅写入最后一次平台结果并绑定目标平台标识', async () => {
    const makeTrendingRepo = (id: number, name: string): DiscoveryRepo => ({
      id,
      name,
      full_name: `owner/${name}`,
      html_url: `https://github.com/owner/${name}`,
      description: name,
      stargazers_count: 100,
      forks_count: 5,
      forks: 5,
      language: 'TypeScript',
      topics: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      pushed_at: '2026-01-01T00:00:00Z',
      owner: { login: 'owner', avatar_url: '' },
      rank: 1,
      channel: 'trending',
      platform: 'All',
    });

    let resolveMacos!: (value: {
      repos: DiscoveryRepo[];
      hasMore: boolean;
      nextPageIndex: number;
      totalCount: number;
    }) => void;
    let resolveLinux!: (value: {
      repos: DiscoveryRepo[];
      hasMore: boolean;
      nextPageIndex: number;
      totalCount: number;
    }) => void;

    mocks.getTrendingRepositories
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveMacos = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLinux = resolve;
          }),
      );

    setupStore('keyword');
    useAppStore.setState({
      selectedDiscoveryChannel: 'trending',
      discoveryPlatform: 'Macos',
      trendingTimeRange: 'daily',
      discoveryRepos: { ...useAppStore.getState().discoveryRepos, trending: [] },
    });
    const { result } = renderActions();

    let macosPending!: Promise<void>;
    act(() => {
      macosPending = result.current.refreshChannel('trending', 1, false);
    });
    await waitFor(() => expect(mocks.getTrendingRepositories).toHaveBeenCalledTimes(1));

    act(() => {
      useAppStore.getState().setDiscoveryPlatform('Linux');
    });

    let linuxPending!: Promise<void>;
    act(() => {
      linuxPending = result.current.refreshChannel('trending', 1, false);
    });
    await waitFor(() => expect(mocks.getTrendingRepositories).toHaveBeenCalledTimes(2));

    // Linux resolves first, then stale macOS resolves later
    await act(async () => {
      resolveLinux({
        repos: [makeTrendingRepo(302, 'linux-app')],
        hasMore: false,
        nextPageIndex: 2,
        totalCount: 1,
      });
      await linuxPending;
    });

    await act(async () => {
      resolveMacos({
        repos: [makeTrendingRepo(301, 'macos-app')],
        hasMore: false,
        nextPageIndex: 2,
        totalCount: 1,
      });
      await macosPending;
    });

    const repos = useAppStore.getState().discoveryRepos.trending;
    expect(repos).toHaveLength(1);
    expect(repos[0]?.full_name).toBe('owner/linux-app');
    expect(repos[0]?.platform).toBe('Linux');
  });

  it('卸载后的旧请求不能清除新实例搜索的加载态', async () => {
    let resolveOld!: (value: typeof emptyPage) => void;
    mocks.searchRepositories.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    setupStore('keyword');
    const oldHook = renderActions();
    let oldPending!: Promise<void>;
    act(() => {
      oldPending = oldHook.result.current.refreshChannel('search', 1, false);
    });
    await waitFor(() => expect(useAppStore.getState().discoveryIsLoading.search).toBe(true));
    oldHook.unmount();

    let resolveNew!: (value: typeof emptyPage) => void;
    mocks.searchRepositories.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNew = resolve;
        }),
    );
    const newHook = renderActions();
    let newPending!: Promise<void>;
    act(() => {
      newPending = newHook.result.current.refreshChannel('search', 1, false);
    });
    await waitFor(() => expect(useAppStore.getState().discoveryIsLoading.search).toBe(true));

    await act(async () => {
      resolveOld(emptyPage);
      await oldPending;
    });
    expect(useAppStore.getState().discoveryIsLoading.search).toBe(true);

    await act(async () => {
      resolveNew(emptyPage);
      await newPending;
    });
    newHook.unmount();
  });

  it('respects discoveryAnalysis cache policy on refresh and analysis save', async () => {
    const repo: DiscoveryRepo = {
      id: 101,
      name: 'demo',
      full_name: 'owner/demo',
      html_url: 'https://github.com/owner/demo',
      description: 'demo repo',
      stargazers_count: 10,
      forks_count: 2,
      forks: 2,
      language: 'TypeScript',
      topics: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      pushed_at: '2026-01-01T00:00:00Z',
      owner: { login: 'owner', avatar_url: '' },
      rank: 1,
      channel: 'search',
      platform: 'All',
    };

    setupStore('keyword');
    useAppStore.setState({
      aiCacheSettings: {
        releaseSummary: { enabled: true, retentionDays: 30 },
        discoveryAnalysis: { enabled: true, retentionDays: 14 },
      },
    });
    mocks.searchRepositories.mockResolvedValueOnce({
      repos: [repo],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 1,
    });
    mocks.loadAllAnalyses.mockResolvedValueOnce(
      new Map([
        [
          101,
          {
            ai_summary: 'cached summary',
            ai_tags: ['Dev Tools'],
            ai_platforms: ['cli'],
            analyzed_at: '2026-01-02T00:00:00Z',
          },
        ],
      ]),
    );

    const { result } = renderActions();
    await act(async () => {
      await result.current.refreshChannel('search', 1, false);
    });

    expect(mocks.purgeExpired).toHaveBeenCalledWith(14);
    expect(mocks.loadAllAnalyses).toHaveBeenCalledTimes(1);
    expect(mocks.purgeExpired.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.loadAllAnalyses.mock.invocationCallOrder[0],
    );
    expect(useAppStore.getState().discoveryRepos.search[0]?.ai_summary).toBe('cached summary');

    // When disabled, skip purgeExpired, loadAllAnalyses, and saveAnalysis
    vi.clearAllMocks();
    act(() => {
      useAppStore.setState({
        aiCacheSettings: {
          releaseSummary: { enabled: true, retentionDays: 30 },
          discoveryAnalysis: { enabled: false, retentionDays: 14 },
        },
        discoveryRepos: {
          ...useAppStore.getState().discoveryRepos,
          search: [repo],
        },
      });
    });
    mocks.searchRepositories.mockResolvedValueOnce({
      repos: [repo],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 1,
    });

    await act(async () => {
      await result.current.refreshChannel('search', 1, false);
    });
    expect(mocks.purgeExpired).not.toHaveBeenCalled();
    expect(mocks.loadAllAnalyses).not.toHaveBeenCalled();

    mocks.analyzeRepositories.mockImplementationOnce(
      async (
        repos,
        _readmeCache,
        _aiService,
        _categoryNames,
        _hints,
        _onProgress,
        onItemResult,
      ) => {
        onItemResult?.({
          repo: repos[0],
          success: true,
          summary: 'fresh',
          tags: [],
          platforms: [],
          duration: 10,
        });
        return [
          {
            repo: repos[0],
            success: true,
            summary: 'fresh',
            tags: [],
            platforms: [],
            duration: 10,
          },
        ];
      },
    );

    await act(async () => {
      await result.current.handleAnalyzePage();
    });
    expect(mocks.saveAnalysis).not.toHaveBeenCalled();
  });
});

import React from 'react';
import { act, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RepositoriesHeaderActions, SearchBar } from './SearchBar';
import { TooltipProvider } from './ui/tooltip';
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';

const render = (ui: React.ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <TooltipProvider delayDuration={0}>{children}</TooltipProvider>
    ),
  });
import { useAppStore } from '../store/useAppStore';
import { isRepoCustomized } from '../utils/repoUtils';
import { buildLanguageFacets, buildTagFacets } from '../utils/repoSearch';
import {
  defaultReleaseSourceSettings,
  type EmbeddingConfig,
  type ReleaseSourceSettings,
  type Repository,
  type SearchFilters,
} from '../types';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
} from '../utils/releaseSources';

const runVectorSearchPipeline = vi.hoisted(() => vi.fn());
const mockSyncStars = vi.hoisted(() => vi.fn());
const mockConfirm = vi.hoisted(() => vi.fn());
const mockToast = vi.hoisted(() => vi.fn());
const mockToastUndo = vi.hoisted(() => vi.fn());

vi.mock('../services/vectorSearchPipeline', () => ({
  runVectorSearchPipeline,
}));

vi.mock('../features/repositories/hooks/useSearchActions', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../features/repositories/hooks/useSearchActions')>();
  return {
    ...actual,
    useSearchActions: (...args: Parameters<typeof actual.useSearchActions>) => {
      const result = actual.useSearchActions(...args);
      return {
        ...result,
        syncStars: mockSyncStars,
      };
    },
  };
});

vi.mock('../utils/repoUtils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/repoUtils')>();
  return {
    ...actual,
    isRepoCustomized: vi.fn(actual.isRepoCustomized),
  };
});

vi.mock('../utils/repoSearch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/repoSearch')>();
  return {
    ...actual,
    buildLanguageFacets: vi.fn(actual.buildLanguageFacets),
    buildTagFacets: vi.fn(actual.buildTagFacets),
  };
});

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
  getAllCategories: vi.fn(() => []),
  getOrderedCategories: vi.fn(() => []),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: mockToast,
    toastUndo: mockToastUndo,
    confirm: mockConfirm,
  }),
  useOptionalDialog: () => ({
    toast: mockToast,
    toastUndo: mockToastUndo,
    confirm: mockConfirm,
  }),
}));

const localStorageMock = (() => {
  let store: Record<string, string> = {};

  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  configurable: true,
});

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock,
  configurable: true,
});

const defaultSearchFilters: SearchFilters = {
  query: '',
  tags: [],
  languages: [],
  platforms: [],
  licenses: [],
  adoptionStatuses: [],
  sortBy: 'stars',
  sortOrder: 'desc',
};

const createRepository = (overrides: Partial<Repository>): Repository => ({
  id: 1,
  name: 'react',
  full_name: 'facebook/react',
  description: null,
  html_url: 'https://github.com/facebook/react',
  stargazers_count: 1000,
  forks_count: 100,
  forks: 100,
  language: 'TypeScript',
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-02T00:00:00Z',
  pushed_at: '2024-01-03T00:00:00Z',
  owner: {
    login: 'facebook',
    avatar_url: 'https://example.com/avatar.png',
  },
  topics: [],
  ...overrides,
});

const createStoreState = (overrides: Partial<ReturnType<typeof baseStoreState>> = {}) => ({
  ...baseStoreState(),
  ...overrides,
});

const baseStoreState = () => ({
  searchFilters: { ...defaultSearchFilters },
  repositories: [] as Repository[],
  releaseSubscriptions: new Set<number>(),
  releaseSourceSettings: defaultReleaseSourceSettings,
  aiConfigs: [] as Array<{
    id: string;
    name: string;
    apiType: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'custom';
    baseUrl: string;
    apiKey: string;
    model: string;
    isActive: boolean;
  }>,
  activeAIConfig: null as string | null,
  language: 'zh',
  isSyncingStars: false,
  setSearchFilters: vi.fn(),
  setSearchResults: vi.fn(),
  customCategories: [],
  hiddenDefaultCategoryIds: [],
  defaultCategoryOverrides: {},
  vectorSearchConfig: {
    enabled: false,
    workerUrl: '',
    authToken: '',
    embeddingConfigId: '',
    indexMode: 'readme' as const,
    readmeMaxChars: 6000,
  },
  vectorSearchStatus: { connected: false, vectorCount: 0, dimensions: 0 },
  embeddingConfigs: [] as EmbeddingConfig[],
});

const mockUseAppStore = vi.mocked(useAppStore);
// Track the current mock state so getState() returns the same overrides as the hook.
let currentState = baseStoreState();
(mockUseAppStore as unknown as { getState: () => ReturnType<typeof baseStoreState> }).getState =
  () => currentState;

describe('SearchBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    currentState = baseStoreState();
    runVectorSearchPipeline.mockReset();
    mockSyncStars.mockReset();
    mockConfirm.mockReset();
  });

  it('clears the committed query when the search input is manually emptied', () => {
    const setSearchFilters = vi.fn();
    currentState = createStoreState({
      searchFilters: {
        ...defaultSearchFilters,
        query: 'react',
      },
      setSearchFilters,
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    render(<SearchBar />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });

    expect(setSearchFilters).toHaveBeenCalledWith({ query: '' });
  });

  it('keeps the committed query empty when sorting after manual clearing', () => {
    const storeState = createStoreState({
      searchFilters: {
        ...defaultSearchFilters,
        query: 'react',
        sortOrder: 'desc',
      },
    });

    const setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = {
        ...storeState.searchFilters,
        ...filters,
      };
    });
    storeState.setSearchFilters = setSearchFilters;

    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    const { rerender } = render(<SearchBar />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });

    expect(storeState.searchFilters.query).toBe('');

    rerender(<SearchBar />);
    // 排序方向按钮已从文本字形换成图标，按可访问名称定位
    fireEvent.click(screen.getByRole('button', { name: '按降序排列' }));

    expect(storeState.searchFilters).toMatchObject({
      query: '',
      sortOrder: 'asc',
    });
    expect(setSearchFilters).toHaveBeenCalledWith({ query: '' });
    expect(setSearchFilters).toHaveBeenCalledWith({ sortOrder: 'asc' });
  });

  it('pauses real-time search for IME preedit text and resumes after composition ends', () => {
    vi.useFakeTimers();
    const setSearchResults = vi.fn();
    currentState = createStoreState({
      repositories: [
        createRepository({ id: 1, name: 'nested-rain', full_name: 'owner/nested-rain' }),
        createRepository({ id: 2, name: 'vector-search', full_name: 'owner/vector-search' }),
      ],
      setSearchResults,
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);
      const input = screen.getByRole('combobox');

      fireEvent.compositionStart(input);
      fireEvent.change(input, { target: { value: 'rain' } });

      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(setSearchResults).not.toHaveBeenCalledWith([
        expect.objectContaining({ name: 'nested-rain' }),
      ]);

      fireEvent.compositionEnd(input);

      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(setSearchResults).toHaveBeenLastCalledWith([
        expect.objectContaining({ name: 'nested-rain' }),
      ]);
      expect(screen.getByText('正在展示名称、描述、主题与标签的匹配结果')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('resets stale real-time results when the input becomes whitespace-only', () => {
    vi.useFakeTimers();
    const repositories = [
      createRepository({ id: 1, name: 'nested-rain', full_name: 'owner/nested-rain' }),
      createRepository({ id: 2, name: 'vector-search', full_name: 'owner/vector-search' }),
    ];
    const setSearchResults = vi.fn();
    currentState = createStoreState({
      repositories,
      setSearchResults,
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);
      const input = screen.getByRole('combobox');

      fireEvent.change(input, { target: { value: 'rain' } });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(setSearchResults).toHaveBeenLastCalledWith([
        expect.objectContaining({ name: 'nested-rain' }),
      ]);

      fireEvent.change(input, { target: { value: '   ' } });

      expect(setSearchResults).toHaveBeenLastCalledWith(repositories);
    } finally {
      vi.useRealTimers();
    }
  });

  it('selects a search history item before the blur delay hides the dropdown', () => {
    vi.useFakeTimers();
    const setSearchFilters = vi.fn();
    const setSearchResults = vi.fn();
    const repositories = [createRepository({ id: 1, name: 'react', full_name: 'facebook/react' })];
    localStorage.setItem('github-stars-search-history', JSON.stringify(['react']));
    currentState = createStoreState({ repositories, setSearchFilters, setSearchResults });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);
      const input = screen.getByRole('combobox');
      fireEvent.focus(input);
      const historyItem = screen.getByRole('option', { name: 'react' });
      setSearchResults.mockClear();

      fireEvent.blur(input);
      fireEvent.click(historyItem);

      expect(input).toHaveValue('react');
      expect(setSearchFilters).toHaveBeenCalledWith({ query: 'react' });
      expect(setSearchResults).toHaveBeenCalledWith(expect.any(Array));
    } finally {
      vi.useRealTimers();
    }
  });

  it('selects a suggestion and runs unified text search', () => {
    vi.useFakeTimers();
    const repositories = [createRepository({ id: 1, language: 'TypeScript' })];
    const setSearchResults = vi.fn();
    const storeState = createStoreState({ repositories, setSearchResults });
    storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      const { rerender } = render(<SearchBar />);
      const input = screen.getByRole('combobox');
      fireEvent.change(input, { target: { value: 'type' } });
      const suggestionItem = screen.getByRole('option', { name: 'TypeScript' });

      fireEvent.blur(input);
      fireEvent.click(suggestionItem);
      rerender(<SearchBar />);

      expect(input).toHaveValue('TypeScript');
      expect(storeState.setSearchFilters).toHaveBeenCalledWith({ query: 'TypeScript' });
      expect(setSearchResults).toHaveBeenLastCalledWith([repositories[0]]);
      expect(screen.getByText('正在展示名称、描述、主题与标签的匹配结果')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-runs search when a health filter chip is toggled', () => {
    const archived = createRepository({
      id: 1,
      name: 'archived-repo',
      full_name: 'owner/archived-repo',
      archived: true,
    });
    const active = createRepository({
      id: 2,
      name: 'active-repo',
      full_name: 'owner/active-repo',
      archived: false,
    });
    const storeState = createStoreState({
      repositories: [archived, active],
      searchFilters: { ...defaultSearchFilters },
    });
    const setSearchResults = vi.fn();
    const setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    storeState.setSearchResults = setSearchResults;
    storeState.setSearchFilters = setSearchFilters;
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    const { rerender } = render(<SearchBar />);
    fireEvent.click(screen.getByRole('button', { name: /过滤器/ }));
    setSearchResults.mockClear();

    fireEvent.click(screen.getByRole('button', { name: '已归档' }));
    expect(setSearchFilters).toHaveBeenCalledWith({ healthArchived: true });

    rerender(<SearchBar />);
    expect(setSearchResults).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'archived-repo' }),
    ]);
  });

  it('dispatches the global history open event from the 问答历史 menu item inside 更多 dropdown', async () => {
    currentState = createStoreState({});
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);
    const dispatchSpy = vi.fn();
    window.addEventListener('gsm:open-global-chat-history', dispatchSpy);

    try {
      render(<RepositoriesHeaderActions />);
      const moreBtn = screen.getByTestId('repositories-more-actions-trigger');
      fireEvent.pointerDown(moreBtn);
      fireEvent.click(moreBtn);
      const chatHistoryItem = await screen.findByRole('menuitem', { name: '问答历史' });
      fireEvent.click(chatHistoryItem);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('gsm:open-global-chat-history', dispatchSpy);
    }
  });

  it('keeps synthetic vector order when sort/filter effects re-run for the same query', async () => {
    const lowStarFirst = createRepository({
      id: 1,
      name: 'first-by-relevance',
      full_name: 'owner/first-by-relevance',
      stargazers_count: 1,
    });
    const highStarSecond = createRepository({
      id: 2,
      name: 'second-by-relevance',
      full_name: 'owner/second-by-relevance',
      stargazers_count: 999,
    });
    const setSearchResults = vi.fn();
    const storeState = createStoreState({
      repositories: [lowStarFirst, highStarSecond],
      setSearchResults,
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb',
          name: 'emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://embedding.example',
          apiKey: 'key',
          model: 'model',
          dimensions: 2,
          isActive: true,
        } as never,
      ],
    });
    const setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    storeState.setSearchFilters = setSearchFilters;
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    runVectorSearchPipeline.mockResolvedValue({
      repositories: [lowStarFirst, highStarSecond],
      scoreMap: new Map([
        ['1', 1],
        ['2', 0.5],
      ]),
      diagnostics: {},
    });

    const { rerender } = render(<SearchBar />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'relevance' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });

    expect(setSearchResults).toHaveBeenLastCalledWith([lowStarFirst, highStarSecond]);
    rerender(<SearchBar />);
    fireEvent.click(screen.getByRole('button', { name: '按降序排列' }));
    rerender(<SearchBar />);

    expect(setSearchResults).toHaveBeenLastCalledWith([lowStarFirst, highStarSecond]);
  });

  it('retains both live repo-name filter and updated release source filter when releaseSourceSettings changes during real-time search', () => {
    vi.useFakeTimers();
    const rainStarred = createRepository({
      id: 1,
      name: 'rain-starred',
      full_name: 'owner/rain-starred',
      stargazers_count: 200,
    });
    const rainCustom = createRepository({
      id: 2,
      name: 'rain-custom',
      full_name: 'owner/rain-custom',
      stargazers_count: 100,
    });
    const sunCustom = createRepository({
      id: 3,
      name: 'sun-custom',
      full_name: 'owner/sun-custom',
      stargazers_count: 300,
    });
    const initialSettings: ReleaseSourceSettings = {
      enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [
        createCustomReleaseRepository('owner/sun-custom', CUSTOM_RELEASE_SOURCE_ID)!,
      ],
    };
    const setSearchResults = vi.fn();
    const storeState = createStoreState({
      repositories: [rainStarred, rainCustom, sunCustom],
      releaseSubscriptions: new Set([1]),
      releaseSourceSettings: initialSettings,
      searchFilters: {
        ...defaultSearchFilters,
        query: '',
        isSubscribed: true,
      },
      setSearchResults,
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    try {
      const { rerender } = render(<SearchBar />);
      const input = screen.getByRole('combobox');

      fireEvent.change(input, { target: { value: 'rain' } });
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(setSearchResults).toHaveBeenLastCalledWith([rainStarred]);

      setSearchResults.mockClear();
      storeState.releaseSourceSettings = {
        ...initialSettings,
        customReleaseRepos: [
          createCustomReleaseRepository('owner/sun-custom', CUSTOM_RELEASE_SOURCE_ID)!,
          createCustomReleaseRepository('owner/rain-custom', CUSTOM_RELEASE_SOURCE_ID)!,
        ],
      };
      rerender(<SearchBar />);

      expect(setSearchResults).toHaveBeenLastCalledWith([rainStarred, rainCustom]);

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(setSearchResults).toHaveBeenLastCalledWith([rainStarred, rainCustom]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('calls setSearchResults at most once when repositories update with an empty query', () => {
    const repoA = createRepository({
      id: 1,
      name: 'alpha',
      full_name: 'owner/alpha',
      pushed_at: '2025-01-01T00:00:00Z',
    });
    const repoB = createRepository({
      id: 2,
      name: 'beta',
      full_name: 'owner/beta',
      pushed_at: '2025-02-01T00:00:00Z',
    });
    const setSearchResults = vi.fn();
    const storeState = createStoreState({
      repositories: [repoA],
      searchFilters: {
        ...defaultSearchFilters,
        query: '',
        sortBy: 'updated',
      },
      setSearchResults,
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    const { rerender } = render(<SearchBar />);
    expect(setSearchResults).toHaveBeenCalledTimes(1);

    setSearchResults.mockClear();
    storeState.repositories = [repoA, repoB];
    rerender(<SearchBar />);

    expect(setSearchResults).toHaveBeenCalledTimes(1);
    expect(setSearchResults).toHaveBeenCalledWith([repoB, repoA]);

    // When clearing non-default sort back to defaults, reset searchResults once to the repositories reference;
    // subsequent repositories updates then skip redundant filter passes.
    setSearchResults.mockClear();
    storeState.searchFilters = { ...defaultSearchFilters };
    rerender(<SearchBar />);
    expect(setSearchResults).toHaveBeenCalledTimes(1);
    expect(setSearchResults.mock.calls[0][0]).toBe(storeState.repositories);

    setSearchResults.mockClear();
    storeState.repositories = [
      repoA,
      repoB,
      createRepository({ id: 3, name: 'gamma', full_name: 'owner/gamma' }),
    ];
    rerender(<SearchBar />);
    expect(setSearchResults).not.toHaveBeenCalled();
  });

  it('keeps real-time results intact and does not re-run a prior committed query while AI search is in flight', async () => {
    vi.useFakeTimers();
    const rainRepo = createRepository({
      id: 1,
      name: 'nested-rain',
      full_name: 'owner/nested-rain',
    });
    const otherRepo = createRepository({ id: 2, name: 'other-lib', full_name: 'owner/other-lib' });
    const setSearchResults = vi.fn();

    let resolvePipeline!: (value: {
      repositories: Repository[];
      scoreMap: Map<string, number>;
      diagnostics: Record<string, never>;
    }) => void;
    runVectorSearchPipeline.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipeline = resolve;
        }),
    );

    const storeState = createStoreState({
      repositories: [rainRepo, otherRepo],
      searchFilters: {
        ...defaultSearchFilters,
        query: 'other',
      },
      setSearchResults,
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb',
          name: 'emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://embedding.example',
          apiKey: 'key',
          model: 'model',
          dimensions: 2,
          isActive: true,
        } as never,
      ],
    });
    storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);
      const input = screen.getByRole('combobox');

      setSearchResults.mockClear();
      fireEvent.change(input, { target: { value: 'rain' } });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(setSearchResults).toHaveBeenCalledWith([rainRepo]);

      setSearchResults.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));

      // While AI search is still pending, neither the prior committed query ('other')
      // nor an empty-filter reset to full repositories should overwrite real-time results.
      expect(setSearchResults).not.toHaveBeenCalled();

      await act(async () => {
        resolvePipeline({
          repositories: [otherRepo],
          scoreMap: new Map([['2', 0.9]]),
          diagnostics: {},
        });
      });

      expect(setSearchResults).toHaveBeenLastCalledWith([otherRepo]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let a dangling skipNextTextSearchRef drop a subsequent real-time search', async () => {
    vi.useFakeTimers();
    const rainRepo = createRepository({
      id: 1,
      name: 'nested-rain',
      full_name: 'owner/nested-rain',
    });
    const relevanceRepo = createRepository({
      id: 2,
      name: 'relevance-core',
      full_name: 'owner/relevance-core',
    });
    const setSearchResults = vi.fn();

    const storeState = createStoreState({
      repositories: [rainRepo, relevanceRepo],
      searchFilters: {
        ...defaultSearchFilters,
        query: 'relevance',
      },
      setSearchResults,
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb',
          name: 'emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://embedding.example',
          apiKey: 'key',
          model: 'model',
          dimensions: 2,
          isActive: true,
        } as never,
      ],
    });
    storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    runVectorSearchPipeline.mockResolvedValue({
      repositories: [relevanceRepo],
      scoreMap: new Map([['2', 0.95]]),
      diagnostics: {},
    });

    try {
      const { rerender } = render(<SearchBar />);

      // Re-running vector search on the already-committed query leaves skipNextTextSearchRef armed
      // because searchFilters.query did not change.
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
      });
      rerender(<SearchBar />);

      setSearchResults.mockClear();
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'rain' } });
      act(() => {
        vi.advanceTimersByTime(300);
      });

      expect(setSearchResults).toHaveBeenCalledWith([rainRepo]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resets searchResults to the repositories reference without sorting when non-realtime filters are cleared', () => {
    const olderHighStar = createRepository({
      id: 1,
      name: 'alpha',
      full_name: 'owner/alpha',
      language: 'Rust',
      stargazers_count: 500,
      pushed_at: '2025-01-01T00:00:00Z',
    });
    const newerLowStar = createRepository({
      id: 2,
      name: 'beta',
      full_name: 'owner/beta',
      language: 'TypeScript',
      stargazers_count: 10,
      pushed_at: '2025-02-01T00:00:00Z',
    });
    const setSearchResults = vi.fn();
    const storeState = createStoreState({
      repositories: [newerLowStar, olderHighStar],
      searchFilters: {
        ...defaultSearchFilters,
        languages: ['Rust'],
      },
      setSearchResults,
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    const { rerender } = render(<SearchBar />);
    expect(setSearchResults).toHaveBeenCalledWith([olderHighStar]);

    const dateParseSpy = vi.spyOn(Date, 'parse');
    try {
      setSearchResults.mockClear();
      dateParseSpy.mockClear();

      storeState.searchFilters = { ...defaultSearchFilters };
      rerender(<SearchBar />);

      expect(setSearchResults).toHaveBeenCalledTimes(1);
      expect(setSearchResults.mock.calls[0][0]).toBe(storeState.repositories);
      expect(dateParseSpy).not.toHaveBeenCalled();

      setSearchResults.mockClear();
      storeState.repositories = [
        newerLowStar,
        olderHighStar,
        createRepository({ id: 3, name: 'gamma', full_name: 'owner/gamma' }),
      ];
      rerender(<SearchBar />);
      expect(setSearchResults).not.toHaveBeenCalled();
    } finally {
      dateParseSpy.mockRestore();
    }
  });

  it('cancels a pending real-time debounce timer when repositories update before 300ms', () => {
    vi.useFakeTimers();
    const rainA = createRepository({
      id: 1,
      name: 'rain-a',
      full_name: 'owner/rain-a',
      stargazers_count: 10,
    });
    const rainB = createRepository({
      id: 2,
      name: 'rain-b',
      full_name: 'owner/rain-b',
      stargazers_count: 20,
    });
    const setSearchResults = vi.fn();
    const storeState = createStoreState({
      repositories: [rainA],
      setSearchResults,
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    try {
      const { rerender } = render(<SearchBar />);
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'rain' } });

      setSearchResults.mockClear();
      storeState.repositories = [rainA, rainB];
      rerender(<SearchBar />);

      expect(setSearchResults).toHaveBeenCalledTimes(1);
      expect(setSearchResults).toHaveBeenCalledWith([rainB, rainA]);

      setSearchResults.mockClear();
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(setSearchResults).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('defers statusStats and skips isRepoCustomized while the filter drawer is closed, then computes exact counts on open', () => {
    const mockedIsRepoCustomized = vi.mocked(isRepoCustomized);
    const repo1 = createRepository({
      id: 1,
      name: 'edited-analyzed',
      full_name: 'owner/edited-analyzed',
      analyzed_at: '2025-01-01T00:00:00Z',
      analysis_failed: false,
      custom_description: 'Custom user note',
      category_locked: true,
    });
    const repo2 = createRepository({
      id: 2,
      name: 'failed-repo',
      full_name: 'owner/failed-repo',
      analyzed_at: '2025-01-02T00:00:00Z',
      analysis_failed: true,
      category_locked: false,
    });
    const repo3 = createRepository({
      id: 3,
      name: 'pending-repo',
      full_name: 'owner/pending-repo',
      analyzed_at: undefined,
      category_locked: false,
    });

    const storeState = createStoreState({
      repositories: [repo1, repo2],
      releaseSubscriptions: new Set([1]),
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    const { rerender, container } = render(<SearchBar />);
    expect(mockedIsRepoCustomized).not.toHaveBeenCalled();

    // Repository updates while drawer is closed must still not run isRepoCustomized
    storeState.repositories = [repo1, repo2, repo3];
    rerender(<SearchBar />);
    expect(mockedIsRepoCustomized).not.toHaveBeenCalled();

    // Opening the filter drawer computes statusStats and displays exact counts
    const filterToggle = container.querySelector('button[aria-controls="advanced-filters-panel"]');
    expect(filterToggle).not.toBeNull();
    fireEvent.click(filterToggle as HTMLElement);

    expect(mockedIsRepoCustomized).toHaveBeenCalledTimes(3);
    const panel = container.querySelector('#advanced-filters-panel');
    expect(panel).not.toBeNull();

    const getStatusChipCount = (label: string) => {
      const chip = Array.from(panel?.querySelectorAll('button') ?? []).find((btn) =>
        btn.textContent?.includes(label),
      );
      expect(chip, `Missing status chip for "${label}"`).toBeTruthy();
      return chip?.textContent;
    };

    // Expected counts across [repo1, repo2, repo3]:
    // analyzed=1, notAnalyzed=1, failed=1, subscribed=1, notSubscribed=2, edited=1, locked=1, notLocked=2
    expect(getStatusChipCount('已AI分析')).toContain('(1)');
    expect(getStatusChipCount('未AI分析')).toContain('(1)');
    expect(getStatusChipCount('分析失败')).toContain('(1)');
    expect(getStatusChipCount('已订阅 Release')).toContain('(1)');
    expect(getStatusChipCount('未订阅 Release')).toContain('(2)');
    expect(getStatusChipCount('已自定义')).toContain('(1)');
    expect(getStatusChipCount('分类已锁定')).toContain('(1)');
    expect(getStatusChipCount('分类未锁定')).toContain('(2)');

    // Updating repositories while the drawer is open recomputes statusStats and updates counts
    const repo4 = createRepository({
      id: 4,
      name: 'edited-pending',
      full_name: 'owner/edited-pending',
      analyzed_at: undefined,
      custom_tags: ['manual'],
      category_locked: true,
    });
    mockedIsRepoCustomized.mockClear();
    storeState.repositories = [repo1, repo2, repo3, repo4];
    rerender(<SearchBar />);

    expect(mockedIsRepoCustomized).toHaveBeenCalledTimes(4);
    expect(getStatusChipCount('已AI分析')).toContain('(1)');
    expect(getStatusChipCount('未AI分析')).toContain('(2)');
    expect(getStatusChipCount('分析失败')).toContain('(1)');
    expect(getStatusChipCount('已订阅 Release')).toContain('(1)');
    expect(getStatusChipCount('未订阅 Release')).toContain('(3)');
    expect(getStatusChipCount('已自定义')).toContain('(2)');
    expect(getStatusChipCount('分类已锁定')).toContain('(2)');
    expect(getStatusChipCount('分类未锁定')).toContain('(2)');

    // Closing the drawer and updating repositories again must not invoke isRepoCustomized
    fireEvent.click(filterToggle as HTMLElement);
    expect(container.querySelector('#advanced-filters-panel')).toBeNull();
    mockedIsRepoCustomized.mockClear();
    storeState.repositories = [repo1, repo2];
    rerender(<SearchBar />);
    expect(mockedIsRepoCustomized).not.toHaveBeenCalled();
  });

  it('shows inline fallback warning banner with Retry, AI Settings, and Dismiss controls and hides AI semantic mode strip', async () => {
    const setCurrentView = vi.fn();
    const repo = createRepository({
      id: 1,
      name: 'ollama',
      full_name: 'ollama/ollama',
      description: 'local llm runner',
    });
    const storeState = createStoreState({
      repositories: [repo],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb-1',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb-1',
          name: 'Test Emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://emb.example/v1',
          apiKey: 'key',
          model: 'text-embedding',
          dimensions: 1536,
          isActive: true,
        },
      ],
    });
    (storeState as Record<string, unknown>).setCurrentView = setCurrentView;
    storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    runVectorSearchPipeline
      .mockResolvedValueOnce({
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
      })
      .mockResolvedValueOnce({
        repositories: [repo],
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

    const { rerender } = render(<SearchBar />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'local llm runner' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });
    rerender(<SearchBar />);

    const statusBanner = screen
      .getAllByRole('status')
      .find((el) => !el.classList.contains('sr-only'));
    expect(statusBanner).toHaveTextContent('智能搜索无法连接 AI 服务，已改用关键词匹配结果。');
    expect(screen.queryByText('正在展示 AI 智能搜索结果')).not.toBeInTheDocument();

    // Clicking AI Settings routes directly to the Vector Search tab on fallback
    sessionStorage.removeItem('gsm:pending-settings-tab');
    const navigateEvents: Array<string | undefined> = [];
    const onNavigateTab = (event: Event) => {
      navigateEvents.push((event as CustomEvent<{ tab?: string }>).detail?.tab);
    };
    window.addEventListener('gsm:navigate-to-settings-tab', onNavigateTab);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'AI 设置' }));
      expect(sessionStorage.getItem('gsm:pending-settings-tab')).toBe('vectorSearch');
      expect(setCurrentView).toHaveBeenCalledWith('settings');
      expect(navigateEvents).toEqual(['vectorSearch']);
    } finally {
      window.removeEventListener('gsm:navigate-to-settings-tab', onNavigateTab);
      sessionStorage.removeItem('gsm:pending-settings-tab');
    }

    // Clicking Retry re-runs aiSearch and clears banner on vector success
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试' }));
    });
    rerender(<SearchBar />);

    expect(runVectorSearchPipeline).toHaveBeenCalledTimes(2);
    expect(
      screen.queryAllByRole('status').find((el) => !el.classList.contains('sr-only')) ?? null,
    ).not.toBeInTheDocument();
  });

  it('clears the fallback banner when dismissed or when the search query is cleared', async () => {
    const repo = createRepository({ id: 1, name: 'ollama', full_name: 'ollama/ollama' });
    const storeState = createStoreState({
      repositories: [repo],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb-1',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb-1',
          name: 'Test Emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://emb.example/v1',
          apiKey: 'key',
          model: 'text-embedding',
          dimensions: 1536,
          isActive: true,
        },
      ],
    });
    storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    runVectorSearchPipeline.mockResolvedValue({
      repositories: [],
      scoreMap: new Map(),
      diagnostics: {},
      degradation: {
        degraded: true,
        fallbackToKeyword: true,
        reason: 'empty_recall',
        rawEmbeddingFailed: false,
        idealEmbeddingFailed: false,
        rawDenseFailed: false,
        idealDenseFailed: false,
        emptyFusedRecall: true,
      },
    });

    render(<SearchBar />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'ollama' } });

    const queryVisibleStatus = () =>
      screen.queryAllByRole('status').find((el) => !el.classList.contains('sr-only')) ?? null;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });
    expect(queryVisibleStatus()).toBeInTheDocument();

    // Dismiss button clears banner
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(queryVisibleStatus()).not.toBeInTheDocument();

    // Trigger again and edit the search query (non-empty) -> clears stale banner
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });
    expect(queryVisibleStatus()).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'ollama-v2' } });
    expect(queryVisibleStatus()).not.toBeInTheDocument();

    // Trigger again and clear search input
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });
    expect(queryVisibleStatus()).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(queryVisibleStatus()).not.toBeInTheDocument();
  });

  it('shows inline error banner when aiSearch encounters an unexpected non-abort error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const repo = createRepository({ id: 1, name: 'ollama', full_name: 'ollama/ollama' });
      const storeState = createStoreState({
        repositories: [repo],
        aiConfigs: [
          {
            id: 'ai-1',
            name: 'Test AI',
            apiType: 'openai',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-test-key',
            model: 'gpt-4o-mini',
            isActive: true,
          },
        ],
        activeAIConfig: 'ai-1',
        setSearchResults: vi.fn(() => {
          throw new Error('store crash');
        }),
      });
      currentState = storeState;
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

      render(<SearchBar />);
      const input = screen.getByRole('combobox');
      fireEvent.change(input, { target: { value: 'ollama' } });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
      });

      const errorBanner = screen.getByRole('alert');
      expect(errorBanner).toHaveTextContent('搜索遇到意外错误，请重试。');
      expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
      expect(screen.queryByText('AI语义搜索模式 - 智能匹配和排序')).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('renders a compact two-row toolbar with drawer trigger and More overflow menu below 1024px', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const onOpenMobileDrawer = vi.fn();
    const onShowAISummaryChange = vi.fn();
    const onAnalyze = vi.fn();
    const setRepositoryViewMode = vi.fn();

    const storeState = {
      ...createStoreState({
        searchFilters: { ...defaultSearchFilters, languages: ['TypeScript'] },
      }),
      repositoryViewMode: 'grid' as const,
      setRepositoryViewMode,
    };
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    try {
      render(
        <SearchBar
          onOpenMobileDrawer={onOpenMobileDrawer}
          activeCategoryLabel="AI Tools"
          hasActiveCategoryFilter
          showAISummary
          onShowAISummaryChange={onShowAISummaryChange}
          mobileAnalysisActions={{
            totalCount: 4,
            unanalyzedCount: 2,
            failedCount: 1,
            hasAnalyzedRepos: true,
            isLoading: false,
            progress: { current: 0, total: 0 },
            onAnalyze,
          }}
        />,
      );

      expect(screen.getByTestId('mobile-repositories-toolbar')).toBeInTheDocument();

      // Row 1: drawer trigger displays active category label and active filter count badge
      const drawerTrigger = screen.getByRole('button', { name: /AI Tools/ });
      expect(drawerTrigger).toHaveTextContent('AI Tools');
      expect(drawerTrigger).toHaveTextContent('1');
      fireEvent.click(drawerTrigger);
      expect(onOpenMobileDrawer).toHaveBeenCalledTimes(1);

      // Row 2: More menu exposes AI Search, Star from links, AI Analysis, Display radio toggle, and Grid/List switch
      const moreButton = screen.getByRole('button', { name: '更多操作' });
      fireEvent.pointerDown(moreButton);
      fireEvent.click(moreButton);

      expect(await screen.findByText('AI搜索')).toBeInTheDocument();
      expect(screen.getByText('从链接批量 Star')).toBeInTheDocument();
      expect(screen.getByText('分析全部（4）')).toBeInTheDocument();
      expect(screen.getByText('原始描述')).toBeInTheDocument();
      expect(screen.getByText('单列列表')).toBeInTheDocument();

      fireEvent.click(screen.getByText('分析全部（4）'));
      expect(onAnalyze).toHaveBeenCalledWith(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('selects Original and disables AI Analysis in the mobile menu when no repositories are analyzed or actions are not yet populated', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const onShowAISummaryChange = vi.fn();

    const storeState = createStoreState();
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    try {
      const { rerender } = render(
        <SearchBar
          showAISummary
          onShowAISummaryChange={onShowAISummaryChange}
          mobileAnalysisActions={{
            totalCount: 2,
            unanalyzedCount: 2,
            failedCount: 0,
            hasAnalyzedRepos: false,
            isLoading: false,
            progress: { current: 0, total: 0 },
            onAnalyze: vi.fn(),
          }}
        />,
      );

      const moreButton = screen.getByRole('button', { name: '更多操作' });
      fireEvent.pointerDown(moreButton);
      fireEvent.click(moreButton);

      const aiItem = await screen.findByRole('menuitemradio', { name: 'AI分析内容' });
      const originalItem = screen.getByRole('menuitemradio', { name: '原始描述' });
      expect(aiItem).toHaveAttribute('aria-disabled', 'true');
      expect(aiItem).toHaveAttribute('aria-checked', 'false');
      expect(originalItem).toHaveAttribute('aria-checked', 'true');

      fireEvent.click(aiItem);
      expect(onShowAISummaryChange).not.toHaveBeenCalled();

      // Also verify initial mount before mobileAnalysisActions is populated
      rerender(
        <SearchBar
          showAISummary
          onShowAISummaryChange={onShowAISummaryChange}
          mobileAnalysisActions={undefined}
        />,
      );

      expect(screen.getByRole('menuitemradio', { name: 'AI分析内容' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
      expect(screen.getByRole('menuitemradio', { name: 'AI分析内容' })).toHaveAttribute(
        'aria-checked',
        'false',
      );
      expect(screen.getByRole('menuitemradio', { name: '原始描述' })).toHaveAttribute(
        'aria-checked',
        'true',
      );

      // Once analyzed repositories exist, AI Analysis becomes enabled and checked
      rerender(
        <SearchBar
          showAISummary
          onShowAISummaryChange={onShowAISummaryChange}
          mobileAnalysisActions={{
            totalCount: 2,
            unanalyzedCount: 1,
            failedCount: 0,
            hasAnalyzedRepos: true,
            isLoading: false,
            progress: { current: 0, total: 0 },
            onAnalyze: vi.fn(),
          }}
        />,
      );

      const enabledAiItem = screen.getByRole('menuitemradio', { name: 'AI分析内容' });
      expect(enabledAiItem).not.toHaveAttribute('aria-disabled', 'true');
      expect(enabledAiItem).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByRole('menuitemradio', { name: '原始描述' })).toHaveAttribute(
        'aria-checked',
        'false',
      );

      fireEvent.click(screen.getByRole('menuitemradio', { name: '原始描述' }));
      expect(onShowAISummaryChange).toHaveBeenCalledWith(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('does not clear the AI summary preference when selecting the already-checked Original item without analyzed repositories', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const onShowAISummaryChange = vi.fn();

    const storeState = createStoreState();
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    try {
      render(
        <SearchBar
          showAISummary
          onShowAISummaryChange={onShowAISummaryChange}
          mobileAnalysisActions={{
            totalCount: 2,
            unanalyzedCount: 2,
            failedCount: 0,
            hasAnalyzedRepos: false,
            isLoading: false,
            progress: { current: 0, total: 0 },
            onAnalyze: vi.fn(),
          }}
        />,
      );

      const moreButton = screen.getByRole('button', { name: '更多操作' });
      fireEvent.pointerDown(moreButton);
      fireEvent.click(moreButton);

      const originalItem = await screen.findByRole('menuitemradio', { name: '原始描述' });
      expect(originalItem).toHaveAttribute('aria-checked', 'true');

      fireEvent.click(originalItem);
      expect(onShowAISummaryChange).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('triggers AI search from the mobile More menu and displays the fallback banner below 1024px', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const repo = createRepository({ id: 1, name: 'ollama', full_name: 'ollama/ollama' });
    const storeState = createStoreState({
      repositories: [repo],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb-1',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb-1',
          name: 'Test Emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://emb.example/v1',
          apiKey: 'key',
          model: 'text-embedding',
          dimensions: 1536,
          isActive: true,
        },
      ],
    });
    storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    runVectorSearchPipeline.mockResolvedValueOnce({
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

    try {
      const { rerender } = render(<SearchBar />);
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'local llm runner' } });

      const moreButton = screen.getByRole('button', { name: '更多操作' });
      fireEvent.pointerDown(moreButton);
      fireEvent.click(moreButton);

      const aiSearchItem = await screen.findByText('AI搜索');
      await act(async () => {
        fireEvent.click(aiSearchItem);
      });
      rerender(<SearchBar />);

      expect(runVectorSearchPipeline).toHaveBeenCalledTimes(1);
      const visibleStatus = screen
        .getAllByRole('status')
        .find((el) => !el.classList.contains('sr-only'));
      expect(visibleStatus).toHaveTextContent('智能搜索无法连接 AI 服务，已改用关键词匹配结果。');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('sorts languages and tags by frequency descending with counts, expands with inline filter, and keeps selected overflow visible', () => {
    const languageNames = [
      'Lang01',
      'Lang02',
      'Lang03',
      'Lang04',
      'Lang05',
      'Lang06',
      'Lang07',
      'Lang08',
      'Lang09',
      'Lang10',
      'Lang11',
      'Lang12',
      'Lang13',
      'Zig',
    ];
    const tagNames = Array.from({ length: 17 }, (_, i) => `tag-${String(i + 1).padStart(2, '0')}`);

    const repositories: Repository[] = [];
    let nextId = 1;
    // Give earlier languages higher counts so Lang01..Lang12 are top 12, Lang13 & Zig have count 1.
    languageNames.forEach((lang, index) => {
      const count = index < 12 ? 14 - index : 1;
      for (let i = 0; i < count; i++) {
        repositories.push(
          createRepository({
            id: nextId++,
            name: `repo-${nextId}`,
            full_name: `owner/repo-${nextId}`,
            language: lang,
            topics: index === 0 ? tagNames.slice(0, 15) : [tagNames[index % tagNames.length]],
            custom_tags: index === 13 ? ['tag-16', 'tag-17'] : [],
          }),
        );
      }
    });

    const storeState = createStoreState({
      repositories,
      searchFilters: {
        ...defaultSearchFilters,
        languages: ['Zig'],
      },
    });
    const setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    storeState.setSearchFilters = setSearchFilters;
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    render(<SearchBar />);
    fireEvent.click(screen.getByRole('button', { name: /过滤器/ }));

    // Top language has highest count (14) and selected overflow language ('Zig') stays visible while collapsed
    expect(screen.getByRole('button', { name: /Lang01.*\(14\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Zig.*\(1\)/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Unselected 13th language is hidden until expanded
    expect(screen.queryByRole('button', { name: /Lang13/ })).not.toBeInTheDocument();

    // Expand Programming Languages
    const showAllLangs = screen.getByRole('button', { name: '展开全部 (14)' });
    fireEvent.click(showAllLangs);

    expect(screen.getByRole('button', { name: /Lang13.*\(1\)/ })).toBeInTheDocument();
    const langFilterInput = screen.getByPlaceholderText('筛选语言…');
    fireEvent.change(langFilterInput, { target: { value: 'zig' } });
    expect(screen.getByRole('button', { name: /Zig.*\(1\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Lang01/ })).not.toBeInTheDocument();

    // Collapse back with Show less
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(screen.queryByPlaceholderText('筛选语言…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Zig.*\(1\)/ })).toBeInTheDocument();

    // Tags section shows Show all (17) and reveals inline tag filter when expanded
    const showAllTags = screen.getByRole('button', { name: '展开全部 (17)' });
    fireEvent.click(showAllTags);
    const tagFilterInput = screen.getByPlaceholderText('筛选标签…');
    fireEvent.change(tagFilterInput, { target: { value: 'tag-17' } });
    expect(screen.getByRole('button', { name: /tag-17.*\(1\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /tag-01/ })).not.toBeInTheDocument();
  });

  it('hides the Status Filters heading when repositories is empty and no status filter is active', () => {
    currentState = createStoreState({
      repositories: [],
      searchFilters: { ...defaultSearchFilters },
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    render(<SearchBar />);
    fireEvent.click(screen.getByRole('button', { name: /过滤器/ }));

    expect(screen.queryByText('状态过滤')).not.toBeInTheDocument();
  });

  it('clears the visible search input when searchFilters.query is externally reset to empty', () => {
    const storeState = createStoreState({
      searchFilters: {
        ...defaultSearchFilters,
        query: 'react',
      },
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    const { rerender } = render(<SearchBar />);
    const input = screen.getByRole('combobox');
    expect(input).toHaveValue('react');

    // Even if user modified the input locally before an external reset fires
    fireEvent.change(input, { target: { value: 'react-query' } });
    expect(input).toHaveValue('react-query');

    // External reset clears searchFilters.query
    storeState.searchFilters = { ...defaultSearchFilters, query: '' };
    rerender(<SearchBar />);

    expect(input).toHaveValue('');
  });

  it('clears an active fallback banner when external search reset fires or stored query clears', async () => {
    const repo = createRepository({ id: 1, name: 'ollama', full_name: 'ollama/ollama' });
    const storeState = createStoreState({
      repositories: [repo],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb-1',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb-1',
          name: 'Test Emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://emb.example/v1',
          apiKey: 'key',
          model: 'text-embedding',
          dimensions: 1536,
          isActive: true,
        },
      ],
    });
    storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    runVectorSearchPipeline.mockResolvedValue({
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

    const { rerender } = render(<SearchBar />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ollama' } });
    const queryVisibleStatus = () =>
      screen.queryAllByRole('status').find((el) => !el.classList.contains('sr-only')) ?? null;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });
    expect(queryVisibleStatus()).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('gsm:reset-search-filters'));
    });
    expect(queryVisibleStatus()).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ollama' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });
    expect(queryVisibleStatus()).toBeInTheDocument();

    storeState.searchFilters = { ...defaultSearchFilters, query: '' };
    rerender(<SearchBar />);
    expect(queryVisibleStatus()).not.toBeInTheDocument();
  });

  it.each([
    {
      layout: 'desktop',
      viewportWidth: 1280,
      expectedHeightClasses: ['h-control'],
      unexpectedHeightClasses: ['h-9', 'min-h-9'],
    },
    {
      layout: 'mobile',
      viewportWidth: 390,
      expectedHeightClasses: ['h-9', 'min-h-9'],
      unexpectedHeightClasses: ['h-control'],
    },
  ])(
    'renders SyncSplitButton with expected height classes, ARIA labels, and sync actions on $layout',
    async ({ viewportWidth, expectedHeightClasses, unexpectedHeightClasses }) => {
      const originalWidth = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewportWidth });
      currentState = createStoreState({ isSyncingStars: false });
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      try {
        render(viewportWidth >= 1024 ? <RepositoriesHeaderActions /> : <SearchBar />);

        const syncButton = screen.getByRole('button', { name: '同步' });
        const moreOptionsButton = screen.getByRole('button', { name: '更多同步选项' });
        const splitContainer = syncButton.closest('div.inline-flex');

        expect(splitContainer).not.toBeNull();
        expect(moreOptionsButton).toHaveAttribute('aria-label', '更多同步选项');
        expect(syncButton).toBeEnabled();
        expect(moreOptionsButton).toBeEnabled();

        for (const cls of expectedHeightClasses) {
          expect(splitContainer).toHaveClass(cls);
          expect(syncButton).toHaveClass(cls);
          expect(moreOptionsButton).toHaveClass(cls);
        }
        for (const cls of unexpectedHeightClasses) {
          expect(splitContainer).not.toHaveClass(cls);
          expect(syncButton).not.toHaveClass(cls);
          expect(moreOptionsButton).not.toHaveClass(cls);
        }

        // Primary sync button click invokes syncStars() with no arguments
        fireEvent.click(syncButton);
        expect(mockSyncStars).toHaveBeenCalledTimes(1);
        expect(mockSyncStars).toHaveBeenLastCalledWith();

        // Open dropdown menu and select "stars-only"
        fireEvent.pointerDown(moreOptionsButton);
        fireEvent.click(moreOptionsButton);
        const starsOnlyItem = await screen.findByText('只同步星标仓库');
        fireEvent.click(starsOnlyItem);
        expect(mockSyncStars).toHaveBeenCalledTimes(2);
        expect(mockSyncStars).toHaveBeenLastCalledWith('stars-only');

        // Open dropdown menu and select "stars-and-lists" when confirm returns false
        mockConfirm.mockResolvedValueOnce(false);
        fireEvent.pointerDown(moreOptionsButton);
        fireEvent.click(moreOptionsButton);
        const starsAndListsItemCancel = await screen.findByText('同步星标仓库及 list');
        await act(async () => {
          fireEvent.click(starsAndListsItemCancel);
        });
        expect(mockConfirm).toHaveBeenCalledTimes(1);
        expect(mockSyncStars).toHaveBeenCalledTimes(2);

        // Open dropdown menu and select "stars-and-lists" when confirm returns true
        mockConfirm.mockResolvedValueOnce(true);
        fireEvent.pointerDown(moreOptionsButton);
        fireEvent.click(moreOptionsButton);
        const starsAndListsItemConfirm = await screen.findByText('同步星标仓库及 list');
        await act(async () => {
          fireEvent.click(starsAndListsItemConfirm);
        });
        expect(mockConfirm).toHaveBeenCalledTimes(2);
        expect(mockSyncStars).toHaveBeenCalledTimes(3);
        expect(mockSyncStars).toHaveBeenLastCalledWith('stars-and-lists');
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      }
    },
  );

  it.each([
    { layout: 'desktop', viewportWidth: 1280 },
    { layout: 'mobile', viewportWidth: 390 },
  ])(
    'shows syncing progress, spins the refresh icon, and switches split trigger to active cancel button on $layout',
    ({ viewportWidth }) => {
      const originalWidth = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewportWidth });
      currentState = createStoreState({
        isSyncingStars: true,
        starSyncProgress: { phase: 'stars', page: 4, fetchedCount: 400 },
      } as Partial<ReturnType<typeof baseStoreState>>);
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      try {
        render(viewportWidth >= 1024 ? <RepositoriesHeaderActions /> : <SearchBar />);

        const syncButton = screen.getByRole('button', { name: '同步中 · 第 4 页（400 个）' });
        const cancelButton = screen.getByRole('button', { name: '取消同步' });
        const refreshIcon = syncButton.querySelector('svg');

        expect(syncButton).toBeDisabled();
        expect(cancelButton).not.toBeDisabled();
        expect(refreshIcon).toHaveClass('animate-spin');
      } finally {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      }
    },
  );

  it('does not clear or focus SearchBar when Escape or search shortcuts fire while a modal dialog is open', () => {
    const storeState = createStoreState();
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    render(
      <div>
        <SearchBar />
        <div role="dialog" data-state="open">
          <input aria-label="Modal input" defaultValue="editing" />
        </div>
      </div>,
    );

    const searchInput = screen.getByRole('combobox', { name: '搜索仓库' }) as HTMLInputElement;
    const modalInput = screen.getByLabelText('Modal input') as HTMLInputElement;

    fireEvent.change(searchInput, { target: { value: 'react' } });
    expect(searchInput.value).toBe('react');

    modalInput.focus();
    fireEvent.keyDown(modalInput, { key: 'Escape' });
    expect(searchInput.value).toBe('react');
    expect(document.activeElement).toBe(modalInput);

    fireEvent.keyDown(modalInput, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(modalInput, { key: 'F', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(document, { key: '/' });
    expect(document.activeElement).toBe(modalInput);
  });

  it('matches descriptions and tags during unified text search on typing and Enter, and triggers AI search on Shift+Enter', async () => {
    vi.useFakeTimers();
    const matchedByDesc = createRepository({
      id: 1,
      name: 'alpha',
      full_name: 'owner/alpha',
      description: 'Fast distributed SQLite engine',
      ai_tags: ['storage'],
    });
    const unmatched = createRepository({
      id: 2,
      name: 'beta',
      full_name: 'owner/beta',
      description: 'CSS utilities',
    });
    const setSearchResults = vi.fn();
    const setSearchFilters = vi.fn();
    currentState = createStoreState({
      repositories: [matchedByDesc, unmatched],
      setSearchResults,
      setSearchFilters,
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb',
          name: 'emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://embedding.example',
          apiKey: 'key',
          model: 'model',
          dimensions: 2,
          isActive: true,
        } as never,
      ],
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);
      const input = screen.getByRole('combobox', { name: '搜索仓库' });

      // Debounced typing matches description (12-field unified search)
      fireEvent.change(input, { target: { value: 'distributed sqlite' } });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(setSearchResults).toHaveBeenLastCalledWith([matchedByDesc]);
      expect(setSearchFilters).toHaveBeenLastCalledWith({ query: 'distributed sqlite' });
      expect(runVectorSearchPipeline).not.toHaveBeenCalled();

      // Plain Enter runs unified text search, not AI search
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(setSearchResults).toHaveBeenLastCalledWith([matchedByDesc]);
      expect(runVectorSearchPipeline).not.toHaveBeenCalled();

      // Shift+Enter triggers AI search
      runVectorSearchPipeline.mockResolvedValueOnce({
        repositories: [matchedByDesc],
        scoreMap: new Map([['1', 0.95]]),
        diagnostics: {},
      });
      await act(async () => {
        fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
      });
      expect(runVectorSearchPipeline).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('immediately restores repositories and clears query when clicking the Clear search button (Bug Fix B)', () => {
    const repoA = createRepository({ id: 1, name: 'alpha', full_name: 'owner/alpha' });
    const repoB = createRepository({ id: 2, name: 'beta', full_name: 'owner/beta' });
    const setSearchResults = vi.fn();
    const setSearchFilters = vi.fn();
    currentState = createStoreState({
      repositories: [repoA, repoB],
      searchFilters: { ...defaultSearchFilters, query: 'no-match-xyz' },
      setSearchResults,
      setSearchFilters,
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    render(<SearchBar />);
    const clearButton = screen.getByRole('button', { name: '清除搜索' });
    fireEvent.click(clearButton);

    expect(setSearchFilters).toHaveBeenCalledWith({ query: '' });
    expect(setSearchResults).toHaveBeenCalledWith([repoA, repoB]);
  });

  it('restores searchResults immediately when clearing input by typing while an AI search is in flight', async () => {
    const repoA = createRepository({
      id: 1,
      name: 'alpha',
      full_name: 'org/alpha',
      language: 'TypeScript',
    });
    const repoB = createRepository({
      id: 2,
      name: 'beta',
      full_name: 'org/beta',
      language: 'Rust',
    });
    let resolveVector!: (value: unknown) => void;
    runVectorSearchPipeline.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveVector = resolve;
        }),
    );

    let latestResults: Repository[] = [repoA];
    const setSearchResults = vi.fn((next: Repository[]) => {
      latestResults = next;
    });
    const setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
      storeState.searchFilters = { ...storeState.searchFilters, ...filters };
    });
    const storeState = createStoreState({
      repositories: [repoA, repoB],
      searchFilters: { ...defaultSearchFilters, query: 'alpha' },
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb-1',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb-1',
          name: 'Test Emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://emb.example/v1',
          apiKey: 'key',
          model: 'text-embedding',
          dimensions: 1536,
          isActive: true,
        },
      ],
      setSearchResults,
      setSearchFilters,
    });
    currentState = storeState;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

    render(<SearchBar />);
    const input = screen.getByRole('combobox');
    expect(input).toHaveValue('alpha');

    // Start an in-flight AI search so isSearching === true
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
    });
    expect(runVectorSearchPipeline).toHaveBeenCalledTimes(1);

    setSearchResults.mockClear();
    setSearchFilters.mockClear();

    // Clear the input via typing/Backspace while AI search is still pending
    fireEvent.change(input, { target: { value: '' } });

    expect(setSearchFilters).toHaveBeenCalledWith({ query: '' });
    expect(setSearchResults).toHaveBeenLastCalledWith([repoA, repoB]);

    // Settling the aborted AI search must not leave results stuck on stale filtered entries
    await act(async () => {
      resolveVector({
        repositories: [repoA],
        scoreMap: new Map([[String(repoA.id), 0.9]]),
        diagnostics: {},
      });
    });

    expect(latestResults).toEqual([repoA, repoB]);
  });

  it('restores filtered results matching remaining active filters when clearing input via typing', () => {
    const repoTs = createRepository({
      id: 1,
      name: 'alpha',
      full_name: 'org/alpha',
      language: 'TypeScript',
    });
    const repoRust = createRepository({
      id: 2,
      name: 'beta',
      full_name: 'org/beta',
      language: 'Rust',
    });
    const setSearchResults = vi.fn();
    const setSearchFilters = vi.fn();
    currentState = createStoreState({
      repositories: [repoTs, repoRust],
      searchFilters: { ...defaultSearchFilters, query: 'nomatch', languages: ['Rust'] },
      setSearchResults,
      setSearchFilters,
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    render(<SearchBar />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });

    expect(setSearchFilters).toHaveBeenCalledWith({ query: '' });
    expect(setSearchResults).toHaveBeenLastCalledWith([repoRust]);
  });

  it('renders both Sync and AI Analysis as primary buttons in RepositoriesHeaderActions', () => {
    currentState = createStoreState({ isSyncingStars: false });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    render(
      <RepositoriesHeaderActions
        analysisActions={{
          isLoading: false,
          progress: { current: 0, total: 0 },
          totalCount: 5,
          unanalyzedCount: 3,
          failedCount: 0,
          hasAnalyzedRepos: true,
          aiConfigStatus: { isConfigured: true, reason: 'ready', activeConfig: null },
          onAnalyze: vi.fn(),
        }}
      />,
    );

    const syncButton = screen.getByRole('button', { name: '同步' });
    const aiAnalysisButton = screen.getByRole('button', { name: /AI 分析/ });
    expect(syncButton.closest('div.inline-flex')).toHaveClass('bg-accent-solid', 'text-on-accent');
    expect(aiAnalysisButton).toHaveAttribute('data-ui-variant', 'primary');
  });

  it('uses semantic primary-foreground overlays on SyncSplitButton and secondary variant on desktop AI Search', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    currentState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      const { container } = render(
        <>
          <RepositoriesHeaderActions />
          <SearchBar />
        </>,
      );

      const syncButton = screen.getByRole('button', { name: '同步' });
      const moreOptionsButton = screen.getByRole('button', { name: '更多同步选项' });
      const splitContainer = syncButton.closest('.bg-accent-solid');
      expect(splitContainer).not.toBeNull();

      expect(syncButton).toHaveClass('state-overlay', 'hover:bg-primary-foreground/10');
      expect(syncButton).not.toHaveClass('hover:bg-white/10');
      expect(moreOptionsButton).toHaveClass('state-overlay', 'hover:bg-primary-foreground/10');
      expect(moreOptionsButton).not.toHaveClass('hover:bg-white/10');

      const divider = splitContainer?.querySelector('span[aria-hidden="true"]');
      expect(divider).toHaveClass('bg-primary-foreground/20');
      expect(divider).not.toHaveClass('bg-white/25');
      expect(container.querySelector('.bg-white\\/25')).toBeNull();

      const aiSearchButton = screen.getByRole('button', { name: 'AI搜索' });
      expect(aiSearchButton).toHaveClass('bg-secondary', 'text-secondary-foreground');
      expect(aiSearchButton).not.toHaveClass('bg-accent-solid');
      // Unconfigured AI Search stays clickable so users can open AISetupPopover even on empty query
      expect(aiSearchButton).not.toBeDisabled();
      expect(aiSearchButton.querySelector('[data-testid="ai-setup-indicator"]')).not.toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('routes mobile AI Search to AI settings with a setup indicator when AI is unconfigured', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const setCurrentView = vi.fn();
    currentState = createStoreState();
    (currentState as Record<string, unknown>).setCurrentView = setCurrentView;
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);
    sessionStorage.clear();

    try {
      render(<SearchBar />);
      const moreButton = screen.getByRole('button', { name: '更多操作' });
      fireEvent.pointerDown(moreButton);
      fireEvent.click(moreButton);

      const aiSearchItem = await screen.findByRole('menuitem', { name: /AI搜索/ });
      expect(aiSearchItem.querySelector('[data-testid="ai-setup-indicator"]')).not.toBeNull();
      expect(aiSearchItem).not.toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(aiSearchItem);

      expect(sessionStorage.getItem('gsm:pending-settings-tab')).toBe('ai');
      expect(setCurrentView).toHaveBeenCalledWith('settings');
      expect(runVectorSearchPipeline).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('opens AISetupPopover without activating AI search banner when AI and vector search are unconfigured', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    currentState = createStoreState({
      repositories: [createRepository({ id: 1, name: 'react', full_name: 'facebook/react' })],
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);

      const input = screen.getByRole('combobox', { name: '搜索仓库' });
      fireEvent.change(input, { target: { value: 'react' } });

      const aiSearchButton = screen.getByRole('button', { name: 'AI搜索' });
      expect(aiSearchButton.querySelector('[data-testid="ai-setup-indicator"]')).not.toBeNull();

      fireEvent.click(aiSearchButton);

      expect(await screen.findByText('尚未配置 AI 服务')).toBeInTheDocument();
      expect(screen.queryByText('正在展示 AI 智能搜索结果')).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('enables desktop AI Search without setup dot when vector search is configured even without LLM config', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    currentState = createStoreState({
      aiConfigs: [],
      activeAIConfig: null,
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'https://worker.example',
        authToken: 'token',
        embeddingConfigId: 'emb-1',
        indexMode: 'readme',
        readmeMaxChars: 6000,
      },
      embeddingConfigs: [
        {
          id: 'emb-1',
          name: 'Test Emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://emb.example/v1',
          apiKey: 'key',
          model: 'text-embedding',
          dimensions: 1536,
          isActive: true,
        },
      ],
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);

      const aiSearchButton = screen.getByRole('button', { name: 'AI搜索' });
      expect(aiSearchButton.querySelector('[data-testid="ai-setup-indicator"]')).toBeNull();
      expect(aiSearchButton).toBeDisabled();

      fireEvent.change(screen.getByRole('combobox', { name: '搜索仓库' }), {
        target: { value: 'react' },
      });
      expect(aiSearchButton).not.toBeDisabled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  it('skips facet recomputation and localStorage history re-reads on repository updates when filters and suggestions are closed', () => {
    const mockBuildLanguageFacets = vi.mocked(buildLanguageFacets);
    const mockBuildTagFacets = vi.mocked(buildTagFacets);
    localStorageMock.setItem('github-stars-search-history', JSON.stringify(['react']));
    localStorageMock.getItem.mockClear();
    mockBuildLanguageFacets.mockClear();
    mockBuildTagFacets.mockClear();

    currentState = createStoreState({
      repositories: [
        createRepository({
          id: 1,
          language: 'TypeScript',
          topics: ['frontend'],
          ai_platforms: ['web'],
          license: 'MIT',
        }),
      ],
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    const { rerender } = render(<SearchBar />);

    expect(mockBuildLanguageFacets).not.toHaveBeenCalled();
    expect(mockBuildTagFacets).not.toHaveBeenCalled();
    const initialHistoryReads = localStorageMock.getItem.mock.calls.filter(([key]) =>
      key.includes('github-stars-search-history'),
    ).length;
    expect(initialHistoryReads).toBe(1);

    // Simulate incremental repository list updates while filters & suggestions remain closed
    currentState = createStoreState({
      repositories: [
        ...currentState.repositories,
        createRepository({
          id: 2,
          name: 'vue',
          full_name: 'vuejs/vue',
          language: 'JavaScript',
          topics: ['ui'],
          ai_platforms: ['web', 'cli'],
          license: 'Apache-2.0',
        }),
      ],
    });
    rerender(<SearchBar />);

    expect(mockBuildLanguageFacets).not.toHaveBeenCalled();
    expect(mockBuildTagFacets).not.toHaveBeenCalled();
    const afterUpdateHistoryReads = localStorageMock.getItem.mock.calls.filter(([key]) =>
      key.includes('github-stars-search-history'),
    ).length;
    expect(afterUpdateHistoryReads).toBe(1);
  });

  it('computes all facets when filters open and shows/hides suggestions with accurate aria-expanded', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    const mockBuildLanguageFacets = vi.mocked(buildLanguageFacets);
    const mockBuildTagFacets = vi.mocked(buildTagFacets);
    mockBuildLanguageFacets.mockClear();
    mockBuildTagFacets.mockClear();

    currentState = createStoreState({
      repositories: [
        createRepository({
          id: 1,
          language: 'TypeScript',
          topics: ['react-hooks'],
          ai_platforms: ['macos'],
          license: 'MIT',
        }),
      ],
    });
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

    try {
      render(<SearchBar />);

      const input = screen.getByRole('combobox', { name: '搜索仓库' });
      expect(input).toHaveAttribute('aria-expanded', 'false');

      // Typing >= 2 matching characters opens suggestions dropdown on demand
      fireEvent.change(input, { target: { value: 'Ty' } });
      expect(mockBuildLanguageFacets).toHaveBeenCalled();
      expect(mockBuildTagFacets).toHaveBeenCalled();
      expect(input).toHaveAttribute('aria-expanded', 'true');
      expect(input).toHaveAttribute('aria-controls', 'search-suggestions-listbox');
      expect(screen.getByText('TypeScript')).toBeInTheDocument();

      // Typing >= 2 non-matching characters keeps dropdown hidden and aria-expanded="false"
      fireEvent.change(input, { target: { value: 'zzzzz' } });
      expect(input).toHaveAttribute('aria-expanded', 'false');
      expect(input).not.toHaveAttribute('aria-controls');
      expect(document.getElementById('search-suggestions-listbox')).toBeNull();

      // Clear input and open filters panel to verify all 4 facets render
      fireEvent.change(input, { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: /过滤器/ }));
      expect(screen.getByText('TypeScript')).toBeInTheDocument();
      expect(screen.getByText('react-hooks')).toBeInTheDocument();
      expect(screen.getByText('MIT')).toBeInTheDocument();
      expect(screen.getByText('macOS')).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });

  describe('Combobox ARIA, keyboard navigation, IME guard, and live status', () => {
    it('exposes combobox ARIA attributes and separates history Clear button from role="listbox"', () => {
      localStorage.setItem(
        'github-stars-search-history',
        JSON.stringify(['react hooks', 'typescript utils']),
      );
      currentState = createStoreState();
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(<SearchBar />);

      const input = screen.getByRole('combobox', { name: '搜索仓库' });
      expect(input).toHaveAttribute('aria-autocomplete', 'list');
      expect(input).toHaveAttribute('aria-haspopup', 'listbox');
      expect(input).toHaveAttribute('aria-expanded', 'false');
      expect(input).not.toHaveAttribute('aria-controls');
      expect(input).not.toHaveAttribute('aria-activedescendant');

      fireEvent.focus(input);

      expect(input).toHaveAttribute('aria-expanded', 'true');
      expect(input).toHaveAttribute('aria-controls', 'search-history-listbox');
      expect(input).not.toHaveAttribute('aria-activedescendant');

      const listbox = screen.getByRole('listbox');
      expect(listbox).toHaveAttribute('id', 'search-history-listbox');

      const options = screen.getAllByRole('option');
      expect(options).toHaveLength(2);
      expect(options[0]).toHaveAttribute('aria-selected', 'false');
      expect(options[1]).toHaveAttribute('aria-selected', 'false');
      expect(options[0].tagName).toBe('DIV');

      // Clear button must remain outside role="listbox"
      const clearButton = screen.getByRole('button', { name: '清除' });
      expect(listbox.contains(clearButton)).toBe(false);
    });

    it('supports ArrowDown, ArrowUp, Home, End, Enter, and two-step Escape navigation', () => {
      localStorage.setItem(
        'github-stars-search-history',
        JSON.stringify(['react', 'vue', 'svelte']),
      );
      currentState = createStoreState({
        repositories: [
          createRepository({
            id: 1,
            language: 'TypeScript',
          }),
        ],
      });
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(<SearchBar />);

      const input = screen.getByRole('combobox', { name: '搜索仓库' }) as HTMLInputElement;
      fireEvent.focus(input);

      // Home/End when no option is active (-1) should not activate an option (cursor passthrough)
      fireEvent.keyDown(input, { key: 'Home' });
      expect(input).not.toHaveAttribute('aria-activedescendant');
      fireEvent.keyDown(input, { key: 'End' });
      expect(input).not.toHaveAttribute('aria-activedescendant');

      // ArrowDown activates first option
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      let options = screen.getAllByRole('option');
      expect(options[0]).toHaveAttribute('aria-selected', 'true');
      expect(input).toHaveAttribute('aria-activedescendant', options[0].id);

      // End jumps to last option when activeOptionIndex >= 0
      fireEvent.keyDown(input, { key: 'End' });
      options = screen.getAllByRole('option');
      expect(options[2]).toHaveAttribute('aria-selected', 'true');
      expect(input).toHaveAttribute('aria-activedescendant', options[2].id);

      // Home jumps back to first option when activeOptionIndex >= 0
      fireEvent.keyDown(input, { key: 'Home' });
      options = screen.getAllByRole('option');
      expect(options[0]).toHaveAttribute('aria-selected', 'true');
      expect(input).toHaveAttribute('aria-activedescendant', options[0].id);

      // ArrowUp wraps to last option
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      options = screen.getAllByRole('option');
      expect(options[2]).toHaveAttribute('aria-selected', 'true');

      // Enter selects the active option and closes the popup
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(input.value).toBe('svelte');
      expect(input).toHaveAttribute('aria-expanded', 'false');
      expect(input).not.toHaveAttribute('aria-activedescendant');

      // Re-open suggestions and test two-step Escape:
      // 1st Escape closes popup without clearing query; 2nd Escape clears query
      fireEvent.change(input, { target: { value: 'Ty' } });
      expect(input).toHaveAttribute('aria-expanded', 'true');
      expect(input).toHaveAttribute('aria-controls', 'search-suggestions-listbox');

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(input).toHaveAttribute('aria-expanded', 'false');
      expect(input.value).toBe('Ty');

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(input.value).toBe('');
    });

    it('guards keyboard navigation during IME composition', () => {
      localStorage.setItem('github-stars-search-history', JSON.stringify(['react', 'vue']));
      currentState = createStoreState();
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(<SearchBar />);

      const input = screen.getByRole('combobox', { name: '搜索仓库' }) as HTMLInputElement;
      fireEvent.focus(input);
      expect(input).toHaveAttribute('aria-expanded', 'true');

      fireEvent.compositionStart(input);
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(input).not.toHaveAttribute('aria-activedescendant');

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(input).toHaveAttribute('aria-expanded', 'true');

      fireEvent.compositionEnd(input);
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(input).toHaveAttribute('aria-activedescendant');
    });

    it('renders a polite live status region for searchPhase announcements', () => {
      const { container } = render(<SearchBar />);

      const liveRegion = container.querySelector('[aria-live="polite"]');
      expect(liveRegion).not.toBeNull();
      expect(liveRegion).not.toHaveAttribute('role', 'status');
    });

    it('preserves visible label in accessible name for RepositoriesHeaderActions AI Analysis button', () => {
      currentState = createStoreState({
        repositories: [createRepository({ id: 1, analyzed_at: undefined })],
        aiConfigs: [
          {
            id: 'cfg-1',
            name: 'Default',
            apiType: 'openai',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'test-key',
            model: 'gpt-4o-mini',
            isActive: true,
          },
        ],
        activeAIConfig: 'cfg-1',
      });
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(
        <RepositoriesHeaderActions
          analysisActions={{
            isLoading: false,
            isPaused: false,
            progress: { current: 0, total: 1 },
            totalCount: 1,
            unanalyzedCount: 1,
            failedCount: 0,
            hasAnalyzedRepos: false,
            onAnalyze: vi.fn(),
          }}
        />,
      );

      const aiButton = screen.getByRole('button', { name: /AI分析/ });
      expectLabelInAccessibleName(aiButton, 'AI分析');
    });
  });

  describe('single source of truth search execution', () => {
    it('commits search query via single pipeline without duplicate setSearchResults calls on Enter or same-query re-submit', () => {
      const repos = [
        createRepository({ id: 1, name: 'vite', full_name: 'vitejs/vite', stargazers_count: 100 }),
        createRepository({
          id: 2,
          name: 'react',
          full_name: 'facebook/react',
          stargazers_count: 200,
        }),
      ];
      let latestResults: Repository[] = [];
      const storeState = createStoreState({
        repositories: repos,
        searchFilters: { ...defaultSearchFilters },
      });
      const setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
        storeState.searchFilters = { ...storeState.searchFilters, ...filters };
      });
      const setSearchResults = vi.fn((results: Repository[]) => {
        latestResults = results;
      });
      storeState.setSearchFilters = setSearchFilters;
      storeState.setSearchResults = setSearchResults;
      currentState = storeState;
      mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
        selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

      const { rerender } = render(<SearchBar />);
      setSearchResults.mockClear();

      const input = screen.getByRole('combobox');
      fireEvent.change(input, { target: { value: 'vite' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      rerender(<SearchBar />);

      expect(setSearchResults).toHaveBeenCalledTimes(1);
      expect(latestResults.map((r) => r.name)).toEqual(['vite']);

      // Re-submitting the exact same query still triggers exactly one search execution
      setSearchResults.mockClear();
      fireEvent.keyDown(input, { key: 'Enter' });
      rerender(<SearchBar />);

      expect(setSearchResults).toHaveBeenCalledTimes(1);
      expect(latestResults.map((r) => r.name)).toEqual(['vite']);
    });

    it('runs a newly submitted text search immediately even when an AI search is still settling after abort', async () => {
      const repos = [
        createRepository({ id: 1, name: 'vite', full_name: 'vitejs/vite', stargazers_count: 100 }),
        createRepository({
          id: 2,
          name: 'react',
          full_name: 'facebook/react',
          stargazers_count: 200,
        }),
      ];
      let resolveVector!: (value: never) => void;
      runVectorSearchPipeline.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveVector = resolve;
          }),
      );

      let latestResults: Repository[] = [];
      const storeState = createStoreState({
        repositories: repos,
        searchFilters: { ...defaultSearchFilters },
        vectorSearchConfig: {
          enabled: true,
          workerUrl: 'https://vector.example.com',
          authToken: 'token',
          embeddingConfigId: 'emb-1',
          indexMode: 'readme',
          readmeMaxChars: 6000,
        },
        embeddingConfigs: [
          {
            id: 'emb-1',
            name: 'Test Embedding',
            apiType: 'openai-compatible',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-test',
            model: 'text-embedding-3-small',
            dimensions: 2,
            isActive: true,
          } satisfies EmbeddingConfig,
        ],
      });
      storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
        storeState.searchFilters = { ...storeState.searchFilters, ...filters };
      });
      storeState.setSearchResults = vi.fn((results: Repository[]) => {
        latestResults = results;
      });
      currentState = storeState;
      mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
        selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

      const { rerender } = render(<SearchBar />);
      const input = screen.getByRole('combobox');

      // Start an in-flight AI search (isSearching stays true while vector pipeline is pending)
      fireEvent.change(input, { target: { value: 'semantic query' } });
      fireEvent.click(screen.getByRole('button', { name: 'AI搜索' }));
      expect(runVectorSearchPipeline).toHaveBeenCalledTimes(1);

      // Submit a plain text search with Enter while the aborted AI search promise hasn't settled yet
      vi.mocked(storeState.setSearchResults).mockClear();
      fireEvent.change(input, { target: { value: 'vite' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      rerender(<SearchBar />);

      expect(storeState.setSearchResults).toHaveBeenCalledTimes(1);
      expect(latestResults.map((r) => r.name)).toEqual(['vite']);

      await act(async () => {
        resolveVector({ results: [] } as never);
        await Promise.resolve();
      });
    });

    it('triggers Enter search immediately after Chinese IME compositionEnd and recovers after interrupted composition blur', () => {
      const repos = [
        createRepository({
          id: 1,
          name: 'zh-tool',
          full_name: 'owner/zh-tool',
          description: '中文工具库',
        }),
        createRepository({
          id: 2,
          name: 'other-lib',
          full_name: 'owner/other-lib',
          description: 'Other library',
        }),
      ];
      let latestResults: Repository[] = [];
      const storeState = createStoreState({
        repositories: repos,
        searchFilters: { ...defaultSearchFilters },
      });
      storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
        storeState.searchFilters = { ...storeState.searchFilters, ...filters };
      });
      storeState.setSearchResults = vi.fn((results: Repository[]) => {
        latestResults = results;
      });
      currentState = storeState;
      mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
        selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

      const { rerender } = render(<SearchBar />);
      const input = screen.getByRole('combobox');
      vi.mocked(storeState.setSearchResults).mockClear();

      // Enter during active composition is ignored, but Enter immediately after compositionEnd executes search.
      fireEvent.compositionStart(input);
      fireEvent.change(input, { target: { value: '中文' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(storeState.setSearchFilters).not.toHaveBeenCalled();

      fireEvent.compositionEnd(input);
      fireEvent.keyDown(input, { key: 'Enter' });
      rerender(<SearchBar />);

      expect(storeState.setSearchFilters).toHaveBeenCalledWith({ query: '中文' });
      expect(latestResults.map((r) => r.name)).toEqual(['zh-tool']);
      expect(JSON.parse(localStorage.getItem('github-stars-search-history') || '[]')).toContain(
        '中文',
      );

      // Interrupted composition followed by blur must not leave Enter permanently blocked.
      vi.mocked(storeState.setSearchFilters).mockClear();
      vi.mocked(storeState.setSearchResults).mockClear();
      fireEvent.compositionStart(input);
      fireEvent.blur(input);
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: 'other' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      rerender(<SearchBar />);

      expect(storeState.setSearchFilters).toHaveBeenCalledWith({ query: 'other' });
      expect(latestResults.map((r) => r.name)).toEqual(['other-lib']);
    });

    it('closes suggestions dropdown, records history, and ignores stale hover after mouseLeave when pressing Enter', () => {
      const repos = [
        createRepository({
          id: 1,
          name: 'type-helper',
          full_name: 'owner/type-helper',
          language: 'TypeScript',
        }),
        createRepository({
          id: 2,
          name: 'rust-cli',
          full_name: 'owner/rust-cli',
          language: 'Rust',
        }),
      ];
      let latestResults: Repository[] = [];
      const storeState = createStoreState({
        repositories: repos,
        searchFilters: { ...defaultSearchFilters },
      });
      storeState.setSearchFilters = vi.fn((filters: Partial<SearchFilters>) => {
        storeState.searchFilters = { ...storeState.searchFilters, ...filters };
      });
      storeState.setSearchResults = vi.fn((results: Repository[]) => {
        latestResults = results;
      });
      currentState = storeState;
      mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
        selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

      const { rerender } = render(<SearchBar />);
      const input = screen.getByRole('combobox');

      fireEvent.change(input, { target: { value: 'type' } });
      const listbox = screen.getByRole('listbox');
      const suggestionOption = screen.getByRole('option', { name: 'TypeScript' });

      // Hover over suggestion then leave the listbox: Enter should search typed query ('type'), not 'TypeScript'.
      fireEvent.mouseEnter(suggestionOption);
      fireEvent.mouseLeave(listbox);
      fireEvent.keyDown(input, { key: 'Enter' });
      rerender(<SearchBar />);

      expect(storeState.setSearchFilters).toHaveBeenCalledWith({ query: 'type' });
      expect(latestResults.map((r) => r.name)).toEqual(['type-helper']);
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem('github-stars-search-history') || '[]')[0]).toBe(
        'type',
      );
    });
  });

  describe('RepositoriesHeaderActions star analytics drilldown reset & undo', () => {
    it('resets conflicting category, query, smart view, and similar view before drilldown and restores via undo', async () => {
      mockToastUndo.mockClear();
      const repos = [
        createRepository({
          id: 1,
          name: 'ts-app',
          full_name: 'org/ts-app',
          language: 'TypeScript',
          license: 'MIT',
          analyzed_at: undefined,
        }),
        createRepository({
          id: 2,
          name: 'py-tool',
          full_name: 'org/py-tool',
          language: 'Python',
          license: 'Apache-2.0',
          analyzed_at: '2025-01-01T00:00:00Z',
        }),
      ];

      const exitSimilarView = vi.fn();
      const restoreSimilarView = vi.fn();
      const setSelectedCategory = vi.fn();
      const setActiveSmartViewId = vi.fn();
      const setSearchFilters = vi.fn();
      const similarView = {
        active: true,
        status: 'ready' as const,
        anchorRepoFullName: 'org/anchor',
        anchorRepoName: 'anchor',
        similarResults: [],
        originalSearchResults: [],
        originalSearchFilters: { ...defaultSearchFilters },
      };

      const baseState = createStoreState({
        repositories: repos,
        searchFilters: {
          ...defaultSearchFilters,
          query: 'old-query',
          languages: ['Python'],
        },
      });
      const storeState = {
        ...baseState,
        selectedCategory: 'dev',
        activeSmartViewId: 'smart-1',
        similarView,
        exitSimilarView,
        restoreSimilarView,
        setSelectedCategory,
        setActiveSmartViewId,
        setSearchFilters,
      };
      currentState = baseState;
      mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
        selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);

      const resetEventListener = vi.fn();
      window.addEventListener('gsm:reset-search-filters', resetEventListener);

      try {
        render(<RepositoriesHeaderActions />);

        // Open Star Analytics Overview drawer from the More actions dropdown
        const moreBtn = screen.getByTestId('repositories-more-actions-trigger');
        fireEvent.pointerDown(moreBtn);
        fireEvent.click(moreBtn);
        const analyticsItem = await screen.findByRole('menuitem', {
          name: /星标总览|Star Overview/i,
        });
        fireEvent.click(analyticsItem);

        // Drill down on TypeScript language
        fireEvent.click(screen.getByText('TypeScript'));

        expect(exitSimilarView).toHaveBeenCalledTimes(1);
        expect(setSelectedCategory).toHaveBeenCalledWith('all');
        expect(setActiveSmartViewId).toHaveBeenCalledWith(null);
        expect(resetEventListener).toHaveBeenCalledTimes(1);
        expect(setSearchFilters).toHaveBeenCalledWith(
          expect.objectContaining({
            query: '',
            languages: ['TypeScript'],
            licenses: [],
          }),
        );
        expect(mockToastUndo).toHaveBeenCalledTimes(1);

        // Invoke Undo callback from toastUndo and verify previous view is restored
        const undoCallback = mockToastUndo.mock.calls[0][1] as () => void;
        setSelectedCategory.mockClear();
        setActiveSmartViewId.mockClear();
        setSearchFilters.mockClear();
        restoreSimilarView.mockClear();

        act(() => {
          undoCallback();
        });

        expect(setSelectedCategory).toHaveBeenCalledWith('dev');
        expect(setActiveSmartViewId).toHaveBeenCalledWith('smart-1');
        expect(restoreSimilarView).toHaveBeenCalledWith(similarView);
        expect(setSearchFilters).toHaveBeenCalledWith(
          expect.objectContaining({
            query: 'old-query',
            languages: ['Python'],
          }),
        );
      } finally {
        window.removeEventListener('gsm:reset-search-filters', resetEventListener);
      }
    });
  });

  describe('RepositoriesHeaderActions More dropdown menu', () => {
    const openMoreMenu = () => {
      const trigger = screen.getByTestId('repositories-more-actions-trigger');
      fireEvent.pointerDown(trigger);
      fireEvent.click(trigger);
      return trigger;
    };

    it('consolidates the 4 secondary actions into the More dropdown while keeping Sync and AI Analysis as primary buttons', async () => {
      currentState = createStoreState({
        isSyncingStars: false,
        localWorkspace: {
          supported: true,
          repoPathMap: {},
        },
      } as Partial<ReturnType<typeof baseStoreState>>);
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(
        <RepositoriesHeaderActions
          analysisActions={{
            isLoading: false,
            progress: { current: 0, total: 0 },
            totalCount: 5,
            unanalyzedCount: 3,
            failedCount: 0,
            hasAnalyzedRepos: true,
            aiConfigStatus: { isConfigured: true, reason: 'ready', activeConfig: null },
            onAnalyze: vi.fn(),
          }}
        />,
      );

      // Sync and AI Analysis remain primary top-level buttons
      const syncButton = screen.getByRole('button', { name: '同步' });
      const aiAnalysisButton = screen.getByRole('button', { name: /AI 分析/ });
      expect(syncButton.closest('div.inline-flex')).toHaveClass(
        'bg-accent-solid',
        'text-on-accent',
      );
      expect(aiAnalysisButton).toHaveAttribute('data-ui-variant', 'primary');

      // The 4 secondary actions are not rendered as top-level buttons
      expect(screen.queryByRole('button', { name: '从链接批量 Star' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '问答历史' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '本地工作区' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /星标总览与治理/ })).not.toBeInTheDocument();

      // More trigger exposes menu ARIA attributes
      const trigger = screen.getByTestId('repositories-more-actions-trigger');
      expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(trigger).toHaveTextContent('更多');

      // Open the menu and verify all 4 menuitems are present
      openMoreMenu();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(await screen.findByRole('menu')).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: '从链接批量 Star' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: '问答历史' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: '本地工作区' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /星标总览与治理/ })).toBeInTheDocument();
    });

    it('toggles open/close on trigger click, closes on Escape, and closes on outside click', async () => {
      currentState = createStoreState({});
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(
        <div>
          <button type="button" data-testid="outside-area">
            outside
          </button>
          <RepositoriesHeaderActions />
        </div>,
      );

      // 1. Open and toggle close via trigger
      const trigger = openMoreMenu();
      expect(await screen.findByRole('menu')).toBeInTheDocument();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      fireEvent.pointerDown(trigger);
      fireEvent.click(trigger);
      await waitFor(() => {
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      // 2. Open and close via Escape key
      openMoreMenu();
      const menu = await screen.findByRole('menu');
      fireEvent.keyDown(menu, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      // 3. Open and close via outside pointer interaction
      openMoreMenu();
      await screen.findByRole('menu');
      const outside = screen.getByTestId('outside-area');
      fireEvent.pointerDown(outside);
      fireEvent.mouseDown(outside);
      fireEvent.click(outside);
      await waitFor(() => {
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('hides Local Workspace menu item when localWorkspaceSupported is false', async () => {
      currentState = createStoreState({
        localWorkspace: { supported: false, repoPathMap: {} },
      } as Partial<ReturnType<typeof baseStoreState>>);
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(<RepositoriesHeaderActions />);
      openMoreMenu();

      expect(await screen.findByRole('menuitem', { name: '从链接批量 Star' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: '问答历史' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /星标总览与治理/ })).toBeInTheDocument();
      expect(screen.queryByTestId('local-workspace-trigger')).not.toBeInTheDocument();
    });

    it('triggers each of the 4 menu item actions and closes the menu after selection', async () => {
      const setLocalWorkspaceConfigModalOpen = vi.fn();
      currentState = createStoreState({
        localWorkspace: {
          supported: true,
          repoPathMap: {},
        },
        setLocalWorkspaceConfigModalOpen,
      } as Partial<ReturnType<typeof baseStoreState>>);
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      const chatHistorySpy = vi.fn();
      window.addEventListener('gsm:open-global-chat-history', chatHistorySpy);

      try {
        render(<RepositoriesHeaderActions />);

        // 1. Batch Star from Links
        openMoreMenu();
        fireEvent.click(await screen.findByTestId('batch-star-trigger'));
        await waitFor(() => {
          expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        });
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        fireEvent.keyDown(document, { key: 'Escape' });

        // 2. Chat History
        openMoreMenu();
        fireEvent.click(await screen.findByTestId('chat-history-trigger'));
        expect(chatHistorySpy).toHaveBeenCalledTimes(1);
        await waitFor(() => {
          expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        });

        // 3. Local Workspace
        openMoreMenu();
        fireEvent.click(await screen.findByTestId('local-workspace-trigger'));
        expect(setLocalWorkspaceConfigModalOpen).toHaveBeenCalledWith(true);
        await waitFor(() => {
          expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        });

        // 4. Star Overview & Hygiene
        openMoreMenu();
        fireEvent.click(await screen.findByTestId('star-analytics-trigger'));
        await waitFor(() => {
          expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        });
        expect(await screen.findByText('星标总览与治理')).toBeInTheDocument();
      } finally {
        window.removeEventListener('gsm:open-global-chat-history', chatHistorySpy);
      }
    });

    it('preserves tooltips and status badges for Local Workspace and Star Overview & Hygiene', async () => {
      const archivedRepo = createRepository({
        id: 101,
        name: 'old-lib',
        full_name: 'org/old-lib',
        archived: true,
      });
      currentState = createStoreState({
        repositories: [archivedRepo],
        localWorkspace: {
          supported: true,
          repoPathMap: {
            'org/repo-a': {
              fullName: 'org/repo-a',
              localPath: '/work/repo-a',
              gitStatus: { behind: 2, ahead: 0, dirty: false },
            },
            'org/repo-b': {
              fullName: 'org/repo-b',
              localPath: '/work/repo-b',
              gitStatus: { behind: 0, ahead: 0, dirty: true },
            },
          },
        },
      } as Partial<ReturnType<typeof baseStoreState>>);
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(<RepositoriesHeaderActions />);

      // Subtle attention indicator shown on More trigger when badges exist
      expect(screen.getByTestId('repositories-more-actions-indicator')).toBeInTheDocument();

      openMoreMenu();
      const chatItem = await screen.findByTestId('chat-history-trigger');
      expect(chatItem).toHaveAttribute('title', '查看各仓库的问答历史');

      const localWorkspaceItem = screen.getByTestId('local-workspace-trigger');
      expect(localWorkspaceItem.getAttribute('title')).toContain('2');
      expect(screen.getByTestId('local-workspace-behind-badge')).toHaveTextContent('↓1');

      const analyticsItem = screen.getByTestId('star-analytics-trigger');
      expect(analyticsItem).toBeInTheDocument();
      expect(screen.getByTestId('star-analytics-hygiene-badge')).toHaveTextContent('1');
    });

    it('no longer renders the last-synced clock button next to Sync in the top toolbar', () => {
      currentState = createStoreState({
        lastSync: '2026-10-28T00:00:00.000Z',
      } as Partial<ReturnType<typeof baseStoreState>>);
      mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
        selector ? selector(currentState) : currentState) as unknown as typeof useAppStore);

      render(<RepositoriesHeaderActions />);

      expect(screen.getByRole('button', { name: '同步' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '最近更新时间' })).not.toBeInTheDocument();
      expect(screen.queryByText('最近更新时间')).not.toBeInTheDocument();
    });
  });
});

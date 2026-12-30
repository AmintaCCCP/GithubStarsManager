import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RepositoryList } from './RepositoryList';
import { useAppStore, getAllCategories } from '../store/useAppStore';
import * as categoryUtils from '../utils/categoryUtils';
import type { Category, Repository, SearchFilters, SimilarViewState } from '../types';

const syncStarsMock = vi.fn().mockResolvedValue(undefined);
const cancelActiveAiSearchMock = vi.fn();
const findSimilarRepositoryMock = vi.fn().mockResolvedValue(undefined);
const cancelActiveSimilarSearchMock = vi.fn();

vi.mock('../store/useAppStore', () => {
  const getAllCategoriesMock = vi.fn(() => []);
  return {
    useAppStore: vi.fn(),
    getAllCategories: getAllCategoriesMock,
    getOrderedCategories: (...args: unknown[]) => getAllCategoriesMock(...(args as [])),
  };
});

vi.mock('../features/repositories/hooks/useSearchActions', () => ({
  useSearchActions: () => ({
    syncStars: syncStarsMock,
  }),
  cancelActiveAiSearch: () => cancelActiveAiSearchMock(),
}));

vi.mock('../features/repositories/hooks/useSimilarRepositorySearch', () => ({
  useSimilarRepositorySearch: () => ({
    findSimilarRepository: findSimilarRepositoryMock,
    cancelSimilarSearch: cancelActiveSimilarSearchMock,
    vectorSearchAvailable: true,
    isFindingSimilar: false,
    findingSimilarRepoId: null,
  }),
  cancelActiveSimilarSearch: () => cancelActiveSimilarSearchMock(),
}));

vi.mock('./BatchStarImportDialog', () => ({
  BatchStarImportDialog: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) =>
    isOpen ? (
      <div data-testid="batch-star-import-dialog">
        <button type="button" onClick={onClose}>
          Close batch star
        </button>
      </div>
    ) : null,
}));

const mockAnalysisJob = {
  run: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  requestStop: vi.fn(),
  isRunning: false,
  isPaused: false,
  progress: { current: 0, total: 0 },
};

vi.mock('../features/repositories/hooks/useRepositoryAnalysisJob', () => ({
  useRepositoryAnalysisJob: () => mockAnalysisJob,
}));

const toastMock = vi.fn();

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: toastMock, confirm: vi.fn() }),
}));

vi.mock('./RepositoryCard', () => ({
  RepositoryCard: ({
    repository,
    viewMode,
    showAISummary,
    isSelected,
    onSelect,
  }: {
    repository: Repository;
    viewMode: string;
    showAISummary: boolean;
    isSelected?: boolean;
    onSelect?: (id: number) => void;
  }) => (
    <div
      data-testid={`repository-card-${repository.id}`}
      data-view-mode={viewMode}
      data-show-ai={String(showAISummary)}
      data-selected={String(Boolean(isSelected))}
      onClick={() => onSelect?.(repository.id)}
    >
      {repository.name}
    </div>
  ),
}));

vi.mock('./SimilarViewBanner', () => ({
  SimilarViewBanner: ({
    status = 'ready',
    onReset,
    onCancel,
  }: {
    status?: string;
    onReset: () => void;
    onCancel?: () => void;
  }) => (
    <button
      type="button"
      data-testid="similar-view-banner"
      data-status={status}
      onClick={status === 'loading' ? (onCancel ?? onReset) : onReset}
    >
      {status === 'loading' ? '取消查找相似仓库' : '重置相似仓库'}
    </button>
  ),
}));
vi.mock('./BulkActionToolbar', () => ({
  BulkActionToolbar: ({
    selectedCount,
    repositories,
    prunedSelectionCount,
    onDismissPrunedNotice,
    onBulkAction,
    onClose,
  }: {
    selectedCount?: number;
    repositories?: Repository[];
    prunedSelectionCount?: number;
    onDismissPrunedNotice?: () => void;
    onBulkAction?: (action: string, repos: Repository[]) => Promise<void>;
    onClose?: () => void;
  }) => (
    <div
      data-testid="bulk-action-toolbar"
      data-selected-count={String(selectedCount ?? 0)}
      data-repo-ids={(repositories ?? []).map((repo) => repo.id).join(',')}
      data-pruned-count={String(prunedSelectionCount ?? 0)}
    >
      {prunedSelectionCount ? (
        <button type="button" onClick={onDismissPrunedNotice}>
          Dismiss pruned notice
        </button>
      ) : null}
      <button type="button" onClick={() => void onBulkAction?.('restore', repositories ?? [])}>
        Open bulk restore
      </button>
      <button type="button" onClick={() => void onBulkAction?.('categorize', repositories ?? [])}>
        Open bulk categorize
      </button>
      <button type="button" onClick={() => void onBulkAction?.('subscribe', repositories ?? [])}>
        Trigger bulk subscribe
      </button>
      <button type="button" onClick={() => void onBulkAction?.('unstar', repositories ?? [])}>
        Trigger bulk unstar
      </button>
      <button type="button" onClick={onClose}>
        Close bulk toolbar
      </button>
    </div>
  ),
}));
vi.mock('./BulkCategorizeModal', () => ({
  BulkCategorizeModal: ({
    isOpen,
    repositories,
    onCategorize,
    onClose,
  }: {
    isOpen: boolean;
    repositories: Repository[];
    onCategorize: (categoryName: string) => Promise<void>;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div
        data-testid="bulk-categorize-modal"
        data-repo-ids={repositories.map((repo) => repo.id).join(',')}
      >
        <button
          type="button"
          onClick={() => {
            void onCategorize('后端架构').catch(() => {});
          }}
        >
          Confirm bulk categorize
        </button>
        <button type="button" onClick={onClose}>
          Close bulk categorize
        </button>
      </div>
    ) : null,
}));
vi.mock('./BulkRestoreModal', () => ({
  BulkRestoreModal: ({
    isOpen,
    repositories,
    onRestore,
    onClose,
  }: {
    isOpen: boolean;
    repositories: Repository[];
    onRestore: (config: {
      description: { enabled: boolean; target: 'original' | 'ai' };
      tags: { enabled: boolean; target: 'original' | 'ai' };
      category: { enabled: boolean; target: 'original' | 'ai' };
    }) => Promise<void>;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div
        data-testid="bulk-restore-modal"
        data-repo-ids={repositories.map((repo) => repo.id).join(',')}
      >
        <button
          type="button"
          onClick={() =>
            void onRestore({
              description: { enabled: true, target: 'original' },
              tags: { enabled: false, target: 'original' },
              category: { enabled: false, target: 'original' },
            })
          }
        >
          Confirm bulk restore
        </button>
        <button type="button" onClick={onClose}>
          Close bulk restore
        </button>
      </div>
    ) : null,
}));

const repository: Repository = {
  id: 1,
  name: 'repository-one',
  full_name: 'owner/repository-one',
  description: 'Repository description',
  html_url: 'https://github.com/owner/repository-one',
  stargazers_count: 42,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
};

const searchFilters: SearchFilters = {
  query: '',
  tags: [],
  languages: [],
  platforms: [],
  licenses: [],
  sortBy: 'stars' as const,
  sortOrder: 'desc' as const,
};

const storeState = {
  repositories: [] as Repository[],
  githubToken: null,
  aiConfigs: [],
  activeAIConfig: null,
  isLoading: false,
  setLoading: vi.fn(),
  updateRepository: vi.fn(),
  updateRepositoriesMetadata: vi.fn(),
  deleteRepository: vi.fn(),
  deleteRepositories: vi.fn(),
  language: 'zh' as const,
  customCategories: [],
  hiddenDefaultCategoryIds: [],
  defaultCategoryOverrides: {},
  categoryMatchMode: 'effective' as const,
  analysisProgress: { current: 0, total: 0 },
  setAnalysisProgress: vi.fn(),
  searchFilters,
  setSearchFilters: vi.fn(),
  setSearchResults: vi.fn(),
  isSyncingStars: false,
  syncMode: 'stars' as 'stars' | 'stars-and-lists',
  setSyncMode: vi.fn((mode: 'stars' | 'stars-and-lists') => {
    storeState.syncMode = mode;
  }),
  toggleReleaseSubscription: vi.fn(),
  batchSubscribeReleases: vi.fn(),
  batchUnsubscribeReleases: vi.fn(),
  releaseSubscriptions: new Set<number>(),
  similarView: null as SimilarViewState | null,
  resetSimilarView: vi.fn(),
  repositoryViewMode: 'grid' as 'grid' | 'list',
  setRepositoryViewMode: vi.fn((mode: 'grid' | 'list') => {
    storeState.repositoryViewMode = mode;
  }),
};

const mockUseAppStore = vi.mocked(useAppStore);

beforeEach(() => {
  vi.clearAllMocks();
  storeState.repositoryViewMode = 'grid';
  storeState.similarView = null;
  storeState.isSyncingStars = false;
  storeState.syncMode = 'stars';
  mockAnalysisJob.isRunning = false;
  mockAnalysisJob.isPaused = false;
  mockAnalysisJob.progress = { current: 0, total: 0 };
  Object.assign(searchFilters, {
    query: '',
    tags: [],
    languages: [],
    platforms: [],
    licenses: [],
    sortBy: 'stars',
    sortOrder: 'desc',
    minStars: undefined,
    maxStars: undefined,
    isAnalyzed: undefined,
    isSubscribed: undefined,
    isEdited: undefined,
    isCategoryLocked: undefined,
    analysisFailed: undefined,
    healthArchived: undefined,
    healthRecentActivity: undefined,
    healthHasLicense: undefined,
  });
  mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
    selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
  Object.assign(mockUseAppStore, {
    getState: () => storeState,
  });
});

describe('RepositoryList view mode controls', () => {
  it('sorts the raw default repository list by stars before rendering cards', () => {
    const lowerStarRepository = {
      ...repository,
      id: 2,
      name: 'lower-star',
      full_name: 'owner/lower-star',
      stargazers_count: 1,
    };
    const higherStarRepository = {
      ...repository,
      id: 3,
      name: 'higher-star',
      full_name: 'owner/higher-star',
      stargazers_count: 999,
    };

    render(
      <RepositoryList
        repositories={[lowerStarRepository, higherStarRepository, repository]}
        selectedCategory="all"
      />,
    );

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'higher-star',
      'repository-one',
      'lower-star',
    ]);
  });

  it('skips re-sorting when isPreSorted is true while still sorting when isPreSorted is false', () => {
    const lowerStarRepository = {
      ...repository,
      id: 2,
      name: 'lower-star',
      full_name: 'owner/lower-star',
      stargazers_count: 1,
    };
    const higherStarRepository = {
      ...repository,
      id: 3,
      name: 'higher-star',
      full_name: 'owner/higher-star',
      stargazers_count: 999,
    };

    const { rerender } = render(
      <RepositoryList
        repositories={[lowerStarRepository, higherStarRepository, repository]}
        selectedCategory="all"
        isPreSorted
      />,
    );

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'lower-star',
      'higher-star',
      'repository-one',
    ]);

    rerender(
      <RepositoryList
        repositories={[lowerStarRepository, higherStarRepository, repository]}
        selectedCategory="all"
        isPreSorted={false}
      />,
    );

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'higher-star',
      'repository-one',
      'lower-star',
    ]);
  });

  it('preserves the incoming order while a relevance query is active', () => {
    const lowerStarRepository = {
      ...repository,
      id: 2,
      name: 'first-by-relevance',
      full_name: 'owner/first-by-relevance',
      stargazers_count: 1,
    };
    const higherStarRepository = {
      ...repository,
      id: 3,
      name: 'second-by-relevance',
      full_name: 'owner/second-by-relevance',
      stargazers_count: 999,
    };
    searchFilters.query = 'relevance';

    render(
      <RepositoryList
        repositories={[lowerStarRepository, higherStarRepository, repository]}
        selectedCategory="all"
      />,
    );

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'first-by-relevance',
      'second-by-relevance',
      'repository-one',
    ]);
  });

  it('preserves the card vector-result order in similar view instead of applying the normal star sort', () => {
    const lowScoreLowStarRepository = {
      ...repository,
      id: 2,
      name: 'first-by-vector-score',
      full_name: 'owner/first-by-vector-score',
      stargazers_count: 1,
    };
    const highScoreHighStarRepository = {
      ...repository,
      id: 3,
      name: 'second-by-vector-score',
      full_name: 'owner/second-by-vector-score',
      stargazers_count: 999,
    };
    storeState.similarView = {
      active: true,
      anchorRepoFullName: repository.full_name,
      anchorRepoName: repository.name,
      similarResults: [lowScoreLowStarRepository, highScoreHighStarRepository, repository],
      originalSearchResults: [],
      originalSearchFilters: searchFilters,
    };

    render(
      <RepositoryList
        repositories={[lowScoreLowStarRepository, highScoreHighStarRepository, repository]}
        selectedCategory="all"
      />,
    );

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'first-by-vector-score',
      'second-by-vector-score',
      'repository-one',
    ]);
  });

  it('keeps the similar-view reset control visible when no similar repositories are found', () => {
    storeState.similarView = {
      active: true,
      anchorRepoFullName: repository.full_name,
      anchorRepoName: repository.name,
      similarResults: [],
      originalSearchResults: [],
      originalSearchFilters: searchFilters,
    };

    render(<RepositoryList repositories={[]} selectedCategory="all" />);

    expect(screen.getByText('未找到相似的仓库。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重置相似仓库' }));
    expect(cancelActiveSimilarSearchMock).toHaveBeenCalledTimes(1);
    expect(storeState.resetSimilarView).toHaveBeenCalledTimes(1);
  });

  it('shows immediate loading skeleton instead of empty state while similar repositories are loading and supports cancel', () => {
    cancelActiveSimilarSearchMock.mockClear();
    storeState.similarView = {
      active: true,
      status: 'loading',
      requestId: 'similar-1-1',
      anchorRepo: repository,
      anchorRepoFullName: repository.full_name,
      anchorRepoName: repository.name,
      similarResults: [],
      error: null,
      originalSearchResults: [repository],
      originalSearchFilters: searchFilters,
    };

    render(<RepositoryList repositories={[]} selectedCategory="all" />);

    expect(screen.getByTestId('similar-view-banner')).toHaveAttribute('data-status', 'loading');
    expect(screen.getByTestId('similar-view-loading-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('未找到相似的仓库。')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '取消查找相似仓库' }));
    expect(cancelActiveSimilarSearchMock).toHaveBeenCalledTimes(1);
    expect(storeState.resetSimilarView).toHaveBeenCalledTimes(1);
  });

  it('renders inline error state with retry action when similar repository search fails', () => {
    findSimilarRepositoryMock.mockClear();
    storeState.similarView = {
      active: true,
      status: 'error',
      requestId: 'similar-1-2',
      anchorRepo: repository,
      anchorRepoFullName: repository.full_name,
      anchorRepoName: repository.name,
      similarResults: [],
      error: 'Embedding service unavailable',
      originalSearchResults: [repository],
      originalSearchFilters: searchFilters,
    };

    render(<RepositoryList repositories={[]} selectedCategory="all" />);

    expect(screen.getByTestId('similar-view-banner')).toHaveAttribute('data-status', 'error');
    const errorPanel = screen.getByTestId('similar-view-error-state');
    expect(errorPanel).toHaveTextContent('查找同类仓库失败');
    expect(errorPanel).toHaveTextContent('Embedding service unavailable');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(findSimilarRepositoryMock).toHaveBeenCalledWith(repository);
  });

  it('keeps the established grid as default and renders cards in list mode when repositoryViewMode changes', () => {
    const { rerender } = render(
      <RepositoryList repositories={[repository]} selectedCategory="all" />,
    );

    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-view-mode', 'grid');

    storeState.repositoryViewMode = 'list';
    rerender(<RepositoryList repositories={[repository]} selectedCategory="all" />);
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-view-mode', 'list');
  });
});

describe('RepositoryList AI summary display toggle', () => {
  const analyzedRepository: Repository = {
    ...repository,
    id: 10,
    name: 'analyzed-repo',
    full_name: 'owner/analyzed-repo',
    analyzed_at: '2026-01-05T00:00:00.000Z',
  };
  const plainRepository: Repository = {
    ...repository,
    id: 11,
    name: 'plain-repo',
    full_name: 'owner/plain-repo',
  };

  it('renders cards with AI summary content enabled by default when analyzed repositories exist', () => {
    render(
      <RepositoryList
        repositories={[analyzedRepository, plainRepository]}
        selectedCategory="all"
      />,
    );

    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('respects controlled showAISummary prop when switching between original and AI content', () => {
    const { rerender } = render(
      <RepositoryList
        repositories={[analyzedRepository, plainRepository]}
        selectedCategory="all"
        showAISummary
      />,
    );
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');

    rerender(
      <RepositoryList
        repositories={[analyzedRepository, plainRepository]}
        selectedCategory="all"
        showAISummary={false}
      />,
    );
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'false');

    rerender(
      <RepositoryList
        repositories={[analyzedRepository, plainRepository]}
        selectedCategory="all"
        showAISummary
      />,
    );
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('falls back to original descriptions when no repositories are analyzed and transitions automatically once analyzed repos arrive', () => {
    const { rerender } = render(
      <RepositoryList repositories={[plainRepository]} selectedCategory="all" />,
    );
    expect(screen.getByTestId('repository-card-11')).toHaveAttribute('data-show-ai', 'false');

    rerender(
      <RepositoryList
        repositories={[analyzedRepository, plainRepository]}
        selectedCategory="all"
      />,
    );
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('automatically falls back to original descriptions when switching to a category without analyzed repositories and restores AI Analysis when returning', () => {
    vi.mocked(getAllCategories).mockReturnValue([
      {
        id: 'cat-x',
        name: '未分析分类',
        isCustom: true,
        keywords: [],
        icon: '',
      } satisfies Category,
    ]);
    const lockedPlainRepository: Repository = {
      ...plainRepository,
      category_locked: true,
      custom_category: '未分析分类',
    };

    const { rerender } = render(
      <RepositoryList repositories={[analyzedRepository]} selectedCategory="all" />,
    );
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');

    rerender(<RepositoryList repositories={[lockedPlainRepository]} selectedCategory="cat-x" />);
    expect(screen.getByTestId('repository-card-11')).toHaveAttribute('data-show-ai', 'false');

    rerender(<RepositoryList repositories={[analyzedRepository]} selectedCategory="all" />);
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('shows the foreground execution hint while batch AI analysis progress is active', () => {
    mockAnalysisJob.isRunning = false;
    mockAnalysisJob.progress = { current: 0, total: 0 };
    const { rerender } = render(
      <RepositoryList repositories={[plainRepository]} selectedCategory="all" />,
    );
    expect(screen.queryByText(/前台运行中/)).not.toBeInTheDocument();

    mockAnalysisJob.isRunning = true;
    mockAnalysisJob.progress = { current: 2, total: 10 };
    rerender(<RepositoryList repositories={[plainRepository]} selectedCategory="all" />);
    expect(screen.getByText(/前台运行中/)).toBeInTheDocument();
  });
});

describe('RepositoryList actionable empty state', () => {
  it('shows inline sync scope selector, Sync Starred Repositories, and Star from links without Change scope modal trigger', async () => {
    const { rerender } = render(<RepositoryList repositories={[]} selectedCategory="all" />);

    const starsOnlyOption = screen.getByRole('radio', { name: /仅同步星标仓库/ });
    const starsAndListsOption = screen.getByRole('radio', { name: /同步星标仓库与 GitHub Lists/ });
    expect(starsOnlyOption).toHaveAttribute('aria-checked', 'true');
    expect(starsAndListsOption).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('button', { name: '更改范围' })).not.toBeInTheDocument();

    fireEvent.click(starsAndListsOption);
    expect(storeState.setSyncMode).toHaveBeenCalledWith('stars-and-lists');
    rerender(<RepositoryList repositories={[]} selectedCategory="all" />);
    expect(screen.getByRole('radio', { name: /同步星标仓库与 GitHub Lists/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    const syncButton = screen.getByRole('button', { name: '同步星标仓库' });
    expect(syncButton).toBeEnabled();
    fireEvent.click(syncButton);
    expect(syncStarsMock).toHaveBeenCalledWith('stars-and-lists');

    const starFromLinksButton = screen.getByRole('button', { name: '从链接批量 Star' });
    fireEvent.click(starFromLinksButton);
    expect(await screen.findByTestId('batch-star-import-dialog')).toBeInTheDocument();
  });

  it('reports unconfigured AI status via onMobileAnalysisActionsChange for the header AI Analysis button', () => {
    const onAnalysisActionsChange = vi.fn();
    render(
      <RepositoryList
        repositories={[repository]}
        selectedCategory="all"
        onMobileAnalysisActionsChange={onAnalysisActionsChange}
      />,
    );

    expect(onAnalysisActionsChange).toHaveBeenCalledWith(
      expect.objectContaining({
        aiConfigStatus: expect.objectContaining({ isConfigured: false }),
        totalCount: 1,
        unanalyzedCount: 1,
      }),
    );
    expect(mockAnalysisJob.run).not.toHaveBeenCalled();
  });

  it('keeps BatchStarImportDialog mounted when repositories transitions from empty to non-empty', async () => {
    const { rerender } = render(<RepositoryList repositories={[]} selectedCategory="all" />);

    fireEvent.click(screen.getByRole('button', { name: '从链接批量 Star' }));
    expect(await screen.findByTestId('batch-star-import-dialog')).toBeInTheDocument();

    rerender(<RepositoryList repositories={[repository]} selectedCategory="all" />);
    expect(await screen.findByTestId('batch-star-import-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close batch star' }));
    expect(screen.queryByTestId('batch-star-import-dialog')).not.toBeInTheDocument();
  });

  it('disables the inline sync button and shows syncing feedback while isSyncingStars is true', () => {
    storeState.isSyncingStars = true;
    render(<RepositoryList repositories={[]} selectedCategory="all" />);

    const syncingButton = screen.getByRole('button', { name: '正在同步星标仓库…' });
    expect(syncingButton).toBeDisabled();
  });

  it('keeps the Clear all filters recovery action instead of first-run sync prompts when filters are active', () => {
    searchFilters.languages = ['Rust'];
    render(<RepositoryList repositories={[]} selectedCategory="all" />);

    expect(screen.queryByRole('button', { name: '同步星标仓库' })).not.toBeInTheDocument();
    const clearButton = screen.getByRole('button', { name: '清除搜索和筛选' });
    fireEvent.click(clearButton);
    expect(storeState.setSearchFilters).toHaveBeenCalledTimes(1);
  });
});

describe('RepositoryList empty-state full reset', () => {
  it.each([
    ['healthArchived', { healthArchived: true }, '清除搜索和筛选'],
    ['healthRecentActivity', { healthRecentActivity: true }, '清除搜索和筛选'],
    ['healthHasLicense', { healthHasLicense: false }, '清除搜索和筛选'],
    ['query', { query: 'nonexistent-keyword' }, '清除搜索'],
  ] as const)(
    'shows the reset button when only %s is active and clears all filters and query on click',
    (_label, activeOverride, expectedButtonLabel) => {
      Object.assign(searchFilters, activeOverride);
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

      try {
        render(<RepositoryList repositories={[]} selectedCategory="all" />);

        const resetButton = screen.getByRole('button', { name: expectedButtonLabel });
        expect(resetButton).toBeInTheDocument();

        fireEvent.click(resetButton);

        expect(cancelActiveAiSearchMock).toHaveBeenCalled();
        expect(storeState.setSearchFilters).toHaveBeenCalledWith({
          query: '',
          tags: [],
          languages: [],
          platforms: [],
          licenses: [],
          adoptionStatuses: [],
          sortBy: 'stars',
          sortOrder: 'desc',
          minStars: undefined,
          maxStars: undefined,
          isAnalyzed: undefined,
          isSubscribed: undefined,
          isEdited: undefined,
          isCategoryLocked: undefined,
          analysisFailed: undefined,
          healthArchived: undefined,
          healthRecentActivity: undefined,
          healthHasLicense: undefined,
        });
        expect(dispatchSpy).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'gsm:reset-search-filters' }),
        );
      } finally {
        dispatchSpy.mockRestore();
      }
    },
  );

  it('never shows first-run sync empty state when storeRepositories is non-empty and search returns 0 matches (Bug Fix A)', () => {
    storeState.repositories = [repository];
    render(<RepositoryList repositories={[]} selectedCategory="all" />);

    expect(screen.queryByRole('button', { name: '同步星标仓库' })).not.toBeInTheDocument();
    const clearButton = screen.getByRole('button', { name: '清除搜索' });
    fireEvent.click(clearButton);

    expect(cancelActiveAiSearchMock).toHaveBeenCalled();
    expect(storeState.setSearchResults).toHaveBeenCalledWith([repository]);
  });

  it('does not show the empty-state reset button when no query or filters are active', () => {
    render(<RepositoryList repositories={[]} selectedCategory="all" />);
    expect(screen.queryByRole('button', { name: '清除搜索和筛选' })).not.toBeInTheDocument();
  });
});

describe('RepositoryList bulk toolbar bottom padding', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds bottom clearance padding when selection mode activates and removes it when BulkActionToolbar closes', async () => {
    const { container } = render(
      <RepositoryList repositories={[repository]} selectedCategory="all" />,
    );

    const outerWrapper = container.firstElementChild as HTMLElement;
    expect(outerWrapper).not.toHaveClass('pb-24');
    expect(outerWrapper).not.toHaveClass('sm:pb-20');

    // Selecting a repository schedules rAF to activate showBulkToolbar and commit passive effects
    fireEvent.click(screen.getByTestId('repository-card-1'));
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(screen.getByTestId('bulk-action-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-selected', 'true');
    expect(outerWrapper).toHaveClass('pb-24');
    expect(outerWrapper).toHaveClass('sm:pb-20');

    // Closing the toolbar runs the 250ms exit timer + trailing rAF and removes bottom padding
    fireEvent.click(screen.getByRole('button', { name: 'Close bulk toolbar' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await vi.runAllTimersAsync();
    });

    expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-selected', 'false');
    expect(outerWrapper).not.toHaveClass('pb-24');
    expect(outerWrapper).not.toHaveClass('sm:pb-20');
  });

  it('immediately deselects all on Escape key or single-click on blank area', async () => {
    const { container } = render(
      <RepositoryList repositories={[repository]} selectedCategory="all" />,
    );

    fireEvent.click(screen.getByTestId('repository-card-1'));
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(screen.getByTestId('bulk-action-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-selected', 'true');

    // Pressing Escape exits selection mode after the 250ms exit transition timer
    fireEvent.keyDown(window, { key: 'Escape' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await vi.runAllTimersAsync();
    });
    expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-selected', 'false');

    // Re-enter selection mode, then single-click on blank container area
    fireEvent.click(screen.getByTestId('repository-card-1'));
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(screen.getByTestId('bulk-action-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-selected', 'true');

    fireEvent.click(container.querySelector('[data-virtual-blank-area="true"]') as HTMLElement);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await vi.runAllTimersAsync();
    });
    expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-selected', 'false');
  });
});

describe('RepositoryList isCategoryFiltered deduplication', () => {
  const aiCategory: Category = {
    id: 'ai',
    name: 'AI/机器学习',
    icon: 'bot',
    keywords: ['ai'],
  };

  it('skips filterRepositoriesByCategory when isCategoryFiltered is true while still sorting by preference', () => {
    vi.mocked(getAllCategories).mockReturnValue([aiCategory]);
    const filterSpy = vi.spyOn(categoryUtils, 'filterRepositoriesByCategory');
    try {
      const lowStarsRepo: Repository = {
        ...repository,
        id: 10,
        name: 'low-stars',
        stargazers_count: 5,
        ai_tags: ['unrelated'],
      };
      const highStarsRepo: Repository = {
        ...repository,
        id: 20,
        name: 'high-stars',
        stargazers_count: 500,
        ai_tags: ['unrelated'],
      };

      render(
        <RepositoryList
          repositories={[lowStarsRepo, highStarsRepo]}
          selectedCategory="ai"
          isCategoryFiltered
        />,
      );

      expect(filterSpy).not.toHaveBeenCalled();
      const cards = screen.getAllByTestId(/^repository-card-/);
      expect(cards.map((node) => node.getAttribute('data-testid'))).toEqual([
        'repository-card-20',
        'repository-card-10',
      ]);
    } finally {
      filterSpy.mockRestore();
    }
  });

  it('uses filterRepositoriesByCategory once when isCategoryFiltered is false (default)', () => {
    vi.mocked(getAllCategories).mockReturnValue([aiCategory]);
    const filterSpy = vi.spyOn(categoryUtils, 'filterRepositoriesByCategory');
    try {
      const matchingRepo: Repository = {
        ...repository,
        id: 11,
        name: 'ai-repo',
        ai_tags: ['ai'],
      };
      const nonMatchingRepo: Repository = {
        ...repository,
        id: 12,
        name: 'other-repo',
        ai_tags: ['web'],
      };

      render(
        <RepositoryList repositories={[matchingRepo, nonMatchingRepo]} selectedCategory="ai" />,
      );

      expect(filterSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('repository-card-11')).toBeInTheDocument();
      expect(screen.queryByTestId('repository-card-12')).not.toBeInTheDocument();
    } finally {
      filterSpy.mockRestore();
    }
  });
});

describe('RepositoryList view-bound bulk selection and restore scope consistency', () => {
  const frontendCategory: Category = {
    id: 'frontend',
    name: '前端开发',
    icon: 'globe',
    isCustom: true,
    keywords: ['frontend'],
  };
  const backendCategory: Category = {
    id: 'backend',
    name: '后端架构',
    icon: 'server',
    isCustom: true,
    keywords: ['backend'],
  };

  const makeCategorizedRepo = (
    id: number,
    name: string,
    customCategory: string,
    customDescription: string,
  ): Repository => ({
    ...repository,
    id,
    name,
    full_name: `owner/${name}`,
    category_locked: true,
    custom_category: customCategory,
    custom_description: customDescription,
  });

  it('prunes out-of-view selections when switching categories and keeps toolbar count and restore scope in sync', async () => {
    vi.mocked(getAllCategories).mockReturnValue([frontendCategory, backendCategory]);
    const repo1 = makeCategorizedRepo(101, 'vite', '前端开发', 'Custom vite');
    const repo2 = makeCategorizedRepo(102, 'shadcn-ui', '前端开发', 'Custom shadcn');
    const repo3 = makeCategorizedRepo(103, 'fastify', '后端架构', 'Custom fastify');
    const allRepos = [repo1, repo2, repo3];

    const { rerender } = render(<RepositoryList repositories={allRepos} selectedCategory="all" />);

    // Select all 3 repos across categories
    fireEvent.click(screen.getByTestId('repository-card-101'));
    fireEvent.click(screen.getByTestId('repository-card-102'));
    fireEvent.click(screen.getByTestId('repository-card-103'));

    const toolbar = await screen.findByTestId('bulk-action-toolbar');
    expect(toolbar).toHaveAttribute('data-selected-count', '3');
    expect(toolbar).toHaveAttribute('data-pruned-count', '0');

    // Switch to Frontend category (repo3 is now hidden)
    rerender(<RepositoryList repositories={allRepos} selectedCategory="frontend" />);

    await waitFor(() => {
      const updatedToolbar = screen.getByTestId('bulk-action-toolbar');
      expect(updatedToolbar).toHaveAttribute('data-selected-count', '2');
      expect(updatedToolbar.getAttribute('data-repo-ids')?.split(',').sort()).toEqual([
        '101',
        '102',
      ]);
      expect(updatedToolbar).toHaveAttribute('data-pruned-count', '1');
    });

    expect(screen.getByTestId('repository-card-101')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('repository-card-102')).toHaveAttribute('data-selected', 'true');
    expect(screen.queryByTestId('repository-card-103')).not.toBeInTheDocument();

    // Open Bulk Restore modal and confirm: only visible selected repos (101, 102) are restored
    fireEvent.click(screen.getByRole('button', { name: 'Open bulk restore' }));
    const restoreModal = await screen.findByTestId('bulk-restore-modal');
    expect(restoreModal.getAttribute('data-repo-ids')?.split(',').sort()).toEqual(['101', '102']);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk restore' }));

    await waitFor(() => {
      expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    });
    const updatedIds = storeState.updateRepositoriesMetadata.mock.calls[0][0]
      .map((item: { id: number }) => item.id)
      .sort((a: number, b: number) => a - b);
    expect(updatedIds).toEqual([101, 102]);
    expect(updatedIds).not.toContain(103);
  });

  it('clears selection state when filtered results become empty so clearing the search does not reopen a stale toolbar', async () => {
    const repo1 = makeCategorizedRepo(201, 'alpha', '前端开发', 'Custom alpha');
    const repo2 = makeCategorizedRepo(202, 'beta', '前端开发', 'Custom beta');

    const { rerender } = render(
      <RepositoryList repositories={[repo1, repo2]} selectedCategory="all" />,
    );

    fireEvent.click(screen.getByTestId('repository-card-201'));
    expect(await screen.findByTestId('bulk-action-toolbar')).toHaveAttribute(
      'data-selected-count',
      '1',
    );

    // Search yields zero matches
    searchFilters.query = 'no-match-term';
    rerender(<RepositoryList repositories={[]} selectedCategory="all" />);
    expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();

    // Clearing search brings repositories back without stale selection or toolbar
    searchFilters.query = '';
    rerender(<RepositoryList repositories={[repo1, repo2]} selectedCategory="all" />);

    expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
    expect(screen.getByTestId('repository-card-201')).toHaveAttribute('data-selected', 'false');
    expect(screen.getByTestId('repository-card-202')).toHaveAttribute('data-selected', 'false');
  });

  it('closes the bulk toolbar and open restore modal when switching to a category with zero remaining selected repos', async () => {
    vi.mocked(getAllCategories).mockReturnValue([frontendCategory, backendCategory]);
    const repo1 = makeCategorizedRepo(301, 'vite', '前端开发', 'Custom vite');
    const repo2 = makeCategorizedRepo(302, 'fastify', '后端架构', 'Custom fastify');

    const { rerender } = render(
      <RepositoryList repositories={[repo1, repo2]} selectedCategory="frontend" />,
    );

    fireEvent.click(screen.getByTestId('repository-card-301'));
    expect(await screen.findByTestId('bulk-action-toolbar')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open bulk restore' }));
    expect(await screen.findByTestId('bulk-restore-modal')).toBeInTheDocument();

    // Switch to Backend category where repo 301 is no longer visible
    rerender(<RepositoryList repositories={[repo1, repo2]} selectedCategory="backend" />);

    await waitFor(() => {
      expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
      expect(screen.queryByTestId('bulk-restore-modal')).not.toBeInTheDocument();
    });
  });

  it('keeps the bulk categorize modal mounted with its execution snapshot while syncing out-of-view changes, blocks re-entrant actions, and prunes afterward', async () => {
    vi.mocked(getAllCategories).mockReturnValue([frontendCategory, backendCategory]);
    let resolveSync!: () => void;
    const pendingSync = new Promise<void>((resolve) => {
      resolveSync = resolve;
    });
    const autoSync = await import('../services/autoSync');
    const syncSpy = vi.spyOn(autoSync, 'forceSyncToBackend').mockReturnValueOnce(pendingSync);

    const repo1 = makeCategorizedRepo(401, 'vite', '前端开发', 'Custom vite');
    const repo2 = makeCategorizedRepo(402, 'fastify', '后端架构', 'Custom fastify');

    try {
      const { rerender } = render(
        <RepositoryList repositories={[repo1, repo2]} selectedCategory="frontend" />,
      );

      fireEvent.click(screen.getByTestId('repository-card-401'));
      expect(await screen.findByTestId('bulk-action-toolbar')).toHaveAttribute(
        'data-selected-count',
        '1',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Open bulk categorize' }));
      const categorizeModal = await screen.findByTestId('bulk-categorize-modal');
      expect(categorizeModal).toHaveAttribute('data-repo-ids', '401');

      // Confirm categorize: store removes repo 401 from Frontend before forceSyncToBackend resolves
      fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk categorize' }));
      await waitFor(() => {
        expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
      });

      const movedRepo1 = { ...repo1, custom_category: '后端架构' };
      rerender(<RepositoryList repositories={[movedRepo1, repo2]} selectedCategory="frontend" />);

      // Modal and toolbar remain mounted with the snapshot repo while sync is still running
      expect(screen.getByTestId('bulk-categorize-modal')).toHaveAttribute('data-repo-ids', '401');
      expect(screen.getByTestId('bulk-action-toolbar')).toHaveAttribute('data-selected-count', '1');

      // Re-entrant bulk action is ignored while categorize is in flight
      fireEvent.click(screen.getByRole('button', { name: 'Trigger bulk subscribe' }));
      expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);

      // Once sync finishes, lock clears and out-of-view selection is pruned
      resolveSync();
      await waitFor(() => {
        expect(screen.queryByTestId('bulk-categorize-modal')).not.toBeInTheDocument();
        expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
      });
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('does not flash a partial-prune notice when a bulk restore moves a subset of selected repos out of view', async () => {
    vi.mocked(getAllCategories).mockReturnValue([frontendCategory, backendCategory]);
    let resolveSync!: () => void;
    const pendingSync = new Promise<void>((resolve) => {
      resolveSync = resolve;
    });
    const autoSync = await import('../services/autoSync');
    const syncSpy = vi.spyOn(autoSync, 'forceSyncToBackend').mockReturnValueOnce(pendingSync);

    const repo1 = makeCategorizedRepo(501, 'vite', '前端开发', 'Custom vite');
    const repo2 = makeCategorizedRepo(502, 'shadcn-ui', '前端开发', 'Custom shadcn');

    try {
      const { rerender } = render(
        <RepositoryList repositories={[repo1, repo2]} selectedCategory="frontend" />,
      );

      fireEvent.click(screen.getByTestId('repository-card-501'));
      fireEvent.click(screen.getByTestId('repository-card-502'));
      expect(await screen.findByTestId('bulk-action-toolbar')).toHaveAttribute(
        'data-selected-count',
        '2',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Open bulk restore' }));
      expect(await screen.findByTestId('bulk-restore-modal')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk restore' }));
      await waitFor(() => {
        expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
      });

      // Only repo1 leaves the Frontend category; repo2 remains visible
      const movedRepo1 = { ...repo1, custom_category: '后端架构' };
      rerender(<RepositoryList repositories={[movedRepo1, repo2]} selectedCategory="frontend" />);

      resolveSync();
      await waitFor(() => {
        expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
        expect(screen.queryByTestId('bulk-restore-modal')).not.toBeInTheDocument();
      });
      expect(
        screen.queryByRole('button', { name: 'Dismiss pruned notice' }),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('repository-card-502')).toHaveAttribute('data-selected', 'false');
    } finally {
      syncSpy.mockRestore();
    }
  });

  it('toasts the error when bulk categorize rejects after all selected repos have left the current view', async () => {
    vi.mocked(getAllCategories).mockReturnValue([frontendCategory, backendCategory]);
    let rejectSync!: (reason: Error) => void;
    const pendingSync = new Promise<void>((_, reject) => {
      rejectSync = reject;
    });
    const autoSync = await import('../services/autoSync');
    const syncSpy = vi.spyOn(autoSync, 'forceSyncToBackend').mockReturnValueOnce(pendingSync);

    const repo1 = makeCategorizedRepo(601, 'vite', '前端开发', 'Custom vite');
    const repo2 = makeCategorizedRepo(602, 'fastify', '后端架构', 'Custom fastify');

    try {
      const { rerender } = render(
        <RepositoryList repositories={[repo1, repo2]} selectedCategory="frontend" />,
      );

      fireEvent.click(screen.getByTestId('repository-card-601'));
      expect(await screen.findByTestId('bulk-action-toolbar')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Open bulk categorize' }));
      expect(await screen.findByTestId('bulk-categorize-modal')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Confirm bulk categorize' }));
      await waitFor(() => {
        expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
      });

      const movedRepo1 = { ...repo1, custom_category: '后端架构' };
      rerender(<RepositoryList repositories={[movedRepo1, repo2]} selectedCategory="frontend" />);

      rejectSync(new Error('Sync failed after move'));
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith('Sync failed after move', 'error');
      });
      await waitFor(() => {
        expect(screen.queryByTestId('bulk-categorize-modal')).not.toBeInTheDocument();
        expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
      });
    } finally {
      syncSpy.mockRestore();
    }
  });
});

describe('RepositoryList smart view category fallback banner', () => {
  it('wraps text with a title attribute and uses semantic tokens instead of raw sky classes', () => {
    vi.mocked(getAllCategories).mockReturnValue([
      { id: 'all', name: 'All', icon: 'folder', keywords: [] },
    ]);
    const smartView = {
      id: 'sv-deleted-cat',
      name: 'Deleted Category View',
      icon: 'filter',
      categoryId: 'missing-cat-id',
      filters: { ...searchFilters },
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    Object.assign(storeState, {
      smartViews: [smartView],
      activeSmartViewId: smartView.id,
      updateSmartView: vi.fn(),
    });

    try {
      render(<RepositoryList repositories={[repository]} selectedCategory="missing-cat-id" />);
      const banner = screen.getByTestId('smart-view-category-fallback-banner');
      expect(banner).toHaveAttribute('role', 'status');
      expect(banner.className).toContain('flex-wrap');
      expect(banner.className).toContain('bg-accent-tint/50');
      expect(banner.className).not.toMatch(/sky-/);
      const messageSpan = banner.querySelector('span[title]');
      expect(messageSpan).not.toBeNull();
      expect(messageSpan?.className).toContain('wrap-break-word');
      expect(messageSpan?.className).not.toContain('truncate');
    } finally {
      delete (storeState as Record<string, unknown>).smartViews;
      delete (storeState as Record<string, unknown>).activeSmartViewId;
      delete (storeState as Record<string, unknown>).updateSmartView;
    }
  });

  it('passes { skipConfirm: true } to bulkActions.unstar when triggered from BulkActionToolbar', async () => {
    const bulkActionsModule =
      await import('../features/repositories/hooks/useBulkRepositoryActions');
    const unstarSpy = vi.fn().mockResolvedValue(true);
    const hookSpy = vi.spyOn(bulkActionsModule, 'useBulkRepositoryActions').mockReturnValue({
      unstar: unstarSpy,
      categorize: vi.fn(),
      restore: vi.fn(),
      isBusy: false,
    } as unknown as ReturnType<typeof bulkActionsModule.useBulkRepositoryActions>);

    try {
      render(<RepositoryList repositories={[repository]} selectedCategory="all" />);
      fireEvent.click(screen.getByTestId('repository-card-1'));
      expect(await screen.findByTestId('bulk-action-toolbar')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Trigger bulk unstar' }));
      await waitFor(() => {
        expect(unstarSpy).toHaveBeenCalledWith([repository], { skipConfirm: true });
      });
    } finally {
      hookSpy.mockRestore();
    }
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RepositoryList } from './RepositoryList';
import { useAppStore, getAllCategories } from '../store/useAppStore';
import type { Category, Repository, SearchFilters, SimilarViewState } from '../types';

const syncStarsMock = vi.fn().mockResolvedValue(undefined);

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
  getAllCategories: vi.fn(() => []),
}));

vi.mock('../features/repositories/hooks/useSearchActions', () => ({
  useSearchActions: () => ({
    syncStars: syncStarsMock,
  }),
}));

vi.mock('./BatchStarImportDialog', () => ({
  BatchStarImportDialog: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) =>
    isOpen ? (
      <div data-testid="batch-star-import-dialog">
        <button type="button" onClick={onClose}>Close batch star</button>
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

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), confirm: vi.fn() }),
}));

vi.mock('./RepositoryCard', () => ({
  RepositoryCard: ({
    repository,
    viewMode,
    showAISummary,
    onSelect,
  }: {
    repository: Repository;
    viewMode: string;
    showAISummary: boolean;
    onSelect?: (id: number) => void;
  }) => (
    <div
      data-testid={`repository-card-${repository.id}`}
      data-view-mode={viewMode}
      data-show-ai={String(showAISummary)}
      onClick={() => onSelect?.(repository.id)}
    >
      {repository.name}
    </div>
  ),
}));

vi.mock('./SimilarViewBanner', () => ({
  SimilarViewBanner: ({ onReset }: { onReset: () => void }) => (
    <button type="button" onClick={onReset}>重置相似仓库</button>
  ),
}));
vi.mock('./BulkActionToolbar', () => ({
  BulkActionToolbar: ({ onClose }: { onClose?: () => void }) => (
    <div data-testid="bulk-action-toolbar">
      <button type="button" onClick={onClose}>Close bulk toolbar</button>
    </div>
  ),
}));
vi.mock('./BulkCategorizeModal', () => ({ BulkCategorizeModal: () => null }));
vi.mock('./BulkRestoreModal', () => ({ BulkRestoreModal: () => null }));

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
  isSyncingStars: false,
  syncMode: 'stars' as 'stars' | 'stars-and-lists',
  setSyncMode: vi.fn((mode: 'stars' | 'stars-and-lists') => {
    storeState.syncMode = mode;
  }),
  setSyncModeConfigured: vi.fn(),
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
  mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) => (selector ? selector(storeState) : storeState)) as unknown as typeof useAppStore);
  Object.assign(mockUseAppStore, {
    getState: () => storeState,
  });
});

describe('RepositoryList view mode controls', () => {
  it('sorts the raw default repository list by stars before rendering cards', () => {
    const lowerStarRepository = { ...repository, id: 2, name: 'lower-star', full_name: 'owner/lower-star', stargazers_count: 1 };
    const higherStarRepository = { ...repository, id: 3, name: 'higher-star', full_name: 'owner/higher-star', stargazers_count: 999 };

    render(<RepositoryList repositories={[lowerStarRepository, higherStarRepository, repository]} selectedCategory="all" />);

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'higher-star',
      'repository-one',
      'lower-star',
    ]);
  });

  it('skips re-sorting when isPreSorted is true while still sorting when isPreSorted is false', () => {
    const lowerStarRepository = { ...repository, id: 2, name: 'lower-star', full_name: 'owner/lower-star', stargazers_count: 1 };
    const higherStarRepository = { ...repository, id: 3, name: 'higher-star', full_name: 'owner/higher-star', stargazers_count: 999 };

    const { rerender } = render(
      <RepositoryList
        repositories={[lowerStarRepository, higherStarRepository, repository]}
        selectedCategory="all"
        isPreSorted
      />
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
      />
    );

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'higher-star',
      'repository-one',
      'lower-star',
    ]);
  });

  it('preserves the incoming order while a relevance query is active', () => {
    const lowerStarRepository = { ...repository, id: 2, name: 'first-by-relevance', full_name: 'owner/first-by-relevance', stargazers_count: 1 };
    const higherStarRepository = { ...repository, id: 3, name: 'second-by-relevance', full_name: 'owner/second-by-relevance', stargazers_count: 999 };
    searchFilters.query = 'relevance';

    render(<RepositoryList repositories={[lowerStarRepository, higherStarRepository, repository]} selectedCategory="all" />);

    expect(screen.getAllByTestId(/repository-card-/).map((card) => card.textContent)).toEqual([
      'first-by-relevance',
      'second-by-relevance',
      'repository-one',
    ]);
  });

  it('preserves the card vector-result order in similar view instead of applying the normal star sort', () => {
    const lowScoreLowStarRepository = { ...repository, id: 2, name: 'first-by-vector-score', full_name: 'owner/first-by-vector-score', stargazers_count: 1 };
    const highScoreHighStarRepository = { ...repository, id: 3, name: 'second-by-vector-score', full_name: 'owner/second-by-vector-score', stargazers_count: 999 };
    storeState.similarView = {
      active: true,
      anchorRepoFullName: repository.full_name,
      anchorRepoName: repository.name,
      similarResults: [lowScoreLowStarRepository, highScoreHighStarRepository, repository],
      originalSearchResults: [],
      originalSearchFilters: searchFilters,
    };

    render(<RepositoryList repositories={[lowScoreLowStarRepository, highScoreHighStarRepository, repository]} selectedCategory="all" />);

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
    expect(storeState.resetSimilarView).toHaveBeenCalledTimes(1);
  });

  it('keeps the established grid as default and switches cards to the compact list mode', () => {
    const { rerender } = render(<RepositoryList repositories={[repository]} selectedCategory="all" />);

    const card = screen.getByTestId('repository-card-1');
    expect(card).toHaveAttribute('data-view-mode', 'grid');
    expect(screen.getByTitle('多列卡片')).toHaveAttribute('aria-pressed', 'true');

    const layoutControls = screen.getByRole('group', { name: '仓库布局' });
    const toolbar = layoutControls.closest('.ui-toolbar');
    expect(toolbar?.lastElementChild).toContainElement(layoutControls);

    fireEvent.click(screen.getByTitle('单列列表'));

    expect(storeState.setRepositoryViewMode).toHaveBeenCalledWith('list');
    rerender(<RepositoryList repositories={[repository]} selectedCategory="all" />);
    expect(screen.getByTestId('repository-card-1')).toHaveAttribute('data-view-mode', 'list');
    expect(screen.getByTitle('单列列表')).toHaveAttribute('aria-pressed', 'true');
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

  it('renders cards with AI summary content enabled by default', () => {
    render(<RepositoryList repositories={[analyzedRepository, plainRepository]} selectedCategory="all" />);

    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('switches to original descriptions and back to AI content when analyzed repositories exist', () => {
    render(<RepositoryList repositories={[analyzedRepository, plainRepository]} selectedCategory="all" />);

    fireEvent.click(screen.getByText('原始描述'));
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'false');

    fireEvent.click(screen.getByText('AI分析内容'));
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('selects Original and disables AI Analysis on initial load when no repositories are analyzed', () => {
    render(<RepositoryList repositories={[plainRepository]} selectedCategory="all" />);

    const aiRadio = screen.getByRole('radio', { name: 'AI分析内容' });
    const originalRadio = screen.getByRole('radio', { name: '原始描述' });

    expect(aiRadio).toBeDisabled();
    expect(aiRadio).toHaveAttribute('aria-checked', 'false');
    expect(originalRadio).toBeEnabled();
    expect(originalRadio).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('repository-card-11')).toHaveAttribute('data-show-ai', 'false');
  });

  it('automatically transitions to AI Analysis once analyzed repositories arrive without losing user preference', () => {
    const { rerender } = render(<RepositoryList repositories={[plainRepository]} selectedCategory="all" />);

    expect(screen.getByRole('radio', { name: 'AI分析内容' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '原始描述' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('repository-card-11')).toHaveAttribute('data-show-ai', 'false');

    rerender(<RepositoryList repositories={[analyzedRepository, plainRepository]} selectedCategory="all" />);

    expect(screen.getByRole('radio', { name: 'AI分析内容' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: 'AI分析内容' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '原始描述' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('keeps original descriptions when the AI option has no analyzed repositories to show', () => {
    render(<RepositoryList repositories={[plainRepository]} selectedCategory="all" />);

    fireEvent.click(screen.getByText('原始描述'));
    expect(screen.getByTestId('repository-card-11')).toHaveAttribute('data-show-ai', 'false');

    fireEvent.click(screen.getByText('AI分析内容'));
    expect(screen.getByTestId('repository-card-11')).toHaveAttribute('data-show-ai', 'false');
  });

  it('does not clear the AI summary preference when selecting the already-effective Original option in a view without analyzed repositories', () => {
    const onShowAISummaryChange = vi.fn();
    const { rerender } = render(
      <RepositoryList
        repositories={[plainRepository]}
        selectedCategory="all"
        showAISummary
        onShowAISummaryChange={onShowAISummaryChange}
      />,
    );

    // Original is only the derived effective mode here; neither its label nor its
    // radio item represents a new user choice, so the stored preference must survive.
    fireEvent.click(screen.getByText('原始描述'));
    fireEvent.click(screen.getByRole('radio', { name: '原始描述' }));
    expect(onShowAISummaryChange).not.toHaveBeenCalled();

    rerender(
      <RepositoryList
        repositories={[analyzedRepository, plainRepository]}
        selectedCategory="all"
        showAISummary
        onShowAISummaryChange={onShowAISummaryChange}
      />,
    );
    expect(screen.getByRole('radio', { name: 'AI分析内容' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('automatically falls back to original descriptions when switching to a category without analyzed repositories and restores AI Analysis when returning', () => {
    vi.mocked(getAllCategories).mockReturnValue([
      { id: 'cat-x', name: '未分析分类', isCustom: true, keywords: [], icon: '' } satisfies Category,
    ]);
    const lockedPlainRepository: Repository = {
      ...plainRepository,
      category_locked: true,
      custom_category: '未分析分类',
    };

    const { rerender } = render(<RepositoryList repositories={[analyzedRepository]} selectedCategory="all" />);
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');

    rerender(<RepositoryList repositories={[lockedPlainRepository]} selectedCategory="cat-x" />);
    expect(screen.getByRole('radio', { name: 'AI分析内容' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '原始描述' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('repository-card-11')).toHaveAttribute('data-show-ai', 'false');

    rerender(<RepositoryList repositories={[analyzedRepository]} selectedCategory="all" />);
    expect(screen.getByRole('radio', { name: 'AI分析内容' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: 'AI分析内容' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('restores the AI summary default on a fresh mount', () => {
    const first = render(<RepositoryList repositories={[analyzedRepository]} selectedCategory="all" />);
    fireEvent.click(screen.getByText('原始描述'));
    expect(first.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'false');

    first.unmount();
    render(<RepositoryList repositories={[analyzedRepository]} selectedCategory="all" />);
    expect(screen.getByTestId('repository-card-10')).toHaveAttribute('data-show-ai', 'true');
  });

  it('shows the foreground execution hint while batch AI analysis progress is active', () => {
    mockAnalysisJob.isRunning = false;
    mockAnalysisJob.progress = { current: 0, total: 0 };
    const { rerender } = render(<RepositoryList repositories={[plainRepository]} selectedCategory="all" />);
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
    expect(screen.getByRole('radio', { name: /同步星标仓库与 GitHub Lists/ })).toHaveAttribute('aria-checked', 'true');

    const syncButton = screen.getByRole('button', { name: '同步星标仓库' });
    expect(syncButton).toBeEnabled();
    fireEvent.click(syncButton);
    expect(storeState.setSyncModeConfigured).toHaveBeenCalledWith(true);
    expect(syncStarsMock).toHaveBeenCalledWith('stars-and-lists');

    const starFromLinksButton = screen.getByRole('button', { name: '从链接批量 Star' });
    fireEvent.click(starFromLinksButton);
    expect(await screen.findByTestId('batch-star-import-dialog')).toBeInTheDocument();
  });

  it('opens inline AI setup popover instead of running analysis when AI is unconfigured', async () => {
    render(<RepositoryList repositories={[repository]} selectedCategory="all" />);

    const aiButton = screen.getByRole('button', { name: 'AI 分析操作' });
    expect(aiButton.querySelector('[data-testid="ai-setup-indicator"]')).toBeInTheDocument();
    fireEvent.click(aiButton);

    expect(await screen.findByText('尚未配置 AI 服务')).toBeInTheDocument();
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
    ['healthArchived', { healthArchived: true }],
    ['healthRecentActivity', { healthRecentActivity: true }],
    ['healthHasLicense', { healthHasLicense: false }],
    ['query', { query: 'nonexistent-keyword' }],
  ] as const)('shows the reset button when only %s is active and clears all filters and query on click', (_label, activeOverride) => {
    Object.assign(searchFilters, activeOverride);
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

    try {
      render(<RepositoryList repositories={[]} selectedCategory="all" />);

      const resetButton = screen.getByRole('button', { name: '清除搜索和筛选' });
      expect(resetButton).toBeInTheDocument();

      fireEvent.click(resetButton);

      expect(storeState.setSearchFilters).toHaveBeenCalledWith({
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
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'gsm:reset-search-filters' }));
    } finally {
      dispatchSpy.mockRestore();
    }
  });

  it('does not show the empty-state reset button when no query or filters are active', () => {
    render(<RepositoryList repositories={[]} selectedCategory="all" />);
    expect(screen.queryByRole('button', { name: '清除搜索和筛选' })).not.toBeInTheDocument();
  });
});

describe('RepositoryList bulk toolbar bottom padding', () => {
  it('adds bottom clearance padding when selection mode activates and removes it when BulkActionToolbar closes', async () => {
    const { container } = render(<RepositoryList repositories={[repository]} selectedCategory="all" />);

    const outerWrapper = container.firstElementChild as HTMLElement;
    expect(outerWrapper).not.toHaveClass('pb-24');
    expect(outerWrapper).not.toHaveClass('sm:pb-20');

    // Selecting a repository activates showBulkToolbar
    fireEvent.click(screen.getByTestId('repository-card-1'));

    expect(await screen.findByTestId('bulk-action-toolbar')).toBeInTheDocument();
    expect(outerWrapper).toHaveClass('pb-24');
    expect(outerWrapper).toHaveClass('sm:pb-20');

    // Closing the toolbar removes the conditional bottom padding
    fireEvent.click(screen.getByRole('button', { name: 'Close bulk toolbar' }));

    await waitFor(() => {
      expect(screen.queryByTestId('bulk-action-toolbar')).not.toBeInTheDocument();
    });
    expect(outerWrapper).not.toHaveClass('pb-24');
    expect(outerWrapper).not.toHaveClass('sm:pb-20');
  });
});

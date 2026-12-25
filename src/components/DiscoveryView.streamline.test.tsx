import { createContext, useContext } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveryChannel, DiscoveryChannelId, DiscoveryRepo } from '../types';
import { makeT } from '../i18n/useT';
import { DiscoveryView } from './DiscoveryView';
import { TooltipProvider } from './ui/tooltip';

const KeepAliveContext = createContext(true);
const ActionsContext = createContext<Record<string, unknown> | null>(null);

const mocks = vi.hoisted(() => ({
  refreshChannel: vi.fn(),
  handleAnalyzePage: vi.fn(),
  handleTogglePauseAnalysis: vi.fn(),
  handleAbortAnalysis: vi.fn(),
  handleAbortSearch: vi.fn(),
  handleAbortChannel: vi.fn(),
  useDiscoveryActions: vi.fn(),
  starRepo: vi.fn(),
  executeUnstar: vi.fn(),
  saveTriage: vi.fn(),
  confirm: vi.fn(),
  storeState: {
    language: 'en' as const,
    githubToken: 'token',
    toggleDiscoveryChannel: vi.fn(),
    repositories: [] as { id: number; full_name: string }[],
    customCategories: [] as unknown[],
    hiddenDefaultCategoryIds: [] as string[],
    defaultCategoryOverrides: {} as Record<string, unknown>,
    discoveryRepos: {} as Record<string, DiscoveryRepo[]>,
    discoveryIsLoading: {} as Record<string, boolean>,
    discoveryError: {} as Record<string, string | null>,
    themeTokens: { animation: 'normal' as 'normal' | 'reduced' },
  },
}));

vi.mock('../store/useAppStore', () => {
  const useAppStore = (selector?: (state: typeof mocks.storeState) => unknown) =>
    selector ? selector(mocks.storeState) : mocks.storeState;
  useAppStore.getState = () => mocks.storeState;
  return { useAppStore };
});

vi.mock('../hooks/useKeepAliveViewActive', () => ({
  useKeepAliveViewActive: () => useContext(KeepAliveContext),
}));

vi.mock('../features/discovery/hooks/useDiscoveryActions', () => ({
  buildDiscoverySearchKey: () => 'key',
  getLastSettledSearchKey: () => null,
  useDiscoveryActions: () => {
    const ctx = useContext(ActionsContext);
    return ctx ?? mocks.useDiscoveryActions();
  },
}));

vi.mock('../hooks/useWebScrapeSupport', () => ({
  useWebScrapeSupport: () => ({ supported: true, settled: true }),
}));

vi.mock('../features/discovery/hooks/useTrendingSnapshotCapture', () => ({
  useTrendingSnapshotCapture: () => undefined,
}));

vi.mock('../features/discovery/components/TrendingHistoryPanel', () => ({
  TrendingHistoryPanel: () => null,
}));

vi.mock('../features/discovery/hooks/useDiscoveryRepoActions', () => ({
  useDiscoveryRepoActions: ({ repo }: { repo: DiscoveryRepo }) => {
    const isStarred = mocks.storeState.repositories.some(
      (item) =>
        item.id === repo.id || item.full_name.toLowerCase() === repo.full_name.toLowerCase(),
    );
    return {
      analyze: vi.fn(),
      star: (onStar?: (r: DiscoveryRepo) => void) => mocks.starRepo(repo, onStar),
      executeUnstar: () => mocks.executeUnstar(repo),
      saveTriage: (categoryId: string | undefined, tags: string[]) =>
        mocks.saveTriage(repo, categoryId, tags),
      openInRepositories: vi.fn(),
      isAnalyzing: false,
      isStarring: false,
      isStarred,
      isArchived: false,
    };
  },
}));

vi.mock('./ReadmeModal', () => ({ ReadmeModal: () => null }));
vi.mock('./ScrollToBottom', () => ({ ScrollToBottom: () => null }));
vi.mock('./XTweetSettingsModal', () => ({ XTweetSettingsModal: () => null }));
vi.mock('./TelegramSettingsModal', () => ({ TelegramSettingsModal: () => null }));
vi.mock('./CodeSearchView', () => ({
  CodeSearchView: () => <div data-testid="code-search-view" />,
}));
vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: mocks.confirm }),
  useOptionalDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: mocks.confirm }),
}));

const makeRepo = (
  id: number,
  fullName: string,
  language: string,
  description: string,
): DiscoveryRepo => ({
  id,
  name: fullName.split('/')[1],
  full_name: fullName,
  description,
  html_url: `https://github.com/${fullName}`,
  stargazers_count: 1000 + id,
  forks_count: 50,
  forks: 50,
  language,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  pushed_at: '2026-01-03T00:00:00Z',
  owner: { login: fullName.split('/')[0], avatar_url: 'https://github.com/owner.png' },
  topics: ['ai'],
  rank: id,
  channel: 'trending',
  platform: 'All',
});

const fourDefaultChannels: DiscoveryChannel[] = [
  {
    id: 'trending',
    name: '趋势',
    nameEn: 'Trending',
    icon: 'trending',
    description: '',
    enabled: true,
  },
  {
    id: 'hot-release',
    name: '热门发布',
    nameEn: 'Hot Release',
    icon: 'rocket',
    description: '',
    enabled: true,
  },
  { id: 'topic', name: '主题探索', nameEn: 'Topic', icon: 'tag', description: '', enabled: true },
  {
    id: 'search',
    name: '仓库搜索',
    nameEn: 'Repo Search',
    icon: 'search',
    description: '',
    enabled: true,
  },
  {
    id: 'code-search',
    name: '代码搜索',
    nameEn: 'Code Search',
    icon: 'search',
    description: '',
    enabled: false,
  },
];

const sampleRepos = [
  makeRepo(1, 'vercel/ai', 'TypeScript', 'Build AI apps with streaming UI'),
  makeRepo(2, 'biomejs/biome', 'Rust', 'Fast formatter and linter'),
  makeRepo(3, 'astral-sh/uv', 'Rust', 'Python package installer'),
];

const createActionsState = (overrides: Record<string, unknown> = {}) => ({
  githubToken: 'token',
  language: 'en' as const,
  discoveryChannels: fourDefaultChannels,
  discoveryRepos: {
    trending: sampleRepos,
  } as Record<DiscoveryChannelId, DiscoveryRepo[]>,
  discoveryLastRefresh: { trending: new Date().toISOString() } as Record<
    DiscoveryChannelId,
    string | null
  >,
  discoveryIsLoading: { trending: false } as Record<DiscoveryChannelId, boolean>,
  discoveryIsLoadingMore: { trending: false } as Record<DiscoveryChannelId, boolean>,
  discoveryError: { trending: null } as Record<DiscoveryChannelId, string | null>,
  discoveryLoadMoreError: { trending: null } as Record<DiscoveryChannelId, string | null>,
  discoveryHydrationState: {},
  selectedDiscoveryChannel: 'trending' as DiscoveryChannelId,
  setSelectedDiscoveryChannel: vi.fn(),
  analysisProgress: { current: 0, total: 0 },
  discoveryPlatform: 'All',
  setDiscoveryPlatform: vi.fn(),
  discoveryLanguage: 'All',
  setDiscoveryLanguage: vi.fn(),
  discoverySortBy: 'BestMatch',
  setDiscoverySortBy: vi.fn(),
  discoverySortOrder: 'Descending',
  setDiscoverySortOrder: vi.fn(),
  discoverySearchQuery: '',
  setDiscoverySearchQuery: vi.fn(),
  discoverySearchMode: 'keyword',
  setDiscoverySearchMode: vi.fn(),
  discoverySearchPhase: null,
  discoverySearchPhaseDetail: null,
  discoverySearchEmptyReason: null,
  discoverySelectedTopic: null,
  setDiscoverySelectedTopic: vi.fn(),
  discoveryHasMore: { trending: false } as Record<DiscoveryChannelId, boolean>,
  discoveryNextPage: { trending: 2 } as Record<DiscoveryChannelId, number>,
  discoveryTotalCount: { trending: 3 } as Record<DiscoveryChannelId, number>,
  trendingTimeRange: 'daily',
  setTrendingTimeRange: vi.fn(),
  weeklyOnlyCollected: false,
  setWeeklyOnlyCollected: vi.fn(),
  weeklySyncStatus: null,
  xTweetFollows: [],
  xTweetAuth: null,
  xTweetAuthRevision: 0,
  xTweetSyncStatus: null,
  telegramFollows: [],
  telegramSyncStatus: null,
  t: makeT('en', 'discovery'),
  isAnalyzing: false,
  isAnalysisPaused: false,
  refreshChannel: mocks.refreshChannel,
  handleAnalyzePage: mocks.handleAnalyzePage,
  handleTogglePauseAnalysis: mocks.handleTogglePauseAnalysis,
  handleAbortAnalysis: mocks.handleAbortAnalysis,
  handleAbortSearch: mocks.handleAbortSearch,
  handleAbortChannel: mocks.handleAbortChannel,
  ...overrides,
});

const renderView = (actionsState: Record<string, unknown>, active = true) =>
  render(
    <KeepAliveContext value={active}>
      <ActionsContext value={actionsState}>
        <TooltipProvider>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>
    </KeepAliveContext>,
  );

describe('DiscoveryView streamlined UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeState.repositories = [{ id: 1, full_name: 'vercel/ai' }];
    mocks.storeState.discoveryRepos = { trending: sampleRepos };
    mocks.storeState.themeTokens = { animation: 'normal' };
    mocks.starRepo.mockResolvedValue(true);
    mocks.executeUnstar.mockResolvedValue(undefined);
    mocks.saveTriage.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
    window.scrollTo = vi.fn();
    Element.prototype.scrollTo = vi.fn();
    mocks.useDiscoveryActions.mockReturnValue(createActionsState());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('consolidates item counts to a single header pill and keeps the filter toolbar pinned on scroll', () => {
    const { container } = renderView(createActionsState());

    expect(screen.getByTestId('discovery-header-count')).toHaveTextContent('3 items');
    expect(screen.queryByText(/Total 3 items/)).not.toBeInTheDocument();
    expect(screen.getAllByText('3 items')).toHaveLength(1);
    expect(container.querySelector('.context-sidebar-foot')).toBeNull();

    // Scrolling does not hide the toolbar
    fireEvent.scroll(window, { target: { scrollY: 400 } });
    expect(container.querySelector('.-translate-y-full')).toBeNull();
  });

  it('filters loaded repositories locally by keyword and Hide starred toggle', async () => {
    const user = userEvent.setup();
    renderView(createActionsState());

    expect(screen.getByText('vercel/ai')).toBeInTheDocument();
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
    expect(screen.getByText('astral-sh/uv')).toBeInTheDocument();

    // Toggle Hide starred -> hides vercel/ai
    await user.click(screen.getByRole('button', { name: 'Hide starred' }));
    expect(screen.queryByText('vercel/ai')).not.toBeInTheDocument();
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
    expect(screen.getByTestId('discovery-header-count')).toHaveTextContent('2 of 3 items');

    // Type keyword filter
    const filterInput = screen.getByRole('textbox', { name: 'Filter loaded repositories' });
    await user.type(filterInput, 'biome');
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
    expect(screen.queryByText('astral-sh/uv')).not.toBeInTheDocument();
    expect(screen.getByTestId('discovery-header-count')).toHaveTextContent('1 of 3 items');

    // Non-matching keyword shows empty filter state with Clear filters button
    await user.type(filterInput, 'zzz');
    expect(
      screen.getByText('No loaded repositories match the current filters'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('vercel/ai')).toBeInTheDocument();
  });

  it('does not render repository filters when code-search is active', () => {
    renderView(
      createActionsState({
        selectedDiscoveryChannel: 'code-search',
        discoveryChannels: fourDefaultChannels.map((ch) =>
          ch.id === 'code-search' ? { ...ch, enabled: true } : ch,
        ),
      }),
    );

    expect(screen.getByTestId('code-search-view')).toBeInTheDocument();
    expect(
      screen.queryByRole('textbox', { name: 'Filter loaded repositories' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hide starred' })).not.toBeInTheDocument();
  });

  it('runs refreshAll with bounded concurrency of at most 3 channels in parallel', async () => {
    renderView(createActionsState());
    mocks.refreshChannel.mockClear();

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    mocks.refreshChannel.mockImplementation(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<void>((resolve) => {
        resolvers.push(() => {
          inFlight -= 1;
          resolve();
        });
      });
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Refresh All' }));
    expect(maxInFlight).toBe(3);
    expect(mocks.refreshChannel).toHaveBeenCalledTimes(3);

    // Finish one channel -> 4th enabled channel starts
    await act(async () => {
      resolvers.shift()?.();
      await Promise.resolve();
    });
    expect(mocks.refreshChannel).toHaveBeenCalledTimes(4);
    expect(maxInFlight).toBe(3);

    await act(async () => {
      while (resolvers.length > 0) resolvers.shift()?.();
      await Promise.resolve();
    });
  });

  it('renders inline Pause/Resume and confirmed Stop controls during Discovery batch AI analysis', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({
        isAnalyzing: true,
        isAnalysisPaused: false,
        analysisProgress: { current: 2, total: 10 },
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Pause analysis' }));
    expect(mocks.handleTogglePauseAnalysis).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Stop analysis' }));
    expect(mocks.handleAbortAnalysis).toHaveBeenCalledTimes(1);

    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext
          value={createActionsState({
            isAnalyzing: true,
            isAnalysisPaused: true,
            analysisProgress: { current: 2, total: 10 },
          })}
        >
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    expect(screen.getByText('Paused')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume analysis' }));
    expect(mocks.handleTogglePauseAnalysis).toHaveBeenCalledTimes(2);
  });

  it('defers channel-switch window.scrollTo until Discovery keep-alive view is active', () => {
    const actionsState = createActionsState();
    const { rerender } = renderView(actionsState, false);

    expect(window.scrollTo).not.toHaveBeenCalled();

    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext value={actionsState}>
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('keeps a newly starred card mounted during hideStarred grace period until triage saves or closes', async () => {
    const actionsState = createActionsState();
    const { rerender } = renderView(actionsState);

    // Enable Hide starred -> vercel/ai is hidden; biomejs/biome and astral-sh/uv remain
    fireEvent.click(screen.getByRole('button', { name: 'Hide starred' }));
    expect(screen.queryByText('vercel/ai')).not.toBeInTheDocument();
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
    expect(screen.getByTestId('discovery-header-count')).toHaveTextContent('2 of 3 items');

    mocks.starRepo.mockImplementation(async (repo: DiscoveryRepo) => {
      mocks.storeState.repositories = [
        ...mocks.storeState.repositories,
        { id: repo.id, full_name: repo.full_name },
      ];
      return true;
    });

    const starButtons = screen.getAllByRole('button', { name: 'Add Star' });
    await act(async () => {
      fireEvent.click(starButtons[0]);
      await Promise.resolve();
    });

    // Re-render to reflect updated store repositories
    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext value={actionsState}>
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    // Card stays mounted in place with grace indicator and triage popover open
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
    expect(screen.getByText('Just starred · hides on close')).toBeInTheDocument();
    expect(screen.getByText('Organize new star')).toBeInTheDocument();
    expect(screen.getByTestId('discovery-header-count')).toHaveTextContent('2 of 3 items');

    vi.useFakeTimers();
    try {
      // Save triage -> starts 200ms fade-out exit
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await Promise.resolve();
      });

      expect(mocks.saveTriage).toHaveBeenCalledTimes(1);
      expect(screen.getByText('biomejs/biome')).toBeInTheDocument();

      await act(async () => {
        vi.advanceTimersByTime(220);
      });

      expect(screen.queryByText('biomejs/biome')).not.toBeInTheDocument();
      expect(screen.getByTestId('discovery-header-count')).toHaveTextContent('1 of 3 items');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not prematurely show empty filter state when starring the last visible unstarred card', async () => {
    mocks.storeState.repositories = [
      { id: 1, full_name: 'vercel/ai' },
      { id: 3, full_name: 'astral-sh/uv' },
    ];
    const actionsState = createActionsState();
    const { rerender } = renderView(actionsState);

    fireEvent.click(screen.getByRole('button', { name: 'Hide starred' }));
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
    expect(screen.queryByText('No loaded repositories match the current filters')).toBeNull();

    mocks.starRepo.mockImplementation(async (repo: DiscoveryRepo) => {
      mocks.storeState.repositories = [
        ...mocks.storeState.repositories,
        { id: repo.id, full_name: repo.full_name },
      ];
      return true;
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Star' }));
      await Promise.resolve();
    });

    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext value={actionsState}>
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    // Still mounted while triage is open — no premature empty state
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
    expect(screen.getByText('Organize new star')).toBeInTheDocument();
    expect(screen.queryByText('No loaded repositories match the current filters')).toBeNull();

    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
      });

      expect(screen.queryByText('biomejs/biome')).not.toBeInTheDocument();
      expect(
        screen.getByText('No loaded repositories match the current filters'),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('removes grace-retained card immediately without exit delay when reduceMotion is enabled', async () => {
    mocks.storeState.themeTokens = { animation: 'reduced' };
    const actionsState = createActionsState();
    const { rerender } = renderView(actionsState);

    fireEvent.click(screen.getByRole('button', { name: 'Hide starred' }));
    mocks.starRepo.mockImplementation(async (repo: DiscoveryRepo) => {
      mocks.storeState.repositories = [
        ...mocks.storeState.repositories,
        { id: repo.id, full_name: repo.full_name },
      ];
      return true;
    });

    const starButtons = screen.getAllByRole('button', { name: 'Add Star' });
    await act(async () => {
      fireEvent.click(starButtons[0]);
      await Promise.resolve();
    });

    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext value={actionsState}>
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    });

    // Removed immediately without waiting for 200ms timer
    expect(screen.queryByText('biomejs/biome')).not.toBeInTheDocument();
  });

  it('clears grace-retained cards when switching discovery channels', async () => {
    const actionsState = createActionsState();
    const { rerender } = renderView(actionsState);

    fireEvent.click(screen.getByRole('button', { name: 'Hide starred' }));
    mocks.starRepo.mockImplementation(async (repo: DiscoveryRepo) => {
      mocks.storeState.repositories = [
        ...mocks.storeState.repositories,
        { id: repo.id, full_name: repo.full_name },
      ];
      return true;
    });

    const starButtons = screen.getAllByRole('button', { name: 'Add Star' });
    await act(async () => {
      fireEvent.click(starButtons[0]);
      await Promise.resolve();
    });

    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext value={actionsState}>
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();

    // Switch to another channel -> grace state is cleared (badge gone, and re-enabling Hide starred hides it)
    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext
          value={createActionsState({
            selectedDiscoveryChannel: 'hot-release',
            discoveryRepos: { trending: sampleRepos, 'hot-release': sampleRepos },
          })}
        >
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    expect(screen.queryByText('Just starred · hides on close')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide starred' }));
    expect(screen.queryByText('biomejs/biome')).not.toBeInTheDocument();
  });

  it('hides duplicate local language and keyword filters on the search channel and ignores prior local filter state', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(createActionsState());

    // Set a local keyword on trending channel first
    const localInput = screen.getByRole('textbox', { name: 'Filter loaded repositories' });
    await user.type(localInput, 'biome');
    expect(screen.queryByText('vercel/ai')).not.toBeInTheDocument();

    // Switch to search channel with results
    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext
          value={createActionsState({
            selectedDiscoveryChannel: 'search',
            discoveryRepos: {
              trending: sampleRepos,
              search: sampleRepos,
            },
            discoveryTotalCount: { trending: 3, search: 3 },
          })}
        >
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    // Only one Programming language selector and one search textbox exist
    expect(screen.getAllByRole('combobox', { name: 'Programming language' })).toHaveLength(1);
    expect(
      screen.queryByRole('textbox', { name: 'Filter loaded repositories' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search repositories' })).toBeInTheDocument();
    // Prior local keyword filter from trending does not hide search results
    expect(screen.getByText('vercel/ai')).toBeInTheDocument();
    expect(screen.getByText('biomejs/biome')).toBeInTheDocument();
  });

  it('switches the header refresh button to a clickable Stop refresh button during loading or loadingMore and invokes handleAbortChannel', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({
        selectedDiscoveryChannel: 'weekly',
        discoveryChannels: [
          ...fourDefaultChannels,
          {
            id: 'weekly',
            name: '阮一峰周刊',
            nameEn: 'Ruanyifeng Weekly',
            icon: 'weekly',
            description: '',
            enabled: true,
          },
        ],
        discoveryRepos: { weekly: sampleRepos },
        discoveryIsLoading: { weekly: true },
        discoveryIsLoadingMore: { weekly: false },
      }),
    );

    const stopBtn = screen.getByRole('button', { name: 'Stop refresh' });
    expect(stopBtn).toBeEnabled();
    await user.click(stopBtn);
    expect(mocks.handleAbortChannel).toHaveBeenCalledWith('weekly');

    // Also shown during loadingMore
    mocks.handleAbortChannel.mockClear();
    rerender(
      <KeepAliveContext value={true}>
        <ActionsContext
          value={createActionsState({
            selectedDiscoveryChannel: 'weekly',
            discoveryChannels: [
              ...fourDefaultChannels,
              {
                id: 'weekly',
                name: '阮一峰周刊',
                nameEn: 'Ruanyifeng Weekly',
                icon: 'weekly',
                description: '',
                enabled: true,
              },
            ],
            discoveryRepos: { weekly: sampleRepos },
            discoveryIsLoading: { weekly: false },
            discoveryIsLoadingMore: { weekly: true },
          })}
        >
          <TooltipProvider>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>
      </KeepAliveContext>,
    );

    const stopMoreBtn = screen.getByRole('button', { name: 'Stop refresh' });
    expect(stopMoreBtn).toBeEnabled();
    await user.click(stopMoreBtn);
    expect(mocks.handleAbortChannel).toHaveBeenCalledWith('weekly');
  });
});

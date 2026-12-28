import { createContext, useContext } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DiscoveryChannel,
  DiscoveryChannelId,
  DiscoveryPlatform,
  DiscoveryRepo,
} from '../types';
import type { AppLanguage } from '../i18n/languages';
import { makeT } from '../i18n/useT';
import { DiscoveryView } from './DiscoveryView';
import { TooltipProvider } from './ui/tooltip';

const ActionsContext = createContext<Record<string, unknown> | null>(null);

const mocks = vi.hoisted(() => ({
  refreshChannel: vi.fn(),
  handleAnalyzePage: vi.fn(),
  handleTogglePauseAnalysis: vi.fn(),
  handleAbortAnalysis: vi.fn(),
  handleAbortSearch: vi.fn(),
  handleAbortChannel: vi.fn(),
  setDiscoveryPlatform: vi.fn(),
  setWeeklyOnlyCollected: vi.fn(),
  useDiscoveryActions: vi.fn(),
  storeState: {
    language: 'zh' as AppLanguage,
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
  useKeepAliveViewActive: () => true,
}));

vi.mock('../features/discovery/hooks/useDiscoveryActions', async () => {
  const actual = await vi.importActual<
    typeof import('../features/discovery/hooks/useDiscoveryActions')
  >('../features/discovery/hooks/useDiscoveryActions');
  return {
    buildDiscoverySearchKey: actual.buildDiscoverySearchKey,
    getLastSettledSearchKey: () => null,
    useDiscoveryActions: () => {
      const ctx = useContext(ActionsContext);
      return ctx ?? mocks.useDiscoveryActions();
    },
  };
});

vi.mock('../hooks/useWebScrapeSupport', () => ({
  useWebScrapeSupport: () => ({ supported: true, settled: true }),
}));

vi.mock('../features/discovery/hooks/useTrendingSnapshotCapture', () => ({
  useTrendingSnapshotCapture: () => undefined,
}));

vi.mock('../features/discovery/components/TrendingHistoryPanel', () => ({
  TrendingHistoryPanel: () => null,
}));

vi.mock('./DiscoverySidebar', () => ({
  DiscoverySidebar: () => <div data-testid="discovery-sidebar" />,
}));

vi.mock('./DiscoveryChannelMenu', () => ({
  DiscoveryChannelMenu: () => <div data-testid="discovery-channel-menu" />,
}));

vi.mock('./SubscriptionRepoCard', () => ({
  SubscriptionRepoCard: ({ repo }: { repo: DiscoveryRepo }) => (
    <div data-testid={`repo-card-${repo.id}`}>{repo.full_name}</div>
  ),
}));

vi.mock('./CodeSearchView', () => ({
  CodeSearchView: () => <div data-testid="code-search-view" />,
}));

vi.mock('./ScrollToBottom', () => ({ ScrollToBottom: () => null }));
vi.mock('./XTweetSettingsModal', () => ({ XTweetSettingsModal: () => null }));
vi.mock('./TelegramSettingsModal', () => ({ TelegramSettingsModal: () => null }));
vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
  useOptionalDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
}));

const defaultChannels: DiscoveryChannel[] = [
  {
    id: 'trending',
    name: '趋势',
    nameEn: 'Trending',
    icon: 'trending',
    description: '',
    enabled: true,
  },
  {
    id: 'weekly',
    name: '阮一峰周刊',
    nameEn: 'Ruanyifeng Weekly',
    icon: 'weekly',
    description: '',
    enabled: true,
  },
  {
    id: 'search',
    name: '仓库搜索',
    nameEn: 'Repo Search',
    icon: 'search',
    description: '',
    enabled: true,
  },
];

const createActionsState = (
  overrides: Partial<{
    language: AppLanguage;
    selectedDiscoveryChannel: DiscoveryChannelId;
    discoveryPlatform: DiscoveryPlatform;
    weeklyOnlyCollected: boolean;
    discoveryRepos: Partial<Record<DiscoveryChannelId, DiscoveryRepo[]>>;
    discoveryIsLoading: Partial<Record<DiscoveryChannelId, boolean>>;
    discoveryIsLoadingMore: Partial<Record<DiscoveryChannelId, boolean>>;
    discoverySearchMode: 'keyword' | 'semantic';
    discoverySearchQuery: string;
    discoverySearchEmptyReason: 'recall' | 'ai_empty' | null;
  }> = {},
) => {
  const language = overrides.language ?? 'zh';
  return {
    githubToken: 'token',
    language,
    discoveryChannels: defaultChannels,
    discoveryRepos: {
      trending: [],
      weekly: [],
      search: [],
      ...overrides.discoveryRepos,
    } as Partial<Record<DiscoveryChannelId, DiscoveryRepo[]>>,
    discoveryLastRefresh: {
      trending: null,
      weekly: null,
      search: null,
    } as Partial<Record<DiscoveryChannelId, string | null>>,
    discoveryIsLoading: {
      trending: false,
      weekly: false,
      search: false,
      ...overrides.discoveryIsLoading,
    } as Partial<Record<DiscoveryChannelId, boolean>>,
    discoveryIsLoadingMore: {
      trending: false,
      weekly: false,
      search: false,
      ...overrides.discoveryIsLoadingMore,
    } as Partial<Record<DiscoveryChannelId, boolean>>,
    discoveryError: {
      trending: null,
      weekly: null,
      search: null,
    } as Partial<Record<DiscoveryChannelId, string | null>>,
    discoveryLoadMoreError: {
      trending: null,
      weekly: null,
      search: null,
    } as Partial<Record<DiscoveryChannelId, string | null>>,
    discoveryHydrationState: {},
    selectedDiscoveryChannel: overrides.selectedDiscoveryChannel ?? ('search' as const),
    setSelectedDiscoveryChannel: vi.fn(),
    analysisProgress: { current: 0, total: 0 },
    discoveryPlatform: overrides.discoveryPlatform ?? ('All' as const),
    setDiscoveryPlatform: mocks.setDiscoveryPlatform,
    discoveryLanguage: 'All',
    setDiscoveryLanguage: vi.fn(),
    discoverySortBy: 'BestMatch',
    setDiscoverySortBy: vi.fn(),
    discoverySortOrder: 'Descending',
    setDiscoverySortOrder: vi.fn(),
    discoverySearchQuery: overrides.discoverySearchQuery ?? '',
    setDiscoverySearchQuery: vi.fn(),
    discoverySearchMode: overrides.discoverySearchMode ?? 'semantic',
    setDiscoverySearchMode: vi.fn(),
    discoverySearchPhase: null,
    discoverySearchPhaseDetail: null,
    discoverySearchEmptyReason: overrides.discoverySearchEmptyReason ?? null,
    discoverySelectedTopic: null,
    setDiscoverySelectedTopic: vi.fn(),
    discoveryHasMore: { trending: false, weekly: false, search: false } as Partial<
      Record<DiscoveryChannelId, boolean>
    >,
    discoveryNextPage: { trending: 1, weekly: 1, search: 1 } as Partial<
      Record<DiscoveryChannelId, number>
    >,
    discoveryTotalCount: { trending: 0, weekly: 0, search: 0 } as Partial<
      Record<DiscoveryChannelId, number>
    >,
    trendingTimeRange: 'weekly' as const,
    setTrendingTimeRange: vi.fn(),
    weeklyOnlyCollected: overrides.weeklyOnlyCollected ?? false,
    setWeeklyOnlyCollected: mocks.setWeeklyOnlyCollected,
    weeklySyncStatus: null,
    xTweetFollows: [],
    xTweetAuth: null,
    xTweetAuthRevision: 0,
    xTweetSyncStatus: null,
    telegramFollows: [],
    telegramSyncStatus: null,
    t: makeT(language, 'discovery'),
    isAnalyzing: false,
    isAnalysisPaused: false,
    refreshChannel: mocks.refreshChannel,
    handleAnalyzePage: mocks.handleAnalyzePage,
    handleTogglePauseAnalysis: mocks.handleTogglePauseAnalysis,
    handleAbortAnalysis: mocks.handleAbortAnalysis,
    handleAbortSearch: mocks.handleAbortSearch,
    handleAbortChannel: mocks.handleAbortChannel,
  };
};

const renderView = (actionsState: Record<string, unknown>) =>
  render(
    <ActionsContext value={actionsState}>
      <TooltipProvider delayDuration={0}>
        <DiscoveryView />
      </TooltipProvider>
    </ActionsContext>,
  );

describe('DiscoveryView semantic search UX & toolbar consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeState.language = 'zh';
    window.scrollTo = vi.fn();
    Element.prototype.scrollTo = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('collapses disabled sort selects into a focusable AI relevance badge with hover/focus tooltip in semantic mode, and restores selects in keyword mode', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({
        selectedDiscoveryChannel: 'search',
        discoverySearchMode: 'semantic',
      }),
    );

    expect(screen.queryByRole('button', { name: /发现排序字段/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /发现排序顺序/ })).not.toBeInTheDocument();

    const badge = screen.getByTestId('semantic-sort-badge');
    expect(badge).toHaveTextContent('按 AI 相关性排序');
    expect(badge).not.toBeDisabled();

    // Hover triggers tooltip
    await user.hover(badge);
    const hoverTooltip = await screen.findByRole('tooltip');
    expect(hoverTooltip).toHaveTextContent('AI 语义搜索自动按相关性排序，暂不支持手动更改排序方式');

    // Keyboard focus also triggers tooltip
    await user.unhover(badge);
    badge.focus();
    expect(badge).toHaveFocus();
    const focusTooltip = await screen.findByRole('tooltip');
    expect(focusTooltip).toHaveTextContent('AI 语义搜索自动按相关性排序，暂不支持手动更改排序方式');

    // Switching back to keyword mode restores both sort dropdowns
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'search',
          discoverySearchMode: 'keyword',
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    expect(screen.queryByTestId('semantic-sort-badge')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /发现排序字段/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /发现排序顺序/ })).toBeEnabled();
  });

  it('renders dedicated semantic initial empty state, preserves recall/ai_empty states, and falls back to keyword copy when appropriate', () => {
    const { rerender } = renderView(
      createActionsState({
        selectedDiscoveryChannel: 'search',
        discoverySearchMode: 'semantic',
        discoverySearchQuery: '',
        discoverySearchEmptyReason: null,
      }),
    );

    expect(screen.getByText('AI 语义搜索')).toBeInTheDocument();
    expect(
      screen.getByText('用自然语言描述你想找的工具或场景，AI 将结合全网代码为你筛选 GitHub 仓库'),
    ).toBeInTheDocument();
    expect(screen.queryByText('输入关键字搜索 GitHub 仓库')).not.toBeInTheDocument();

    // Semantic search with ai_empty reason
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'search',
          discoverySearchMode: 'semantic',
          discoverySearchQuery: 'markdown cli',
          discoverySearchEmptyReason: 'ai_empty',
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );
    expect(screen.getByText('AI 未找到相关仓库，可换个说法或补充技术关键词')).toBeInTheDocument();

    // Semantic search with recall empty reason
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'search',
          discoverySearchMode: 'semantic',
          discoverySearchQuery: 'markdown cli',
          discoverySearchEmptyReason: 'recall',
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );
    expect(
      screen.getByText('全网代码中未匹配到相关仓库，试试更具体的技术关键词'),
    ).toBeInTheDocument();

    // Semantic mode that fell back to keyword search (non-empty query, null reason)
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'search',
          discoverySearchMode: 'semantic',
          discoverySearchQuery: 'markdown cli',
          discoverySearchEmptyReason: null,
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );
    expect(screen.getByText('输入关键字搜索 GitHub 仓库')).toBeInTheDocument();

    // Keyword mode initial empty state
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'search',
          discoverySearchMode: 'keyword',
          discoverySearchQuery: '',
          discoverySearchEmptyReason: null,
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );
    expect(screen.getByText('输入关键字搜索 GitHub 仓库')).toBeInTheDocument();
  });

  it('renders only a single danger stop button in the search bar while search is loading and hides the header stop-refresh button', async () => {
    const user = userEvent.setup();
    renderView(
      createActionsState({
        selectedDiscoveryChannel: 'search',
        discoverySearchMode: 'semantic',
        discoveryIsLoading: { search: true },
      }),
    );

    // Header stop-refresh button must NOT exist in search channel
    expect(screen.queryByRole('button', { name: '停止刷新' })).not.toBeInTheDocument();

    // Only a single stop button exists in the search bar with danger styling and Square icon
    const stopButtons = screen.getAllByRole('button', { name: /停止/ });
    expect(stopButtons).toHaveLength(1);
    const stopSearchBtn = stopButtons[0];
    expect(stopSearchBtn).toHaveAccessibleName('停止搜索');
    expect(stopSearchBtn).toHaveAttribute('data-ui-variant', 'danger');
    expect(stopSearchBtn.querySelector('svg.lucide-square')).not.toBeNull();

    await user.click(stopSearchBtn);
    expect(mocks.handleAbortSearch).toHaveBeenCalledTimes(1);
  });

  it('unifies weeklyOnlyCollected and hideStarred toolbar filter toggles with identical rounded-md geometry, accent active styling, and aria-pressed semantics', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({
        selectedDiscoveryChannel: 'weekly',
        weeklyOnlyCollected: false,
      }),
    );

    const weeklyToggle = screen.getByRole('button', { name: '周刊收录' });
    const hideStarredToggle = screen.getByRole('button', { name: '隐藏已收藏' });

    expect(weeklyToggle).toHaveAttribute('aria-pressed', 'false');
    expect(hideStarredToggle).toHaveAttribute('aria-pressed', 'false');
    expect(weeklyToggle).toHaveClass('h-control', 'rounded-md');
    expect(hideStarredToggle).toHaveClass('h-control', 'rounded-md');
    expect(weeklyToggle).not.toHaveClass('rounded-full');

    // Activate hideStarred locally and weeklyOnlyCollected via props
    await user.click(hideStarredToggle);
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'weekly',
          weeklyOnlyCollected: true,
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    const activeWeekly = screen.getByRole('button', { name: '周刊收录' });
    const activeHideStarred = screen.getByRole('button', { name: '隐藏已收藏' });

    expect(activeWeekly).toHaveAttribute('aria-pressed', 'true');
    expect(activeHideStarred).toHaveAttribute('aria-pressed', 'true');

    for (const toggle of [activeWeekly, activeHideStarred]) {
      expect(toggle).toHaveClass(
        'h-control',
        'rounded-md',
        'border-(--accent-tint-strong)',
        'bg-accent-tint',
        'text-accent-text',
      );
    }
  });
});

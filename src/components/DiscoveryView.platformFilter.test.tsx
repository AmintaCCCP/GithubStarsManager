import { createContext, useContext } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  DiscoverySidebar: ({ onRefreshAll }: { onRefreshAll?: () => void }) => (
    <div data-testid="discovery-sidebar">
      <button type="button" onClick={() => onRefreshAll?.()}>
        refresh-all-mock
      </button>
    </div>
  ),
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
    id: 'hot-release',
    name: '热门发布',
    nameEn: 'Hot Release',
    icon: 'rocket',
    description: '',
    enabled: true,
  },
  {
    id: 'most-popular',
    name: '最受欢迎',
    nameEn: 'Most Popular',
    icon: 'star',
    description: '',
    enabled: true,
  },
  {
    id: 'topic',
    name: '主题探索',
    nameEn: 'Topic',
    icon: 'tag',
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

const makeRepo = (
  id: number,
  channel: DiscoveryChannelId,
  platform: DiscoveryPlatform = 'All',
): DiscoveryRepo => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: `desc ${id}`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 100 + id,
  forks_count: 10,
  forks: 10,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: { login: 'owner', avatar_url: '' },
  topics: [],
  rank: 1,
  channel,
  platform,
});

const createActionsState = (
  overrides: Partial<{
    language: AppLanguage;
    selectedDiscoveryChannel: DiscoveryChannelId;
    discoveryPlatform: DiscoveryPlatform;
    weeklyOnlyCollected: boolean;
    discoveryRepos: Partial<Record<DiscoveryChannelId, DiscoveryRepo[]>>;
    discoveryIsLoading: Partial<Record<DiscoveryChannelId, boolean>>;
    discoverySearchMode: 'keyword' | 'semantic';
    discoverySearchQuery: string;
    trendingTimeRange: 'daily' | 'weekly' | 'monthly';
  }> = {},
) => {
  const language = overrides.language ?? 'zh';
  return {
    githubToken: 'token',
    language,
    discoveryChannels: defaultChannels,
    discoveryRepos: {
      trending: [],
      'hot-release': [],
      'most-popular': [],
      topic: [],
      weekly: [],
      search: [],
      ...overrides.discoveryRepos,
    } as Partial<Record<DiscoveryChannelId, DiscoveryRepo[]>>,
    discoveryLastRefresh: {
      trending: null,
      'hot-release': null,
      'most-popular': null,
      topic: null,
      weekly: null,
      search: null,
    } as Partial<Record<DiscoveryChannelId, string | null>>,
    discoveryIsLoading: {
      trending: false,
      'hot-release': false,
      'most-popular': false,
      topic: false,
      weekly: false,
      search: false,
      ...overrides.discoveryIsLoading,
    } as Partial<Record<DiscoveryChannelId, boolean>>,
    discoveryIsLoadingMore: {
      trending: false,
      'hot-release': false,
      'most-popular': false,
      topic: false,
      weekly: false,
      search: false,
    } as Partial<Record<DiscoveryChannelId, boolean>>,
    discoveryError: {
      trending: null,
      'hot-release': null,
      'most-popular': null,
      topic: null,
      weekly: null,
      search: null,
    } as Partial<Record<DiscoveryChannelId, string | null>>,
    discoveryLoadMoreError: {
      trending: null,
      'hot-release': null,
      'most-popular': null,
      topic: null,
      weekly: null,
      search: null,
    } as Partial<Record<DiscoveryChannelId, string | null>>,
    discoveryHydrationState: {},
    selectedDiscoveryChannel: overrides.selectedDiscoveryChannel ?? ('trending' as const),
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
    discoverySearchMode: overrides.discoverySearchMode ?? 'keyword',
    setDiscoverySearchMode: vi.fn(),
    discoverySearchPhase: null,
    discoverySearchPhaseDetail: null,
    discoverySearchEmptyReason: null,
    discoverySelectedTopic: null,
    setDiscoverySelectedTopic: vi.fn(),
    discoveryHasMore: { trending: false, weekly: false } as Partial<
      Record<DiscoveryChannelId, boolean>
    >,
    discoveryNextPage: { trending: 1, weekly: 1 } as Partial<Record<DiscoveryChannelId, number>>,
    discoveryTotalCount: { trending: 0, weekly: 0 } as Partial<Record<DiscoveryChannelId, number>>,
    trendingTimeRange: overrides.trendingTimeRange ?? 'weekly',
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

describe('DiscoveryView platform filter & toolbar accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeState.language = 'zh';
    window.scrollTo = vi.fn();
    Element.prototype.scrollTo = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('always renders the platform label without hidden/xl:inline and provides a descriptive title tooltip in default All state', () => {
    renderView(createActionsState({ language: 'zh', discoveryPlatform: 'All' }));

    const trigger = screen.getByRole('button', { name: '平台筛选：全部平台' });
    expect(trigger).toHaveAttribute('title', '平台筛选：全部平台');
    expect(trigger).not.toHaveAttribute('data-active');
    expect(trigger).not.toHaveClass('bg-accent-tint', 'border-(--accent-tint-strong)');

    const labelSpan = trigger.querySelector('span');
    expect(labelSpan).toHaveTextContent('全部平台');
    expect(labelSpan).not.toHaveClass('hidden');
    expect(labelSpan).not.toHaveClass('xl:inline');

    expect(trigger.querySelector('svg.lucide-funnel')).not.toBeNull();
  });

  it('switches to platform icon, accent highlight styles, and updated title when a specific platform is active, then restores default on All', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({ language: 'zh', discoveryPlatform: 'All' }),
    );

    const initialTrigger = screen.getByRole('button', { name: '平台筛选：全部平台' });
    await user.click(initialTrigger);
    await user.click(await screen.findByRole('menuitemradio', { name: /macOS/ }));
    expect(mocks.setDiscoveryPlatform).toHaveBeenCalledWith('Macos');

    rerender(
      <ActionsContext value={createActionsState({ language: 'zh', discoveryPlatform: 'Macos' })}>
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    const activeTrigger = screen.getByRole('button', { name: '平台筛选：macOS' });
    expect(activeTrigger).toHaveAttribute('title', '平台筛选：macOS');
    expect(activeTrigger).toHaveAttribute('data-active', 'true');
    expect(activeTrigger).toHaveClass(
      'border',
      'border-(--accent-tint-strong)',
      'bg-accent-tint',
      'text-accent-text',
    );
    expect(activeTrigger.querySelector('span')).toHaveTextContent('macOS');
    expect(activeTrigger.querySelector('svg.lucide-funnel')).toBeNull();
    expect(activeTrigger.querySelectorAll('svg')).toHaveLength(2);

    rerender(
      <ActionsContext value={createActionsState({ language: 'zh', discoveryPlatform: 'All' })}>
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    const resetTrigger = screen.getByRole('button', { name: '平台筛选：全部平台' });
    expect(resetTrigger).not.toHaveAttribute('data-active');
    expect(resetTrigger).not.toHaveClass('bg-accent-tint', 'border-(--accent-tint-strong)');
    expect(resetTrigger.querySelector('svg.lucide-funnel')).not.toBeNull();
  });

  it('provides focus-visible rings on native toolbar buttons and accurate clear-local-filter aria-label', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({ language: 'zh', selectedDiscoveryChannel: 'trending' }),
    );

    const hideStarredBtn = screen.getByRole('button', { name: '隐藏已收藏' });
    expect(hideStarredBtn).toHaveClass(
      'focus-visible:outline-none',
      'focus-visible:ring-2',
      'focus-visible:ring-ring',
    );

    const filterInput = screen.getByRole('textbox', { name: '筛选当前已加载仓库' });
    await user.type(filterInput, 'react');

    expect(screen.queryByRole('button', { name: '关闭' })).not.toBeInTheDocument();
    const clearBtn = screen.getByRole('button', { name: '清除本地筛选' });
    expect(clearBtn).toHaveAttribute('title', '清除本地筛选');
    expect(clearBtn).toHaveClass(
      'focus-visible:outline-none',
      'focus-visible:ring-2',
      'focus-visible:ring-ring',
    );

    await user.click(clearBtn);
    expect(filterInput).toHaveValue('');

    rerender(
      <ActionsContext
        value={createActionsState({ language: 'zh', selectedDiscoveryChannel: 'weekly' })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    const weeklyBtn = screen.getByRole('button', { name: '周刊收录' });
    expect(weeklyBtn).toHaveClass(
      'focus-visible:outline-none',
      'focus-visible:ring-2',
      'focus-visible:ring-ring',
    );
  });

  it('calibrates --breakpoint-xl in src/styles/theme.css to 1280px', () => {
    const themeCss = readFileSync(resolve(process.cwd(), 'src/styles/theme.css'), 'utf8');
    expect(themeCss).toMatch(/--breakpoint-xl:\s*1280px;/);
  });

  it.each(['trending', 'hot-release', 'most-popular'] as const)(
    'automatically refreshes %s channel when discoveryPlatform changes',
    (channelId) => {
      const cached = [makeRepo(1, channelId, 'All')];
      const { rerender } = renderView(
        createActionsState({
          selectedDiscoveryChannel: channelId,
          discoveryPlatform: 'All',
          discoveryRepos: { [channelId]: cached },
        }),
      );

      // Initial cached repos match current platform ('All') so no redundant mount fetch
      expect(mocks.refreshChannel).not.toHaveBeenCalled();

      rerender(
        <ActionsContext
          value={createActionsState({
            selectedDiscoveryChannel: channelId,
            discoveryPlatform: 'Macos',
            discoveryRepos: { [channelId]: cached },
          })}
        >
          <TooltipProvider delayDuration={0}>
            <DiscoveryView />
          </TooltipProvider>
        </ActionsContext>,
      );

      expect(mocks.refreshChannel).toHaveBeenCalledTimes(1);
      expect(mocks.refreshChannel).toHaveBeenCalledWith(channelId, 1, false);
    },
  );

  it('invalidates cached ranking channel when returning after changing platform on another channel', () => {
    const hotReleaseAllRepos = [makeRepo(10, 'hot-release', 'All')];
    const topicWindowsRepos = [makeRepo(20, 'topic', 'Windows')];

    const { rerender } = renderView(
      createActionsState({
        selectedDiscoveryChannel: 'hot-release',
        discoveryPlatform: 'All',
        discoveryRepos: { 'hot-release': hotReleaseAllRepos },
      }),
    );
    expect(mocks.refreshChannel).not.toHaveBeenCalled();

    // Switch to topic and change platform to Windows
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'topic',
          discoveryPlatform: 'Windows',
          discoveryRepos: {
            'hot-release': hotReleaseAllRepos,
            topic: topicWindowsRepos,
          },
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );
    expect(mocks.refreshChannel).not.toHaveBeenCalled();

    // Return to hot-release: cached list is still 'All' while active platform is 'Windows'
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'hot-release',
          discoveryPlatform: 'Windows',
          discoveryRepos: {
            'hot-release': hotReleaseAllRepos,
            topic: topicWindowsRepos,
          },
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    expect(mocks.refreshChannel).toHaveBeenCalledTimes(1);
    expect(mocks.refreshChannel).toHaveBeenCalledWith('hot-release', 1, false);
  });

  it('shows list refreshing status feedback while reloading a populated channel', () => {
    renderView(
      createActionsState({
        selectedDiscoveryChannel: 'trending',
        discoveryPlatform: 'Macos',
        discoveryRepos: { trending: [makeRepo(1, 'trending', 'All')] },
        discoveryIsLoading: { trending: true },
      }),
    );

    const status = screen.getByTestId('discovery-list-refreshing');
    expect(status).toHaveTextContent('正在获取数据…');
    expect(screen.getByTestId('repo-card-1').closest('.app-discovery-list')).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('refreshes the active ranking channel when a filter changes after an in-flight refreshAll settles', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({
        selectedDiscoveryChannel: 'weekly',
        discoveryPlatform: 'All',
        trendingTimeRange: 'weekly',
      }),
    );
    mocks.refreshChannel.mockClear();

    await user.click(screen.getByRole('button', { name: 'refresh-all-mock' }));
    expect(mocks.refreshChannel).toHaveBeenCalledWith('trending', 1, false);
    mocks.refreshChannel.mockClear();

    // Switch to trending while the refreshAll request for it is still in flight.
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'trending',
          discoveryPlatform: 'All',
          trendingTimeRange: 'weekly',
          discoveryIsLoading: { trending: true },
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );
    expect(mocks.refreshChannel).not.toHaveBeenCalled();

    // The in-flight request settles with weekly data.
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'trending',
          discoveryPlatform: 'All',
          trendingTimeRange: 'weekly',
          discoveryRepos: { trending: [makeRepo(1, 'trending', 'All')] },
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    // Switching the time range must invalidate the weekly data instead of reusing it.
    rerender(
      <ActionsContext
        value={createActionsState({
          selectedDiscoveryChannel: 'trending',
          discoveryPlatform: 'All',
          trendingTimeRange: 'daily',
          discoveryRepos: { trending: [makeRepo(1, 'trending', 'All')] },
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    expect(mocks.refreshChannel).toHaveBeenCalledTimes(1);
    expect(mocks.refreshChannel).toHaveBeenCalledWith('trending', 1, false);
  });

  it('disables PlatformFilter with tooltip in search semantic mode, skips redundant search on platform change, and re-enables in keyword mode', async () => {
    const user = userEvent.setup();
    const { rerender } = renderView(
      createActionsState({
        language: 'zh',
        selectedDiscoveryChannel: 'search',
        discoverySearchMode: 'semantic',
        discoverySearchQuery: 'markdown note cli',
        discoveryPlatform: 'Macos',
      }),
    );

    // Initial semantic search triggers once
    expect(mocks.refreshChannel).toHaveBeenCalledTimes(1);
    expect(mocks.refreshChannel).toHaveBeenCalledWith('search', 1, false);

    const disabledTrigger = screen.getByRole('button', { name: '平台筛选：macOS' });
    expect(disabledTrigger).not.toBeDisabled();
    expect(disabledTrigger).toHaveAttribute('aria-disabled', 'true');
    expect(disabledTrigger).not.toHaveAttribute('data-active');

    await user.hover(disabledTrigger);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('AI 语义搜索默认跨平台检索，暂不支持按平台筛选');

    // Keyboard focus also opens the disabled reason tooltip and Enter/Space do not open any menu
    await user.unhover(disabledTrigger);
    disabledTrigger.focus();
    expect(disabledTrigger).toHaveFocus();
    const focusTooltip = await screen.findByRole('tooltip');
    expect(focusTooltip).toHaveTextContent('AI 语义搜索默认跨平台检索，暂不支持按平台筛选');
    await user.keyboard('{Enter} ');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(mocks.setDiscoveryPlatform).not.toHaveBeenCalled();

    // Changing platform while in semantic mode must NOT re-trigger search
    rerender(
      <ActionsContext
        value={createActionsState({
          language: 'zh',
          selectedDiscoveryChannel: 'search',
          discoverySearchMode: 'semantic',
          discoverySearchQuery: 'markdown note cli',
          discoveryPlatform: 'Linux',
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );
    expect(mocks.refreshChannel).toHaveBeenCalledTimes(1);

    // Switching back to keyword mode re-enables PlatformFilter and searches with current platform
    rerender(
      <ActionsContext
        value={createActionsState({
          language: 'zh',
          selectedDiscoveryChannel: 'search',
          discoverySearchMode: 'keyword',
          discoverySearchQuery: 'markdown note cli',
          discoveryPlatform: 'Linux',
        })}
      >
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </ActionsContext>,
    );

    const enabledTrigger = screen.getByRole('button', { name: '平台筛选：Linux' });
    expect(enabledTrigger).not.toBeDisabled();
    expect(enabledTrigger).toHaveAttribute('data-active', 'true');
    expect(mocks.refreshChannel).toHaveBeenCalledTimes(2);
    expect(mocks.refreshChannel).toHaveBeenLastCalledWith('search', 1, false);
  });
});

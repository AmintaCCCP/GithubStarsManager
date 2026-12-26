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
];

const createActionsState = (
  overrides: Partial<{
    language: AppLanguage;
    selectedDiscoveryChannel: DiscoveryChannelId;
    discoveryPlatform: DiscoveryPlatform;
    weeklyOnlyCollected: boolean;
  }> = {},
) => {
  const language = overrides.language ?? 'zh';
  return {
    githubToken: 'token',
    language,
    discoveryChannels: defaultChannels,
    discoveryRepos: { trending: [], weekly: [] } as Partial<
      Record<DiscoveryChannelId, DiscoveryRepo[]>
    >,
    discoveryLastRefresh: { trending: null, weekly: null } as Partial<
      Record<DiscoveryChannelId, string | null>
    >,
    discoveryIsLoading: { trending: false, weekly: false } as Partial<
      Record<DiscoveryChannelId, boolean>
    >,
    discoveryIsLoadingMore: { trending: false, weekly: false } as Partial<
      Record<DiscoveryChannelId, boolean>
    >,
    discoveryError: { trending: null, weekly: null } as Partial<
      Record<DiscoveryChannelId, string | null>
    >,
    discoveryLoadMoreError: { trending: null, weekly: null } as Partial<
      Record<DiscoveryChannelId, string | null>
    >,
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
    discoverySearchQuery: '',
    setDiscoverySearchQuery: vi.fn(),
    discoverySearchMode: 'keyword',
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
    trendingTimeRange: 'weekly',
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
});

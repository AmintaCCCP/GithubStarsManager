import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscoveryView } from './DiscoveryView';
import { TooltipProvider } from './ui/tooltip';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { useT } from '../i18n/useT';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

const createDiscoveryActionsReturn = (t: ReturnType<typeof useT>) => ({
  githubToken: 'token',
  language: 'zh' as const,
  discoveryChannels: [
    {
      id: 'hot-release' as const,
      name: '热门发布',
      nameEn: 'Hot Release',
      icon: 'rocket' as const,
      description: '',
      descriptionEn: '',
      enabled: true,
    },
    {
      id: 'trending' as const,
      name: '趋势榜',
      nameEn: 'Trending',
      icon: 'trending' as const,
      description: '',
      descriptionEn: '',
      enabled: true,
    },
  ],
  discoveryRepos: { 'hot-release': [], trending: [] },
  discoveryLastRefresh: { 'hot-release': null, trending: null },
  discoveryIsLoading: { 'hot-release': false, trending: false },
  discoveryIsLoadingMore: { 'hot-release': false, trending: false },
  discoveryLoadMoreError: { 'hot-release': null, trending: null },
  selectedDiscoveryChannel: 'hot-release' as const,
  setSelectedDiscoveryChannel: vi.fn(),
  analysisProgress: { current: 0, total: 0 },
  discoveryPlatform: 'all' as const,
  setDiscoveryPlatform: vi.fn(),
  discoveryLanguage: '' as const,
  setDiscoveryLanguage: vi.fn(),
  discoverySortBy: 'stars' as const,
  setDiscoverySortBy: vi.fn(),
  discoverySortOrder: 'desc' as const,
  setDiscoverySortOrder: vi.fn(),
  discoverySearchQuery: '',
  setDiscoverySearchQuery: vi.fn(),
  discoverySearchMode: 'semantic' as const,
  setDiscoverySearchMode: vi.fn(),
  discoverySearchPhase: 'idle' as const,
  discoverySearchPhaseDetail: null,
  discoverySearchEmptyReason: null,
  discoverySelectedTopic: 'ai' as const,
  setDiscoverySelectedTopic: vi.fn(),
  discoveryHasMore: { 'hot-release': false, trending: false },
  discoveryNextPage: { 'hot-release': 1, trending: 1 },
  discoveryTotalCount: { 'hot-release': 0, trending: 0 },
  trendingTimeRange: 'daily' as const,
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
  t,
  isAnalyzing: false,
  refreshChannel: vi.fn(),
  handleAnalyzePage: vi.fn(),
  handleAbortAnalysis: vi.fn(),
  handleAbortSearch: vi.fn(),
});

vi.mock('../features/discovery/hooks/useDiscoveryActions', () => ({
  buildDiscoverySearchKey: () => 'key',
  getLastSettledSearchKey: () => null,
  useDiscoveryActions: () => {
    const t = useT('discovery');
    return createDiscoveryActionsReturn(t);
  },
}));

vi.mock('../hooks/useWebScrapeSupport', () => ({
  useWebScrapeSupport: () => ({ supported: true, settled: true }),
}));

vi.mock('../features/discovery/hooks/useTrendingSnapshotCapture', () => ({
  useTrendingSnapshotCapture: () => undefined,
}));

vi.mock('./DiscoverySidebar', () => ({
  DiscoverySidebar: () => <div data-testid="discovery-sidebar" />,
}));

vi.mock('./DiscoveryChannelMenu', () => ({
  DiscoveryChannelMenu: () => <div data-testid="discovery-channel-menu" />,
}));

vi.mock('./SubscriptionRepoCard', () => ({
  SubscriptionRepoCard: () => <div data-testid="subscription-repo-card" />,
}));

vi.mock('./CodeSearchView', () => ({
  CodeSearchView: () => <div data-testid="code-search-view" />,
}));

vi.mock('./XTweetSettingsModal', () => ({
  XTweetSettingsModal: () => null,
}));

vi.mock('./TelegramSettingsModal', () => ({
  TelegramSettingsModal: () => null,
}));

const createStoreState = () => ({
  language: 'zh' as const,
  githubToken: 'token',
  toggleDiscoveryChannel: vi.fn(),
  readmeModalOpen: false,
  themeTokens: { animation: { reduceMotion: false } },
  discoveryRepos: { 'hot-release': [], trending: [] },
  discoveryIsLoading: { 'hot-release': false, trending: false },
});

const mockUseAppStore = vi.mocked(useAppStore);

describe('DiscoveryView refresh tooltip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLElement.prototype.scrollTo = vi.fn();
    window.scrollTo = vi.fn();
    const state = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof state }).getState = () => state;
  });

  it('shows a single Radix Tooltip with refresh label and hot-release note without native title', async () => {
    const user = userEvent.setup();
    render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <DiscoveryView />
        </TooltipProvider>
      </DialogProvider>,
    );

    const refreshButton = screen.getByRole('button', { name: '刷新' });
    expect(refreshButton).not.toHaveAttribute('title');

    await user.hover(refreshButton.parentElement as HTMLElement);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('刷新');
    expect(tooltip).toHaveTextContent('每次刷新都能看到不一样的内容');
  });
});

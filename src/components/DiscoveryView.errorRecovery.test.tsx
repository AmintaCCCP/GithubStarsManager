import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveryChannel, DiscoveryChannelId, DiscoveryRepo } from '../types';
import { makeT } from '../i18n/useT';
import { DiscoveryView } from './DiscoveryView';
import { TooltipProvider } from './ui/tooltip';
import { useFollowingRadarPrefs } from '../features/discovery/hooks/useFollowingRadarPrefs';

const mockRefreshChannel = vi.fn();
const mockUseDiscoveryActions = vi.fn();

vi.mock('../store/useAppStore', async () => await vi.importActual('../store/useAppStore'));

vi.mock('../features/discovery/hooks/useDiscoveryActions', () => ({
  buildDiscoverySearchKey: () => 'key',
  getLastSettledSearchKey: () => null,
  useDiscoveryActions: () => mockUseDiscoveryActions(),
}));

vi.mock('../hooks/useWebScrapeSupport', () => ({
  useWebScrapeSupport: () => ({ supported: false, settled: true }),
}));

vi.mock('../features/discovery/hooks/useTrendingSnapshotCapture', () => ({
  useTrendingSnapshotCapture: () => {},
}));

vi.mock('../features/discovery/components/TrendingHistoryPanel', () => ({
  TrendingHistoryPanel: () => null,
}));

vi.mock('../features/discovery/hooks/useDiscoveryRepoActions', () => ({
  useDiscoveryRepoActions: () => ({
    analyze: vi.fn(),
    star: vi.fn(),
    executeUnstar: vi.fn(),
    isAnalyzing: false,
    isStarring: false,
    isStarred: false,
    isArchived: false,
  }),
}));

vi.mock('./ReadmeModal', () => ({ ReadmeModal: () => null }));
vi.mock('./ScrollToBottom', () => ({ ScrollToBottom: () => null }));
vi.mock('./XTweetSettingsModal', () => ({ XTweetSettingsModal: () => null }));
vi.mock('./TelegramSettingsModal', () => ({ TelegramSettingsModal: () => null }));
vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
  useOptionalDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
}));

const weeklyChannels: DiscoveryChannel[] = [
  { id: 'weekly', name: '周刊', nameEn: 'Weekly', icon: 'weekly', description: '', enabled: true },
];

describe('DiscoveryView inline error recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollTo = vi.fn();
    mockUseDiscoveryActions.mockReturnValue({
      githubToken: 'token',
      language: 'en',
      discoveryChannels: weeklyChannels,
      discoveryRepos: { weekly: [] } as unknown as Record<DiscoveryChannelId, DiscoveryRepo[]>,
      discoveryLastRefresh: { weekly: null } as unknown as Record<
        DiscoveryChannelId,
        string | null
      >,
      discoveryIsLoading: { weekly: false } as unknown as Record<DiscoveryChannelId, boolean>,
      discoveryIsLoadingMore: { weekly: false } as unknown as Record<DiscoveryChannelId, boolean>,
      discoveryError: {
        weekly: 'The request timed out. Please try again later.',
      } as unknown as Record<DiscoveryChannelId, string | null>,
      discoveryLoadMoreError: { weekly: null } as unknown as Record<
        DiscoveryChannelId,
        string | null
      >,
      discoveryHydrationState: {},
      selectedDiscoveryChannel: 'weekly' as DiscoveryChannelId,
      setSelectedDiscoveryChannel: vi.fn(),
      setDiscoveryScrollPosition: vi.fn(),
      analysisProgress: { current: 0, total: 0 },
      discoveryPlatform: 'All',
      setDiscoveryPlatform: vi.fn(),
      discoveryLanguage: 'All',
      setDiscoveryLanguage: vi.fn(),
      discoverySortBy: 'BestMatch',
      setDiscoverySortBy: vi.fn(),
      discoverySortOrder: 'Descending',
      setDiscoverySortOrder: vi.fn(),
      discoveryTimeRange: 'Daily',
      setDiscoveryTimeRange: vi.fn(),
      discoveryMinStars: 0,
      setDiscoveryMinStars: vi.fn(),
      discoveryTrendingMode: 'weekly',
      setDiscoveryTrendingMode: vi.fn(),
      discoverySearchQuery: '',
      setDiscoverySearchQuery: vi.fn(),
      discoverySearchMode: 'keyword',
      setDiscoverySearchMode: vi.fn(),
      discoverySearchPhase: null,
      discoverySearchPhaseDetail: null,
      discoverySearchEmptyReason: null,
      discoverySelectedTopic: null,
      setDiscoverySelectedTopic: vi.fn(),
      discoveryHasMore: { weekly: false } as unknown as Record<DiscoveryChannelId, boolean>,
      discoveryNextPage: { weekly: 2 } as unknown as Record<DiscoveryChannelId, number>,
      discoveryTotalCount: { weekly: 0 } as unknown as Record<DiscoveryChannelId, number>,
      trendingTimeRange: 'weekly',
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
      refreshChannel: mockRefreshChannel,
      handleAnalyzePage: vi.fn(),
      handleAbortAnalysis: vi.fn(),
      handleAbortSearch: vi.fn(),
    });
  });

  it('renders InlineErrorState instead of the empty-channel state and retries on click', async () => {
    const user = userEvent.setup();

    render(
      <TooltipProvider>
        <DiscoveryView />
      </TooltipProvider>,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load Ruanyifeng Weekly channel');
    expect(alert).toHaveTextContent('The request timed out. Please try again later.');

    const retryButton = screen.getByRole('button', { name: 'Retry' });
    await user.click(retryButton);
    expect(mockRefreshChannel).toHaveBeenCalledWith('weekly', 1, false);
  });

  it('renders Following Radar partial-scan banner and triggers non-forced continuation on click', async () => {
    const user = userEvent.setup();
    const radarChannels: DiscoveryChannel[] = [
      {
        id: 'following-radar',
        name: '关注雷达',
        nameEn: 'Following Radar',
        icon: 'radar',
        description: '',
        enabled: true,
      },
    ];

    useFollowingRadarPrefs.setState({
      windowDays: 30,
      sortBy: 'resonance',
      followedCount: 86,
      coveredCount: 25,
      syncedAt: '2026-12-28T12:00:00Z',
      budgetExhausted: true,
      stopReason: 'request-budget',
    });

    const baseState = mockUseDiscoveryActions.mock.results[0]?.value ?? mockUseDiscoveryActions();
    mockUseDiscoveryActions.mockReturnValue({
      ...baseState,
      discoveryChannels: radarChannels,
      selectedDiscoveryChannel: 'following-radar' as DiscoveryChannelId,
      discoveryRepos: { 'following-radar': [] } as unknown as Record<
        DiscoveryChannelId,
        DiscoveryRepo[]
      >,
      discoveryError: { 'following-radar': null } as unknown as Record<
        DiscoveryChannelId,
        string | null
      >,
      discoveryIsLoading: { 'following-radar': false } as unknown as Record<
        DiscoveryChannelId,
        boolean
      >,
      discoveryIsLoadingMore: { 'following-radar': false } as unknown as Record<
        DiscoveryChannelId,
        boolean
      >,
      discoveryLoadMoreError: { 'following-radar': null } as unknown as Record<
        DiscoveryChannelId,
        string | null
      >,
      discoveryHasMore: { 'following-radar': false } as unknown as Record<
        DiscoveryChannelId,
        boolean
      >,
      discoveryNextPage: { 'following-radar': 2 } as unknown as Record<DiscoveryChannelId, number>,
      discoveryTotalCount: { 'following-radar': 0 } as unknown as Record<
        DiscoveryChannelId,
        number
      >,
      discoveryLastRefresh: { 'following-radar': '2026-12-28T12:00:00Z' } as unknown as Record<
        DiscoveryChannelId,
        string | null
      >,
    });

    render(
      <TooltipProvider>
        <DiscoveryView />
      </TooltipProvider>,
    );

    const banner = screen.getByTestId('following-radar-partial-banner');
    expect(banner).toHaveTextContent('25');
    expect(banner).toHaveTextContent('86');

    await user.click(screen.getByTestId('following-radar-continue-scan'));
    expect(mockRefreshChannel).toHaveBeenCalledWith('following-radar', 1, false, {
      forceRefresh: false,
    });
  });

  it('renders InlineErrorState for Following Radar when full batch fetch fails', async () => {
    const user = userEvent.setup();
    const radarChannels: DiscoveryChannel[] = [
      {
        id: 'following-radar',
        name: '关注雷达',
        nameEn: 'Following Radar',
        icon: 'radar',
        description: '',
        enabled: true,
      },
    ];

    useFollowingRadarPrefs.getState().resetMeta();

    const baseState = mockUseDiscoveryActions();
    mockUseDiscoveryActions.mockReturnValue({
      ...baseState,
      discoveryChannels: radarChannels,
      selectedDiscoveryChannel: 'following-radar' as DiscoveryChannelId,
      discoveryRepos: { 'following-radar': [] } as unknown as Record<
        DiscoveryChannelId,
        DiscoveryRepo[]
      >,
      discoveryError: {
        'following-radar': 'GitHub API rate limit exceeded (403)',
      } as unknown as Record<DiscoveryChannelId, string | null>,
      discoveryIsLoading: { 'following-radar': false } as unknown as Record<
        DiscoveryChannelId,
        boolean
      >,
      discoveryIsLoadingMore: { 'following-radar': false } as unknown as Record<
        DiscoveryChannelId,
        boolean
      >,
      discoveryLoadMoreError: { 'following-radar': null } as unknown as Record<
        DiscoveryChannelId,
        string | null
      >,
      discoveryHasMore: { 'following-radar': false } as unknown as Record<
        DiscoveryChannelId,
        boolean
      >,
      discoveryNextPage: { 'following-radar': 2 } as unknown as Record<DiscoveryChannelId, number>,
      discoveryTotalCount: { 'following-radar': 0 } as unknown as Record<
        DiscoveryChannelId,
        number
      >,
      discoveryLastRefresh: { 'following-radar': null } as unknown as Record<
        DiscoveryChannelId,
        string | null
      >,
    });

    render(
      <TooltipProvider>
        <DiscoveryView />
      </TooltipProvider>,
    );

    const alert = screen.getByTestId('discovery-channel-error');
    expect(alert).toHaveTextContent('GitHub API rate limit exceeded (403)');

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mockRefreshChannel).toHaveBeenCalledWith('following-radar', 1, false, {
      forceRefresh: true,
    });
  });
});

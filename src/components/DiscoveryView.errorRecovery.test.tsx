import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveryChannel, DiscoveryChannelId, DiscoveryRepo } from '../types';
import { makeT } from '../i18n/useT';
import { DiscoveryView } from './DiscoveryView';
import { TooltipProvider } from './ui/tooltip';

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
});

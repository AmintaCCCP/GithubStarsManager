import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveryChannel, DiscoveryChannelId, DiscoveryRepo } from '../types';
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

vi.mock('./ReadmeModal', () => ({
  ReadmeModal: () => null,
}));

vi.mock('./ScrollToBottom', () => ({
  ScrollToBottom: () => null,
}));

vi.mock('./XTweetSettingsModal', () => ({
  XTweetSettingsModal: () => null,
}));

vi.mock('./TelegramSettingsModal', () => ({
  TelegramSettingsModal: () => null,
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
  useOptionalDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
}));

const makeUnhydratedTrendingRepo = (owner: string, name: string, rank: number): DiscoveryRepo => ({
  id: 0,
  name,
  full_name: `${owner}/${name}`,
  description: null,
  html_url: `https://github.com/${owner}/${name}`,
  stargazers_count: 0,
  forks_count: 0,
  forks: 0,
  language: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-01T00:00:00.000Z',
  owner: { login: owner, avatar_url: `https://github.com/${owner}.png` },
  topics: [],
  rank,
  channel: 'trending',
  platform: 'All',
  metadataHydrated: false,
});

const defaultChannels: DiscoveryChannel[] = [
  {
    id: 'trending',
    name: '趋势',
    nameEn: 'Trending',
    icon: 'trending',
    description: '',
    enabled: true,
  },
];

describe('DiscoveryView degraded Trending state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollTo = vi.fn();
    mockUseDiscoveryActions.mockReturnValue({
      githubToken: 'token',
      language: 'en',
      discoveryChannels: defaultChannels,
      discoveryRepos: {
        trending: [
          makeUnhydratedTrendingRepo('BitterSecurity', 'Decepticon', 1),
          makeUnhydratedTrendingRepo('openai', 'plugins', 2),
          makeUnhydratedTrendingRepo('mksglu', 'context-mode', 3),
        ],
      } as Record<DiscoveryChannelId, DiscoveryRepo[]>,
      discoveryLastRefresh: { trending: new Date().toISOString() } as Record<
        DiscoveryChannelId,
        string | null
      >,
      discoveryIsLoading: { trending: false } as Record<DiscoveryChannelId, boolean>,
      discoveryIsLoadingMore: { trending: false } as Record<DiscoveryChannelId, boolean>,
      discoveryLoadMoreError: { trending: null } as Record<DiscoveryChannelId, string | null>,
      discoveryHydrationState: {
        trending: { status: 'degraded', reason: 'rate-limit' },
      },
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
      t: (key: string) => key,
      isAnalyzing: false,
      refreshChannel: mockRefreshChannel,
      handleAnalyzePage: vi.fn(),
      handleAbortAnalysis: vi.fn(),
      handleAbortSearch: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders multiple id: 0 Trending cards with zero React duplicate-key warnings and a working Retry banner', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <TooltipProvider>
        <DiscoveryView />
      </TooltipProvider>,
    );

    const duplicateKeyCalls = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === 'string' && arg.toLowerCase().includes('same key')),
    );
    expect(duplicateKeyCalls).toHaveLength(0);

    const banner = screen.getByTestId('trending-hydration-banner');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent('discoveryView.hydration-degraded-rate-limit');
    expect(banner.className).toContain('bg-warning-tint');
    expect(banner.className).toContain('border-warning/30');
    expect(banner.className).toContain('text-foreground');
    expect(banner.className).not.toContain('amber-');

    const warningIcon = banner.querySelector('svg[aria-hidden="true"]');
    expect(warningIcon?.getAttribute('class')).toContain('text-warning');
    expect(warningIcon?.getAttribute('class')).not.toContain('amber-');

    const retryButton = screen.getByRole('button', { name: 'discoveryView.retry' });
    expect(retryButton.className).toContain('border-warning/30');
    expect(retryButton.className).toContain('bg-paper');
    expect(retryButton.className).toContain('text-foreground');
    expect(retryButton.className).not.toContain('amber-');

    fireEvent.click(retryButton);
    expect(mockRefreshChannel).toHaveBeenCalledWith('trending', 1, false);
  });

  it('gives duplicate full_name rows distinct keys so React does not report duplicate keys', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const base = mockUseDiscoveryActions() as {
      discoveryRepos: Record<DiscoveryChannelId, DiscoveryRepo[]>;
    } & Record<string, unknown>;
    const first = makeUnhydratedTrendingRepo('openai', 'plugins', 1);
    mockUseDiscoveryActions.mockReturnValue({
      ...base,
      discoveryRepos: {
        ...base.discoveryRepos,
        trending: [first, { ...first, rank: 2 }],
      },
    });

    render(
      <TooltipProvider>
        <DiscoveryView />
      </TooltipProvider>,
    );

    const duplicateKeyCalls = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === 'string' && arg.toLowerCase().includes('same key')),
    );
    expect(duplicateKeyCalls).toHaveLength(0);
    expect(screen.getAllByText('openai/plugins')).toHaveLength(2);
  });
});

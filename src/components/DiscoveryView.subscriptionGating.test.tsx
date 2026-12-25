import { Profiler, createContext, useContext } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveryChannel, DiscoveryChannelId, DiscoveryRepo, Repository } from '../types';
import { makeT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import { DiscoveryView } from './DiscoveryView';
import { TooltipProvider } from './ui/tooltip';

vi.mock('../store/useAppStore', async () => await vi.importActual('../store/useAppStore'));

const KeepAliveContext = createContext(true);

vi.mock('../hooks/useKeepAliveViewActive', () => ({
  useKeepAliveViewActive: () => useContext(KeepAliveContext),
}));

const sampleDiscoveryRepos: DiscoveryRepo[] = [
  {
    id: 1,
    name: 'ai',
    full_name: 'vercel/ai',
    description: 'Build AI apps',
    html_url: 'https://github.com/vercel/ai',
    stargazers_count: 1000,
    forks_count: 50,
    forks: 50,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    pushed_at: '2026-01-03T00:00:00Z',
    owner: { login: 'vercel', avatar_url: 'https://github.com/vercel.png' },
    topics: [],
    rank: 1,
    channel: 'trending',
    platform: 'All',
  },
  {
    id: 2,
    name: 'biome',
    full_name: 'biomejs/biome',
    description: 'Fast formatter',
    html_url: 'https://github.com/biomejs/biome',
    stargazers_count: 2000,
    forks_count: 60,
    forks: 60,
    language: 'Rust',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    pushed_at: '2026-01-03T00:00:00Z',
    owner: { login: 'biomejs', avatar_url: 'https://github.com/biomejs.png' },
    topics: [],
    rank: 2,
    channel: 'trending',
    platform: 'All',
  },
];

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

const stableActionsReturn = {
  githubToken: 'token',
  language: 'en' as const,
  discoveryChannels: defaultChannels,
  discoveryRepos: { trending: sampleDiscoveryRepos } as Record<DiscoveryChannelId, DiscoveryRepo[]>,
  discoveryLastRefresh: { trending: '2026-01-03T00:00:00Z' } as Record<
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
  discoveryPlatform: 'All' as const,
  setDiscoveryPlatform: vi.fn(),
  discoveryLanguage: 'All' as const,
  setDiscoveryLanguage: vi.fn(),
  discoverySortBy: 'BestMatch' as const,
  setDiscoverySortBy: vi.fn(),
  discoverySortOrder: 'Descending' as const,
  setDiscoverySortOrder: vi.fn(),
  discoverySearchQuery: '',
  setDiscoverySearchQuery: vi.fn(),
  discoverySearchMode: 'keyword' as const,
  setDiscoverySearchMode: vi.fn(),
  discoverySearchPhase: null,
  discoverySearchPhaseDetail: null,
  discoverySearchEmptyReason: null,
  discoverySelectedTopic: null,
  setDiscoverySelectedTopic: vi.fn(),
  discoveryHasMore: { trending: false } as Record<DiscoveryChannelId, boolean>,
  discoveryNextPage: { trending: 2 } as Record<DiscoveryChannelId, number>,
  discoveryTotalCount: { trending: 2 } as Record<DiscoveryChannelId, number>,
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
  t: makeT('en', 'discovery'),
  isAnalyzing: false,
  isAnalysisPaused: false,
  aiConfigStatus: { isConfigured: true, reason: null },
  refreshChannel: vi.fn(),
  handleAnalyzePage: vi.fn(),
  handleTogglePauseAnalysis: vi.fn(),
  handleAbortAnalysis: vi.fn(),
  handleAbortSearch: vi.fn(),
  handleAbortChannel: vi.fn(),
};

vi.mock('../features/discovery/hooks/useDiscoveryActions', () => ({
  buildDiscoverySearchKey: () => 'key',
  getLastSettledSearchKey: () => null,
  useDiscoveryActions: () => stableActionsReturn,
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
  DiscoverySidebar: () => null,
}));

vi.mock('./DiscoveryChannelMenu', () => ({
  DiscoveryChannelMenu: () => null,
}));

vi.mock('./SubscriptionRepoCard', () => ({
  SubscriptionRepoCard: ({ repo }: { repo: DiscoveryRepo }) => (
    <div data-testid={`card-${repo.id}`}>{repo.full_name}</div>
  ),
}));

vi.mock('./ReadmeModal', () => ({ ReadmeModal: () => null }));
vi.mock('./ScrollToBottom', () => ({ ScrollToBottom: () => null }));
vi.mock('./XTweetSettingsModal', () => ({ XTweetSettingsModal: () => null }));
vi.mock('./TelegramSettingsModal', () => ({ TelegramSettingsModal: () => null }));
vi.mock('./CodeSearchView', () => ({ CodeSearchView: () => null }));
vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
  useOptionalDialog: () => ({ toast: vi.fn(), toastUndo: vi.fn(), confirm: vi.fn() }),
}));

const makeStarredRepo = (id: number, fullName: string): Repository => ({
  id,
  name: fullName.split('/')[1],
  full_name: fullName,
  description: 'desc',
  html_url: `https://github.com/${fullName}`,
  stargazers_count: 100,
  forks_count: 10,
  forks: 10,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  pushed_at: '2026-01-03T00:00:00Z',
  owner: { login: fullName.split('/')[0], avatar_url: 'https://github.com/owner.png' },
  topics: [],
  ai_summary: 'initial',
  ai_tags: ['tag1'],
});

describe('DiscoveryView keep-alive & hideStarred subscription gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn();
    Element.prototype.scrollTo = vi.fn();
    useAppStore.setState({
      repositories: [makeStarredRepo(1, 'vercel/ai')],
      discoveryRepos: { trending: sampleDiscoveryRepos } as Record<
        DiscoveryChannelId,
        DiscoveryRepo[]
      >,
      discoveryIsLoading: { trending: false } as Record<DiscoveryChannelId, boolean>,
      discoveryError: { trending: null } as Record<DiscoveryChannelId, string | null>,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not re-render on updateRepository or setRepositories when inactive or when hideStarred is false', () => {
    const onRender = vi.fn();
    const { rerender } = render(
      <KeepAliveContext value={true}>
        <TooltipProvider>
          <Profiler id="discovery" onRender={onRender}>
            <DiscoveryView />
          </Profiler>
        </TooltipProvider>
      </KeepAliveContext>,
    );

    const rendersAfterMount = onRender.mock.calls.length;

    // Active, hideStarred = false -> repository mutations must not re-render DiscoveryView
    act(() => {
      useAppStore.getState().updateRepository({
        ...makeStarredRepo(1, 'vercel/ai'),
        ai_summary: 'updated 1',
        ai_tags: ['a'],
      });
      useAppStore
        .getState()
        .setRepositories([makeStarredRepo(1, 'vercel/ai'), makeStarredRepo(2, 'biomejs/biome')]);
    });
    expect(onRender.mock.calls.length).toBe(rendersAfterMount);

    // Enable hideStarred -> hides both repos, then move view to background (inactive)
    fireEvent.click(screen.getByRole('button', { name: 'Hide starred' }));
    expect(screen.queryByTestId('card-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('card-2')).not.toBeInTheDocument();

    rerender(
      <KeepAliveContext value={false}>
        <TooltipProvider>
          <Profiler id="discovery" onRender={onRender}>
            <DiscoveryView />
          </Profiler>
        </TooltipProvider>
      </KeepAliveContext>,
    );
    const rendersWhenInactive = onRender.mock.calls.length;

    // Inactive with hideStarred = true -> mutations must not re-render background DiscoveryView
    act(() => {
      useAppStore.getState().updateRepository({
        ...makeStarredRepo(1, 'vercel/ai'),
        ai_summary: 'background ai update',
      });
      useAppStore.getState().setRepositories([makeStarredRepo(1, 'vercel/ai')]);
    });
    expect(onRender.mock.calls.length).toBe(rendersWhenInactive);

    // Returning to active immediately picks up the background unstar of repo 2
    rerender(
      <KeepAliveContext value={true}>
        <TooltipProvider>
          <Profiler id="discovery" onRender={onRender}>
            <DiscoveryView />
          </Profiler>
        </TooltipProvider>
      </KeepAliveContext>,
    );
    expect(screen.queryByTestId('card-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('card-2')).toBeInTheDocument();
  });

  it('skips re-render on non-identity metadata updates when active and hideStarred is true, but updates immediately on identity changes', () => {
    const onRender = vi.fn();
    render(
      <KeepAliveContext value={true}>
        <TooltipProvider>
          <Profiler id="discovery" onRender={onRender}>
            <DiscoveryView />
          </Profiler>
        </TooltipProvider>
      </KeepAliveContext>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide starred' }));
    expect(screen.queryByTestId('card-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('card-2')).toBeInTheDocument();

    const rendersAfterToggle = onRender.mock.calls.length;

    // Non-identity updates (AI summary, tags, stars) must keep identity projection stable -> zero re-renders
    act(() => {
      useAppStore.getState().updateRepository({
        ...makeStarredRepo(1, 'vercel/ai'),
        ai_summary: 'new AI summary',
        ai_tags: ['ai', 'streaming'],
        stargazers_count: 99999,
      });
    });
    expect(onRender.mock.calls.length).toBe(rendersAfterToggle);

    // Adding repo 2 to starred list changes identity projection -> immediately hides card-2
    act(() => {
      useAppStore
        .getState()
        .setRepositories([makeStarredRepo(1, 'vercel/ai'), makeStarredRepo(2, 'biomejs/biome')]);
    });
    expect(onRender.mock.calls.length).toBeGreaterThan(rendersAfterToggle);
    expect(screen.queryByTestId('card-2')).not.toBeInTheDocument();
  });
});

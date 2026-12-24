import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscoveryView } from './DiscoveryView';
import { TooltipProvider } from './ui/tooltip';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { useT } from '../i18n/useT';
import type { DiscoveryChannelId, SubscriptionRepo } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

const makeRepo = (id: number): SubscriptionRepo => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: `Description ${id}`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 100 + id,
  forks_count: 10,
  forks: 10,
  rank: id,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  pushed_at: '2026-01-02T00:00:00Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://github.com/owner.png',
  },
  topics: [],
  channel: 'trending',
});

let mockSelectedChannel: DiscoveryChannelId = 'trending';
let mockDiscoveryRepos: Record<string, SubscriptionRepo[]> = { trending: [], 'code-search': [] };
let mockDiscoveryTotalCount: Record<string, number> = { trending: 0, 'code-search': 0 };

const createDiscoveryActionsReturn = (t: ReturnType<typeof useT>) => ({
  githubToken: 'token',
  language: 'zh' as const,
  discoveryChannels: [
    {
      id: 'trending' as const,
      name: '趋势榜',
      nameEn: 'Trending',
      icon: 'trending' as const,
      description: '',
      descriptionEn: '',
      enabled: true,
    },
    {
      id: 'code-search' as const,
      name: '代码搜索',
      nameEn: 'Code Search',
      icon: 'code' as const,
      description: '',
      descriptionEn: '',
      enabled: true,
    },
  ],
  discoveryRepos: mockDiscoveryRepos,
  discoveryLastRefresh: { trending: null, 'code-search': null },
  discoveryIsLoading: { trending: false, 'code-search': false },
  discoveryIsLoadingMore: { trending: false, 'code-search': false },
  discoveryLoadMoreError: { trending: null, 'code-search': null },
  selectedDiscoveryChannel: mockSelectedChannel,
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
  discoveryHasMore: { trending: false, 'code-search': false },
  discoveryNextPage: { trending: 1, 'code-search': 1 },
  discoveryTotalCount: mockDiscoveryTotalCount,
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
  SubscriptionRepoCard: ({ repo }: { repo: SubscriptionRepo }) => (
    <div data-testid={`repo-card-${repo.id}`}>{repo.full_name}</div>
  ),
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

const renderDiscoveryView = () =>
  render(
    <DialogProvider>
      <TooltipProvider delayDuration={0}>
        <DiscoveryView />
      </TooltipProvider>
    </DialogProvider>,
  );

const mockUseAppStore = vi.mocked(useAppStore);

describe('DiscoveryView layout and item count consolidation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLElement.prototype.scrollTo = vi.fn();
    window.scrollTo = vi.fn();
    mockSelectedChannel = 'trending';
    mockDiscoveryRepos = { trending: [], 'code-search': [] };
    mockDiscoveryTotalCount = { trending: 0, 'code-search': 0 };

    const state = {
      language: 'zh' as const,
      githubToken: 'token',
      toggleDiscoveryChannel: vi.fn(),
      readmeModalOpen: false,
      themeTokens: { animation: { reduceMotion: false } },
      discoveryRepos: mockDiscoveryRepos,
      discoveryIsLoading: { trending: false, 'code-search': false },
      trendingSnapshots: [],
    };
    mockUseAppStore.mockImplementation(((selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof state }).getState = () => state;
  });

  it('applies gap-0! on workspace content and mt-0! with mb-3 on the discovery toolbar', () => {
    const { container } = renderDiscoveryView();

    const workspaceContent = container.querySelector('.workspace-content.app-workspace-content');
    expect(workspaceContent).not.toBeNull();
    expect(workspaceContent).toHaveClass('flex', 'flex-col', 'gap-0!');

    const toolbar = container.querySelector('.app-page-toolbar.app-discovery-toolbar');
    expect(toolbar).not.toBeNull();
    expect(toolbar).toHaveClass('mt-0!', 'mb-3');
  });

  it('renders a single authoritative item count in the page header when loaded equals total', () => {
    mockDiscoveryRepos = {
      trending: [makeRepo(1), makeRepo(2)],
      'code-search': [],
    };
    mockDiscoveryTotalCount = { trending: 2, 'code-search': 0 };

    const { container } = renderDiscoveryView();

    const metaPill = container.querySelector('.app-workspace-meta-pill');
    expect(metaPill).toHaveTextContent('2 项');
    expect(screen.getAllByText('2 项')).toHaveLength(1);
    expect(container.querySelector('.app-discovery-toolbar')?.textContent).not.toContain('2 项');
  });

  it('renders loaded/total item count in the page header when total exceeds loaded repos', () => {
    mockDiscoveryRepos = {
      trending: [makeRepo(1), makeRepo(2)],
      'code-search': [],
    };
    mockDiscoveryTotalCount = { trending: 25, 'code-search': 0 };

    const { container } = renderDiscoveryView();

    const metaPill = container.querySelector('.app-workspace-meta-pill');
    expect(metaPill).toHaveTextContent('2 项（共 25 项）');
    expect(container.querySelector('.app-discovery-toolbar')?.textContent).not.toContain(
      '2 项（共 25 项）',
    );
  });

  it('omits header meta count and outer toolbar wrapper on the code-search channel', () => {
    mockSelectedChannel = 'code-search';

    const { container } = renderDiscoveryView();

    expect(screen.getByTestId('code-search-view')).toBeInTheDocument();
    expect(container.querySelector('.app-workspace-meta-pill')).toBeNull();
    expect(container.querySelector('.app-discovery-toolbar')).toBeNull();
    expect(container.querySelector('.z-sticky')).toBeNull();
  });
});

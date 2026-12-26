import { act, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const storeState = {
    isAuthenticated: true,
    currentView: 'repositories',
    selectedCategory: 'all',
    theme: 'light',
    themePreset: null,
    themeTokens: null,
    language: 'zh',
    setCurrentView: vi.fn(),
    hasHydrated: true,
    searchResults: [],
    searchFilters: {
      query: '',
      tags: [],
      languages: [],
      platforms: [],
      licenses: [],
      sortBy: 'stars',
      sortOrder: 'desc',
    },
    repositories: [] as Array<Record<string, unknown>>,
    releaseSubscriptions: new Set<number>(),
    githubToken: 'test-token',
    setSelectedCategory: vi.fn(),
    similarView: null,
    exitSimilarCategory: undefined,
    exitSimilarView: vi.fn(),
    starredGists: [],
    customCategories: [],
    hiddenDefaultCategoryIds: [],
    defaultCategoryOverrides: {},
    categoryOrder: [],
    collapsedSidebarCategoryCount: 6,
    categoryMatchMode: 'effective',
    deleteCustomCategory: vi.fn(),
    hideDefaultCategory: vi.fn(),
    showDefaultCategory: vi.fn(),
    updateRepository: vi.fn(),
    isSidebarCollapsed: false,
    toggleDiscoveryChannel: vi.fn(),
    discoveryRepos: {},
    discoveryIsLoading: {},
    assetFilters: [],
  };

  const gistActions = {
    user: { login: 'tamina' },
    gists: [],
    starredGists: [],
    gistSearchFilters: { query: '', sortBy: 'updated', sortOrder: 'desc' },
    gistSearchResults: [],
    selectedGistCategory: 'all',
    setGistSearchFilters: vi.fn(),
    setGistSearchResults: vi.fn(),
    setSelectedGistCategory: vi.fn(),
    setStarredGists: vi.fn(),
    refreshGists: vi.fn(),
    aiSearch: vi.fn(),
    analyzeVisibleGists: vi.fn(),
    fetchGistDetail: vi.fn(),
    submitGist: vi.fn(),
    isRefreshing: false,
    isSearching: false,
    isAnalyzingAll: false,
  };

  const discoveryActions = {
    githubToken: 'test-token',
    language: 'zh',
    discoveryChannels: [
      {
        id: 'trending',
        name: '趋势',
        nameEn: 'Trending',
        icon: 'trending',
        description: '',
        enabled: true,
      },
    ],
    discoveryRepos: {},
    discoveryLastRefresh: {},
    discoveryIsLoading: {},
    discoveryIsLoadingMore: {},
    discoveryLoadMoreError: {},
    selectedDiscoveryChannel: 'trending',
    setSelectedDiscoveryChannel: vi.fn(),
    analysisProgress: { total: 0, processed: 0 },
    discoveryPlatform: 'all',
    setDiscoveryPlatform: vi.fn(),
    discoveryLanguage: 'all',
    setDiscoveryLanguage: vi.fn(),
    discoverySortBy: 'stars',
    setDiscoverySortBy: vi.fn(),
    discoverySortOrder: 'desc',
    setDiscoverySortOrder: vi.fn(),
    discoverySearchQuery: '',
    setDiscoverySearchQuery: vi.fn(),
    discoverySearchMode: 'keyword',
    setDiscoverySearchMode: vi.fn(),
    discoverySearchPhase: 'idle',
    discoverySearchPhaseDetail: '',
    discoverySearchEmptyReason: null,
    discoverySelectedTopic: null,
    setDiscoverySelectedTopic: vi.fn(),
    discoveryHasMore: {},
    discoveryNextPage: {},
    discoveryTotalCount: {},
    trendingTimeRange: 'daily',
    setTrendingTimeRange: vi.fn(),
    weeklyOnlyCollected: false,
    setWeeklyOnlyCollected: vi.fn(),
    weeklySyncStatus: null,
    xTweetFollows: [],
    xTweetAuth: null,
    xTweetAuthRevision: null,
    xTweetSyncStatus: null,
    telegramFollows: [],
    telegramSyncStatus: null,
    t: (key: string) => key,
    isAnalyzing: false,
    refreshChannel: vi.fn(),
    handleAnalyzePage: vi.fn(),
    handleAbortAnalysis: vi.fn(),
    handleAbortSearch: vi.fn(),
  };

  return {
    storeState,
    useAppStore: vi.fn((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState,
    ),
    gistActions,
    discoveryActions,
  };
});

Object.assign(mocks.useAppStore, {
  getState: vi.fn(() => mocks.storeState),
});

vi.mock('./store/useAppStore', () => {
  const categories = [
    { id: 'all', name: '全部分类', icon: '📁', keywords: [] },
    { id: 'cat-ai', name: 'AI 工具', icon: '🤖', keywords: [], isCustom: true },
    { id: 'cat-dev', name: '开发工具', icon: '🛠️', keywords: [], isCustom: true },
  ];
  return {
    useAppStore: mocks.useAppStore,
    getAllCategories: () => categories,
    getOrderedCategories: () => categories,
    sortCategoriesByOrder: (cats: unknown[]) => cats,
  };
});
vi.mock('./services/backendAdapter', () => ({
  backend: { init: vi.fn(), isAvailable: true, syncSettings: vi.fn() },
}));
vi.mock('./services/logger', () => ({
  logger: {
    setLevel: vi.fn(),
    isDebugMode: vi.fn(() => false),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    errorFromError: vi.fn(),
  },
}));
vi.mock('./hooks/useAutoUpdateCheck', () => ({ useAutoUpdateCheck: vi.fn() }));
vi.mock('./services/mcpElectronBridge', () => ({
  startMcpElectronBridge: vi.fn(),
  stopMcpElectronBridge: vi.fn(),
  refreshMcpElectronBridge: vi.fn(),
}));
vi.mock('./services/autoSync', async () => {
  const actual = await vi.importActual<typeof import('./services/autoSync')>('./services/autoSync');
  return {
    ...actual,
    syncFromBackend: vi.fn(),
    startAutoSync: vi.fn(() => vi.fn()),
    stopAutoSync: vi.fn(),
    tryRestoreAuthFromBackend: vi.fn(async () => false),
  };
});
vi.mock('./features/lifecycle/hooks/useBackendLifecycle', () => ({ useBackendLifecycle: vi.fn() }));

vi.mock('./components/LoginScreen', () => ({ LoginScreen: () => null }));
vi.mock('./components/Header', () => ({ Header: () => null }));
vi.mock('./components/SearchBar', () => ({
  SearchBar: () => null,
  RepositoriesHeaderActions: () => null,
}));
vi.mock('./components/RepositoryList', () => ({
  RepositoryList: () => <div data-testid="repositories-view" />,
}));
vi.mock('./components/CategoryEditModal', () => ({
  CategoryEditModal: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="category-edit-modal" /> : null,
}));
vi.mock('./hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), confirm: vi.fn().mockResolvedValue(true) }),
  useOptionalDialog: () => ({ toast: vi.fn(), confirm: vi.fn().mockResolvedValue(true) }),
}));
vi.mock('./features/repositories/hooks/useCategorySyncActions', () => ({
  useCategorySyncActions: () => ({ forceSyncToBackend: vi.fn().mockResolvedValue(undefined) }),
}));

vi.mock('./features/releases/hooks/useReleaseTimelineActions', async () => {
  const { defaultReleaseSourceSettings } = await import('./types');
  return {
    useReleaseTimelineActions: () => ({
      releases: [],
      repositories: [],
      releaseSubscriptions: new Set<number>(),
      releaseSourceSettings: defaultReleaseSourceSettings,
      readReleases: new Set<number>(),
      language: 'zh',
      assetFilters: [],
      markReleaseAsRead: vi.fn(),
      markAssetAsRead: vi.fn(),
      releaseViewMode: 'list',
      releaseSelectedFilters: [],
      releaseSearchQuery: '',
      releaseExpandedRepositories: new Set<number>(),
      releaseIsRefreshing: false,
      setReleaseViewMode: vi.fn(),
      toggleReleaseSelectedFilter: vi.fn(),
      clearReleaseSelectedFilters: vi.fn(),
      setReleaseSearchQuery: vi.fn(),
      toggleReleaseExpandedRepository: vi.fn(),
      includePreRelease: false,
      setIncludePreRelease: vi.fn(),
      releaseShowMode: 'all',
      setReleaseShowMode: vi.fn(),
      releaseLatestMode: 'all',
      setReleaseLatestMode: vi.fn(),
      lastRefreshTime: null,
      isMarkingAllRead: false,
      monitorConfig: {
        enabled: false,
        intervalMinutes: 30,
        desktopNotificationEnabled: true,
        aggregateSummary: true,
        quietHours: { enabled: false, start: '23:00', end: '08:00', webhookPolicy: 'skip' },
        webhooks: [],
      },
      repoRules: {},
      repoHealth: {},
      failedDeliveries: [],
      saveMonitorConfig: vi.fn(),
      saveRepoRule: vi.fn(),
      testWebhookChannel: vi.fn().mockResolvedValue({ ok: true, message: 'ok' }),
      resendFailedWebhook: vi.fn().mockResolvedValue(true),
      dismissFailedWebhook: vi.fn(),
      retryFailedRepos: vi.fn(),
      runMonitorNow: vi.fn().mockResolvedValue(undefined),
      handleRefresh: vi.fn(),
      handleMarkAllRead: vi.fn(),
      handleUnsubscribeRelease: vi.fn(),
      handleUnsubscribeReleaseSource: vi.fn(),
    }),
  };
});

vi.mock('./features/forks/hooks/useForkTimelineActions', () => ({
  useForkTimelineActions: () => ({
    readForks: new Set<number>(),
    language: 'zh',
    markForkAsRead: vi.fn(),
    forkSearchQuery: '',
    forkIsRefreshing: false,
    setForkSearchQuery: vi.fn(),
    isLoadingOrganizations: false,
    personalOwnerLogin: 'tamina',
    activeForkOwner: 'tamina',
    ownerForks: [],
    forkOwnerOptions: [],
    lastRefreshTime: null,
    expandedWorkflows: new Set<number>(),
    workflowsMap: {},
    loadingWorkflows: {},
    syncingForks: new Set<number>(),
    retryingForks: new Set<number>(),
    runningWorkflows: new Set<number>(),
    forkSyncMap: {},
    syncModal: { isOpen: false, forkId: null, owner: '', repo: '', branch: 'main', full_name: '' },
    setSyncModal: vi.fn(),
    syncModalBranches: [],
    isFetchingBranches: false,
    isBatchSyncOpen: false,
    batchSyncState: {
      isRunning: false,
      isCancelled: false,
      items: [],
      completedCount: 0,
      totalCount: 0,
    },
    existingSyncPr: null,
    isCheckingSyncPr: false,
    isCreatingSyncPr: false,
    createdSyncPr: null,
    isHygieneModalOpen: false,
    hygieneRunState: {
      isRunning: false,
      isCancelled: false,
      mode: 'archive',
      items: [],
      completedCount: 0,
      totalCount: 0,
    },
    handleRefresh: vi.fn(),
    retryForkSyncCheck: vi.fn(),
    handleForkOwnerChange: vi.fn(),
    toggleWorkflows: vi.fn(),
    handleSyncUpstream: vi.fn(),
    confirmSyncUpstream: vi.fn(),
    createSyncPr: vi.fn(),
    openBatchSync: vi.fn(),
    closeBatchSync: vi.fn(),
    runSafeBatchSync: vi.fn(),
    cancelSafeBatchSync: vi.fn(),
    openHygieneModal: vi.fn(),
    closeHygieneModal: vi.fn(),
    runHygieneCleanup: vi.fn(),
    cancelHygieneCleanup: vi.fn(),
    handleRunWorkflow: vi.fn(),
  }),
}));

vi.mock('./features/settings/hooks/useBackendAvailability', () => ({
  useBackendAvailability: () => false,
}));
vi.mock('./features/settings/hooks/useUnindexedRepoCount', () => ({
  useUnindexedRepoCount: () => 0,
}));
vi.mock('./components/ReleaseSourceSettingsModal', () => ({
  ReleaseSourceSettingsModal: () => null,
}));
vi.mock('./components/ReleaseCard', () => ({ default: () => null }));
vi.mock('./components/ForkCard', () => ({ default: () => null }));
vi.mock('./components/settings/GeneralPanel', () => ({
  GeneralPanel: () => <div data-testid="GeneralPanel-content" />,
}));

vi.mock('./components/GistCard', () => ({ GistCard: () => null }));
vi.mock('./components/GistDetailModal', () => ({ GistDetailModal: () => null }));
vi.mock('./components/GistEditorModal', () => ({ GistEditorModal: () => null }));
vi.mock('./features/gists/hooks/useGistActions', () => ({
  useGistActions: () => mocks.gistActions,
}));

vi.mock('./hooks/useWebScrapeSupport', () => ({
  useWebScrapeSupport: () => ({ supported: true, settled: true }),
}));
vi.mock('./features/discovery/hooks/useTrendingSnapshotCapture', () => ({
  useTrendingSnapshotCapture: vi.fn(),
}));
vi.mock('./features/discovery/hooks/useDiscoveryActions', async () => {
  const { makeT } = await import('./i18n/useT');
  const t = makeT('zh', 'discovery');
  return {
    buildDiscoverySearchKey: (
      query: string,
      mode: string,
      options: { owner?: string | null } = {},
    ) => JSON.stringify([options.owner ?? '', query.trim(), mode]),
    getLastSettledSearchKey: () => null,
    useDiscoveryActions: () => ({ ...mocks.discoveryActions, t }),
  };
});
vi.mock('./features/discovery/components/TrendingHistoryPanel', () => ({
  TrendingHistoryPanel: () => null,
}));
vi.mock('./components/CodeSearchView', () => ({ CodeSearchView: () => null }));
vi.mock('./components/SubscriptionRepoCard', () => ({ SubscriptionRepoCard: () => null }));
vi.mock('./components/ScrollToBottom', () => ({ ScrollToBottom: () => null }));
vi.mock('./components/SortAlgorithmTooltip', () => ({ SortAlgorithmTooltip: () => null }));
vi.mock('./components/XTweetSettingsModal', () => ({ XTweetSettingsModal: () => null }));
vi.mock('./components/TelegramSettingsModal', () => ({ TelegramSettingsModal: () => null }));

vi.mock('./components/DebugModeIndicator', () => ({ DebugModeIndicator: () => null }));
vi.mock('./components/BackToTop', () => ({ BackToTop: () => null }));
vi.mock('./components/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: { children: unknown }) => children,
}));
vi.mock('./components/UpdateNotificationBanner', () => ({ UpdateNotificationBanner: () => null }));
vi.mock('./components/ListsPushIndicator', () => ({ ListsPushIndicator: () => null }));

import App from './App';
import { TooltipProvider } from './components/ui/tooltip';

const renderApp = () => render(<App />, { wrapper: TooltipProvider });

const switchView = async (rerender: (ui: React.ReactElement) => void, view: string) => {
  mocks.storeState.currentView = view;
  await act(async () => {
    rerender(<App />);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const getActiveSidebars = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-keep-alive-view][data-active="true"] [data-context-sidebar]',
    ),
  );

const expectNoForeignControls = () => {
  const activePane = document.querySelector<HTMLElement>(
    '[data-keep-alive-view][data-active="true"]',
  );
  expect(activePane).not.toBeNull();
  const scoped = within(activePane as HTMLElement);
  expect(scoped.queryByLabelText('仓库分类')).not.toBeInTheDocument();
  expect(scoped.queryByRole('button', { name: '添加分类' })).not.toBeInTheDocument();
  expect(scoped.queryByText('显示范围')).not.toBeInTheDocument();
  expect(scoped.queryByText('设置标签页')).not.toBeInTheDocument();
  expect(scoped.queryByText('拥有者:')).not.toBeInTheDocument();
};

describe('App route-aware context sidebars', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeState.currentView = 'repositories';
    mocks.storeState.repositories = [
      {
        id: 1,
        name: 'demo-repo',
        full_name: 'owner/demo-repo',
        description: 'Demo repository',
        html_url: 'https://github.com/owner/demo-repo',
        stargazers_count: 10,
        forks_count: 1,
        forks: 1,
        language: 'TypeScript',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        pushed_at: '2026-01-01T00:00:00.000Z',
        owner: { login: 'owner', avatar_url: 'https://example.com/a.png' },
        topics: [],
      },
    ];
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    if (typeof Element.prototype.scrollTo !== 'function') {
      Element.prototype.scrollTo = vi.fn();
    }
  });

  it('repositories 路由零仓库且无筛选时隐藏 CategorySidebar 与 SearchBar，仅渲染首次同步画布', () => {
    mocks.storeState.repositories = [];
    renderApp();

    expect(screen.queryByLabelText('仓库分类')).not.toBeInTheDocument();
    expect(screen.queryByTestId('search-bar')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('repositories 路由：唯一 repositories 侧栏，含分类管理与分类集合，不串台其他路由控件', async () => {
    renderApp();

    const sidebar = await screen.findByLabelText('仓库分类');
    expect(sidebar.getAttribute('data-context-sidebar')).toBe('repositories');
    expect(document.querySelectorAll('[data-context-sidebar]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '添加分类' })).toBeInTheDocument();
    expect(within(sidebar).getByText('全部仓库')).toBeInTheDocument();
    expect(within(sidebar).getByText('AI 工具')).toBeInTheDocument();
    expect(screen.queryByText('显示范围')).not.toBeInTheDocument();
    expect(screen.queryByText('设置标签页')).not.toBeInTheDocument();
    expect(screen.queryByText('拥有者:')).not.toBeInTheDocument();
  });

  it('gists 路由：唯一 gists 侧栏，含 All/Starred/Mine，不串台仓库分类与其他路由控件', async () => {
    const { rerender } = renderApp();
    await screen.findByLabelText('仓库分类');
    await switchView(rerender, 'gists');

    const sidebar = await screen.findByLabelText('Gist 上下文侧栏', {}, { timeout: 5000 });
    expect(sidebar.getAttribute('data-context-sidebar')).toBe('gists');
    expect(getActiveSidebars()).toHaveLength(1);
    expect(
      within(sidebar).getAllByRole('button', { name: /^全部 Gist/ }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(within(sidebar).getByRole('button', { name: /^星标 Gist/ })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: /^我的 Gist/ })).toBeInTheDocument();
    expectNoForeignControls();
  });

  it('subscription 路由：唯一 discovery 侧栏，含发现频道，不串台仓库分类与其他路由控件', async () => {
    const { rerender } = renderApp();
    await screen.findByLabelText('仓库分类');
    await switchView(rerender, 'subscription');

    const sidebar = await screen.findByLabelText('发现频道', {}, { timeout: 5000 });
    expect(sidebar.getAttribute('data-context-sidebar')).toBe('discovery');
    expect(getActiveSidebars()).toHaveLength(1);
    expect(within(sidebar).getByRole('button', { name: /^趋势/ })).toBeInTheDocument();
    expectNoForeignControls();
  });

  it('releases 路由：唯一 releases 侧栏，含发布筛选且不串台仓库分类', async () => {
    const { rerender } = renderApp();
    await screen.findByLabelText('仓库分类');
    await switchView(rerender, 'releases');

    const sidebar = await screen.findByLabelText('发布', {}, { timeout: 5000 });
    expect(sidebar.getAttribute('data-context-sidebar')).toBe('releases');
    expect(getActiveSidebars()).toHaveLength(1);
    expect(within(sidebar).getByText('收件箱')).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: 'Release 来源设置' })).toBeInTheDocument();
    expectNoForeignControls();
  });

  it('forks 路由：唯一 forks 侧栏，拥有者属于页面作用域且不串台仓库分类', async () => {
    const { rerender } = renderApp();
    await screen.findByLabelText('仓库分类');
    await switchView(rerender, 'forks');

    const sidebar = await screen.findByLabelText('复刻', {}, { timeout: 5000 });
    expect(sidebar.getAttribute('data-context-sidebar')).toBe('forks');
    expect(getActiveSidebars()).toHaveLength(1);
    expect(within(sidebar).getByRole('button', { name: /^全部复刻/ })).toBeInTheDocument();
    expect(within(sidebar).queryByText('上游仓库')).not.toBeInTheDocument();
    expect(sidebar.querySelector('[role="combobox"]')).toBeNull();
    expect(
      screen.getAllByRole('combobox', { name: '拥有者:' })[0].closest('[data-context-sidebar]'),
    ).toBeNull();
    const activePane = document.querySelector<HTMLElement>(
      '[data-keep-alive-view="forks"][data-active="true"]',
    );
    expect(within(activePane as HTMLElement).queryByLabelText('仓库分类')).not.toBeInTheDocument();
    expect(
      within(activePane as HTMLElement).queryByRole('button', { name: '添加分类' }),
    ).not.toBeInTheDocument();
  });

  it('settings 路由：唯一 settings 侧栏，含设置标签且不串台仓库分类', async () => {
    const { rerender } = renderApp();
    await screen.findByLabelText('仓库分类');
    await switchView(rerender, 'settings');

    const sidebar = await screen.findByLabelText('设置', {}, { timeout: 5000 });
    expect(sidebar.getAttribute('data-context-sidebar')).toBe('settings');
    expect(getActiveSidebars()).toHaveLength(1);
    expect(within(sidebar).getByRole('tablist', { name: '设置标签页' })).toBeInTheDocument();
    const activePane = document.querySelector<HTMLElement>(
      '[data-keep-alive-view="settings"][data-active="true"]',
    );
    expect(within(activePane as HTMLElement).queryByLabelText('仓库分类')).not.toBeInTheDocument();
    expect(
      within(activePane as HTMLElement).queryByRole('button', { name: '添加分类' }),
    ).not.toBeInTheDocument();
  });

  it('连续切换路由时已访问视图保持挂载但非激活视图隐藏且 inert，仅暴露唯一激活侧栏', async () => {
    const { rerender } = renderApp();
    await screen.findByLabelText('仓库分类');
    expect(getActiveSidebars()).toHaveLength(1);

    await switchView(rerender, 'gists');
    await waitFor(() => {
      expect(getActiveSidebars()).toHaveLength(1);
      expect(getActiveSidebars()[0]?.getAttribute('data-context-sidebar')).toBe('gists');
    });
    const inactiveReposPane = document.querySelector<HTMLElement>(
      '[data-keep-alive-view="repositories"]',
    );
    expect(inactiveReposPane?.getAttribute('data-active')).toBe('false');
    expect(inactiveReposPane?.getAttribute('aria-hidden')).toBe('true');
    expect(inactiveReposPane?.hasAttribute('hidden')).toBe(true);
    expect(inactiveReposPane?.hasAttribute('inert')).toBe(true);

    await switchView(rerender, 'repositories');
    await waitFor(() => {
      expect(getActiveSidebars()).toHaveLength(1);
      expect(getActiveSidebars()[0]?.getAttribute('data-context-sidebar')).toBe('repositories');
    });
    const inactiveGistsPane = document.querySelector<HTMLElement>('[data-keep-alive-view="gists"]');
    expect(inactiveGistsPane?.getAttribute('data-active')).toBe('false');
    expect(inactiveGistsPane?.getAttribute('aria-hidden')).toBe('true');
    expect(inactiveGistsPane?.hasAttribute('hidden')).toBe(true);
    expect(inactiveGistsPane?.hasAttribute('inert')).toBe(true);
  });

  it('repositories 路由桌面端侧栏默认宽 256px、静息态显示 1px 分隔线，且双击/键盘重置回 256px', async () => {
    localStorage.removeItem('gsm:sidebar-width');
    const { fireEvent } = await import('@testing-library/react');
    renderApp();

    await screen.findByLabelText('仓库分类');
    const resizer = screen.getByRole('separator');
    expect(resizer).toHaveAttribute('aria-valuenow', '256');
    expect(resizer).toHaveAttribute('aria-valuemin', '196');
    expect(resizer).toHaveAttribute('aria-valuemax', '340');

    const innerLine = resizer.firstElementChild as HTMLElement;
    expect(innerLine).not.toBeNull();
    expect(innerLine.className).toContain('w-px');
    expect(innerLine.className).toContain('bg-border');
    expect(innerLine.className).not.toContain('bg-transparent');
    expect(innerLine.className).toContain('group-hover:w-[2px]');
    expect(innerLine.className).toContain('group-hover:bg-accent-solid/70');
    expect(innerLine.className).toContain('group-focus-visible:w-[2px]');
    expect(innerLine.className).toContain('group-focus-visible:bg-accent-solid/70');

    // Resize via keyboard then double-click to reset to 256
    fireEvent.keyDown(resizer, { key: 'ArrowRight' });
    expect(resizer).toHaveAttribute('aria-valuenow', '272');

    fireEvent.doubleClick(resizer);
    expect(resizer).toHaveAttribute('aria-valuenow', '256');

    // Resize to minimum via Home then press Enter / '0' to reset to 256
    fireEvent.keyDown(resizer, { key: 'Home' });
    expect(resizer).toHaveAttribute('aria-valuenow', '196');

    fireEvent.keyDown(resizer, { key: 'Enter' });
    expect(resizer).toHaveAttribute('aria-valuenow', '256');

    fireEvent.keyDown(resizer, { key: 'End' });
    expect(resizer).toHaveAttribute('aria-valuenow', '340');

    fireEvent.keyDown(resizer, { key: '0' });
    expect(resizer).toHaveAttribute('aria-valuenow', '256');
  });
});

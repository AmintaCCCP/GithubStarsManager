import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildPersistedSnapshot,
  buildTransientDiscoverySnapshot,
  type PersistedSnapshot,
} from './__fixtures__/persistedSnapshots';
import { useBulkRepositoryActions } from '../features/repositories/hooks/useBulkRepositoryActions';
import { useRepositoryAnalysisJob } from '../features/repositories/hooks/useRepositoryAnalysisJob';
import { useRepositoryCardActions } from '../features/repositories/hooks/useRepositoryCardActions';
import { useAIConfigActions } from '../features/settings/hooks/useAIConfigActions';
import { useBackendSettingsActions } from '../features/settings/hooks/useBackendSettingsActions';
import { useBackupActions } from '../features/settings/hooks/useBackupActions';
import { useDiagnosticBackendActions } from '../features/settings/hooks/useDiagnosticBackendActions';
import { useMcpActions } from '../features/settings/hooks/useMcpActions';
import { useNetworkActions } from '../features/settings/hooks/useNetworkActions';
import { useStarSyncActions } from '../features/settings/hooks/useStarSyncActions';
import { useVectorSearchActions } from '../features/settings/hooks/useVectorSearchActions';
import { useWebDAVActions } from '../features/settings/hooks/useWebDAVActions';
import { ACTIVE_PROFILE_ID, clearPendingSeed, writePendingSeed } from '../services/profileStorage';

type ActualStoreModule = typeof import('./useAppStore');
type AppStore = ActualStoreModule['useAppStore'];

let actualStore: ActualStoreModule;

beforeAll(async () => {
  actualStore = await vi.importActual<ActualStoreModule>('./useAppStore');
});

type PersistenceOptions = {
  version: number;
  partialize: (state: ReturnType<AppStore['getState']>) => PersistedSnapshot;
  migrate: (
    snapshot: PersistedSnapshot,
    version: number,
  ) => PersistedSnapshot | Promise<PersistedSnapshot>;
  merge: (
    snapshot: PersistedSnapshot,
    currentState: ReturnType<AppStore['getState']>,
  ) => ReturnType<AppStore['getState']>;
};

const persistenceOptions = (): PersistenceOptions =>
  actualStore.useAppStore.persist.getOptions() as unknown as PersistenceOptions;

const partialize = (overrides: Partial<ReturnType<AppStore['getState']>> = {}): PersistedSnapshot =>
  persistenceOptions().partialize({ ...actualStore.useAppStore.getState(), ...overrides });

const currentPersistedKeys = [
  'user',
  'githubToken',
  'isAuthenticated',
  'accountWorkspaces',
  'repositories',
  'lastSync',
  'themeTokens',
  'gists',
  'starredGists',
  'gistSearchFilters',
  'selectedGistCategory',
  'analyzingGistIds',
  'aiConfigs',
  'activeAIConfig',
  'repositoryChatSettings',
  'aiCacheSettings',
  'embeddingConfigs',
  'activeEmbeddingConfig',
  'vectorSearchConfig',
  'vectorSearchStatus',
  'vectorSearchStatusByIdentity',
  'mcpConfig',
  'webdavConfigs',
  'activeWebDAVConfig',
  'lastBackup',
  'gistSyncConfig',
  'releaseSubscriptions',
  'releaseSourceSettings',
  'readReleases',
  'releases',
  'forks',
  'readForks',
  'customCategories',
  'hiddenDefaultCategoryIds',
  'categoryOrder',
  'collapsedSidebarCategoryCount',
  'categoryMatchMode',
  'defaultCategoryOverrides',
  'smartViews',
  'localAutoRules',
  'localRuleSettings',
  'aiBatchDrafts',
  'assetFilters',
  'repositoryCardFields',
  'repositoryCardActions',
  'pluginCustomIcons',
  'trendingSnapshots',
  'themeMode',
  'themePresetLight',
  'themePresetDark',
  'currentView',
  'selectedCategory',
  'language',
  'translationEngine',
  'autoTranslateRepoDescription',
  'autoUpdateCheckEnabled',
  'updatePromptDismissedVersion',
  'isSidebarCollapsed',
  'headerMenuConfig',
  'backendApiSecret',
  'syncMode',
  'categoryListIdMap',
  'searchFilters',
  'repositoryViewMode',
  'releaseViewMode',
  'releaseShowMode',
  'releaseLatestMode',
  'releaseSelectedFilters',
  'releaseSearchQuery',
  'releaseExpandedRepositories',
  'includePreRelease',
  'includeKeysInBackup',
  'forkSearchQuery',
  'discoveryChannels',
  'selectedDiscoveryChannel',
  'discoveryPlatform',
  'discoveryLanguage',
  'discoverySortBy',
  'discoverySortOrder',
  'discoverySearchMode',
  'discoverySelectedTopic',
  'weeklyOnlyCollected',
  'xTweetFollows',
  'xTweetAuthRevision',
  'telegramFollows',
  'proxyConfig',
  'rpcDownloadConfig',
  'routeMode',
] as const;

const historicalSnapshots = (): PersistedSnapshot[] => [
  buildPersistedSnapshot(),
  buildPersistedSnapshot({
    repositories: [
      {
        id: 7,
        name: 'historical',
        full_name: 'owner/historical',
        description: 'legacy description',
        html_url: 'https://github.com/owner/historical',
        stargazers_count: 1,
        forks_count: 0,
        forks: 0,
        language: 'TypeScript',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        pushed_at: '2026-01-01T00:00:00.000Z',
        owner: { login: 'owner', avatar_url: '' },
        topics: [],
        custom_description: '__EMPTY__',
      },
    ],
    subscriptionChannels: [{ id: 'daily-dev', name: 'Daily developers', enabled: true }],
  }),
  buildPersistedSnapshot({
    ...buildTransientDiscoverySnapshot(),
    mcpConfig: { enabled: true, token: 'historical-token' },
    vectorSearchConfig: {
      enabled: true,
      workerUrl: 'https://vector.example.com',
      authToken: 'vector-token',
      embeddingConfigId: 'missing-config',
      indexMode: 'readme',
      readmeMaxChars: 6000,
      searchThreshold: 0.35,
      searchTopK: 30,
      enableHyDE: true,
      enableReranking: true,
      embeddingFormatVersion: 1,
    },
  }),
];

describe('PR-07 Store modularization compatibility', () => {
  it('keeps exactly one persistence shell and the current persisted key set', () => {
    const options = persistenceOptions();
    const persisted = partialize({
      analyzingGistIds: new Set(['gist-1']),
      proxyConfig: {
        enabled: true,
        type: 'http',
        host: 'proxy.example.com',
        port: 7890,
        password: 'proxy-password',
      },
      rpcDownloadConfig: {
        enabled: true,
        host: 'rpc.example.com',
        port: 6800,
        secret: 'rpc-secret',
      },
    });

    expect(options.version).toBe(18);
    expect(Object.keys(persisted)).toEqual(currentPersistedKeys);
    expect(persisted.analyzingGistIds).toEqual(['gist-1']);
    expect(persisted.proxyConfig).toMatchObject({ password: 'proxy-password' });
    expect(persisted.rpcDownloadConfig).toMatchObject({ secret: 'rpc-secret' });

    for (const transientKey of [
      'discoveryRepos',
      'discoveryLastRefresh',
      'discoveryTotalCount',
      'discoveryHasMore',
      'discoveryNextPage',
      'discoveryIsLoading',
      'discoveryScrollPositions',
      'subscriptionChannels',
      'subscriptionRepos',
      'subscriptionLastRefresh',
      'subscriptionIsLoading',
      'syncModeConfigured',
      'trendingTimeRange',
    ]) {
      expect(persisted).not.toHaveProperty(transientKey);
    }
  });

  it('keeps migration presence checks idempotent and hydration-equivalent across historical fixtures', async () => {
    const options = persistenceOptions();

    for (const fixture of historicalSnapshots()) {
      const once = await options.migrate(structuredClone(fixture), 0);
      const twice = await options.migrate(structuredClone(once), 999);

      expect(twice).toEqual(once);
      expect(options.merge(once, actualStore.useAppStore.getInitialState())).toEqual(
        options.merge(twice, actualStore.useAppStore.getInitialState()),
      );
    }
  });

  it('strips legacy fork view keys at the hydration boundary without a persistence version bump', () => {
    const merged = persistenceOptions().merge(
      buildPersistedSnapshot({
        forkViewMode: 'repository',
        forkSelectedFilters: ['preset-linux'],
        forkExpandedRepositories: [101, 202],
        forkSearchQuery: 'react',
        readForks: [42],
      }),
      actualStore.useAppStore.getInitialState(),
    );

    expect(merged).not.toHaveProperty('forkViewMode');
    expect(merged).not.toHaveProperty('forkSelectedFilters');
    expect(merged).not.toHaveProperty('forkExpandedRepositories');
    expect(merged.forkSearchQuery).toBe('react');
    expect(merged.readForks).toEqual(new Set([42]));

    const repersisted = persistenceOptions().partialize(merged);
    expect(repersisted).not.toHaveProperty('forkViewMode');
    expect(repersisted).not.toHaveProperty('forkSelectedFilters');
    expect(repersisted).not.toHaveProperty('forkExpandedRepositories');
    expect(repersisted.forkSearchQuery).toBe('react');
  });

  it('strips legacy discoveryScrollPositions, subscriptionIsLoading, and syncModeConfigured keys at the hydration boundary without a persistence version bump', () => {
    const options = persistenceOptions();
    const merged = options.merge(
      buildPersistedSnapshot({
        discoveryScrollPositions: { trending: 240, search: 80 },
        subscriptionIsLoading: { 'most-stars': true, trending: false },
        syncModeConfigured: true,
        syncMode: 'stars-and-lists',
      }),
      actualStore.useAppStore.getInitialState(),
    );

    expect(options.version).toBe(18);
    expect(merged).not.toHaveProperty('discoveryScrollPositions');
    expect(merged).not.toHaveProperty('subscriptionIsLoading');
    expect(merged).not.toHaveProperty('syncModeConfigured');
    expect(merged.syncMode).toBe('stars-and-lists');

    const repersisted = options.partialize(merged);
    expect(repersisted).not.toHaveProperty('discoveryScrollPositions');
    expect(repersisted).not.toHaveProperty('subscriptionIsLoading');
    expect(repersisted).not.toHaveProperty('syncModeConfigured');
    expect(repersisted.syncMode).toBe('stars-and-lists');
  });

  it('normalizes theme tokens at the hydration boundary without a persistence version bump', () => {
    const merged = persistenceOptions().merge(
      buildPersistedSnapshot({
        themeTokens: { accentColor: 'javascript:bad', fontScale: 9 } as never,
      }),
      actualStore.useAppStore.getInitialState(),
    );

    expect(merged.themeTokens).toEqual({
      colors: {
        light: {
          accentColor: null,
          backgroundColor: null,
          surfaceColor: null,
          textColor: null,
          borderColor: null,
        },
        dark: {
          accentColor: null,
          backgroundColor: null,
          surfaceColor: null,
          textColor: null,
          borderColor: null,
        },
      },
      fontFamily: 'default',
      fontScale: 1.5,
      radius: 'default',
      density: 'default',
      borderContrast: 'default',
      shadowStrength: 'default',
      animation: 'normal',
    });
  });

  it('migrates legacy theme colors into the resolved system theme mode', () => {
    const currentState = {
      ...actualStore.useAppStore.getInitialState(),
      systemTheme: 'dark' as const,
    };
    const merged = persistenceOptions().merge(
      buildPersistedSnapshot({
        themeMode: 'system',
        themeTokens: { accentColor: '#16a34a' },
      }),
      currentState,
    );

    expect(merged.themeMode).toBe('system');
    expect(merged.themeTokens.colors.dark.accentColor).toBe('#16a34a');
    expect(merged.themeTokens.colors.light.accentColor).toBeNull();
  });

  it('migrates pending-seed legacy theme colors into the resolved system theme mode', () => {
    writePendingSeed({
      profileId: ACTIVE_PROFILE_ID,
      user: { login: 'seeded-user' } as never,
      githubToken: 'seeded-token',
      copiedSettings: {
        themeMode: 'system',
        themeTokens: { accentColor: '#2563eb' },
      },
    });
    try {
      const currentState = {
        ...actualStore.useAppStore.getInitialState(),
        systemTheme: 'dark' as const,
      };
      const merged = persistenceOptions().merge(buildPersistedSnapshot(), currentState);

      expect(merged.themeMode).toBe('system');
      expect(merged.themeTokens.colors.dark.accentColor).toBe('#2563eb');
      expect(merged.themeTokens.colors.light.accentColor).toBeNull();
    } finally {
      clearPendingSeed();
    }
  });

  it('retains a valid external discovery channel through migration and hydration', async () => {
    const feed = {
      id: 'external:example',
      name: 'Example feed',
      nameEn: 'Example feed',
      icon: 'search',
      description: 'https://example.com/feed.json',
      sourceUrl: 'https://example.com/feed.json',
      enabled: true,
    } as const;
    const snapshot = buildPersistedSnapshot({
      discoveryChannels: [...actualStore.useAppStore.getInitialState().discoveryChannels, feed],
      selectedDiscoveryChannel: feed.id,
    });
    const migrated = await persistenceOptions().migrate(structuredClone(snapshot), 0);
    const merged = persistenceOptions().merge(migrated, actualStore.useAppStore.getInitialState());
    expect(merged.discoveryChannels).toContainEqual(feed);
    expect(merged.selectedDiscoveryChannel).toBe(feed.id);
  });

  it('adds, selects, and removes only user-created discovery channels', () => {
    const store = actualStore.useAppStore;
    const originalChannels = store.getState().discoveryChannels;
    const originalSelected = store.getState().selectedDiscoveryChannel;
    try {
      const id = store
        .getState()
        .addExternalDiscoveryChannel('My feed', 'https://example.com/feed.json');
      expect(id).toMatch(/^external:/);
      expect(store.getState().selectedDiscoveryChannel).toBe(id);
      expect(
        store.getState().addExternalDiscoveryChannel('Duplicate', 'https://example.com/feed.json'),
      ).toBeNull();
      const rssId = store
        .getState()
        .addExternalDiscoveryChannel('RSS feed', 'https://example.com/feed.xml', 'rss');
      expect(
        store.getState().discoveryChannels.find((channel) => channel.id === rssId)?.sourceKind,
      ).toBe('rss');
      store.getState().removeExternalDiscoveryChannel(id!);
      expect(store.getState().discoveryChannels.some((channel) => channel.id === id)).toBe(false);
      expect(store.getState().selectedDiscoveryChannel).not.toBe(id);
      store.setState({
        discoveryChannels: store
          .getState()
          .discoveryChannels.map((channel) => ({ ...channel, enabled: false }))
          .concat({
            id: 'external:only',
            name: 'Only feed',
            nameEn: 'Only feed',
            icon: 'search',
            description: 'https://example.com/feed.json',
            sourceUrl: 'https://example.com/feed.json',
            enabled: true,
          }),
        selectedDiscoveryChannel: 'external:only',
      });
      store.getState().removeExternalDiscoveryChannel('external:only');
      expect(store.getState().selectedDiscoveryChannel).toBe('trending');
      expect(
        store.getState().discoveryChannels.find((channel) => channel.id === 'trending')?.enabled,
      ).toBe(true);
      store.getState().removeExternalDiscoveryChannel('trending');
      expect(store.getState().discoveryChannels.some((channel) => channel.id === 'trending')).toBe(
        true,
      );
    } finally {
      store.setState({
        discoveryChannels: originalChannels,
        selectedDiscoveryChannel: originalSelected,
      });
    }
  });

  it('falls back to trending over browser-hidden channels when removing feeds', () => {
    const store = actualStore.useAppStore;
    const originalChannels = store.getState().discoveryChannels;
    const originalSelected = store.getState().selectedDiscoveryChannel;
    try {
      // 纯浏览器模式（测试环境无桌面壳、无后端）下 x-tweet/telegram 被隐藏但仍是 enabled
      store.setState({
        discoveryChannels: store.getState().discoveryChannels.map((channel) => ({
          ...channel,
          enabled: channel.id === 'x-tweet' || channel.id === 'telegram',
        })),
        selectedDiscoveryChannel: 'trending',
      });
      const id = store
        .getState()
        .addExternalDiscoveryChannel('Last feed', 'https://example.com/last.json');
      store.getState().removeExternalDiscoveryChannel(id!);
      // 隐藏频道的启用不能替代可见频道：删除最后一个可见启用频道后必须恢复趋势
      expect(
        store.getState().discoveryChannels.find((channel) => channel.id === 'trending')?.enabled,
      ).toBe(true);
      expect(store.getState().selectedDiscoveryChannel).toBe('trending');

      // 隐藏频道仍启用时，关闭最后一个可见启用频道应被阻止
      store.setState({
        discoveryChannels: store.getState().discoveryChannels.map((channel) => ({
          ...channel,
          enabled: channel.id === 'trending' || channel.id === 'x-tweet',
        })),
      });
      store.getState().toggleDiscoveryChannel('trending');
      expect(
        store.getState().discoveryChannels.find((channel) => channel.id === 'trending')?.enabled,
      ).toBe(true);
    } finally {
      store.setState({
        discoveryChannels: originalChannels,
        selectedDiscoveryChannel: originalSelected,
      });
    }
  });

  it('keeps a persisted scraping-channel selection before backend availability settles', () => {
    const store = actualStore.useAppStore;
    const originalChannels = store.getState().discoveryChannels;
    const originalSelected = store.getState().selectedDiscoveryChannel;
    try {
      // Web+后端用户水合时探测尚未完成：x-tweet 选择必须保留，
      // 由 DiscoveryView 在抓取支持结论落定后再决定是否纠偏
      store.setState({
        discoveryChannels: originalChannels.map((channel) => ({ ...channel, enabled: true })),
        selectedDiscoveryChannel: 'trending',
      });
      const hydrated = actualStore.normalizePersistedState(
        buildPersistedSnapshot({ selectedDiscoveryChannel: 'x-tweet' }) as never,
        store.getState(),
      );
      expect(hydrated.selectedDiscoveryChannel).toBe('x-tweet');
    } finally {
      store.setState({
        discoveryChannels: originalChannels,
        selectedDiscoveryChannel: originalSelected,
      });
    }
  });

  it('preserves persisted enabled flags while scrape support is unsettled', () => {
    const store = actualStore.useAppStore;
    const originalChannels = store.getState().discoveryChannels;
    const originalSelected = store.getState().selectedDiscoveryChannel;
    try {
      // Web 探测未完成（测试环境无桌面壳、无探测）：只启用 x-tweet 的用户偏好
      // 不得被强制启用的「趋势」覆盖
      store.setState({
        discoveryChannels: originalChannels.map((channel) => ({
          ...channel,
          enabled: channel.id === 'x-tweet',
        })),
        selectedDiscoveryChannel: 'x-tweet',
      });
      const hydrated = actualStore.normalizePersistedState(
        {
          discoveryChannels: store.getState().discoveryChannels,
          selectedDiscoveryChannel: 'x-tweet',
        } as never,
        store.getState(),
      );
      expect(
        hydrated.discoveryChannels?.find((channel) => channel.id === 'trending')?.enabled,
      ).toBe(false);
      expect(hydrated.selectedDiscoveryChannel).toBe('x-tweet');
    } finally {
      store.setState({
        discoveryChannels: originalChannels,
        selectedDiscoveryChannel: originalSelected,
      });
    }
  });

  it('restores trending at hydration for a settled environment without enabled channels', () => {
    const store = actualStore.useAppStore;
    const originalChannels = store.getState().discoveryChannels;
    const originalSelected = store.getState().selectedDiscoveryChannel;
    try {
      // 桌面端结论恒定已落定：全部停用时仍恢复「趋势」
      (window as unknown as { electronAPI?: unknown }).electronAPI = {};
      const hydrated = actualStore.normalizePersistedState(
        {
          discoveryChannels: store
            .getState()
            .discoveryChannels.map((channel) => ({ ...channel, enabled: false })),
          selectedDiscoveryChannel: 'x-tweet',
        } as never,
        store.getState(),
      );
      expect(
        hydrated.discoveryChannels?.find((channel) => channel.id === 'trending')?.enabled,
      ).toBe(true);
    } finally {
      delete (window as unknown as { electronAPI?: unknown }).electronAPI;
      store.setState({
        discoveryChannels: originalChannels,
        selectedDiscoveryChannel: originalSelected,
      });
    }
  });

  it('retains the historical normalize-only resets and release backfill behavior', () => {
    const snapshot = buildPersistedSnapshot({
      ...buildTransientDiscoverySnapshot(),
      analyzingGistIds: ['gist-1'],
      repositories: [
        {
          id: 11,
          name: 'release-repository',
          full_name: 'owner/release-repository',
          description: '',
          html_url: 'https://github.com/owner/release-repository',
          stargazers_count: 1,
          forks_count: 0,
          forks: 0,
          language: 'TypeScript',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
          pushed_at: '2026-01-01T00:00:00.000Z',
          owner: { login: 'owner', avatar_url: '' },
          topics: [],
        },
      ],
      releases: [
        {
          id: 101,
          tag_name: 'v1.0.0',
          name: 'v1.0.0',
          body: null,
          published_at: '2026-02-01T00:00:00.000Z',
          html_url: 'https://github.com/owner/release-repository/releases/tag/v1.0.0',
          assets: [],
          repository: { id: 11, full_name: 'owner/release-repository', name: 'release-repository' },
        },
      ],
    });

    const normalized = actualStore.normalizePersistedState(
      snapshot,
      actualStore.useAppStore.getInitialState(),
    );

    expect(normalized.analyzingGistIds).toEqual(new Set());
    expect(normalized.discoveryRepos).toEqual({
      trending: [],
      'hot-release': [],
      'most-popular': [],
      topic: [],
      'x-tweet': [],
      telegram: [],
      weekly: [],
      search: [],
      'code-search': [],
      'following-radar': [],
    });
    expect(normalized.discoveryIsLoading).toEqual({
      trending: false,
      'hot-release': false,
      'most-popular': false,
      topic: false,
      'x-tweet': false,
      telegram: false,
      weekly: false,
      search: false,
      'code-search': false,
      'following-radar': false,
    });
    expect(normalized.repositories?.[0]).toMatchObject({
      has_fetched_releases: true,
      last_release_fetch_time: '2026-02-01T00:00:00.000Z',
    });
  });

  it('preserves the root public API and all PR-04 to PR-06 Hook import paths', () => {
    expect(actualStore.useAppStore.getState).toBeTypeOf('function');
    expect(actualStore.sortCategoriesByOrder).toBeTypeOf('function');
    expect(actualStore.getAllCategories).toBeTypeOf('function');
    expect(actualStore.defaultCategories).toBeInstanceOf(Array);
    expect(actualStore.normalizePersistedState).toBeTypeOf('function');
    expect(actualStore.LEGACY_EMBEDDING_FORMAT_VERSION).toBe(1);
    expect(
      actualStore.isKnownEmbeddingFormatVersion(actualStore.LEGACY_EMBEDDING_FORMAT_VERSION),
    ).toBe(true);

    for (const hook of [
      useRepositoryCardActions,
      useRepositoryAnalysisJob,
      useBulkRepositoryActions,
      useAIConfigActions,
      useBackendSettingsActions,
      useBackupActions,
      useDiagnosticBackendActions,
      useMcpActions,
      useNetworkActions,
      useStarSyncActions,
      useVectorSearchActions,
      useWebDAVActions,
    ]) {
      expect(hook).toBeTypeOf('function');
    }
  });
});

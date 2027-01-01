import type {
  Category,
  DiscoveryChannelId,
  SubscriptionChannel,
  TrendingTimeRange,
} from '../../types';
import { defaultHeaderMenuConfig, defaultSubscriptionChannels } from '../../types';
import { resolveThemePresetId } from '../../constants/themePresets';
import {
  resolveVectorIndexIdentity,
  resolveVectorStorageBackend,
} from '../../constants/builtinOnnxModels';
import { normalizeRepositoryVectorIndexStates } from '../../utils/vectorIndexState';
import { isAppLanguage } from '../../i18n/languages';
import { normalizeReleaseSourceSettings } from '../../utils/releaseSources';
import { compactReleasesIfNeeded } from '../../utils/releaseCompaction';
import { normalizeAssetFilters } from '../../utils/assetFilters';
import { normalizeThemeTokens } from '../../utils/themeTokens';
import { normalizeTrendingSnapshots } from '../../utils/trendingSnapshots';
import { normalizeRepositoryCardFields } from '../../utils/repositoryCardFields';
import { normalizeRepositoryCardActions } from '../../utils/repositoryCardActions';
import { normalizeXTweetAuth, normalizeXTweetFollows } from '../../utils/xTweetFollows';
import { normalizeTelegramFollows } from '../../utils/telegramFollows';
import { normalizeExternalDiscoveryChannels } from '../../utils/discoveryFeeds';
import { isChannelScrapable, isScrapeSupportSettled } from '../../services/scrapeSupport';
import type { AppStoreState } from '../types';
import {
  normalizeAccountWorkspaces,
  normalizeAiBatchDrafts,
  normalizeLocalAutoRules,
  normalizeLocalRuleSettings,
  normalizeSmartViews,
} from '../helpers/accountWorkspace';
import { createInitialDiscoveryRuntimeState } from '../helpers/discoveryChannelState';
import { normalizePersistedForks } from '../slices/timelineSlice';
import { readAuthMirror, readPendingBackendSecret } from '../persistence/authStorage';
import {
  defaultDiscoveryChannels,
  defaultPresetFilters,
  initialGistSearchFilters,
  initialSearchFilters,
  normalizeAICacheSettings,
  normalizeGistSyncConfig,
  normalizeMcpConfig,
  normalizeNumberSet,
  normalizeRepositoryChatSettings,
  normalizeVectorSearchConfig,
  normalizeVectorSearchStatus,
  normalizeVectorSearchStatusByIdentity,
  PersistedAppState,
  REQUIRED_HEADER_MENU_IDS,
} from '../schema';

export const normalizePluginCustomIcons = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
      result[k.trim()] = v.trim();
    }
  }
  return result;
};

export const normalizePersistedState = (
  persisted: PersistedAppState | undefined,
  currentState: AppStoreState,
): Partial<AppStoreState> => {
  const safePersisted = persisted ?? {};
  // 旧版持久化只有 theme/themePreset 单值；新契约是 themeMode +
  // 按深浅分开的 themePresetLight/themePresetDark。旧键及已退役的 Fork
  // 视图字段在此消费/丢弃，不再进入水合后的状态（避免残留僵尸字段）。
  const {
    theme: legacyTheme,
    themePreset: legacyThemePreset,
    forkViewMode: _legacyForkViewMode,
    forkSelectedFilters: _legacyForkSelectedFilters,
    forkExpandedRepositories: _legacyForkExpandedRepositories,
    discoveryScrollPositions: _legacyDiscoveryScrollPositions,
    subscriptionIsLoading: _legacySubscriptionIsLoading,
    syncModeConfigured: _legacySyncModeConfigured,
    ...persistedRest
  } = safePersisted as PersistedAppState & {
    theme?: unknown;
    themePreset?: unknown;
    forkViewMode?: unknown;
    forkSelectedFilters?: unknown;
    forkExpandedRepositories?: unknown;
    discoveryScrollPositions?: unknown;
    subscriptionIsLoading?: unknown;
    syncModeConfigured?: unknown;
  };
  void _legacyForkViewMode;
  void _legacyForkSelectedFilters;
  void _legacyForkExpandedRepositories;
  void _legacyDiscoveryScrollPositions;
  void _legacySubscriptionIsLoading;
  void _legacySyncModeConfigured;
  const resolvedLegacyTheme =
    legacyTheme === 'light' || legacyTheme === 'dark' ? legacyTheme : null;
  const themeMode: AppStoreState['themeMode'] =
    safePersisted.themeMode === 'light' ||
    safePersisted.themeMode === 'dark' ||
    safePersisted.themeMode === 'system'
      ? safePersisted.themeMode
      : (resolvedLegacyTheme ?? 'dark');
  const legacyPreset = resolveThemePresetId(legacyThemePreset);
  const themePresetLight = resolveThemePresetId(safePersisted.themePresetLight, legacyPreset);
  const themePresetDark = resolveThemePresetId(safePersisted.themePresetDark, legacyPreset);
  const persistedDiscoveryChannels = (safePersisted as Record<string, unknown>).discoveryChannels;
  const normalizedDiscoveryChannels = [
    ...defaultDiscoveryChannels.map((defaultChannel) => {
      const persistedChannel = Array.isArray(persistedDiscoveryChannels)
        ? (persistedDiscoveryChannels.find(
            (channel: unknown) => (channel as Record<string, unknown>)?.id === defaultChannel.id,
          ) as Record<string, unknown> | undefined)
        : undefined;
      return {
        ...defaultChannel,
        enabled: persistedChannel?.enabled !== false,
      };
    }),
    ...normalizeExternalDiscoveryChannels(persistedDiscoveryChannels),
  ];
  // 抓取支持结论未落定（Web 启动探测中）时不做可见性决策，完整保留持久化的
  // 启用标志，避免误启用「趋势」并被后续持久化写入固化（桌面端恒定已落定）
  const scrapeSupportSettled = isScrapeSupportSettled();
  if (
    scrapeSupportSettled &&
    !normalizedDiscoveryChannels.some(
      (channel) => channel.enabled && isChannelScrapable(channel.id),
    )
  ) {
    normalizedDiscoveryChannels[0] = { ...normalizedDiscoveryChannels[0], enabled: true };
  }
  const authMirror = readAuthMirror();

  // Effective auth: persisted values win; the synchronous localStorage mirror
  // back-fills when the IndexedDB snapshot lost them (asynchronous unload write).
  const resolvedUser = safePersisted.user ?? authMirror?.user ?? null;
  const resolvedGithubToken =
    typeof safePersisted.githubToken === 'string'
      ? safePersisted.githubToken
      : (authMirror?.githubToken ?? null);
  const resolvedBackendApiSecret =
    readPendingBackendSecret() ??
    (typeof safePersisted.backendApiSecret === 'string'
      ? safePersisted.backendApiSecret || null
      : (authMirror?.backendApiSecret ?? currentState.backendApiSecret ?? null));

  const repositories = Array.isArray(safePersisted.repositories) ? safePersisted.repositories : [];
  const persistedEmbeddingConfigs = Array.isArray(safePersisted.embeddingConfigs)
    ? safePersisted.embeddingConfigs
    : [];
  const normalizedVectorSearchConfig = normalizeVectorSearchConfig(
    safePersisted.vectorSearchConfig,
    persistedEmbeddingConfigs,
  );
  const effectiveEmbeddingConfigId =
    normalizedVectorSearchConfig.embeddingConfigId ||
    (typeof safePersisted.activeEmbeddingConfig === 'string'
      ? safePersisted.activeEmbeddingConfig
      : '');
  const hydrationEmbeddingConfig = persistedEmbeddingConfigs.find(
    (config) => config && typeof config === 'object' && config.id === effectiveEmbeddingConfigId,
  );
  const hydrationIdentity = resolveVectorIndexIdentity(
    normalizedVectorSearchConfig,
    hydrationEmbeddingConfig,
  );
  const needsVectorStateBackfill = repositories.some((repo) => {
    if (!repo.vector_indexed_at) return false;
    const effectiveIdentity = repo.vector_indexed_identity || hydrationIdentity;
    return !repo.vector_indexed_identity || !repo.vector_index_states?.[effectiveIdentity];
  });
  const identityBackfilledRepositories = needsVectorStateBackfill
    ? repositories.map((repo) => {
        if (!repo.vector_indexed_at) return repo;
        const effectiveIdentity = repo.vector_indexed_identity || hydrationIdentity;
        const existingStates = normalizeRepositoryVectorIndexStates(repo.vector_index_states);
        if (repo.vector_indexed_identity && existingStates?.[effectiveIdentity]) {
          return repo;
        }
        return {
          ...repo,
          vector_indexed_identity: effectiveIdentity,
          vector_index_states: {
            ...(existingStates ?? {}),
            [effectiveIdentity]: {
              indexedAt: repo.vector_indexed_at,
              license: repo.vector_indexed_license ?? null,
              ...(effectiveIdentity === hydrationIdentity
                ? { formatVersion: normalizedVectorSearchConfig.embeddingFormatVersion }
                : {}),
            },
          },
        };
      })
    : repositories;
  const normalizedVectorSearchStatus = normalizeVectorSearchStatus(
    safePersisted.vectorSearchStatus ?? currentState.vectorSearchStatus,
  );
  const normalizedVectorSearchStatusByIdentity = normalizeVectorSearchStatusByIdentity(
    safePersisted.vectorSearchStatusByIdentity ?? currentState.vectorSearchStatusByIdentity,
  );
  const activeHydrationBackend = resolveVectorStorageBackend(normalizedVectorSearchConfig);
  const statusMatchesHydrationBackend =
    !normalizedVectorSearchStatus.backend ||
    normalizedVectorSearchStatus.backend === activeHydrationBackend;
  if (
    !normalizedVectorSearchStatusByIdentity[hydrationIdentity] &&
    statusMatchesHydrationBackend &&
    (normalizedVectorSearchStatus.connected || normalizedVectorSearchStatus.vectorCount > 0)
  ) {
    normalizedVectorSearchStatusByIdentity[hydrationIdentity] = normalizedVectorSearchStatus;
  }
  const gists = Array.isArray(safePersisted.gists) ? safePersisted.gists : [];
  const starredGists = Array.isArray(safePersisted.starredGists) ? safePersisted.starredGists : [];
  const releases = Array.isArray(safePersisted.releases)
    ? compactReleasesIfNeeded(safePersisted.releases)
    : [];

  // Migration for old users: mark repos with existing releases as already synced.
  // 引用保留：无需回填时直接返回原数组——分片持久化按引用判脏，若 hydration
  // 总是产生新数组引用，会在每次启动后触发一次全量重写。
  // 用 String(id) 建索引：历史快照里 id 可能被持久化为字符串，与旧实现的
  // `===` 宽松匹配历史数据保持等价；单次遍历建 Map，回填整体 O(R+L)。
  const latestReleaseTimeByRepoId = new Map<string, number>();
  for (const release of releases) {
    const repoId = release.repository?.id;
    if (repoId === undefined || repoId === null) continue;
    const key = String(repoId);
    const publishedTime = new Date(release.published_at).getTime();
    const previous = latestReleaseTimeByRepoId.get(key);
    latestReleaseTimeByRepoId.set(
      key,
      previous === undefined ? publishedTime : Math.max(previous, publishedTime),
    );
  }
  const needsReleaseBackfill = identityBackfilledRepositories.some(
    (repo) => latestReleaseTimeByRepoId.has(String(repo.id)) && !repo.has_fetched_releases,
  );
  const migratedRepositories = needsReleaseBackfill
    ? identityBackfilledRepositories.map((repo) => {
        if (repo.has_fetched_releases) {
          return repo;
        }
        // Backfill last_release_fetch_time from the latest persisted release timestamp
        const latestReleaseTime = latestReleaseTimeByRepoId.get(String(repo.id));
        if (latestReleaseTime === undefined) {
          return repo;
        }
        return {
          ...repo,
          has_fetched_releases: true,
          last_release_fetch_time:
            repo.last_release_fetch_time ||
            (latestReleaseTime
              ? new Date(latestReleaseTime).toISOString()
              : new Date().toISOString()),
        };
      })
    : identityBackfilledRepositories;

  // Default includePreRelease to true if not set (backward compatibility)
  const includePreRelease =
    safePersisted.includePreRelease !== undefined ? safePersisted.includePreRelease : true;

  const normalizedAssetFilters = normalizeAssetFilters(safePersisted.assetFilters);

  return {
    ...currentState,
    ...persistedRest,
    // Auth fallback: if the IndexedDB snapshot is missing the login credentials
    // (e.g. async unload write never completed), restore from the synchronous
    // localStorage mirror. Persisted values always win over the mirror.
    user: resolvedUser,
    githubToken: resolvedGithubToken,
    backendApiSecret: resolvedBackendApiSecret,
    accountWorkspaces: normalizeAccountWorkspaces(
      (safePersisted as Record<string, unknown>).accountWorkspaces,
    ),
    themeMode,
    themePresetLight,
    themePresetDark,
    themeTokens: normalizeThemeTokens((safePersisted as Record<string, unknown>).themeTokens, {
      legacyTargetMode: themeMode === 'system' ? currentState.systemTheme : themeMode,
    }),
    repositories: migratedRepositories,
    gists,
    starredGists,
    gistSearchResults: Array.isArray(safePersisted.gistSearchResults)
      ? safePersisted.gistSearchResults
      : gists,
    selectedGistCategory:
      safePersisted.selectedGistCategory === 'starred' ||
      safePersisted.selectedGistCategory === 'mine'
        ? safePersisted.selectedGistCategory
        : 'all',
    // 不恢复分析中状态：异步任务无法在页面重载后存活，恢复会导致卡片永久卡在“分析中”状态。
    analyzingRepositoryIds: new Set<number>(),
    analyzingGistIds: new Set<string>(),
    releases,
    searchResults: migratedRepositories,
    releaseSubscriptions: normalizeNumberSet(safePersisted.releaseSubscriptions),
    repositoryViewMode:
      safePersisted.repositoryViewMode === 'list' || safePersisted.repositoryViewMode === 'graph'
        ? safePersisted.repositoryViewMode
        : 'grid',
    releaseSourceSettings: normalizeReleaseSourceSettings(safePersisted.releaseSourceSettings),
    readReleases: normalizeNumberSet(safePersisted.readReleases),
    readForks: normalizeNumberSet(safePersisted.readForks),
    forks: normalizePersistedForks(safePersisted.forks),
    forkSearchQuery:
      typeof safePersisted.forkSearchQuery === 'string' ? safePersisted.forkSearchQuery : '',
    releaseExpandedRepositories: normalizeNumberSet(safePersisted.releaseExpandedRepositories),
    includePreRelease,
    syncMode: safePersisted.syncMode === 'stars-and-lists' ? 'stars-and-lists' : 'stars',
    // 分类 id → GitHub List id 映射：仅保留字符串键值对，防止损坏数据污染状态
    categoryListIdMap:
      safePersisted.categoryListIdMap && typeof safePersisted.categoryListIdMap === 'object'
        ? Object.fromEntries(
            Object.entries(safePersisted.categoryListIdMap).filter(
              ([key, value]) => typeof key === 'string' && typeof value === 'string',
            ),
          )
        : {},
    searchFilters: {
      ...initialSearchFilters,
      ...safePersisted.searchFilters,
      sortBy: safePersisted.searchFilters?.sortBy || 'stars',
      sortOrder: safePersisted.searchFilters?.sortOrder || 'desc',
    },
    gistSearchFilters: {
      ...initialGistSearchFilters,
      ...safePersisted.gistSearchFilters,
      sortBy: safePersisted.gistSearchFilters?.sortBy || 'updated',
      sortOrder: safePersisted.gistSearchFilters?.sortOrder || 'desc',
    },
    webdavConfigs: Array.isArray(safePersisted.webdavConfigs) ? safePersisted.webdavConfigs : [],
    embeddingConfigs: persistedEmbeddingConfigs,
    activeEmbeddingConfig:
      typeof safePersisted.activeEmbeddingConfig === 'string'
        ? safePersisted.activeEmbeddingConfig
        : null,
    vectorSearchConfig: normalizedVectorSearchConfig,
    vectorSearchStatus: normalizedVectorSearchStatus,
    vectorSearchStatusByIdentity: normalizedVectorSearchStatusByIdentity,
    // Persist full mcpConfig including token so Agent configs stay stable across restarts
    // unless the user explicitly resets the token.
    mcpConfig: normalizeMcpConfig((safePersisted as Record<string, unknown>).mcpConfig),
    repositoryChatSettings: normalizeRepositoryChatSettings(
      (safePersisted as Record<string, unknown>).repositoryChatSettings,
    ),
    aiCacheSettings: normalizeAICacheSettings(
      (safePersisted as Record<string, unknown>).aiCacheSettings,
    ),
    customCategories: Array.isArray(safePersisted.customCategories)
      ? safePersisted.customCategories
      : [],
    hiddenDefaultCategoryIds: (() => {
      const persistedIds = (safePersisted as Record<string, unknown>).hiddenDefaultCategoryIds;
      return Array.isArray(persistedIds)
        ? persistedIds.filter((id): id is string => typeof id === 'string')
        : [];
    })(),
    defaultCategoryOverrides: (() => {
      const persisted = (safePersisted as Record<string, unknown>).defaultCategoryOverrides;
      return persisted && typeof persisted === 'object' && !Array.isArray(persisted)
        ? (persisted as Record<string, Partial<Category>>)
        : {};
    })(),
    categoryOrder: Array.isArray(safePersisted.categoryOrder)
      ? safePersisted.categoryOrder.filter((id: unknown): id is string => typeof id === 'string')
      : [],
    collapsedSidebarCategoryCount:
      typeof safePersisted.collapsedSidebarCategoryCount === 'number' &&
      safePersisted.collapsedSidebarCategoryCount > 0
        ? safePersisted.collapsedSidebarCategoryCount
        : 20,
    categoryMatchMode: safePersisted.categoryMatchMode === 'legacy' ? 'legacy' : 'effective',
    smartViews: normalizeSmartViews((safePersisted as Record<string, unknown>).smartViews),
    localAutoRules: normalizeLocalAutoRules(
      (safePersisted as Record<string, unknown>).localAutoRules,
    ),
    localRuleSettings: normalizeLocalRuleSettings(
      (safePersisted as Record<string, unknown>).localRuleSettings,
    ),
    aiBatchDrafts: normalizeAiBatchDrafts((safePersisted as Record<string, unknown>).aiBatchDrafts),
    assetFilters: normalizedAssetFilters.length > 0 ? normalizedAssetFilters : defaultPresetFilters,
    // Trending 快照（开发守则 §7）：逐份校验并裁剪，坏快照不进内存
    trendingSnapshots: normalizeTrendingSnapshots(
      (safePersisted as Record<string, unknown>).trendingSnapshots,
    ),
    // 卡片可见字段（开发守则 §14）：逐项校验，非法值按默认（显示）处理
    repositoryCardFields: normalizeRepositoryCardFields(
      (safePersisted as Record<string, unknown>).repositoryCardFields,
    ),
    repositoryCardActions: normalizeRepositoryCardActions(
      (safePersisted as Record<string, unknown>).repositoryCardActions,
    ),
    pluginCustomIcons: normalizePluginCustomIcons(
      (safePersisted as Record<string, unknown>).pluginCustomIcons,
    ),
    gistSyncConfig: normalizeGistSyncConfig(
      (safePersisted as Record<string, unknown>).gistSyncConfig,
    ),
    language: isAppLanguage(safePersisted.language)
      ? safePersisted.language
      : currentState.language,
    translationEngine:
      safePersisted.translationEngine === 'google' || safePersisted.translationEngine === 'ai'
        ? safePersisted.translationEngine
        : 'microsoft',
    autoTranslateRepoDescription:
      typeof safePersisted.autoTranslateRepoDescription === 'boolean'
        ? safePersisted.autoTranslateRepoDescription
        : false,
    // 更新检查偏好：自动检查开关默认开启；"不再提示"版本须为非空字符串
    autoUpdateCheckEnabled:
      typeof safePersisted.autoUpdateCheckEnabled === 'boolean'
        ? safePersisted.autoUpdateCheckEnabled
        : true,
    updatePromptDismissedVersion:
      typeof safePersisted.updatePromptDismissedVersion === 'string' &&
      safePersisted.updatePromptDismissedVersion
        ? safePersisted.updatePromptDismissedVersion
        : null,
    isAuthenticated: !!(resolvedUser && resolvedGithubToken),
    releaseViewMode: safePersisted.releaseViewMode || 'timeline',
    releaseShowMode:
      safePersisted.releaseShowMode === 'unread' || safePersisted.releaseShowMode === 'updatable'
        ? safePersisted.releaseShowMode
        : 'all',
    releaseLatestMode: safePersisted.releaseLatestMode === 'latest' ? 'latest' : 'all',
    releaseSelectedFilters: Array.isArray(safePersisted.releaseSelectedFilters)
      ? safePersisted.releaseSelectedFilters
      : [],
    releaseSearchQuery:
      typeof safePersisted.releaseSearchQuery === 'string' ? safePersisted.releaseSearchQuery : '',
    discoveryChannels: normalizedDiscoveryChannels,
    // discoveryRepos and discovery runtime maps are session-only data. Never revive
    // a stale legacy cache during hydration, even if a historical snapshot contains them.
    ...createInitialDiscoveryRuntimeState(),
    // 选中频道保留持久化值（存在且启用即可；未落定时 Visibility 判定延后，
    // 由 DiscoveryView 在抓取支持结论落定后再纠偏，避免 Web+后端用户启动探测
    // 未完成时丢失选择）
    selectedDiscoveryChannel: normalizedDiscoveryChannels.some(
      (channel) =>
        channel.id === safePersisted.selectedDiscoveryChannel &&
        channel.enabled &&
        (!scrapeSupportSettled || isChannelScrapable(channel.id)),
    )
      ? (safePersisted.selectedDiscoveryChannel as DiscoveryChannelId)
      : (normalizedDiscoveryChannels.find(
          (channel) => channel.enabled && (!scrapeSupportSettled || isChannelScrapable(channel.id)),
        )?.id ?? defaultDiscoveryChannels[0].id),
    trendingTimeRange: 'weekly' as TrendingTimeRange,
    xTweetFollows: normalizeXTweetFollows(safePersisted.xTweetFollows),
    // xTweetAuth 仅由桌面端 safeStorage 安全加密存储（Web 模式仅在内存），debouncedPersistStorage 不将其写入快照（CWE-922）。
    // hydration 期间保留当前运行态 currentState.xTweetAuth，避免冲掉桌面端已恢复的鉴权状态。
    xTweetAuth: normalizeXTweetAuth(currentState.xTweetAuth),
    xTweetAuthRevision:
      typeof (safePersisted as Record<string, unknown>).xTweetAuthRevision === 'number' &&
      Number.isFinite((safePersisted as Record<string, unknown>).xTweetAuthRevision)
        ? ((safePersisted as Record<string, unknown>).xTweetAuthRevision as number)
        : 0,
    telegramFollows: normalizeTelegramFollows(safePersisted.telegramFollows),
    // 确保 subscription 相关状态包含 trending 键
    subscriptionRepos: {
      'most-stars': [],
      'most-forks': [],
      'most-dev': [],
      trending: [],
      ...((safePersisted.subscriptionRepos as Record<string, unknown>) || {}),
    },
    subscriptionLastRefresh: {
      'most-stars': null,
      'most-forks': null,
      'most-dev': null,
      trending: null,
      ...(((safePersisted as Record<string, unknown>).subscriptionLastRefresh as Record<
        string,
        unknown
      >) || {}),
    },
    // 确保 subscriptionChannels 包含 trending，且所有频道都有 nameEn（兼容旧数据）
    subscriptionChannels: (() => {
      const persisted = (safePersisted as Record<string, unknown>).subscriptionChannels;
      const defaultChannelsMap = new Map(defaultSubscriptionChannels.map((ch) => [ch.id, ch]));
      if (!Array.isArray(persisted)) return defaultSubscriptionChannels;
      // 合并：使用 persisted 的频道，但补全缺失的字段（nameEn、trending 等）
      return persisted
        .map((ch: unknown) => {
          const chRecord = ch as Record<string, unknown>;
          const defaultCh = defaultChannelsMap.get(chRecord.id as string);
          if (defaultCh) {
            return {
              ...(chRecord as Partial<SubscriptionChannel>),
              name: defaultCh.name, // 始终使用中文名称（默认定义）
              nameEn:
                (chRecord.nameEn as string) ||
                defaultCh.nameEn ||
                (chRecord.name as string) ||
                defaultCh.nameEn,
              icon: (chRecord.icon as string) || defaultCh.icon,
              description: (chRecord.description as string) || defaultCh.description,
            } as unknown as SubscriptionChannel;
          }
          return chRecord as unknown as SubscriptionChannel;
        })
        .concat(
          defaultSubscriptionChannels.filter(
            (dch) =>
              !persisted.some((ch: unknown) => (ch as Record<string, unknown>).id === dch.id),
          ),
        );
    })(),
    proxyConfig: (() => {
      const p = (safePersisted as Record<string, unknown>).proxyConfig;
      if (p && typeof p === 'object') {
        const obj = p as Record<string, unknown>;
        const validType = obj.type === 'http' || obj.type === 'socks5' ? obj.type : 'http';
        const validHost = typeof obj.host === 'string' ? obj.host : '';
        const validPort =
          typeof obj.port === 'number' && Number.isFinite(obj.port) ? obj.port : 7890;
        return {
          enabled: typeof obj.enabled === 'boolean' ? obj.enabled : false,
          type: validType as import('../../types').ProxyType,
          host: validHost,
          port: validPort,
          username: typeof obj.username === 'string' ? obj.username : undefined,
          password: typeof obj.password === 'string' ? obj.password : undefined,
        };
      }
      return { enabled: false, type: 'http' as const, host: '', port: 7890 };
    })(),
    rpcDownloadConfig: (() => {
      const r = (safePersisted as Record<string, unknown>).rpcDownloadConfig;
      if (r && typeof r === 'object') {
        const obj = r as Record<string, unknown>;
        return {
          enabled: typeof obj.enabled === 'boolean' ? obj.enabled : false,
          host: typeof obj.host === 'string' ? obj.host : '',
          port: typeof obj.port === 'number' && Number.isFinite(obj.port) ? obj.port : 6800,
          secret: typeof obj.secret === 'string' ? obj.secret : undefined,
        };
      }
      return { enabled: false, host: '', port: 6800 };
    })(),
    routeMode: (() => {
      const m = (safePersisted as Record<string, unknown>).routeMode;
      return m === 'backend' || m === 'browser' ? m : 'auto';
    })(),
    headerMenuConfig: (() => {
      const persisted = (safePersisted as Record<string, unknown>).headerMenuConfig;
      if (!Array.isArray(persisted)) return defaultHeaderMenuConfig;
      // 合并：确保所有默认菜单都存在，保留用户自定义的 visible/order
      // 防御性过滤：跳过非对象或 null 的损坏数据
      const persistedMap = new Map(
        persisted
          .filter(
            (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
          )
          .map((item) => [item.id, item]),
      );
      return defaultHeaderMenuConfig.map((defaultItem) => {
        const persistedItem = persistedMap.get(defaultItem.id);
        if (!persistedItem) return defaultItem;
        const isRequired = REQUIRED_HEADER_MENU_IDS.has(defaultItem.id);
        return {
          ...defaultItem,
          visible: isRequired
            ? true
            : typeof persistedItem.visible === 'boolean'
              ? persistedItem.visible
              : defaultItem.visible,
          order: typeof persistedItem.order === 'number' ? persistedItem.order : defaultItem.order,
        };
      });
    })(),
  };
};

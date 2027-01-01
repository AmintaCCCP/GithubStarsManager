import type { StoreApi } from 'zustand';
import type { AppLanguage } from '../i18n/languages';
import type {
  AppState,
  Gist,
  GistCategoryId,
  GistFolder,
  GistSearchFilters,
  GistSyncConfig,
  ThemeMode,
  Repository,
  Release,
  AIConfig,
  WebDAVConfig,
  EmbeddingConfig,
  VectorSearchConfig,
  VectorSearchStatus,
  McpServiceConfig,
  VectorIndexingState,
  ProxyConfig,
  RpcDownloadConfig,
  SearchFilters,
  SimilarViewState,
  SmartView,
  AiBatchDraftItem,
  AiBatchUndoSnapshot,
  GitHubUser,
  Category,
  AssetFilter,
  UpdateNotification,
  AnalysisProgress,
  DiscoveryChannel,
  DiscoveryChannelId,
  DiscoveryHydrationState,
  DiscoveryRepo,
  DiscoveryPlatform,
  ExternalFeedKind,
  ProgrammingLanguage,
  SortBy,
  SortOrder,
  TrendingTimeRange,
  WeeklySyncStatus,
  XTweetAuth,
  TopicCategory,
  CustomReleaseRepository,
  ReleaseSourceId,
  ReleaseSourceSettings,
  HeaderMenuItem,
  SyncMode,
  TranslationEngine,
  RepositoryCardFieldId,
  RepositoryCardActionPreference,
  RepositoryChatSettings,
  AICachePolicy,
  ThemeTokens,
  TrendingSnapshot,
} from '../types';
import type { ThemePresetId } from '../constants/themePresets';
import type { GitHubListsApiService } from '../services/githubListsApi';

export interface AppActions {
  // Auth actions
  setUser: (user: GitHubUser | null) => void;
  setGitHubToken: (token: string | null) => void;
  logout: () => void;

  // Repository actions
  setRepositories: (repos: Repository[], options?: { allowEmpty?: boolean }) => void;
  updateRepository: (repo: Repository) => void;
  /** 批量更新多个仓库的指定字段，保留当前过滤的 searchResults 不被重置 */
  updateRepositoriesMetadata: (updates: { id: number; patch: Partial<Repository> }[]) => void;
  addRepository: (repo: Repository) => void;
  /** 批量添加或按身份合并多个仓库，保留自定义字段、AI 字段与当前过滤的 searchResults */
  addRepositories: (repos: Repository[]) => void;
  setLoading: (loading: boolean) => void;
  setSyncingStars: (syncing: boolean) => void;
  setLastSync: (timestamp: string) => void;
  setSyncMode: (mode: SyncMode) => void;
  pushCategoriesToLists: (api: GitHubListsApiService, categoryIds?: string[]) => Promise<void>;
  resetListsPush: () => void;
  setListsPushError: (error: string | null) => void;
  deleteRepository: (repoId: number) => void;
  /** 批量删除多个仓库及其关联 Release/订阅/已读记录 */
  deleteRepositories: (repoIds: number[]) => void;
  setAnalyzingRepository: (repoId: number, isAnalyzing: boolean) => void;

  // Gist actions
  setGists: (gists: Gist[], options?: { allowEmpty?: boolean }) => void;
  setStarredGists: (gists: Gist[], options?: { allowEmpty?: boolean }) => void;
  setLocalSnippets: (snippets: Gist[]) => void;
  upsertLocalSnippet: (snippet: Gist) => void;
  deleteLocalSnippet: (snippetId: string) => void;
  setGistFolders: (folders: GistFolder[]) => void;
  setSnippetFolderMap: (map: Record<string, string>) => void;
  assignSnippetFolder: (snippetIds: string[], folderId: string | null) => void;
  updateGist: (gist: Gist) => void;
  deleteGist: (gistId: string) => void;
  setGistSearchFilters: (filters: Partial<GistSearchFilters>) => void;
  setGistSearchResults: (results: Gist[]) => void;
  setSelectedGistCategory: (category: GistCategoryId) => void;
  setAnalyzingGist: (gistId: string, isAnalyzing: boolean) => void;

  // AI actions
  addAIConfig: (config: AIConfig) => void;
  updateAIConfig: (id: string, updates: Partial<AIConfig>) => void;
  deleteAIConfig: (id: string) => void;
  setActiveAIConfig: (id: string | null) => void;
  setAIConfigs: (configs: AIConfig[]) => void;
  setRepositoryChatSettings: (settings: Partial<RepositoryChatSettings>) => void;
  setAICacheSettings: (patch: {
    releaseSummary?: Partial<AICachePolicy>;
    discoveryAnalysis?: Partial<AICachePolicy>;
  }) => void;

  // WebDAV actions
  addWebDAVConfig: (config: WebDAVConfig) => void;
  updateWebDAVConfig: (id: string, updates: Partial<WebDAVConfig>) => void;
  deleteWebDAVConfig: (id: string) => void;
  setActiveWebDAVConfig: (id: string | null) => void;
  setWebDAVConfigs: (configs: WebDAVConfig[]) => void;
  setLastBackup: (timestamp: string) => void;

  // Secret Gist Cloud Sync actions
  setGistSyncConfig: (patch: Partial<GistSyncConfig>) => void;
  resetGistSyncConfig: () => void;

  // Embedding actions
  addEmbeddingConfig: (config: EmbeddingConfig) => void;
  updateEmbeddingConfig: (id: string, updates: Partial<EmbeddingConfig>) => void;
  setActiveEmbeddingConfig: (id: string | null) => void;
  setEmbeddingConfigs: (configs: EmbeddingConfig[]) => void;

  // Vector Search actions
  setVectorSearchConfig: (config: Partial<VectorSearchConfig>) => void;
  setVectorSearchStatus: (status: VectorSearchStatus | undefined, identity?: string) => void;
  clearVectorSearchStatusByBackend: (backend: import('../types').VectorStorageBackend) => void;
  setVectorIndexingState: (state: Partial<VectorIndexingState>) => void;

  // MCP service (local prefs; backend SQLite is source of truth when connected)
  setMcpConfig: (config: Partial<McpServiceConfig>) => void;

  // Similar repositories view actions
  startSimilarView: (anchor: Repository, requestId: string) => void;
  enterSimilarView: (repos: Repository[], anchor: Repository, requestId?: string) => void;
  failSimilarView: (error: string, requestId?: string) => void;
  resetSimilarView: () => void;
  exitSimilarView: () => void;
  restoreSimilarView: (view: SimilarViewState | null) => void;

  // Search actions
  setSearchFilters: (filters: Partial<SearchFilters>) => void;
  replaceSearchFilters: (filters: SearchFilters) => void;
  applySmartView: (view: SmartView, resolvedCategoryId?: string) => void;
  setSearchResults: (results: Repository[]) => void;
  setSearchMatchReasons: (reasons: Record<number, string>) => void;
  setShowSearchMatchReasons: (show: boolean) => void;

  // Batch AI review & undo actions (runtime-only)
  setAiBatchDrafts: (drafts: AiBatchDraftItem[]) => void;
  setAiBatchReviewOpen: (open: boolean) => void;
  updateAiBatchDraft: (repoId: number, updates: Partial<AiBatchDraftItem>) => void;
  toggleAllAiBatchDrafts: (repoIds: number[], selected: boolean) => void;
  commitAiBatchReview: (
    patches: Array<{ id: number; patch: Partial<Repository> }>,
    snapshot: AiBatchUndoSnapshot,
  ) => void;
  undoLastAiBatchReview: () => AiBatchUndoSnapshot | null;

  // Release actions
  setReleases: (releases: Release[], options?: { allowEmpty?: boolean }) => void;
  addReleases: (releases: Release[]) => void;
  /** 按 id 合并更新已存在 Release 的资产/元数据；内容变化后重置为未读（is_read=false 并从 readReleases 移除） */
  upsertReleases: (releases: Release[]) => void;
  toggleReleaseSubscription: (repoId: number) => void;
  batchSubscribeReleases: (repoIds: number[]) => void;
  batchUnsubscribeReleases: (repoIds: number[]) => void;
  removeReleasesByRepoFullName: (fullName: string) => void;
  /** 标记 Release 已读；被标记的条目同时清空 updated_asset_ids（“资产已更新”标识随已读消失） */
  markReleaseAsRead: (releaseId: number) => void;
  /** 点击某条资产后清除其"资产已更新"标识（从 updated_asset_ids 移除），不影响 Release 级未读状态 */
  markAssetAsRead: (assetId: number) => void;
  markAllReleasesAsRead: () => void;
  setReleaseSourceSettings: (settings: ReleaseSourceSettings) => void;
  toggleReleaseSource: (sourceId: ReleaseSourceId) => void;
  setReleaseSourceRepositories: (
    sourceId: ReleaseSourceId,
    repos: CustomReleaseRepository[],
  ) => void;
  addReleaseSourceRepository: (sourceId: ReleaseSourceId, repo: CustomReleaseRepository) => void;
  removeReleaseSourceRepository: (sourceId: ReleaseSourceId, fullName: string) => void;
  updateReleaseSourceRepository: (
    sourceId: ReleaseSourceId,
    fullName: string,
    updates: Partial<CustomReleaseRepository>,
  ) => void;
  updateReleaseSourceRepositories: (
    updates: Array<{
      sourceId: ReleaseSourceId;
      fullName: string;
      updates: Partial<CustomReleaseRepository>;
    }>,
  ) => void;

  // Fork actions
  markForkAsRead: (forkId: number) => void;

  // Category actions
  addCustomCategory: (category: Category) => void;
  updateCustomCategory: (id: string, updates: Partial<Category>) => void;
  updateDefaultCategory: (id: string, updates: Partial<Category>) => void;
  resetDefaultCategory: (id: string) => void;
  resetDefaultCategoryNameIcon: (id: string) => void;
  resetDefaultCategoryKeywords: (id: string) => void;
  deleteCustomCategory: (id: string) => void;
  hideDefaultCategory: (id: string) => void;
  showDefaultCategory: (id: string) => void;
  setCategoryOrder: (order: string[]) => void;
  setCategoryMatchMode: (mode: 'legacy' | 'effective') => void;

  // Smart View actions
  addSmartView: (view: SmartView) => void;
  updateSmartView: (id: string, updates: Partial<Omit<SmartView, 'id'>>) => void;
  deleteSmartView: (id: string) => void;
  setActiveSmartViewId: (id: string | null) => void;

  // Asset Filter actions
  addAssetFilter: (filter: AssetFilter) => void;
  updateAssetFilter: (id: string, updates: Partial<AssetFilter>) => void;
  deleteAssetFilter: (id: string) => void;

  // UI actions
  setThemeMode: (mode: ThemeMode) => void;
  setSystemTheme: (systemTheme: 'light' | 'dark') => void;
  setThemePresetLight: (preset: ThemePresetId) => void;
  setThemePresetDark: (preset: ThemePresetId) => void;
  setCurrentView: (
    view: 'repositories' | 'gists' | 'releases' | 'forks' | 'settings' | 'subscription',
  ) => void;
  setSettingsReturnView: (
    view: 'repositories' | 'gists' | 'releases' | 'forks' | 'settings' | 'subscription' | null,
  ) => void;
  setSelectedCategory: (category: string) => void;
  setLanguage: (language: AppLanguage) => void;
  setTranslationEngine: (engine: TranslationEngine) => void;
  setAutoTranslateRepoDescription: (enabled: boolean) => void;
  setReadmeModalOpen: (open: boolean) => void;
  setHeaderMenuConfig: (config: HeaderMenuItem[]) => void;

  // Hydration state
  setHasHydrated: (hydrated: boolean) => void;

  // Update actions
  setUpdateNotification: (notification: UpdateNotification | null) => void;
  dismissUpdateNotification: () => void;
  setAutoUpdateCheckEnabled: (enabled: boolean) => void;
  setUpdatePromptDismissedVersion: (version: string | null) => void;

  // Update Analysis Progress
  setAnalysisProgress: (newProgress: AnalysisProgress) => void;

  // Backend actions
  setBackendApiSecret: (secret: string | null) => void;

  // Proxy actions
  setProxyConfig: (updates: Partial<ProxyConfig>) => void;
  setRouteMode: (mode: import('../types').RouteMode) => void;

  // RPC Download actions
  setRpcDownloadConfig: (updates: Partial<RpcDownloadConfig>) => void;

  // Repository list view actions
  setRepositoryViewMode: (mode: 'grid' | 'list' | 'graph') => void;

  // Local auto rules actions
  addLocalAutoRule: (rule: import('../types/localRule').LocalAutoRule) => void;
  updateLocalAutoRule: (
    id: string,
    updates: Partial<import('../types/localRule').LocalAutoRule>,
  ) => void;
  deleteLocalAutoRule: (id: string) => void;
  duplicateLocalAutoRule: (id: string) => void;
  reorderLocalAutoRules: (orderedIds: string[]) => void;
  setLocalRuleSettings: (updates: Partial<import('../types/localRule').LocalRuleSettings>) => void;
  applyLocalRuleBatch: (
    patches: { id: number; patch: Partial<Repository> }[],
    subscribeRepoIds: number[],
    snapshot: import('../types/localRule').LocalRuleUndoSnapshot,
  ) => void;
  undoLastLocalRuleBatch: () => import('../types/localRule').LocalRuleUndoSnapshot | null;

  // Local workspace runtime actions (non-persistent)
  setLocalWorkspaceState: (
    updates: Partial<import('./slices/localWorkspaceSlice').LocalWorkspaceRuntimeState>,
  ) => void;
  setLocalWorkspaceRepoMap: (
    repoPathMap: Record<string, import('./slices/localWorkspaceSlice').LocalRepoMatch>,
    lastScanAt?: number,
  ) => void;
  upsertLocalWorkspaceRepo: (match: import('./slices/localWorkspaceSlice').LocalRepoMatch) => void;
  setLocalWorkspaceConfigModalOpen: (open: boolean) => void;

  // Release Timeline View actions
  setReleaseViewMode: (mode: 'timeline' | 'repository') => void;
  setReleaseShowMode: (mode: 'all' | 'unread' | 'updatable') => void;
  setReleaseLatestMode: (mode: 'all' | 'latest') => void;
  toggleReleaseSelectedFilter: (filterId: string) => void;
  clearReleaseSelectedFilters: () => void;
  setReleaseSearchQuery: (query: string) => void;
  toggleReleaseExpandedRepository: (repoId: number) => void;
  setReleaseIsRefreshing: (refreshing: boolean) => void;
  setIncludePreRelease: (include: boolean) => void;

  // Backup/Export key inclusion preference
  setIncludeKeysInBackup: (include: boolean) => void;

  // Fork Timeline View actions
  setForkSearchQuery: (query: string) => void;
  setForkIsRefreshing: (refreshing: boolean) => void;

  // Discovery actions
  setSelectedDiscoveryChannel: (channel: DiscoveryChannelId) => void;
  setDiscoveryLoading: (channel: DiscoveryChannelId, loading: boolean) => void;
  setDiscoveryLoadingMore: (channel: DiscoveryChannelId, loading: boolean) => void;
  setDiscoveryError: (channel: DiscoveryChannelId, error: string | null) => void;
  setDiscoveryLoadMoreError: (channel: DiscoveryChannelId, error: string | null) => void;
  setDiscoveryHydrationState: (
    channel: DiscoveryChannelId,
    state: DiscoveryHydrationState | null,
  ) => void;
  setDiscoveryRepos: (
    channel: DiscoveryChannelId,
    repos: DiscoveryRepo[],
    append?: boolean,
  ) => void;
  setDiscoveryLastRefresh: (channel: DiscoveryChannelId, timestamp: string) => void;
  updateDiscoveryRepo: (repo: DiscoveryRepo) => void;
  toggleDiscoveryChannel: (channelId: DiscoveryChannelId) => void;
  addExternalDiscoveryChannel: (
    name: string,
    sourceUrl: string,
    kind?: ExternalFeedKind,
  ) => DiscoveryChannelId | null;
  removeExternalDiscoveryChannel: (channelId: DiscoveryChannelId) => void;
  restoreExternalDiscoveryChannel: (channel: DiscoveryChannel, index?: number) => void;
  setDiscoveryPlatform: (platform: DiscoveryPlatform) => void;
  setDiscoveryLanguage: (language: ProgrammingLanguage) => void;
  setDiscoverySortBy: (sortBy: SortBy) => void;
  setDiscoverySortOrder: (sortOrder: SortOrder) => void;
  setDiscoverySearchQuery: (query: string) => void;
  setDiscoverySearchMode: (mode: 'keyword' | 'semantic') => void;
  setDiscoverySearchPhase: (phase: string | null) => void;
  setDiscoverySearchPhaseDetail: (detail: string | null) => void;
  setDiscoverySearchEmptyReason: (reason: 'recall_empty' | 'ai_empty' | null) => void;
  setDiscoverySelectedTopic: (topic: TopicCategory | null) => void;
  setDiscoveryHasMore: (channel: DiscoveryChannelId, hasMore: boolean) => void;
  setDiscoveryNextPage: (channel: DiscoveryChannelId, page: number) => void;
  setDiscoveryTotalCount: (channel: DiscoveryChannelId, count: number) => void;
  setTrendingTimeRange: (range: TrendingTimeRange) => void;
  setWeeklyOnlyCollected: (only: boolean) => void;
  setWeeklySyncStatus: (status: WeeklySyncStatus | null) => void;
  setXTweetSyncStatus: (status: WeeklySyncStatus | null) => void;
  /** 添加 X 推文频道关注（接受 @handle / handle / x.com 链接，重复添加忽略） */
  addXTweetFollow: (handle: string) => void;
  removeXTweetFollow: (handle: string) => void;
  /** 保存 X 推文频道登录鉴权 Cookie（覆盖旧值） */
  setXTweetAuth: (auth: XTweetAuth) => void;
  clearXTweetAuth: () => void;
  setTelegramSyncStatus: (status: WeeklySyncStatus | null) => void;
  /** 添加 Telegram 频道关注（接受 @channel / channel / t.me 链接，重复添加忽略） */
  addTelegramFollow: (channel: string) => void;
  removeTelegramFollow: (channel: string) => void;
  appendDiscoveryRepos: (channel: DiscoveryChannelId, repos: DiscoveryRepo[]) => void;

  // Theme tokens（开发守则 §14）
  /** 局部更新：内部与当前值合并，调用方不必自己展开（避免拿到过期的渲染值）。 */
  updateThemeTokens: (patch: Partial<ThemeTokens>) => void;
  /** 单键更新某个模式的颜色覆写；只合并该键，避免整份快照互相覆盖。 */
  setThemeModeColor: (
    mode: 'light' | 'dark',
    key: import('../types/themeTokens').ThemeColorTokenKey,
    color: string | null,
  ) => void;
  /** Trending 快照（开发守则 §7）：记一份榜单快照，去重与上限在 utils 里处理。 */
  recordTrendingSnapshot: (snapshot: TrendingSnapshot) => void;
  // 仓库卡片可见字段（开发守则 §14）
  /** 切换某个字段的显示；未提供的字段沿用当前值。 */
  setRepositoryCardField: (id: RepositoryCardFieldId, visible: boolean) => void;
  setRepositoryCardActions: (actions: RepositoryCardActionPreference[]) => void;
  setPluginCustomIcon: (pluginId: string, icon: string | null) => void;
}

export type AppStoreState = AppState & AppActions;
export type AppStoreSet = StoreApi<AppStoreState>['setState'];
export type AppStoreGet = StoreApi<AppStoreState>['getState'];
export type AppStoreSlice<T> = (set: AppStoreSet, get: AppStoreGet) => T;

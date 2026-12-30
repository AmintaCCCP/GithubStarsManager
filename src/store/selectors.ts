import type { Repository } from '../types';
import { isLegacySyntheticIdRecord, type RepositoryIdentity } from '../utils/repositoryIdentity';
import type { AppStoreState } from './types';

export type ReleaseTimelineRepository = Pick<
  Repository,
  'id' | 'full_name' | 'description' | 'language' | 'topics'
>;

const sameStringArray = (left: readonly string[], right: readonly string[]): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
};

const sameReleaseTimelineRepository = (
  left: ReleaseTimelineRepository,
  right: ReleaseTimelineRepository,
): boolean =>
  left.id === right.id &&
  left.full_name === right.full_name &&
  left.description === right.description &&
  left.language === right.language &&
  sameStringArray(left.topics, right.topics);

let cachedRepositoriesInput: Repository[] | null = null;
let cachedReleaseSubscriptionsInput: Set<number> | null = null;
let cachedSubscribedRepositories: ReleaseTimelineRepository[] = [];

/**
 * 仅投影已订阅仓库中 ReleaseTimeline 与 resolveReleaseSources 实际读取的字段，
 * 并在投影结果结构等价时保持引用稳定，避免未订阅仓库或仅 AI 字段更新触发重渲染。
 */
export const selectSubscribedReleaseRepositories = (
  state: Pick<AppStoreState, 'repositories' | 'releaseSubscriptions'>,
): ReleaseTimelineRepository[] => {
  const { repositories, releaseSubscriptions } = state;
  if (
    repositories === cachedRepositoriesInput &&
    releaseSubscriptions === cachedReleaseSubscriptionsInput
  ) {
    return cachedSubscribedRepositories;
  }

  const next: ReleaseTimelineRepository[] = [];
  for (const repo of repositories) {
    if (!releaseSubscriptions.has(repo.id)) continue;
    next.push({
      id: repo.id,
      full_name: repo.full_name,
      description: repo.description,
      language: repo.language,
      topics: Array.isArray(repo.topics) ? repo.topics : [],
    });
  }

  const unchanged =
    next.length === cachedSubscribedRepositories.length &&
    next.every((item, index) =>
      sameReleaseTimelineRepository(item, cachedSubscribedRepositories[index]),
    );

  cachedRepositoriesInput = repositories;
  cachedReleaseSubscriptionsInput = releaseSubscriptions;
  if (unchanged) {
    return cachedSubscribedRepositories;
  }

  cachedSubscribedRepositories = next;
  return next;
};

export const EMPTY_STARRED_REPOSITORY_IDENTITIES: readonly RepositoryIdentity[] = Object.freeze([]);

let cachedIdentityRepositoriesInput: Repository[] | null = null;
let cachedStarredRepositoryIdentities: readonly RepositoryIdentity[] =
  EMPTY_STARRED_REPOSITORY_IDENTITIES;

const sameStarredRepositoryIdentity = (
  left: RepositoryIdentity,
  right: RepositoryIdentity,
): boolean => left.id === right.id && left.full_name === right.full_name;

/**
 * 仅投影已收藏仓库中身份匹配（findIdentityMatch）实际读取的字段：
 * 真实 GitHub 仓库仅保留 id，历史合成 id 记录保留 id 与 full_name。
 * 在身份集合结构等价时返回同一数组引用，避免 AI 分析/标签编辑等非身份变更
 * 触发 DiscoveryView 重渲染及 WeakMap 身份索引重建。
 */
export const selectStarredRepositoryIdentities = (
  state: Pick<AppStoreState, 'repositories'>,
): readonly RepositoryIdentity[] => {
  const { repositories } = state;
  if (!Array.isArray(repositories) || repositories.length === 0) {
    cachedIdentityRepositoriesInput = Array.isArray(repositories) ? repositories : null;
    cachedStarredRepositoryIdentities = EMPTY_STARRED_REPOSITORY_IDENTITIES;
    return EMPTY_STARRED_REPOSITORY_IDENTITIES;
  }
  if (repositories === cachedIdentityRepositoriesInput) {
    return cachedStarredRepositoryIdentities;
  }

  const next: RepositoryIdentity[] = repositories.map((repo) => ({
    id: repo.id,
    full_name: isLegacySyntheticIdRecord(repo) ? repo.full_name : '',
  }));

  const unchanged =
    next.length === cachedStarredRepositoryIdentities.length &&
    next.every((item, index) =>
      sameStarredRepositoryIdentity(item, cachedStarredRepositoryIdentities[index]),
    );

  cachedIdentityRepositoriesInput = repositories;
  if (unchanged) {
    return cachedStarredRepositoryIdentities;
  }

  cachedStarredRepositoryIdentities = next;
  return next;
};

/**
 * 将显示模式偏好解析为实际深浅主题：system 跟随操作系统，其余直接生效。
 */
export const resolveTheme = (
  themeMode: AppStoreState['themeMode'],
  systemTheme: AppStoreState['systemTheme'],
): 'light' | 'dark' => (themeMode === 'system' ? systemTheme : themeMode);

/**
 * Domain selectors intentionally return only the state and actions a caller
 * renders or invokes. Consumers must wrap aggregate selectors with
 * `useShallow` so unrelated Store changes retain the previous selection.
 */
export const selectAppShellState = (state: AppStoreState) => ({
  isAuthenticated: state.isAuthenticated,
  user: state.user,
  githubToken: state.githubToken,
  currentView: state.currentView,
  selectedCategory: state.selectedCategory,
  themeMode: state.themeMode,
  systemTheme: state.systemTheme,
  themePresetLight: state.themePresetLight,
  themePresetDark: state.themePresetDark,
  themeTokens: state.themeTokens,
  language: state.language,
  hasHydrated: state.hasHydrated,
  setSelectedCategory: state.setSelectedCategory,
  setSettingsReturnView: state.setSettingsReturnView,
});

export const selectReleaseTimelineState = (state: AppStoreState) => ({
  releases: state.releases,
  subscribedRepositories: selectSubscribedReleaseRepositories(state),
  releaseSubscriptions: state.releaseSubscriptions,
  releaseSourceSettings: state.releaseSourceSettings,
  readReleases: state.readReleases,
  githubToken: state.githubToken,
  language: state.language,
  assetFilters: state.assetFilters,
  addReleases: state.addReleases,
  upsertReleases: state.upsertReleases,
  markReleaseAsRead: state.markReleaseAsRead,
  markAssetAsRead: state.markAssetAsRead,
  markAllReleasesAsRead: state.markAllReleasesAsRead,
  batchUnsubscribeReleases: state.batchUnsubscribeReleases,
  removeReleasesByRepoFullName: state.removeReleasesByRepoFullName,
  updateRepository: state.updateRepository,
  updateRepositoriesMetadata: state.updateRepositoriesMetadata,
  removeReleaseSourceRepository: state.removeReleaseSourceRepository,
  updateReleaseSourceRepository: state.updateReleaseSourceRepository,
  updateReleaseSourceRepositories: state.updateReleaseSourceRepositories,
  releaseViewMode: state.releaseViewMode,
  releaseSelectedFilters: state.releaseSelectedFilters,
  releaseSearchQuery: state.releaseSearchQuery,
  releaseExpandedRepositories: state.releaseExpandedRepositories,
  releaseIsRefreshing: state.releaseIsRefreshing,
  setReleaseViewMode: state.setReleaseViewMode,
  toggleReleaseSelectedFilter: state.toggleReleaseSelectedFilter,
  clearReleaseSelectedFilters: state.clearReleaseSelectedFilters,
  setReleaseSearchQuery: state.setReleaseSearchQuery,
  toggleReleaseExpandedRepository: state.toggleReleaseExpandedRepository,
  setReleaseIsRefreshing: state.setReleaseIsRefreshing,
  includePreRelease: state.includePreRelease,
  setIncludePreRelease: state.setIncludePreRelease,
  releaseShowMode: state.releaseShowMode,
  setReleaseShowMode: state.setReleaseShowMode,
  releaseLatestMode: state.releaseLatestMode,
  setReleaseLatestMode: state.setReleaseLatestMode,
});

export const selectForkTimelineState = (state: AppStoreState) => ({
  user: state.user,
  forks: state.forks,
  readForks: state.readForks,
  githubToken: state.githubToken,
  language: state.language,
  markForkAsRead: state.markForkAsRead,
  forkSearchQuery: state.forkSearchQuery,
  forkIsRefreshing: state.forkIsRefreshing,
  setForkSearchQuery: state.setForkSearchQuery,
  setForkIsRefreshing: state.setForkIsRefreshing,
});

export const selectGistViewState = (state: AppStoreState) => ({
  user: state.user,
  githubToken: state.githubToken,
  gists: state.gists,
  starredGists: state.starredGists,
  localSnippets: state.localSnippets,
  gistFolders: state.gistFolders,
  snippetFolderMap: state.snippetFolderMap,
  gistSearchFilters: state.gistSearchFilters,
  gistSearchResults: state.gistSearchResults,
  selectedGistCategory: state.selectedGistCategory,
  aiConfigs: state.aiConfigs,
  activeAIConfig: state.activeAIConfig,
  language: state.language,
  setGists: state.setGists,
  setStarredGists: state.setStarredGists,
  setLocalSnippets: state.setLocalSnippets,
  upsertLocalSnippet: state.upsertLocalSnippet,
  deleteLocalSnippet: state.deleteLocalSnippet,
  setGistFolders: state.setGistFolders,
  setSnippetFolderMap: state.setSnippetFolderMap,
  assignSnippetFolder: state.assignSnippetFolder,
  updateGist: state.updateGist,
  deleteGist: state.deleteGist,
  setGistSearchFilters: state.setGistSearchFilters,
  setGistSearchResults: state.setGistSearchResults,
  setSelectedGistCategory: state.setSelectedGistCategory,
  setAnalyzingGist: state.setAnalyzingGist,
});

export const selectDiscoveryViewState = (state: AppStoreState) => ({
  githubToken: state.githubToken,
  language: state.language,
  discoveryChannels: state.discoveryChannels,
  discoveryRepos: state.discoveryRepos,
  discoveryLastRefresh: state.discoveryLastRefresh,
  discoveryIsLoading: state.discoveryIsLoading,
  discoveryIsLoadingMore: state.discoveryIsLoadingMore,
  discoveryError: state.discoveryError,
  discoveryLoadMoreError: state.discoveryLoadMoreError,
  discoveryHydrationState: state.discoveryHydrationState,
  selectedDiscoveryChannel: state.selectedDiscoveryChannel,
  setSelectedDiscoveryChannel: state.setSelectedDiscoveryChannel,
  setDiscoveryLoading: state.setDiscoveryLoading,
  setDiscoveryLoadingMore: state.setDiscoveryLoadingMore,
  setDiscoveryError: state.setDiscoveryError,
  setDiscoveryLoadMoreError: state.setDiscoveryLoadMoreError,
  setDiscoveryHydrationState: state.setDiscoveryHydrationState,
  setDiscoveryRepos: state.setDiscoveryRepos,
  setDiscoveryLastRefresh: state.setDiscoveryLastRefresh,
  updateDiscoveryRepo: state.updateDiscoveryRepo,
  aiConfigs: state.aiConfigs,
  activeAIConfig: state.activeAIConfig,
  analysisProgress: state.analysisProgress,
  setAnalysisProgress: state.setAnalysisProgress,
  discoveryPlatform: state.discoveryPlatform,
  setDiscoveryPlatform: state.setDiscoveryPlatform,
  discoveryLanguage: state.discoveryLanguage,
  setDiscoveryLanguage: state.setDiscoveryLanguage,
  discoverySortBy: state.discoverySortBy,
  setDiscoverySortBy: state.setDiscoverySortBy,
  discoverySortOrder: state.discoverySortOrder,
  setDiscoverySortOrder: state.setDiscoverySortOrder,
  discoverySearchQuery: state.discoverySearchQuery,
  setDiscoverySearchQuery: state.setDiscoverySearchQuery,
  discoverySearchMode: state.discoverySearchMode,
  setDiscoverySearchMode: state.setDiscoverySearchMode,
  discoverySearchPhase: state.discoverySearchPhase,
  setDiscoverySearchPhase: state.setDiscoverySearchPhase,
  discoverySearchPhaseDetail: state.discoverySearchPhaseDetail,
  setDiscoverySearchPhaseDetail: state.setDiscoverySearchPhaseDetail,
  discoverySearchEmptyReason: state.discoverySearchEmptyReason,
  setDiscoverySearchEmptyReason: state.setDiscoverySearchEmptyReason,
  discoverySelectedTopic: state.discoverySelectedTopic,
  setDiscoverySelectedTopic: state.setDiscoverySelectedTopic,
  discoveryHasMore: state.discoveryHasMore,
  setDiscoveryHasMore: state.setDiscoveryHasMore,
  discoveryNextPage: state.discoveryNextPage,
  setDiscoveryNextPage: state.setDiscoveryNextPage,
  discoveryTotalCount: state.discoveryTotalCount,
  setDiscoveryTotalCount: state.setDiscoveryTotalCount,
  appendDiscoveryRepos: state.appendDiscoveryRepos,
  trendingTimeRange: state.trendingTimeRange,
  setTrendingTimeRange: state.setTrendingTimeRange,
  weeklyOnlyCollected: state.weeklyOnlyCollected,
  weeklySyncStatus: state.weeklySyncStatus,
  setWeeklyOnlyCollected: state.setWeeklyOnlyCollected,
  xTweetFollows: state.xTweetFollows,
  xTweetAuth: state.xTweetAuth,
  xTweetAuthRevision: state.xTweetAuthRevision,
  xTweetSyncStatus: state.xTweetSyncStatus,
  setXTweetSyncStatus: state.setXTweetSyncStatus,
  addXTweetFollow: state.addXTweetFollow,
  removeXTweetFollow: state.removeXTweetFollow,
  setXTweetAuth: state.setXTweetAuth,
  clearXTweetAuth: state.clearXTweetAuth,
  telegramFollows: state.telegramFollows,
  telegramSyncStatus: state.telegramSyncStatus,
  setTelegramSyncStatus: state.setTelegramSyncStatus,
  addTelegramFollow: state.addTelegramFollow,
  removeTelegramFollow: state.removeTelegramFollow,
});

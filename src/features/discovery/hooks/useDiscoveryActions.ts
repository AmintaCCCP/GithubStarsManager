import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  DEFAULT_AI_CACHE_SETTINGS,
  type DiscoveryChannelId,
  type PaginatedDiscoveryRepositories,
} from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { selectDiscoveryViewState } from '../../../store/selectors';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { abortWeeklySync, syncWeeklyChannel } from '../../../services/weeklyIssuesService';
import { abortXTweetSync, syncXTweetChannel } from '../../../services/xTweetService';
import { abortTelegramSync, syncTelegramChannel } from '../../../services/telegramService';
import { syncFollowingRadarChannel } from '../../../services/followingRadarService';
import { loadExternalDiscoveryFeed } from '../../../services/externalDiscoveryFeed';
import { isExternalDiscoveryChannelId } from '../../../utils/discoveryFeeds';
import { AIService, isAbortError } from '../../../services/aiService';
import { isGrepRateLimitError } from '../../../services/grepAppService';
import { searchRepositoriesSemantically } from '../../../services/semanticRepoSearchService';
import {
  discoveryAnalysisStorage,
  type DiscoveryAnalysisData,
} from '../../../services/discoveryAnalysisStorage';
import {
  isValidGitHubRepositoryId,
  matchesDiscoveryRepoIdentity,
} from '../../../utils/repositoryIdentity';
import { toUserFacingError } from '../../../utils/userFacingError';
import { useAIConfigStatus } from '../../../hooks/useAIConfigStatus';
import { useDialog } from '../../../hooks/useDialog';
import { useAuthSessionGeneration } from '../../../hooks/useAuthSessionGeneration';
import { aiAnalysisJobController, useAIAnalysisJobs } from '../../../hooks/aiAnalysisJobController';
import { isPlatformFilteredDiscoveryChannel } from '../application/channelFilterSignature';
import { useFollowingRadarPrefs } from './useFollowingRadarPrefs';

const getChannelRequestSignature = (
  state: ReturnType<typeof selectDiscoveryViewState>,
  channelId: DiscoveryChannelId,
) => {
  const common = [state.githubToken, state.discoveryPlatform];
  if (isExternalDiscoveryChannelId(channelId)) {
    return JSON.stringify([
      ...common,
      state.discoveryChannels.find((channel) => channel.id === channelId)?.sourceUrl,
    ]);
  }
  switch (channelId) {
    case 'trending':
      return JSON.stringify([...common, state.trendingTimeRange]);
    case 'topic':
      return JSON.stringify([...common, state.discoverySelectedTopic]);
    // 搜索模式纳入签名：关键词 ↔ AI 语义切换时作废在途请求并触发重搜；
    // 语义搜索不支持按平台筛选，排除 discoveryPlatform 避免平台状态变更误伤在途语义请求
    case 'search':
      return JSON.stringify(
        state.discoverySearchMode === 'semantic'
          ? [
              state.githubToken,
              state.discoverySearchQuery,
              state.discoverySearchMode,
              state.discoveryLanguage,
              state.discoverySortBy,
              state.discoverySortOrder,
            ]
          : [
              ...common,
              state.discoverySearchQuery,
              state.discoverySearchMode,
              state.discoveryLanguage,
              state.discoverySortBy,
              state.discoverySortOrder,
            ],
      );
    // 周刊过滤为客户端行为，但签名纳入 weeklyOnlyCollected 以便切换过滤器时重跑入口重建切片
    case 'weekly':
      return JSON.stringify([...common, state.weeklyOnlyCollected]);
    // 关注列表/鉴权变化会改变抓取范围，纳入签名作废旧请求
    // （修订号区分"不同 Cookie 之间的切换"，布尔值做不到）
    case 'x-tweet':
      return JSON.stringify([
        ...common,
        state.xTweetFollows,
        state.xTweetAuth !== null,
        state.xTweetAuthRevision,
      ]);
    case 'telegram':
      return JSON.stringify([...common, state.telegramFollows]);
    case 'following-radar': {
      const radarPrefs = useFollowingRadarPrefs.getState();
      return JSON.stringify([state.githubToken, radarPrefs.windowDays, radarPrefs.sortBy]);
    }
    default:
      return JSON.stringify(common);
  }
};

// Survives DiscoveryView remounts (SPA navigation) so returning to the search
// tab with the same query/mode does not restart a completed or cancelled search.
let lastSettledSearchKey: string | null = null;

export interface DiscoverySearchKeyOptions {
  owner?: string | null;
  platform?: string;
  language?: string;
  sortBy?: string;
  sortOrder?: string;
}

export const buildDiscoverySearchKey = (
  query: string,
  mode: string,
  options: DiscoverySearchKeyOptions = {},
): string =>
  JSON.stringify([
    options.owner ?? '',
    query.trim(),
    mode,
    mode === 'semantic' ? '' : (options.platform ?? ''),
    options.language ?? '',
    options.sortBy ?? '',
    options.sortOrder ?? '',
  ]);

export const getLastSettledSearchKey = (): string | null => lastSettledSearchKey;

const getAuthSessionIdentity = (current: {
  githubToken?: string | null;
  user?: { id?: number | string | null; login?: string | null } | null;
}): string =>
  `${current.githubToken ?? ''}\u0000${current.user?.id ?? ''}\u0000${current.user?.login ?? ''}`;

/**
 * Owns network-backed Discovery loading and AI analysis. UI scrolling and view
 * composition remain in DiscoveryView, while stale topic response protection
 * and all service construction stay in this feature boundary.
 */
export const useDiscoveryActions = (scrollContainerRef: RefObject<HTMLDivElement | null>) => {
  const state = useAppStore(useShallow(selectDiscoveryViewState));
  const { toast, confirm } = useDialog();
  const { discovery: discoveryJob } = useAIAnalysisJobs();
  const isAnalyzing = discoveryJob.isRunning;
  const isAnalysisPaused = discoveryJob.isPaused;
  const channelRequestVersionRef = useRef<Partial<Record<DiscoveryChannelId, number>>>({});
  const channelLoadingVersionRef = useRef<Record<string, number>>({});
  const channelRequestControllersRef = useRef<Partial<Record<DiscoveryChannelId, AbortController>>>(
    {},
  );
  const latestStateRef = useRef(state);
  const authSessionIdentity = useAppStore((current) => getAuthSessionIdentity(current));
  const prevAuthSessionIdentityRef = useRef(authSessionIdentity);
  const { captureSession, isCurrentSession } = useAuthSessionGeneration(authSessionIdentity);
  useEffect(() => {
    latestStateRef.current = state;
  }, [state]);
  useEffect(() => {
    if (prevAuthSessionIdentityRef.current !== authSessionIdentity) {
      prevAuthSessionIdentityRef.current = authSessionIdentity;
      aiAnalysisJobController.abortJobImmediately('discovery', true);
    }
    const radarPrefs = useFollowingRadarPrefs.getState();
    if (radarPrefs.ownerSessionIdentity !== authSessionIdentity) {
      if (
        radarPrefs.ownerSessionIdentity !== null ||
        radarPrefs.followedCount > 0 ||
        radarPrefs.coveredCount > 0 ||
        radarPrefs.syncedAt !== null ||
        radarPrefs.budgetExhausted ||
        radarPrefs.stopReason !== null
      ) {
        radarPrefs.resetMeta(authSessionIdentity);
      } else {
        useFollowingRadarPrefs.setState({ ownerSessionIdentity: authSessionIdentity });
      }
    }
    const controllers = channelRequestControllersRef.current;
    const versions = channelRequestVersionRef.current;
    // 账号切换后旧会话的周刊/推文/频道同步进度不再属于当前页面，直接清空
    useAppStore.getState().setWeeklySyncStatus(null);
    useAppStore.getState().setXTweetSyncStatus(null);
    useAppStore.getState().setTelegramSyncStatus(null);
    return () => {
      // Revoke this instance's loading ownership before aborting so a pending
      // request cannot clear a replacement instance's loading state in finally.
      channelLoadingVersionRef.current = {};
      // 账号切换/卸载时中止外部频道仍在途的 GitHub 详情请求
      for (const [channelId, controller] of Object.entries(controllers)) {
        // Invalidate before aborting so the aborted request cannot write empty results.
        versions[channelId as DiscoveryChannelId] =
          (versions[channelId as DiscoveryChannelId] ?? 0) + 1;
        controller?.abort();
        useAppStore.getState().setDiscoveryLoading(channelId as DiscoveryChannelId, false);
      }
      channelRequestControllersRef.current = {};
    };
  }, [authSessionIdentity]);
  const t = useT('discovery');
  const tRef = useRef(t);
  useEffect(() => {
    // 提交完成后同步引用，避免渲染期副作用
    tRef.current = t;
  }, [t]);

  const refreshChannel = useCallback(
    async (
      channelId: DiscoveryChannelId,
      page = 1,
      append = false,
      options?: { forceRefresh?: boolean },
    ) => {
      const currentState = latestStateRef.current;
      if (!currentState.githubToken) {
        toast(
          tRef.current('useDiscoveryActions.github-token-not-found-please-login-again'),
          'error',
        );
        return;
      }
      const requestVersion = (channelRequestVersionRef.current[channelId] ?? 0) + 1;
      channelRequestVersionRef.current[channelId] = requestVersion;
      const loadingKey = `${channelId}:${append ? 'append' : 'initial'}`;
      channelLoadingVersionRef.current[loadingKey] = requestVersion;
      const requestSession = captureSession();
      const requestPlatform = currentState.discoveryPlatform;
      const requestSignature = getChannelRequestSignature(currentState, channelId);
      const isCurrentRequest = () =>
        channelRequestVersionRef.current[channelId] === requestVersion &&
        isCurrentSession(requestSession) &&
        getChannelRequestSignature(useAppStore.getState(), channelId) === requestSignature;
      const ownsLoading = () => channelLoadingVersionRef.current[loadingKey] === requestVersion;

      if (append) {
        currentState.setDiscoveryLoadingMore(channelId, true);
        currentState.setDiscoveryLoadMoreError(channelId, null);
      } else {
        currentState.setDiscoveryLoading(channelId, true);
        currentState.setDiscoveryError?.(channelId, null);
      }
      let externalFeedController: AbortController | null = null;
      try {
        const api = createGitHubApiService(currentState.githubToken);
        let result: PaginatedDiscoveryRepositories;
        if (isExternalDiscoveryChannelId(channelId)) {
          // 新请求取代旧请求时中止旧请求仍在途的 GitHub 详情请求
          channelRequestControllersRef.current[channelId]?.abort();
          externalFeedController = new AbortController();
          channelRequestControllersRef.current[channelId] = externalFeedController;
          const channel = currentState.discoveryChannels.find((item) => item.id === channelId);
          const sourceUrl = channel?.sourceUrl;
          if (!sourceUrl) throw new Error('External discovery feed is not configured');
          result = await loadExternalDiscoveryFeed(
            sourceUrl,
            channelId,
            api,
            channel?.sourceKind ?? 'json',
            externalFeedController.signal,
          );
        } else
          switch (channelId) {
            case 'trending':
              result = await api.getTrendingRepositories(
                currentState.discoveryPlatform,
                page,
                20,
                currentState.trendingTimeRange,
              );
              break;
            case 'hot-release':
              result = await api.getHotReleaseRepositories(currentState.discoveryPlatform, page);
              break;
            case 'most-popular':
              result = await api.getMostPopular(currentState.discoveryPlatform, page);
              break;
            case 'topic':
              result = currentState.discoverySelectedTopic
                ? await api.getTopicRepositories(
                    currentState.discoverySelectedTopic,
                    currentState.discoveryPlatform,
                    page,
                  )
                : await api.getTrendingRepositories(currentState.discoveryPlatform, page);
              break;
            case 'search': {
              const searchQuery = currentState.discoverySearchQuery.trim();
              const activeConfig = currentState.aiConfigs.find(
                (config) => config.id === currentState.activeAIConfig,
              );
              // 语义模式要求 AI 配置完整可用（判定镜像 handleAnalyzePage）：配置存在但解密失败/
              // 密钥为空/缺端点/缺密钥/缺模型时与"无配置"同等处理，回退关键词搜索
              const isSemanticConfigReady = (
                config: typeof activeConfig,
              ): config is NonNullable<typeof activeConfig> =>
                !!config &&
                config.apiKeyStatus !== 'decrypt_failed' &&
                config.apiKeyStatus !== 'empty' &&
                !!config.baseUrl &&
                !!config.apiKey &&
                !!config.model;
              // 新搜索开始时清空上一轮语义搜索的进度与空态（含切回关键词模式后的残留清理）
              const semanticStore = useAppStore.getState();
              semanticStore.setDiscoverySearchPhase(null);
              semanticStore.setDiscoverySearchPhaseDetail(null);
              semanticStore.setDiscoverySearchEmptyReason(null);
              // 任何新的搜索请求（关键词或语义）启动前都中止在途语义搜索的
              // LLM / grep / GitHub 全链路请求——切回关键词模式时同样要停，不能
              // 只靠结果丢弃（版本守卫）而让旧请求继续烧配额
              channelRequestControllersRef.current['search']?.abort();
              if (
                currentState.discoverySearchMode === 'semantic' &&
                searchQuery &&
                isSemanticConfigReady(activeConfig)
              ) {
                // AI 语义分支：LLM 查询扩展 → grep.app 全网词法召回 → GitHub 元数据补全 → LLM 精选排序
                const semanticController = new AbortController();
                channelRequestControllersRef.current['search'] = semanticController;
                const aiService = new AIService(activeConfig, currentState.language);
                let emptyReason: 'recall_empty' | 'ai_empty' | null = null;
                try {
                  result = await searchRepositoriesSemantically(api, aiService, searchQuery, {
                    language: currentState.discoveryLanguage,
                    signal: semanticController.signal,
                    onPhase: (phase, detail) => {
                      // 只有当前请求有权写进度，避免被取代的旧请求覆盖新搜索的状态
                      if (!isCurrentRequest()) return;
                      // 存原始阶段 id（UI 据此渲染四步进度指示），补充明细（如补全计数）单独存
                      useAppStore.getState().setDiscoverySearchPhase(phase);
                      useAppStore.getState().setDiscoverySearchPhaseDetail(detail ?? null);
                    },
                    onFallback: (reason) => {
                      if (reason === 'ai_failed' || reason === 'unparseable') {
                        if (isCurrentRequest())
                          toast(tRef.current('discoveryView.semantic-fallback-toast'), 'warning');
                        return;
                      }
                      emptyReason = reason;
                    },
                  });
                  if (emptyReason && result.repos.length === 0 && isCurrentRequest()) {
                    useAppStore.getState().setDiscoverySearchEmptyReason(emptyReason);
                  }
                } catch (error) {
                  if (semanticController.signal.aborted || isAbortError(error)) {
                    // 用户取消/被新请求取代：静默返回空结果（后续 isCurrentRequest 守卫会丢弃写入）
                    result = { repos: [], hasMore: false, nextPageIndex: 1, totalCount: 0 };
                  } else if (isGrepRateLimitError(error)) {
                    // grep.app 限流（429）：专用提示，不再向上抛
                    // 请求已被新请求取代时旧请求无权汇报状态，429 提示静默丢弃（守卫风格同 onPhase/onFallback）
                    if (isCurrentRequest())
                      toast(tRef.current('discoveryView.semantic-rate-limited'), 'error');
                    result = { repos: [], hasMore: false, nextPageIndex: 1, totalCount: 0 };
                  } else {
                    throw error;
                  }
                } finally {
                  if (channelRequestVersionRef.current['search'] === requestVersion) {
                    useAppStore.getState().setDiscoverySearchPhase(null);
                    useAppStore.getState().setDiscoverySearchPhaseDetail(null);
                  }
                  if (channelRequestControllersRef.current['search'] === semanticController) {
                    delete channelRequestControllersRef.current['search'];
                  }
                }
              } else {
                if (
                  currentState.discoverySearchMode === 'semantic' &&
                  searchQuery &&
                  !isSemanticConfigReady(activeConfig)
                ) {
                  // 语义模式但未配置/配置不完整 AI 服务：提示后回退关键词搜索执行
                  toast(tRef.current('discoveryView.semantic-no-ai-config'), 'warning');
                }
                // 关键词分支（默认）：行为与历史版本完全一致
                if (currentState.discoverySearchQuery.trim()) {
                  const keywordController = new AbortController();
                  channelRequestControllersRef.current['search'] = keywordController;
                  try {
                    result = await api.searchRepositories(
                      currentState.discoverySearchQuery,
                      currentState.discoveryPlatform,
                      currentState.discoveryLanguage,
                      currentState.discoverySortBy,
                      currentState.discoverySortOrder,
                      page,
                      20,
                      keywordController.signal,
                    );
                  } finally {
                    if (channelRequestControllersRef.current['search'] === keywordController) {
                      delete channelRequestControllersRef.current['search'];
                    }
                  }
                } else {
                  result = { repos: [], hasMore: false, nextPageIndex: page + 1, totalCount: 0 };
                }
              }
              break;
            }
            case 'weekly':
              // 新请求开始即清掉旧状态：缓存命中时 syncWeeklyChannel 不会回调 onStatus，
              // 不清会残留上一轮的进度文案
              useAppStore.getState().setWeeklySyncStatus(null);
              result = await syncWeeklyChannel(
                api,
                page,
                currentState.weeklyOnlyCollected,
                // 只有当前请求有权写进度，避免切换账号/过滤器后旧任务覆盖新页面的状态
                (status) => {
                  if (isCurrentRequest()) {
                    useAppStore.getState().setWeeklySyncStatus(status);
                  }
                },
              );
              break;
            case 'x-tweet':
              useAppStore.getState().setXTweetSyncStatus(null);
              result = await syncXTweetChannel(
                api,
                page,
                currentState.xTweetFollows,
                (status) => {
                  if (isCurrentRequest()) {
                    useAppStore.getState().setXTweetSyncStatus(status);
                  }
                },
                undefined,
                currentState.xTweetAuth,
              );
              break;
            case 'telegram':
              useAppStore.getState().setTelegramSyncStatus(null);
              result = await syncTelegramChannel(
                api,
                page,
                currentState.telegramFollows,
                (status) => {
                  if (isCurrentRequest()) {
                    useAppStore.getState().setTelegramSyncStatus(status);
                  }
                },
              );
              break;
            case 'following-radar': {
              channelRequestControllersRef.current['following-radar']?.abort();
              const radarController = new AbortController();
              channelRequestControllersRef.current['following-radar'] = radarController;
              const radarPrefs = useFollowingRadarPrefs.getState();
              const requestOwnerIdentity = getAuthSessionIdentity(useAppStore.getState());
              try {
                const radarResult = await syncFollowingRadarChannel(api, {
                  windowDays: radarPrefs.windowDays,
                  sortBy: radarPrefs.sortBy,
                  page,
                  forceRefresh: !append && Boolean(options?.forceRefresh),
                  signal: radarController.signal,
                });
                if (isCurrentRequest()) {
                  useFollowingRadarPrefs.getState().setSyncMeta({
                    followedCount: radarResult.followedCount,
                    coveredCount: radarResult.coveredCount,
                    syncedAt: radarResult.syncedAt,
                    budgetExhausted: radarResult.budgetExhausted,
                    stopReason: radarResult.stopReason,
                    ownerSessionIdentity: requestOwnerIdentity,
                  });
                }
                result = radarResult;
              } finally {
                if (channelRequestControllersRef.current['following-radar'] === radarController) {
                  delete channelRequestControllersRef.current['following-radar'];
                }
              }
              break;
            }
            default:
              result = { repos: [], hasMore: false, nextPageIndex: page + 1, totalCount: 0 };
          }
        if (!isCurrentRequest()) return;
        const current = useAppStore.getState();
        const previousCount = current.discoveryRepos[channelId]?.length ?? 0;
        const currentRepos = current.discoveryRepos[channelId] || [];
        const discoveryCachePolicy =
          current.aiCacheSettings?.discoveryAnalysis ?? DEFAULT_AI_CACHE_SETTINGS.discoveryAnalysis;
        let persistedAnalyses = new Map<number, DiscoveryAnalysisData>();
        if (discoveryCachePolicy.enabled) {
          if (discoveryCachePolicy.retentionDays > 0) {
            await discoveryAnalysisStorage.purgeExpired?.(discoveryCachePolicy.retentionDays);
            if (!isCurrentRequest()) return;
          }
          persistedAnalyses = await discoveryAnalysisStorage.loadAllAnalyses();
        }
        if (!isCurrentRequest()) return;
        const bindPlatform = isPlatformFilteredDiscoveryChannel(channelId);
        const mergedRepos = result.repos.map((newRepo) => {
          const existing = currentRepos.find((item) => matchesDiscoveryRepoIdentity(item, newRepo));
          const persisted = isValidGitHubRepositoryId(newRepo.id)
            ? persistedAnalyses.get(newRepo.id)
            : undefined;
          const analysis = existing?.analyzed_at ? existing : persisted;
          const repoWithPlatform = bindPlatform
            ? { ...newRepo, platform: requestPlatform }
            : newRepo;
          return analysis?.analyzed_at
            ? {
                ...repoWithPlatform,
                ai_summary: analysis.ai_summary,
                ai_tags: analysis.ai_tags,
                ai_platforms: analysis.ai_platforms,
                analyzed_at: analysis.analyzed_at,
                analysis_failed: analysis.analysis_failed,
                analysis_error: analysis.analysis_error,
              }
            : repoWithPlatform;
        });
        // x-tweet/telegram 每页返回累积前缀切片（服务按页整体重建窗口），加载
        // 更多时用替换语义写入，否则加深拉取新增的卡片落进已消费窗口内永远补不到
        const replacesOnAppend = channelId === 'x-tweet' || channelId === 'telegram';
        if (append && !replacesOnAppend) currentState.appendDiscoveryRepos(channelId, mergedRepos);
        else {
          currentState.setDiscoveryRepos(channelId, mergedRepos);
          currentState.setDiscoveryError?.(channelId, null);
        }
        if (result.hydrationStatus === 'partial' || result.hydrationStatus === 'degraded') {
          currentState.setDiscoveryHydrationState(channelId, {
            status: result.hydrationStatus,
            reason: result.hydrationReason,
          });
        } else if (!append) {
          currentState.setDiscoveryHydrationState(channelId, null);
        }
        currentState.setDiscoveryHasMore(channelId, result.hasMore);
        currentState.setDiscoveryNextPage(channelId, result.nextPageIndex);
        if (result.totalCount !== undefined)
          currentState.setDiscoveryTotalCount(channelId, result.totalCount);
        currentState.setDiscoveryLastRefresh(channelId, new Date().toISOString());
        if (channelId === 'search' && !append) {
          lastSettledSearchKey = buildDiscoverySearchKey(
            currentState.discoverySearchQuery,
            currentState.discoverySearchMode,
            {
              owner: currentState.githubToken,
              platform: currentState.discoveryPlatform,
              language: currentState.discoveryLanguage,
              sortBy: currentState.discoverySortBy,
              sortOrder: currentState.discoverySortOrder,
            },
          );
        }
        if (append && !replacesOnAppend && scrollContainerRef.current) {
          requestAnimationFrame(() => {
            const cards = scrollContainerRef.current?.querySelectorAll('[data-repo-index]');
            const target = cards?.[previousCount] as HTMLElement | undefined;
            target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
        }
      } catch (error) {
        if (!isCurrentRequest()) return;
        console.error(`Failed to refresh channel ${channelId}:`, error);
        if (append) {
          currentState.setDiscoveryLoadMoreError(
            channelId,
            toUserFacingError(error, currentState.language, {
              fallback: tRef.current('useDiscoveryActions.failed-to-load-more-please-retry'),
            }),
          );
        } else {
          const fallback =
            channelId === 'x-tweet'
              ? tRef.current('useDiscoveryActions.failed-to-fetch-x-tweets-please-check-your-netwo')
              : channelId === 'telegram'
                ? tRef.current(
                    'useDiscoveryActions.failed-to-fetch-telegram-messages-please-check-y',
                  )
                : tRef.current(
                    'useDiscoveryActions.failed-to-fetch-data-please-check-your-network-c',
                  );
          currentState.setDiscoveryError?.(
            channelId,
            toUserFacingError(error, currentState.language, { fallback }),
          );
        }
      } finally {
        if (channelId === 'weekly' && isCurrentRequest()) {
          useAppStore.getState().setWeeklySyncStatus(null);
        }
        if (channelId === 'x-tweet' && isCurrentRequest()) {
          useAppStore.getState().setXTweetSyncStatus(null);
        }
        if (channelId === 'telegram' && isCurrentRequest()) {
          useAppStore.getState().setTelegramSyncStatus(null);
        }
        if (ownsLoading()) {
          if (append) currentState.setDiscoveryLoadingMore(channelId, false);
          else currentState.setDiscoveryLoading(channelId, false);
        }
        if (
          externalFeedController &&
          channelRequestControllersRef.current[channelId] === externalFeedController
        ) {
          delete channelRequestControllersRef.current[channelId];
        }
      }
    },
    [captureSession, isCurrentSession, scrollContainerRef, toast],
  );

  const handleAnalyzePage = useCallback(async () => {
    const analysisState = latestStateRef.current;
    await aiAnalysisJobController.runDiscoveryJob({
      githubToken: analysisState.githubToken,
      aiConfigs: analysisState.aiConfigs,
      activeAIConfig: analysisState.activeAIConfig,
      language: analysisState.language,
      selectedDiscoveryChannel: analysisState.selectedDiscoveryChannel,
      discoveryPlatform: analysisState.discoveryPlatform,
      discoveryRepos: analysisState.discoveryRepos,
      updateDiscoveryRepo: analysisState.updateDiscoveryRepo,
      setAnalysisProgress: analysisState.setAnalysisProgress,
      toast,
      tDiscovery: t,
    });
  }, [t, toast]);

  const handleTogglePauseAnalysis = useCallback(() => {
    if (discoveryJob.isPaused) {
      aiAnalysisJobController.resumeJob('discovery');
    } else {
      aiAnalysisJobController.pauseJob('discovery');
    }
  }, [discoveryJob.isPaused]);

  const handleAbortAnalysis = useCallback(() => {
    void aiAnalysisJobController.requestStopJob('discovery', confirm);
  }, [confirm]);

  const handleAbortSearch = useCallback(() => {
    // Bump the version first so the aborted request is treated as stale and
    // cannot overwrite the current list with its empty fallback result.
    channelRequestVersionRef.current['search'] =
      (channelRequestVersionRef.current['search'] ?? 0) + 1;
    delete channelLoadingVersionRef.current['search:initial'];
    delete channelLoadingVersionRef.current['search:append'];
    channelRequestControllersRef.current['search']?.abort();
    delete channelRequestControllersRef.current['search'];
    const store = useAppStore.getState();
    lastSettledSearchKey = buildDiscoverySearchKey(
      store.discoverySearchQuery,
      store.discoverySearchMode,
      {
        owner: store.githubToken,
        platform: store.discoveryPlatform,
        language: store.discoveryLanguage,
        sortBy: store.discoverySortBy,
        sortOrder: store.discoverySortOrder,
      },
    );
    store.setDiscoverySearchPhase(null);
    store.setDiscoverySearchPhaseDetail(null);
    store.setDiscoveryLoading('search', false);
    store.setDiscoveryLoadingMore('search', false);
  }, []);

  const handleAbortChannel = useCallback(
    (channelId: DiscoveryChannelId) => {
      if (channelId === 'search') {
        handleAbortSearch();
        return;
      }
      // 先递增版本号并撤销加载态所有权，确保在途请求收到中止信号后的回调或异常被静默丢弃
      channelRequestVersionRef.current[channelId] =
        (channelRequestVersionRef.current[channelId] ?? 0) + 1;
      delete channelLoadingVersionRef.current[`${channelId}:initial`];
      delete channelLoadingVersionRef.current[`${channelId}:append`];
      channelRequestControllersRef.current[channelId]?.abort();
      delete channelRequestControllersRef.current[channelId];

      const store = useAppStore.getState();
      if (channelId === 'weekly') {
        void abortWeeklySync();
        store.setWeeklySyncStatus(null);
      } else if (channelId === 'x-tweet') {
        void abortXTweetSync();
        store.setXTweetSyncStatus(null);
      } else if (channelId === 'telegram') {
        void abortTelegramSync();
        store.setTelegramSyncStatus(null);
      }
      store.setDiscoveryLoading(channelId, false);
      store.setDiscoveryLoadingMore(channelId, false);
    },
    [handleAbortSearch],
  );

  const aiConfigStatus = useAIConfigStatus();

  return {
    ...state,
    t,
    isAnalyzing,
    isAnalysisPaused,
    aiConfigStatus,
    refreshChannel,
    handleAnalyzePage,
    handleTogglePauseAnalysis,
    handleAbortAnalysis,
    handleAbortSearch,
    handleAbortChannel,
  };
};

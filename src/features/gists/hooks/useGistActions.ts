import { makeT, useT } from '../../../i18n/useT';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Gist } from '../../../types';
import type { GistCreateInput, GistUpdateInput } from '../../../services/githubApi';
import { useAppStore } from '../../../store/useAppStore';
import { selectGistViewState } from '../../../store/selectors';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { AIService } from '../../../services/aiService';
import { aiAnalysisJobController, useAIAnalysisJobs } from '../../../hooks/aiAnalysisJobController';
import { useDialog } from '../../../hooks/useDialog';
import { applyGistAnalysisFilter, filterAndSortGists } from '../../../utils/gistUtils';
import { requireActiveAIConfig } from '../../../utils/configGuards';
import { useAIConfigStatus } from '../../../hooks/useAIConfigStatus';
import {
  isAbortError,
  isGitHubRateLimitError,
  isGitHubTokenInvalidError,
  useUserFacingError,
} from '../../../utils/userFacingError';
import { logger } from '../../../services/logger';
import { navigateToSettingsTab } from '../../../utils/settingsNavigation';
import {
  createConcurrencySemaphore,
  DEFAULT_BULK_CONCURRENCY,
  runBulkPool,
} from '../../../utils/bulkConcurrency';
import { applyBatchGistDeletions, applyBatchGistUpdates } from '../../../store/slices/gistSlice';
import { accountIdKey } from '../../../store/helpers/accountWorkspace';
import type {
  GistBulkOperationProgress,
  GistRevisionSnapshot,
  GistRevisionSummary,
} from '../../../types/gistExtensions';
import {
  addCustomTagToGists,
  loadGistTagSnapshot,
  removeCustomTagFromGist,
  togglePinnedGistTagInStorage,
} from '../../../services/gistTagStorage';
import { getGistTitle } from '../../../utils/gistUtils';
import { safeWriteText } from '../../../utils/clipboardUtils';
import {
  buildGistsExportPayload,
  gistNeedsContentHydration,
  isGistFileContentMissing,
} from '../application/gistExport';

const EXPORT_HYDRATION_CONCURRENCY = 3;

export type { GistCreateInput, GistUpdateInput };

export type GistSubmitResult = { ok: true } | { ok: false; error: string };

// GistCard 单卡分析 patch 字面量提纯（成功/失败两态）。
export const applyGistAnalysisSuccess = (detail: Gist, summary: string, now: string): Gist => ({
  ...detail,
  ai_summary: summary.trim(),
  analyzed_at: now,
  analysis_failed: false,
  analysis_error: undefined,
});

export const applyGistAnalysisFailure = (gist: Gist, error: string, now: string): Gist => ({
  ...gist,
  analyzed_at: now,
  analysis_failed: true,
  analysis_error: error,
});

export const useGistActions = () => {
  const state = useAppStore(useShallow(selectGistViewState));
  const { toast, confirm } = useDialog();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const refreshControllerRef = useRef<AbortController | null>(null);
  const aiSearchControllerRef = useRef<AbortController | null>(null);
  const aiSearchSeqRef = useRef(0);
  const gistsJob = useAIAnalysisJobs().gists;
  const [isMutating, setIsMutating] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<GistBulkOperationProgress | null>(null);
  const bulkControllerRef = useRef<AbortController | null>(null);
  const commitsCacheRef = useRef<Map<string, GistRevisionSummary[]>>(new Map());
  const revisionCacheRef = useRef<Map<string, GistRevisionSnapshot>>(new Map());
  const currentAccountId = useAppStore((s) => accountIdKey(s.user));
  const [tagSnapshot, setTagSnapshot] = useState(() =>
    loadGistTagSnapshot(accountIdKey(useAppStore.getState().user)),
  );

  useEffect(() => {
    aiSearchSeqRef.current += 1;
    aiSearchControllerRef.current?.abort();
    aiSearchControllerRef.current = null;
    setIsSearching(false);
    bulkControllerRef.current?.abort();
    bulkControllerRef.current = null;
    setIsMutating(false);
    setBulkProgress(null);
    setTagSnapshot(loadGistTagSnapshot(currentAccountId));
    commitsCacheRef.current.clear();
    revisionCacheRef.current.clear();
  }, [currentAccountId]);
  // isAnalyzingGist(id) 的渲染值恒等于 store 集合值：原 GistCard 的本地 isAnalyzingLocal
  // 与 setAnalyzingGist 同置同清，渲染上与集合值等价，故本 hook 只操作 store 集合、
  // 不再设本地 flag（勿"修复"回双 flag 写法）。
  const analyzingGistIds = useAppStore((s) => s.analyzingGistIds);
  const isAnalyzingGist = useCallback(
    (gistId: string) => analyzingGistIds.has(gistId),
    [analyzingGistIds],
  );
  const t = useT('gists');
  const formatUserFacingError = useUserFacingError();

  useEffect(
    () => () => {
      refreshControllerRef.current?.abort();
      refreshControllerRef.current = null;
      aiSearchSeqRef.current += 1;
      aiSearchControllerRef.current?.abort();
      aiSearchControllerRef.current = null;
      bulkControllerRef.current?.abort();
      bulkControllerRef.current = null;
    },
    [],
  );

  const cancelAiSearch = useCallback(() => {
    aiSearchSeqRef.current += 1;
    const controller = aiSearchControllerRef.current;
    if (!controller) return;
    aiSearchControllerRef.current = null;
    controller.abort();
    setIsSearching(false);
  }, []);

  const cancelRefreshGists = useCallback(() => {
    const controller = refreshControllerRef.current;
    if (!controller) return;
    refreshControllerRef.current = null;
    controller.abort();
    setIsRefreshing(false);
  }, []);

  const refreshGists = useCallback(async () => {
    if (!state.githubToken) {
      toast(t('useGistActions.github-token-not-found-please-login-again'), 'error');
      return;
    }
    refreshControllerRef.current?.abort();
    const controller = new AbortController();
    refreshControllerRef.current = controller;

    setIsRefreshing(true);
    try {
      const api = createGitHubApiService(state.githubToken);
      const [mine, starred] = await Promise.all([
        api.getAllGists(state.gists, controller.signal),
        api.getAllStarredGists([...state.gists, ...state.starredGists], controller.signal),
      ]);
      if (controller.signal.aborted || refreshControllerRef.current !== controller) return;
      const starredIds = new Set(starred.map((gist) => gist.id));
      state.setGists(
        mine.map((gist) => ({ ...gist, starred: starredIds.has(gist.id) || gist.starred })),
      );
      state.setStarredGists(starred);
      toast(t('useGistActions.gists-synced'), 'success');
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) {
        return;
      }
      if (isGitHubTokenInvalidError(error)) {
        toast(t('common:githubStatus.token-expired-toast'), 'error', {
          action: {
            label: t('common:githubStatus.update-token'),
            onClick: () => navigateToSettingsTab('general'),
          },
        });
      } else if (isGitHubRateLimitError(error)) {
        toast(t('common:githubStatus.rate-limit-exceeded-toast'), 'error');
      } else {
        logger.error('githubApi', 'Failed to sync gists', error);
        toast(
          formatUserFacingError(error, { fallback: t('useGistActions.failed-to-sync-gists') }),
          'error',
        );
      }
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null;
        setIsRefreshing(false);
      }
    }
  }, [formatUserFacingError, state, t, toast]);

  const aiSearch = useCallback(
    async (
      query: string,
      categoryItems: Gist[],
      onReranked: (ranked: Gist[]) => void,
    ): Promise<boolean> => {
      if (!query.trim()) return false;
      const activeConfig = state.aiConfigs.find((config) => config.id === state.activeAIConfig);
      if (!activeConfig) {
        toast(t('useGistActions.please-configure-ai-service-in-settings-first'), 'info');
        state.setGistSearchFilters({ query });
        return false;
      }
      aiSearchControllerRef.current?.abort();
      const controller = new AbortController();
      aiSearchControllerRef.current = controller;
      const requestSeq = ++aiSearchSeqRef.current;

      setIsSearching(true);
      try {
        const aiService = new AIService(activeConfig, state.language);
        // 候选集不做分析状态预过滤：分析状态是视图层筛选，排序结果需覆盖两种状态，
        // 否则搜索发起后切换状态会因候选集缺失而漏掉符合条件的 gist
        const ranked = await aiService.searchGistsWithReranking(
          filterAndSortGists(categoryItems, {
            ...state.gistSearchFilters,
            query: '',
            isAnalyzed: undefined,
          }),
          query,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          aiSearchControllerRef.current !== controller ||
          requestSeq !== aiSearchSeqRef.current
        ) {
          return false;
        }
        const currentState = useAppStore.getState();
        const filteredRanked = applyGistAnalysisFilter(
          ranked,
          currentState.gistSearchFilters.isAnalyzed,
        );
        onReranked(ranked);
        currentState.setGistSearchFilters({ query });
        currentState.setGistSearchResults(filteredRanked);
        return true;
      } catch (error) {
        if (
          isAbortError(error) ||
          controller.signal.aborted ||
          aiSearchControllerRef.current !== controller ||
          requestSeq !== aiSearchSeqRef.current
        ) {
          return false;
        }
        console.error('Gist AI search failed, falling back to keyword filtering:', error);
        toast(t('useGistActions.ai-search-fallback-warning'), 'warning');
        useAppStore.getState().setGistSearchFilters({ query });
        return false;
      } finally {
        if (aiSearchControllerRef.current === controller && requestSeq === aiSearchSeqRef.current) {
          aiSearchControllerRef.current = null;
          setIsSearching(false);
        }
      }
    },
    [state, t, toast],
  );

  const analyzeVisibleGists = useCallback(async () => {
    await aiAnalysisJobController.runGistsJob({
      gists: state.gistSearchResults,
      githubToken: state.githubToken,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
      updateGist: state.updateGist,
      setAnalyzingGist: state.setAnalyzingGist,
      toast,
      confirm,
      tGists: t,
    });
  }, [confirm, state, t, toast]);

  const togglePauseAnalysis = useCallback(() => {
    if (gistsJob.isPaused) {
      aiAnalysisJobController.resumeJob('gists');
    } else {
      aiAnalysisJobController.pauseJob('gists');
    }
  }, [gistsJob.isPaused]);

  const requestStopAnalysis = useCallback(() => {
    void aiAnalysisJobController.requestStopJob('gists', confirm);
  }, [confirm]);

  const fetchGistForEdit = useCallback(
    async (gist: Gist, signal?: AbortSignal): Promise<Gist> => {
      if (!state.githubToken) {
        const currentLanguage = useAppStore.getState().language;
        throw new Error(
          makeT(
            currentLanguage,
            'gists',
          )('useGistActions.github-token-not-found-please-login-again'),
        );
      }
      const detail = await createGitHubApiService(state.githubToken).getGist(gist.id, gist, signal);
      if (!signal?.aborted) {
        state.updateGist(detail);
      }
      return detail;
    },
    [state],
  );

  const fetchGistDetail = useCallback(
    async (gist: Gist): Promise<Gist | null> => {
      if (!state.githubToken) return null;
      try {
        const detail = await createGitHubApiService(state.githubToken).getGist(gist.id, gist);
        state.updateGist(detail);
        return detail;
      } catch (error) {
        logger.error('githubApi', 'Failed to load gist details', { gistId: gist.id, error });
        const rawMessage = error instanceof Error ? error.message : '';
        if (/5\d{2}/.test(rawMessage)) {
          toast(t('useGistActions.github-gist-api-is-temporarily-unavailable-openi'), 'warning');
          return null;
        }
        const userMessage = formatUserFacingError(error);
        toast(t('useGistActions.failed-to-load-gist-details', { message: userMessage }), 'error');
        return null;
      }
    },
    [formatUserFacingError, state, t, toast],
  );

  const submitGist = useCallback(
    async (
      input: GistCreateInput | GistUpdateInput,
      editingGist: Gist | null,
    ): Promise<GistSubmitResult> => {
      if (!state.githubToken) {
        return {
          ok: false,
          error: t('useGistActions.github-token-not-found-please-login-again'),
        };
      }
      const api = createGitHubApiService(state.githubToken);
      try {
        if (editingGist) {
          const updated = await api.updateGist(
            editingGist.id,
            input as GistUpdateInput,
            editingGist,
          );
          for (const key of Array.from(commitsCacheRef.current.keys())) {
            if (key.startsWith(`${editingGist.id}:`)) {
              commitsCacheRef.current.delete(key);
            }
          }
          state.updateGist({ ...updated, last_edited: new Date().toISOString() });
          toast(t('useGistActions.gist-updated'), 'success');
          return { ok: true };
        }
        const created = await api.createGist(input as GistCreateInput);
        state.updateGist({ ...created, last_edited: new Date().toISOString() });
        toast(t('useGistActions.gist-created'), 'success');
        return { ok: true };
      } catch (error) {
        logger.error(
          'githubApi',
          editingGist ? 'Failed to update gist' : 'Failed to create gist',
          error,
        );
        const rawMessage = error instanceof Error ? error.message : '';
        const isPermission = /403|404|forbidden|scope|permission/i.test(rawMessage);
        const errorMessage = t(
          editingGist ? 'useGistActions.gist-update-failed' : 'useGistActions.gist-create-failed',
          {
            message: formatUserFacingError(error, { fallback: t('useGistActions.unknown-error') }),
            permissionNote: isPermission ? t('useGistActions.gist-permission-note') : '',
          },
        );
        return { ok: false, error: errorMessage };
      }
    },
    [formatUserFacingError, state, t, toast],
  );

  // 单卡 AI 分析（原 GistCard.handleAnalyze）：无 Abort、无 forceSync；
  // 重新分析覆盖确认在本 hook 内（View 只保留 stopPropagation 前置）。
  const analyzeOne = useCallback(
    async (gist: Gist) => {
      if (!state.githubToken) {
        toast(t('useGistActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      const activeConfig = requireActiveAIConfig({
        aiConfigs: state.aiConfigs,
        activeAIConfig: state.activeAIConfig,
        toast,
        language: state.language,
      });
      if (!activeConfig) {
        return;
      }

      // 失败的 gist 已写入 analyzed_at，但重试应与批量分析一致：直接执行，不弹覆盖确认
      if (gist.analyzed_at && !gist.analysis_failed) {
        const shouldContinue = await confirm(
          t('useGistActions.re-analyze-confirmation'),
          t('useGistActions.this-gist-has-already-been-analyzed-overwrite-th'),
          { type: 'warning' },
        );
        if (!shouldContinue) return;
      }

      state.setAnalyzingGist(gist.id, true);
      try {
        const githubApi = createGitHubApiService(state.githubToken);
        const detail = await githubApi.getGistForAnalysis(gist.id, gist);
        const aiService = new AIService(activeConfig, state.language);
        const summary = await aiService.analyzeGist(
          detail,
          githubApi.getGistContentPreview(detail),
        );
        state.updateGist(applyGistAnalysisSuccess(detail, summary, new Date().toISOString()));
        toast(t('useGistActions.gist-ai-analysis-completed'), 'success');
      } catch (error) {
        logger.error('ai', 'Gist AI analysis failed', { gistId: gist.id, error });
        state.updateGist(
          applyGistAnalysisFailure(gist, formatUserFacingError(error), new Date().toISOString()),
        );
        toast(t('useGistActions.gist-ai-analysis-failed'), 'error');
      } finally {
        state.setAnalyzingGist(gist.id, false);
      }
    },
    [formatUserFacingError, state, t, toast, confirm],
  );

  const unstarGist = useCallback(
    async (gist: Gist, onUnstarred?: (gistId: string) => void) => {
      if (!state.githubToken) return;
      const confirmed = await confirm(
        t('useGistActions.unstar-gist'),
        t('useGistActions.are-you-sure-you-want-to-unstar-this-gist'),
        { type: 'danger', confirmText: t('useGistActions.unstar') },
      );
      if (!confirmed) return;

      setIsMutating(true);
      try {
        await createGitHubApiService(state.githubToken).unstarGist(gist.id);
        onUnstarred?.(gist.id);
        state.updateGist({ ...gist, starred: false });
        toast(t('useGistActions.unstarred'), 'success');
      } catch {
        toast(t('useGistActions.failed-to-unstar'), 'error');
      } finally {
        setIsMutating(false);
      }
    },
    [state, t, toast, confirm],
  );

  // 注意：本方法有意遮蔽经由 ...state 展开的同名 store action（签名不同：
  // 接收 Gist 对象并内置确认/报错）。需要原始 store action 的调用方应自行
  // 从 useAppStore 订阅（GistView 的 onDeleted 即如此）。
  const deleteGist = useCallback(
    async (gist: Gist, onDeleted?: (gistId: string) => void) => {
      if (!state.githubToken || gist.owner?.login !== state.user?.login) return;
      const confirmed = await confirm(
        t('useGistActions.delete-gist'),
        t('useGistActions.are-you-sure-you-want-to-delete-this-gist-this-c'),
        { type: 'danger', confirmText: t('useGistActions.delete') },
      );
      if (!confirmed) return;

      setIsMutating(true);
      try {
        await createGitHubApiService(state.githubToken).deleteGist(gist.id);
        state.deleteGist(gist.id);
        onDeleted?.(gist.id);
        toast(t('useGistActions.gist-deleted'), 'success');
      } catch (error) {
        logger.error('githubApi', 'Failed to delete gist', { gistId: gist.id, error });
        const rawMsg = error instanceof Error ? error.message : '';
        const isPermission = /403|404|forbidden|scope|permission/i.test(rawMsg);
        toast(
          t('useGistActions.failed-to-delete-gist', {
            message: formatUserFacingError(error),
            permissionNote: isPermission ? t('useGistActions.gist-permission-note') : '',
          }),
          'error',
        );
      } finally {
        setIsMutating(false);
      }
    },
    [formatUserFacingError, state, t, toast, confirm],
  );

  // 大文件按需拉取（原 GistDetailModal.HighlightedCode effect 的服务调用部分）。
  // 无 token 时抛出的错误文案与原 setRawError 直写逐字一致，由 View catch 落 rawError。
  // Abort/retry/局部缓存归 View：signal 由调用方传入。
  // 依赖只含 token：语言切换不得换引用（否则 View 的拉取 effect 会随 language 变化
  // 重新发起网络请求），无 token 文案在抛错时经 getState() 读取当前语言。
  const fetchGistFileRaw = useCallback(
    async (rawUrl: string, signal?: AbortSignal): Promise<string> => {
      if (!state.githubToken) {
        const currentLanguage = useAppStore.getState().language;
        throw new Error(
          makeT(currentLanguage, 'gists')('useGistActions.github-token-not-configured'),
        );
      }
      return createGitHubApiService(state.githubToken).getGistFileRaw(rawUrl, signal);
    },
    [state.githubToken],
  );

  const fetchGistCommits = useCallback(
    async (
      gistId: string,
      page: number = 1,
      signal?: AbortSignal,
      forceRefresh: boolean = false,
    ): Promise<GistRevisionSummary[]> => {
      if (!state.githubToken) {
        const currentLanguage = useAppStore.getState().language;
        throw new Error(
          makeT(currentLanguage, 'gists')('useGistActions.github-token-not-configured'),
        );
      }
      const originAccountId = accountIdKey(useAppStore.getState().user);
      const cacheKey = `${gistId}:${page}`;
      if (!forceRefresh) {
        const cached = commitsCacheRef.current.get(cacheKey);
        if (cached) return cached;
      }
      const commits = await createGitHubApiService(state.githubToken).getGistCommits(
        gistId,
        page,
        30,
        signal,
      );
      if (!signal?.aborted && accountIdKey(useAppStore.getState().user) === originAccountId) {
        commitsCacheRef.current.set(cacheKey, commits);
      }
      return commits;
    },
    [state.githubToken],
  );

  const fetchGistRevision = useCallback(
    async (gistId: string, sha: string, signal?: AbortSignal): Promise<GistRevisionSnapshot> => {
      if (!state.githubToken) {
        const currentLanguage = useAppStore.getState().language;
        throw new Error(
          makeT(currentLanguage, 'gists')('useGistActions.github-token-not-configured'),
        );
      }
      const originAccountId = accountIdKey(useAppStore.getState().user);
      const cacheKey = `${gistId}:${sha}`;
      const cached = revisionCacheRef.current.get(cacheKey);
      if (cached) return cached;
      const snapshot = await createGitHubApiService(state.githubToken).getGistRevision(
        gistId,
        sha,
        signal,
      );
      if (!signal?.aborted && accountIdKey(useAppStore.getState().user) === originAccountId) {
        revisionCacheRef.current.set(cacheKey, snapshot);
      }
      return snapshot;
    },
    [state.githubToken],
  );

  const addGistTag = useCallback(
    (gistId: string, rawTag: string) => {
      const next = addCustomTagToGists(currentAccountId, [gistId], rawTag);
      setTagSnapshot(next);
    },
    [currentAccountId],
  );

  const removeGistTag = useCallback(
    (gistId: string, rawTag: string) => {
      const next = removeCustomTagFromGist(currentAccountId, gistId, rawTag);
      setTagSnapshot(next);
    },
    [currentAccountId],
  );

  const togglePinnedGistTag = useCallback(
    (rawTag: string) => {
      const next = togglePinnedGistTagInStorage(currentAccountId, rawTag);
      setTagSnapshot(next);
    },
    [currentAccountId],
  );

  const bulkAddGistTags = useCallback(
    (gistIds: string[], rawTag: string) => {
      const trimmed = rawTag.trim();
      if (!trimmed || gistIds.length === 0) return;
      const next = addCustomTagToGists(currentAccountId, gistIds, trimmed);
      setTagSnapshot(next);
      toast(t('gistBulk.tag-added-toast', { count: gistIds.length, tag: trimmed }), 'success');
    },
    [currentAccountId, t, toast],
  );

  const cancelBulkOperation = useCallback(() => {
    bulkControllerRef.current?.abort();
  }, []);

  const bulkUnstarGists = useCallback(
    async (targets: Gist[]): Promise<{ succeeded: number; failed: number; skipped: number }> => {
      if (!state.githubToken || targets.length === 0) {
        return { succeeded: 0, failed: 0, skipped: 0 };
      }
      const starredTargets = targets.filter((g) => g.starred);
      const skippedCount = targets.length - starredTargets.length;
      if (starredTargets.length === 0) {
        toast(t('gistBulk.no-starred-to-unstar'), 'info');
        return { succeeded: 0, failed: 0, skipped: skippedCount };
      }
      const confirmed = await confirm(
        t('gistBulk.unstar-confirm-title'),
        t('gistBulk.unstar-confirm-desc', { count: starredTargets.length }),
        { type: 'warning', confirmText: t('useGistActions.unstar') },
      );
      if (!confirmed) return { succeeded: 0, failed: 0, skipped: 0 };

      const originAccountId = accountIdKey(useAppStore.getState().user);
      const isSameAccount = () => accountIdKey(useAppStore.getState().user) === originAccountId;

      bulkControllerRef.current?.abort();
      const controller = new AbortController();
      bulkControllerRef.current = controller;
      setIsMutating(true);
      const api = createGitHubApiService(state.githubToken);

      let completed = 0;
      let succeeded = 0;
      let failed = 0;
      let currentGistTitle: string | undefined;
      const unstarredIds = new Set<string>();
      const unstarredGists: Gist[] = [];

      setBulkProgress({
        action: 'unstar',
        total: starredTargets.length,
        completed: 0,
        succeeded: 0,
        failed: 0,
        skipped: skippedCount,
        cancelled: false,
      });

      try {
        await runBulkPool(
          starredTargets,
          async (gist, _idx, signal) => {
            await api.unstarGist(gist.id, signal);
          },
          {
            concurrency: DEFAULT_BULK_CONCURRENCY,
            signal: controller.signal,
            isActive: isSameAccount,
            onItemStart: (gist) => {
              currentGistTitle = getGistTitle(gist);
            },
            onItemSuccess: (gist) => {
              unstarredIds.add(gist.id);
              unstarredGists.push({ ...gist, starred: false });
              succeeded += 1;
              completed += 1;
            },
            onItemError: () => {
              failed += 1;
              completed += 1;
            },
            onProgress: () => {
              setBulkProgress({
                action: 'unstar',
                total: starredTargets.length,
                completed,
                succeeded,
                failed,
                skipped: skippedCount,
                cancelled: false,
                currentGistTitle,
              });
            },
          },
        );

        if (isSameAccount() && unstarredIds.size > 0) {
          if (typeof useAppStore.setState === 'function') {
            useAppStore.setState((current) =>
              applyBatchGistUpdates(current, unstarredGists, {
                removeFromStarredIds: unstarredIds,
              }),
            );
          } else {
            for (const updated of unstarredGists) {
              state.updateGist(updated);
            }
            const latestStarred = useAppStore.getState().starredGists;
            state.setStarredGists(latestStarred.filter((item) => !unstarredIds.has(item.id)));
          }
        }

        if (isSameAccount()) {
          toast(
            t('gistBulk.unstar-summary-toast', {
              succeeded,
              failed,
              skipped: skippedCount,
            }),
            failed > 0 ? 'info' : 'success',
          );
        }
        return { succeeded, failed, skipped: skippedCount };
      } finally {
        if (bulkControllerRef.current === controller) {
          bulkControllerRef.current = null;
          setIsMutating(false);
          setBulkProgress(null);
        }
      }
    },
    [state, confirm, t, toast],
  );

  const bulkDeleteGists = useCallback(
    async (targets: Gist[]): Promise<{ succeeded: number; failed: number; skipped: number }> => {
      if (!state.githubToken || targets.length === 0) {
        return { succeeded: 0, failed: 0, skipped: 0 };
      }
      const userLogin = state.user?.login;
      const ownedTargets = targets.filter((g) =>
        Boolean(userLogin && g.owner?.login === userLogin),
      );
      const skippedCount = targets.length - ownedTargets.length;
      if (ownedTargets.length === 0) {
        toast(t('gistBulk.no-owned-to-delete'), 'info');
        return { succeeded: 0, failed: 0, skipped: skippedCount };
      }
      const confirmed = await confirm(
        t('gistBulk.delete-confirm-title'),
        skippedCount > 0
          ? t('gistBulk.delete-confirm-desc-with-skip', {
              count: ownedTargets.length,
              skipped: skippedCount,
            })
          : t('gistBulk.delete-confirm-desc', { count: ownedTargets.length }),
        { type: 'danger', confirmText: t('useGistActions.delete') },
      );
      if (!confirmed) return { succeeded: 0, failed: 0, skipped: 0 };

      const originAccountId = accountIdKey(useAppStore.getState().user);
      const isSameAccount = () => accountIdKey(useAppStore.getState().user) === originAccountId;

      bulkControllerRef.current?.abort();
      const controller = new AbortController();
      bulkControllerRef.current = controller;
      setIsMutating(true);
      const api = createGitHubApiService(state.githubToken);

      let completed = 0;
      let succeeded = 0;
      let failed = 0;
      let currentGistTitle: string | undefined;
      const deletedIds = new Set<string>();

      setBulkProgress({
        action: 'delete',
        total: ownedTargets.length,
        completed: 0,
        succeeded: 0,
        failed: 0,
        skipped: skippedCount,
        cancelled: false,
      });

      try {
        await runBulkPool(
          ownedTargets,
          async (gist, _idx, signal) => {
            await api.deleteGist(gist.id, signal);
          },
          {
            concurrency: DEFAULT_BULK_CONCURRENCY,
            signal: controller.signal,
            isActive: isSameAccount,
            onItemStart: (gist) => {
              currentGistTitle = getGistTitle(gist);
            },
            onItemSuccess: (gist) => {
              deletedIds.add(gist.id);
              succeeded += 1;
              completed += 1;
            },
            onItemError: () => {
              failed += 1;
              completed += 1;
            },
            onProgress: () => {
              setBulkProgress({
                action: 'delete',
                total: ownedTargets.length,
                completed,
                succeeded,
                failed,
                skipped: skippedCount,
                cancelled: false,
                currentGistTitle,
              });
            },
          },
        );

        if (isSameAccount() && deletedIds.size > 0) {
          if (typeof useAppStore.setState === 'function') {
            useAppStore.setState((current) => applyBatchGistDeletions(current, deletedIds));
          } else {
            for (const id of deletedIds) {
              state.deleteGist(id);
            }
          }
        }

        if (isSameAccount()) {
          toast(
            t('gistBulk.delete-summary-toast', {
              succeeded,
              failed,
              skipped: skippedCount,
            }),
            failed > 0 ? 'info' : 'success',
          );
        }
        return { succeeded, failed, skipped: skippedCount };
      } finally {
        if (bulkControllerRef.current === controller) {
          bulkControllerRef.current = null;
          setIsMutating(false);
          setBulkProgress(null);
        }
      }
    },
    [state, confirm, t, toast],
  );

  const copyGistPrimaryContent = useCallback(
    async (gist: Gist): Promise<boolean> => {
      const files = Object.values(gist.files || {});
      const primaryFile = files[0];
      if (!primaryFile) {
        toast(t('gistCard.no-file-to-copy'), 'info');
        return false;
      }

      const originAccountId = accountIdKey(useAppStore.getState().user);
      const isSameAccount = () => accountIdKey(useAppStore.getState().user) === originAccountId;

      let contentToCopy = primaryFile.content;
      if (isGistFileContentMissing(primaryFile)) {
        if (!primaryFile.raw_url) {
          toast(t('gistCard.content-copy-failed'), 'error');
          return false;
        } else {
          try {
            const rawText = await fetchGistFileRaw(primaryFile.raw_url);
            if (!isSameAccount()) return false;
            contentToCopy = rawText;

            // 回写本地缓存，避免后续复制或打开详情时重复请求 raw_url
            const latestState = useAppStore.getState();
            const latestGist =
              latestState.gists.find((item) => item.id === gist.id) ||
              latestState.starredGists.find((item) => item.id === gist.id) ||
              latestState.gistSearchResults.find((item) => item.id === gist.id) ||
              gist;
            const latestFile = latestGist.files?.[primaryFile.filename];
            if (latestFile && isGistFileContentMissing(latestFile)) {
              state.updateGist({
                ...latestGist,
                files: {
                  ...latestGist.files,
                  [primaryFile.filename]: {
                    ...latestFile,
                    content: rawText,
                    truncated: false,
                  },
                },
              });
            }
          } catch (error) {
            if (isAbortError(error) || !isSameAccount()) return false;
            toast(t('gistCard.content-copy-failed'), 'error');
            return false;
          }
        }
      }

      const result = await safeWriteText(contentToCopy ?? '');
      toast(
        result.success ? t('gistCard.content-copied') : result.error || t('gistCard.copy-failed'),
        result.success ? 'success' : 'error',
      );
      return result.success;
    },
    [fetchGistFileRaw, state, t, toast],
  );

  const exportGists = useCallback(
    async (targets: Gist[], format: 'markdown' | 'json'): Promise<void> => {
      if (targets.length === 0) return;

      const originAccountId = accountIdKey(useAppStore.getState().user);
      const isSameAccount = () => accountIdKey(useAppStore.getState().user) === originAccountId;

      const resolvedById = new Map<string, Gist>();
      for (const target of targets) {
        resolvedById.set(target.id, target);
      }

      const failedFilesByGistId: Record<string, string[]> = {};
      const recordFailedFile = (gistId: string, filename: string) => {
        if (!failedFilesByGistId[gistId]) {
          failedFilesByGistId[gistId] = [];
        }
        if (!failedFilesByGistId[gistId].includes(filename)) {
          failedFilesByGistId[gistId].push(filename);
        }
      };

      const gistsToHydrate = targets.filter(gistNeedsContentHydration);

      if (gistsToHydrate.length > 0) {
        if (!state.githubToken) {
          for (const target of gistsToHydrate) {
            for (const file of Object.values(target.files || {})) {
              if (isGistFileContentMissing(file)) {
                recordFailedFile(target.id, file.filename);
              }
            }
          }
        } else {
          bulkControllerRef.current?.abort();
          const controller = new AbortController();
          bulkControllerRef.current = controller;
          setIsMutating(true);
          const api = createGitHubApiService(state.githubToken);

          let completed = 0;
          let succeeded = 0;
          let failed = 0;
          let currentGistTitle: string | undefined = getGistTitle(gistsToHydrate[0]);
          const hydratedGistsToCache: Gist[] = [];
          const rawFileSemaphore = createConcurrencySemaphore(EXPORT_HYDRATION_CONCURRENCY);

          setBulkProgress({
            action: 'export',
            total: gistsToHydrate.length,
            completed: 0,
            succeeded: 0,
            failed: 0,
            skipped: targets.length - gistsToHydrate.length,
            cancelled: false,
            currentGistTitle,
          });

          const hydrateOneGist = async (target: Gist, signal?: AbortSignal) => {
            if (signal?.aborted || !isSameAccount()) return;

            let workingGist: Gist = target;
            let gistHadAnyHydration = false;
            let gistHasFailure = false;

            try {
              workingGist = await api.getGistForAnalysis(target.id, target, signal);
              if (signal?.aborted || !isSameAccount()) return;
              gistHadAnyHydration = true;
            } catch (error) {
              if (signal?.aborted || isAbortError(error) || !isSameAccount()) return;
              // 详情接口失败时保留元数据，交由下方 raw_url 并发池兜底补拉缺失正文
              workingGist = target;
            }

            // 对仍缺失或被截断的文件通过共享并发信号量拉取完整正文
            const hydratedFiles = { ...workingGist.files };
            const missingEntries = Object.entries(hydratedFiles).filter(([, file]) =>
              isGistFileContentMissing(file),
            );
            await Promise.all(
              missingEntries.map(async ([key, file]) => {
                if (signal?.aborted || !isSameAccount()) return;
                if (!file.raw_url) {
                  gistHasFailure = true;
                  recordFailedFile(target.id, file.filename);
                  return;
                }
                try {
                  const rawText = await rawFileSemaphore.run(
                    () => api.getGistFileRaw(file.raw_url!, signal),
                    signal,
                  );
                  if (signal?.aborted || !isSameAccount()) return;
                  hydratedFiles[key] = { ...file, content: rawText, truncated: false };
                  gistHadAnyHydration = true;
                } catch (rawErr) {
                  if (signal?.aborted || isAbortError(rawErr) || !isSameAccount()) return;
                  gistHasFailure = true;
                  recordFailedFile(target.id, file.filename);
                }
              }),
            );

            if (signal?.aborted || !isSameAccount()) return;

            const finalGist: Gist = { ...workingGist, files: hydratedFiles };
            resolvedById.set(target.id, finalGist);

            if (gistHadAnyHydration) {
              hydratedGistsToCache.push(finalGist);
            }

            if (gistHasFailure) {
              failed += 1;
            } else {
              succeeded += 1;
            }
            completed += 1;
          };

          try {
            await runBulkPool(
              gistsToHydrate,
              async (target, _idx, signal) => {
                await hydrateOneGist(target, signal);
              },
              {
                concurrency: EXPORT_HYDRATION_CONCURRENCY,
                signal: controller.signal,
                isActive: isSameAccount,
                onItemStart: (target) => {
                  currentGistTitle = getGistTitle(target);
                },
                onProgress: () => {
                  setBulkProgress((prev) =>
                    prev
                      ? {
                          ...prev,
                          completed,
                          succeeded,
                          failed,
                          currentGistTitle,
                        }
                      : null,
                  );
                },
              },
            );

            if (!isSameAccount()) return;
            if (controller.signal.aborted) {
              toast(t('gistBulk.export-cancelled'), 'info');
              return;
            }
            if (hydratedGistsToCache.length > 0) {
              if (typeof useAppStore.setState === 'function') {
                useAppStore.setState((current) =>
                  applyBatchGistUpdates(current, hydratedGistsToCache),
                );
              } else {
                for (const hydrated of hydratedGistsToCache) {
                  state.updateGist(hydrated);
                }
              }
            }
          } finally {
            if (bulkControllerRef.current === controller) {
              bulkControllerRef.current = null;
              setIsMutating(false);
              setBulkProgress(null);
            }
          }
        }
      }

      if (!isSameAccount()) return;

      const hydratedTargets = targets.map((target) => resolvedById.get(target.id) ?? target);
      const { content, mimeType, filename } = buildGistsExportPayload(hydratedTargets, format, {
        customTagsMap: tagSnapshot.customTagsMap,
        failedFilesByGistId,
        formatMissingNotice: (rawUrl) => t('gistBulk.export-content-missing-notice', { rawUrl }),
      });

      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      const failedGistCount = Object.keys(failedFilesByGistId).length;
      if (failedGistCount > 0) {
        toast(
          t('gistBulk.exported-partial-toast', {
            count: targets.length,
            failed: failedGistCount,
            format: format.toUpperCase(),
          }),
          'warning',
        );
      } else {
        toast(
          t('gistBulk.exported-toast', { count: targets.length, format: format.toUpperCase() }),
          'success',
        );
      }
    },
    [state, tagSnapshot.customTagsMap, t, toast],
  );

  const aiConfigStatus = useAIConfigStatus();

  return {
    ...state,
    aiConfigStatus,
    isRefreshing,
    isSearching,
    isAnalyzingAll: gistsJob.isRunning,
    isAnalysisPaused: gistsJob.isPaused,
    analysisProgress: gistsJob.progress,
    togglePauseAnalysis,
    requestStopAnalysis,
    isMutating,
    bulkProgress,
    customTagsMap: tagSnapshot.customTagsMap,
    pinnedTags: tagSnapshot.pinnedTags,
    refreshGists,
    cancelRefreshGists,
    aiSearch,
    cancelAiSearch,
    analyzeVisibleGists,
    fetchGistDetail,
    fetchGistForEdit,
    submitGist,
    analyzeOne,
    unstarGist,
    deleteGist,
    fetchGistFileRaw,
    fetchGistCommits,
    fetchGistRevision,
    addGistTag,
    removeGistTag,
    togglePinnedGistTag,
    bulkAddGistTags,
    bulkUnstarGists,
    bulkDeleteGists,
    cancelBulkOperation,
    copyGistPrimaryContent,
    exportGists,
    isAnalyzingGist,
  };
};

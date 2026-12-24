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
} from '../../../utils/userFacingError';
import { navigateToSettingsTab } from '../../../utils/settingsNavigation';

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
  const gistsJob = useAIAnalysisJobs().gists;
  const [isMutating, setIsMutating] = useState(false);
  // isAnalyzingGist(id) 的渲染值恒等于 store 集合值：原 GistCard 的本地 isAnalyzingLocal
  // 与 setAnalyzingGist 同置同清，渲染上与集合值等价，故本 hook 只操作 store 集合、
  // 不再设本地 flag（勿"修复"回双 flag 写法）。
  const analyzingGistIds = useAppStore((s) => s.analyzingGistIds);
  const isAnalyzingGist = useCallback(
    (gistId: string) => analyzingGistIds.has(gistId),
    [analyzingGistIds],
  );
  const t = useT('gists');

  useEffect(
    () => () => {
      refreshControllerRef.current?.abort();
      refreshControllerRef.current = null;
    },
    [],
  );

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
        toast(
          error instanceof Error ? error.message : t('useGistActions.failed-to-sync-gists'),
          'error',
        );
      }
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null;
        setIsRefreshing(false);
      }
    }
  }, [state, t, toast]);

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
        );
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
        console.error('Gist AI search failed, falling back to keyword filtering:', error);
        toast(t('useGistActions.ai-search-fallback-warning'), 'warning');
        state.setGistSearchFilters({ query });
        return false;
      } finally {
        setIsSearching(false);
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
        const message = error instanceof Error ? error.message : '';
        if (/5\d{2}/.test(message)) {
          toast(t('useGistActions.github-gist-api-is-temporarily-unavailable-openi'), 'warning');
          return null;
        }
        toast(
          t(
            message
              ? 'useGistActions.failed-to-load-gist-details'
              : 'useGistActions.failed-to-load-gist-details-empty',
            { message },
          ),
          'error',
        );
        return null;
      }
    },
    [state, t, toast],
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
          state.updateGist({ ...updated, last_edited: new Date().toISOString() });
          toast(t('useGistActions.gist-updated'), 'success');
          return { ok: true };
        }
        const created = await api.createGist(input as GistCreateInput);
        state.updateGist({ ...created, last_edited: new Date().toISOString() });
        toast(t('useGistActions.gist-created'), 'success');
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        const isPermission = /403|404|forbidden|scope|permission/i.test(message);
        const errorMessage = t(
          editingGist ? 'useGistActions.gist-update-failed' : 'useGistActions.gist-create-failed',
          {
            message: message || t('useGistActions.unknown-error'),
            permissionNote: isPermission ? t('useGistActions.gist-permission-note') : '',
          },
        );
        return { ok: false, error: errorMessage };
      }
    },
    [state, t, toast],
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
        state.updateGist(
          applyGistAnalysisFailure(
            gist,
            error instanceof Error ? error.message : String(error),
            new Date().toISOString(),
          ),
        );
        toast(t('useGistActions.gist-ai-analysis-failed'), 'error');
      } finally {
        state.setAnalyzingGist(gist.id, false);
      }
    },
    [state, t, toast, confirm],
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
        const msg = error instanceof Error ? error.message : '';
        const isPermission = /403|404|forbidden|scope|permission/i.test(msg);
        toast(
          t(
            msg
              ? 'useGistActions.failed-to-delete-gist'
              : 'useGistActions.failed-to-delete-gist-empty',
            {
              message: msg,
              permissionNote: isPermission ? t('useGistActions.gist-permission-note') : '',
            },
          ),
          'error',
        );
      } finally {
        setIsMutating(false);
      }
    },
    [state, t, toast, confirm],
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
    refreshGists,
    cancelRefreshGists,
    aiSearch,
    analyzeVisibleGists,
    fetchGistDetail,
    fetchGistForEdit,
    submitGist,
    analyzeOne,
    unstarGist,
    deleteGist,
    fetchGistFileRaw,
    isAnalyzingGist,
  };
};

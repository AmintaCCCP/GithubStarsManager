import { formatDate, parseValidDate } from '../../../i18n/format';
import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Category, ReleaseSourceId, Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { useAIConfigStatus } from '../../../hooks/useAIConfigStatus';
import { analyzeRepository, createFailedAnalysisResult } from '../../../services/aiAnalysisHelper';
import { forceSyncToBackend } from '../../../services/autoSync';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { isGitHubArchivedRepositoryError } from '../../../services/githubApi';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import { requireActiveAIConfig, type AIConfigStatus } from '../../../utils/configGuards';
import { logger } from '../../../services/logger';
import {
  formatReleaseSourceLabels,
  getActiveReleaseSourcesFromIndex,
  getCachedActiveReleaseSourceIndex,
  isReleaseSourceId,
  STARRED_RELEASE_SOURCE_ID,
} from '../../../utils/releaseSources';
import { applyAnalysisFailure, applyAnalysisSuccess } from '../application/repositoryPatches';
import { safeWriteText } from '../../../utils/clipboardUtils';
import { resolveRepositoryUrl } from '../../../utils/repositoryCardActions';
import { useSimilarRepositorySearch } from './useSimilarRepositorySearch';

const COPY_LINK_FEEDBACK_MS = 2000;

interface UseRepositoryCardActionsOptions {
  repository: Repository;
  allCategories: Category[];
}

export interface RepositoryCardActions {
  analyze: () => Promise<void>;
  findSimilar: () => Promise<void>;
  copyLink: () => Promise<boolean>;
  unstar: () => Promise<void>;
  toggleReleaseSubscription: () => void;
  isSubscribed: boolean;
  isStarredSubscribed: boolean;
  isStarredSourceEnabled: boolean;
  activeReleaseSources: ReleaseSourceId[];
  externalReleaseSources: ReleaseSourceId[];
  isAnalyzing: boolean;
  isFindingSimilar: boolean;
  isLinkCopied: boolean;
  isUnstarring: boolean;
  isArchived: boolean;
  vectorSearchAvailable: boolean;
  aiConfigStatus?: AIConfigStatus;
}

/**
 * Encapsulates RepositoryCard's domain operations while leaving card-local UI
 * state, layout, keyboard handling, and drag behaviour in the view component.
 */
export const useRepositoryCardActions = ({
  repository,
  allCategories,
}: UseRepositoryCardActionsOptions): RepositoryCardActions => {
  const t = useT('repositories');
  const repoId = repository.id;
  const repoFullName = repository.full_name;
  const isArchived = isArchivedRepository(repository) === true;
  const isStarredSourceEnabled = useAppStore(
    useCallback(
      (state) =>
        getCachedActiveReleaseSourceIndex({
          releaseSubscriptions: state.releaseSubscriptions,
          releaseSourceSettings: state.releaseSourceSettings,
        }).starredEnabled,
      [],
    ),
  );
  // 返回稳定字符串签名，避免 useAppStore 重跑选择器时破坏返回值引用稳定性
  const activeReleaseSourcesKey = useAppStore(
    useCallback(
      (state) =>
        getActiveReleaseSourcesFromIndex(
          { id: repoId, full_name: repoFullName },
          getCachedActiveReleaseSourceIndex({
            releaseSubscriptions: state.releaseSubscriptions,
            releaseSourceSettings: state.releaseSourceSettings,
          }),
        ).join(','),
      [repoId, repoFullName],
    ),
  );
  const activeReleaseSources = useMemo<ReleaseSourceId[]>(
    () =>
      activeReleaseSourcesKey ? activeReleaseSourcesKey.split(',').filter(isReleaseSourceId) : [],
    [activeReleaseSourcesKey],
  );
  const isStarredSubscribed = activeReleaseSources.includes(STARRED_RELEASE_SOURCE_ID);
  const externalReleaseSources = useMemo<ReleaseSourceId[]>(
    () => activeReleaseSources.filter((sourceId) => sourceId !== STARRED_RELEASE_SOURCE_ID),
    [activeReleaseSources],
  );
  const isSubscribed = activeReleaseSources.length > 0;
  const isStoreAnalyzing = useAppStore(
    useCallback((state) => state.analyzingRepositoryIds.has(repoId), [repoId]),
  );
  const isStoreFindingSimilar = useAppStore(
    useCallback(
      (state) =>
        Boolean(
          state.similarView?.active &&
          state.similarView.status === 'loading' &&
          state.similarView.anchorRepoFullName === repoFullName,
        ),
      [repoFullName],
    ),
  );
  const {
    githubToken,
    activeAIConfig,
    setAnalyzingRepository,
    language,
    updateRepository,
    deleteRepository,
    aiConfigs,
    toggleReleaseSubscription: toggleStoreReleaseSubscription,
  } = useAppStore(
    useShallow(
      useCallback(
        (state) => ({
          githubToken: state.githubToken,
          activeAIConfig: state.activeAIConfig,
          setAnalyzingRepository: state.setAnalyzingRepository,
          language: state.language,
          updateRepository: state.updateRepository,
          deleteRepository: state.deleteRepository,
          aiConfigs: state.aiConfigs,
          toggleReleaseSubscription: state.toggleReleaseSubscription,
        }),
        [],
      ),
    ),
  );
  const { toast, confirm } = useDialog();
  const { findSimilarRepository, vectorSearchAvailable, findingSimilarRepoId } =
    useSimilarRepositorySearch();
  const abortControllerRef = useRef<AbortController | null>(null);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const [isLocallyAnalyzing, setIsLocallyAnalyzing] = useState(false);
  const [isLinkCopied, setIsLinkCopied] = useState(false);
  const [isUnstarring, setIsUnstarring] = useState(false);
  const isFindingSimilar = isStoreFindingSimilar || findingSimilarRepoId === repoId;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      setAnalyzingRepository(repoId, false);
    };
  }, [repoId, setAnalyzingRepository]);

  const analyze = useCallback(async () => {
    if (!githubToken) {
      toast(t('useRepositoryCardActions.github-token-not-found-please-login-again'), 'error');
      return;
    }

    const activeConfig = requireActiveAIConfig({
      aiConfigs,
      activeAIConfig,
      toast,
      language,
    });
    if (!activeConfig) {
      return;
    }

    if (repository.analyzed_at) {
      const analyzedDate = parseValidDate(repository.analyzed_at);
      const formattedAnalyzedAt = analyzedDate
        ? formatDate(analyzedDate, language, { dateStyle: 'medium', timeStyle: 'short' })
        : repository.analyzed_at;
      const confirmMessage = t(
        'useRepositoryCardActions.this-repository-was-analyzed-on-v1-do-you-want-t',
        { v1: formattedAnalyzedAt },
      );

      if (
        !(await confirm(t('useRepositoryCardActions.re-analyze-confirmation'), confirmMessage, {
          type: 'warning',
        }))
      ) {
        return;
      }
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const analysisStartedAt = performance.now();
    setIsLocallyAnalyzing(true);
    requestAnimationFrame(() => {
      logger.info('ai.performance', 'Repository card AI spinner painted', {
        repoId,
        fullName: repository.full_name,
        elapsedMs: Math.round(performance.now() - analysisStartedAt),
      });
    });
    setAnalyzingRepository(repoId, true);

    try {
      const result = await analyzeRepository({
        repository,
        githubToken,
        aiConfig: activeConfig,
        language,
        categories: allCategories,
        onProgress: (status) => {
          logger.info('ai.performance', 'Repository card AI analysis step', {
            repoId,
            fullName: repository.full_name,
            status,
            elapsedMs: Math.round(performance.now() - analysisStartedAt),
          });
        },
        signal: controller.signal,
      });
      logger.info('ai.performance', 'Repository card AI request completed', {
        repoId,
        fullName: repository.full_name,
        elapsedMs: Math.round(performance.now() - analysisStartedAt),
      });

      if (controller.signal.aborted) return;

      const updatedRepo = applyAnalysisSuccess(repository, {
        summary: result.summary,
        tags: result.tags,
        platforms: result.platforms,
        category: result.custom_category,
        categoryLocked: result.category_locked,
        analyzedAt: result.analyzed_at,
      });

      const updateStartedAt = performance.now();
      updateRepository(updatedRepo);
      logger.info('ai.performance', 'Repository card AI result stored', {
        repoId,
        fullName: repository.full_name,
        updateMs: Math.round(performance.now() - updateStartedAt),
        elapsedMs: Math.round(performance.now() - analysisStartedAt),
      });

      toast(
        repository.analyzed_at
          ? t('useRepositoryCardActions.ai-re-analysis-completed')
          : t('useRepositoryCardActions.ai-analysis-completed'),
        'success',
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error('AI analysis failed:', error);

        const errorMessage =
          error instanceof Error && error.message
            ? error.message
            : t('useRepositoryCardActions.ai-analysis-failed-please-check-ai-configuration');
        const failedResult = createFailedAnalysisResult(errorMessage);
        const failedRepo = applyAnalysisFailure(repository, {
          analyzedAt: failedResult.analyzed_at,
          error: failedResult.analysis_error,
        });

        const updateStartedAt = performance.now();
        updateRepository(failedRepo);
        logger.info('ai.performance', 'Repository card AI failure stored', {
          repoId,
          fullName: repository.full_name,
          updateMs: Math.round(performance.now() - updateStartedAt),
          elapsedMs: Math.round(performance.now() - analysisStartedAt),
        });

        toast(
          t('useRepositoryCardActions.ai-analysis-failed-please-check-ai-configuration-2'),
          'error',
        );
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsLocallyAnalyzing(false);
      }
      if (!controller.signal.aborted) {
        setAnalyzingRepository(repoId, false);
      }
    }
  }, [
    activeAIConfig,
    aiConfigs,
    allCategories,
    confirm,
    githubToken,
    language,
    repoId,
    repository,
    setAnalyzingRepository,
    toast,
    updateRepository,
    t,
  ]);

  const findSimilar = useCallback(
    () => findSimilarRepository(repository),
    [findSimilarRepository, repository],
  );

  const copyLink = useCallback(async (): Promise<boolean> => {
    const url = resolveRepositoryUrl(repository);
    if (!url) {
      toast(t('useRepositoryCardActions.copy-link-failed'), 'error');
      return false;
    }

    const result = await safeWriteText(url);
    if (result.success) {
      if (isMountedRef.current) {
        setIsLinkCopied(true);
        if (copyResetTimerRef.current !== null) {
          clearTimeout(copyResetTimerRef.current);
        }
        copyResetTimerRef.current = setTimeout(() => {
          copyResetTimerRef.current = null;
          if (isMountedRef.current) {
            setIsLinkCopied(false);
          }
        }, COPY_LINK_FEEDBACK_MS);
      }
      toast(t('useRepositoryCardActions.repository-link-copied'), 'success');
      return true;
    }

    toast(result.error || t('useRepositoryCardActions.copy-link-failed'), 'error');
    return false;
  }, [repository, t, toast]);

  const toggleReleaseSubscription = useCallback(() => {
    if (!isStarredSourceEnabled) {
      toast(t('useRepositoryCardActions.starred-release-source-disabled'), 'info');
      return;
    }
    toggleStoreReleaseSubscription(repoId);
    if (isStarredSubscribed && externalReleaseSources.length > 0) {
      toast(
        t('useRepositoryCardActions.unsubscribed-starred-still-tracked-by-sources', {
          sources: formatReleaseSourceLabels(externalReleaseSources, language),
        }),
        'info',
      );
    }
  }, [
    externalReleaseSources,
    isStarredSourceEnabled,
    isStarredSubscribed,
    language,
    repoId,
    t,
    toast,
    toggleStoreReleaseSubscription,
  ]);

  const unstar = useCallback(async () => {
    if (!githubToken) {
      toast(t('useRepositoryCardActions.github-token-not-found-please-login-again-2'), 'error');
      return;
    }

    if (isArchived) {
      toast(t('useRepositoryCardActions.archived-repository-star-restricted'), 'warning');
      return;
    }

    const confirmMessage = t(
      'useRepositoryCardActions.are-you-sure-you-want-to-unstar-v1-this-will-rem',
      { v1: repository.full_name },
    );

    if (
      !(await confirm(t('useRepositoryCardActions.unstar-confirmation'), confirmMessage, {
        type: 'danger',
        confirmText: t('useRepositoryCardActions.unstar'),
      }))
    ) {
      return;
    }

    setIsUnstarring(true);
    try {
      const githubApi = createGitHubApiService(githubToken);
      const [owner, repo] = repository.full_name.split('/');
      await githubApi.unstarRepository(owner, repo);
      deleteRepository(repository.id);
      await forceSyncToBackend();
      toast(t('useRepositoryCardActions.successfully-unstarred'), 'success');
    } catch (error) {
      console.error('Failed to unstar repository:', error);
      const isArchivedError = isGitHubArchivedRepositoryError(error);
      toast(
        isArchivedError
          ? t('useRepositoryCardActions.archived-repository-star-restricted')
          : t('useRepositoryCardActions.failed-to-unstar-repository-please-check-your-ne'),
        isArchivedError ? 'warning' : 'error',
      );
    } finally {
      setIsUnstarring(false);
    }
  }, [confirm, deleteRepository, githubToken, isArchived, repository, toast, t]);

  const aiConfigStatus = useAIConfigStatus();

  return useMemo(
    () => ({
      analyze,
      findSimilar,
      copyLink,
      unstar,
      toggleReleaseSubscription,
      isSubscribed,
      isStarredSubscribed,
      isStarredSourceEnabled,
      activeReleaseSources,
      externalReleaseSources,
      isAnalyzing: isLocallyAnalyzing || isStoreAnalyzing,
      isFindingSimilar,
      isLinkCopied,
      isUnstarring,
      isArchived,
      vectorSearchAvailable,
      aiConfigStatus,
    }),
    [
      activeReleaseSources,
      aiConfigStatus,
      analyze,
      copyLink,
      externalReleaseSources,
      findSimilar,
      isArchived,
      isFindingSimilar,
      isLinkCopied,
      isLocallyAnalyzing,
      isStarredSourceEnabled,
      isStarredSubscribed,
      isStoreAnalyzing,
      isSubscribed,
      isUnstarring,
      toggleReleaseSubscription,
      unstar,
      vectorSearchAvailable,
    ],
  );
};

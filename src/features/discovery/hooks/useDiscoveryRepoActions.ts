import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { DiscoveryRepo, Repository } from '../../../types';
import { useAppStore, getAllCategories } from '../../../store/useAppStore';
import { analyzeRepository, createFailedAnalysisResult } from '../../../services/aiAnalysisHelper';
import { forceSyncToBackend } from '../../../services/autoSync';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { isGitHubArchivedRepositoryError } from '../../../services/githubApi';
import { useDialog } from '../../../hooks/useDialog';
import { useAIConfigStatus } from '../../../hooks/useAIConfigStatus';
import {
  applyDiscoveryAnalysisFailure,
  applyDiscoveryAnalysisSuccess,
} from '../../repositories/application/discoveryRepoPatches';
import { findIdentityMatch } from '../../../utils/repositoryIdentity';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import { createResetSearchFilters } from '../../../utils/repoSearch';
import { requireActiveAIConfig, type AIConfigStatus } from '../../../utils/configGuards';

export interface UseDiscoveryRepoActionsOptions {
  repo: DiscoveryRepo;
}

export interface DiscoveryRepoActions {
  analyze: (onAnalyzed?: (repo: DiscoveryRepo) => void) => Promise<void>;
  star: (onStar?: (repo: DiscoveryRepo) => void) => Promise<boolean>;
  executeUnstar: () => Promise<void>;
  saveTriage: (categoryId: string | undefined, tags: string[]) => Promise<void>;
  openInRepositories: () => void;
  isAnalyzing: boolean;
  isStarring: boolean;
  isStarred: boolean;
  isArchived: boolean;
  optimisticStarred: boolean | null;
  aiConfigStatus?: AIConfigStatus;
}

// 原 SubscriptionRepoCard.handleStar 的 repositoryToAdd 字面量提纯：
// 抹去发现页特有字段（键保留、值置 undefined）并补 Star 时间。
// cast 是必须的——Repository 没有 rank/channel/platform 键，运行时形状与原实现逐字一致。
export const discoveryRepoToRepository = (repo: DiscoveryRepo, starredAt: string): Repository =>
  ({
    ...repo,
    rank: undefined,
    channel: undefined,
    platform: undefined,
    starred_at: starredAt,
  }) as Repository;

export const useDiscoveryRepoActions = ({
  repo,
}: UseDiscoveryRepoActionsOptions): DiscoveryRepoActions => {
  const {
    githubToken,
    aiConfigs,
    activeAIConfig,
    language,
    customCategories,
    updateDiscoveryRepo,
    addRepository,
    deleteRepository,
  } = useAppStore(
    useShallow((state) => ({
      githubToken: state.githubToken,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
      customCategories: state.customCategories,
      updateDiscoveryRepo: state.updateDiscoveryRepo,
      addRepository: state.addRepository,
      deleteRepository: state.deleteRepository,
    })),
  );

  // 检查仓库是否已在本地存在（已被Star）。
  // 必须按 GitHub 身份判定（id 优先，合成 id 的名称兜底），不能只比 full_name：
  // 旧仓库被改名/删除后，其旧名可能被另一个仓库复用，仅比名称会把后者误判为
  // 已 Star，从而挡住用户 Star 它的操作。
  // 仅订阅当前卡片命中的 id 与 archived 标量，避免任意无关仓库变更触发整页卡片重渲染。
  const { matchedLocalRepoId, matchedLocalRepoArchived } = useAppStore(
    useShallow((state) => {
      const matched = findIdentityMatch(repo, state.repositories);
      return {
        matchedLocalRepoId: matched?.id,
        matchedLocalRepoArchived: matched ? isArchivedRepository(matched) === true : false,
      };
    }),
  );

  const { toast } = useDialog();

  const t = useT('discovery');

  const [isStarring, setIsStarring] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  // 本地乐观状态，用于立即反映Star操作结果
  const [optimisticStarred, setOptimisticStarred] = useState<boolean | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const isStarredComputed = matchedLocalRepoId !== undefined;
  const isArchived = useMemo(() => {
    const repoArchived = isArchivedRepository(repo);
    if (repoArchived !== undefined) {
      return repoArchived;
    }
    return matchedLocalRepoArchived;
  }, [repo, matchedLocalRepoArchived]);

  // 优先使用乐观状态，否则使用计算状态
  const isStarred = optimisticStarred !== null ? optimisticStarred : isStarredComputed;

  // 执行取消Star操作。无 confirm——取消 Star 的确认是 View 侧自定义 Modal（B8），
  // View 确认按钮负责清 unstarConfirmOpen/pendingUnstarAction 后调用本方法。
  const executeUnstar = useCallback(async () => {
    if (!githubToken) return;
    if (isArchived) {
      toast(t('useDiscoveryRepoActions.archived-repository-star-restricted'), 'warning');
      return;
    }

    setIsStarring(true);

    try {
      const githubApi = createGitHubApiService(githubToken);
      const [owner, name] = repo.full_name.split('/');

      // 乐观更新：立即更新UI状态
      setOptimisticStarred(false);

      await githubApi.unstarRepository(owner, name);

      // 从本地删除。
      // 必须按 GitHub 身份定位待删记录：只比 full_name 会删错 ——
      // 旧仓库改名/删除后其旧名被另一个仓库复用时，命中的是旧记录，
      // 结果删掉无关记录而真正取消 Star 的那条仍留在库里。
      const existingRepo = findIdentityMatch(repo, useAppStore.getState().repositories);
      if (existingRepo) {
        deleteRepository(existingRepo.id);
      }

      await forceSyncToBackend();

      // 操作成功，清除乐观状态
      setOptimisticStarred(null);
    } catch (error) {
      // 操作失败，回滚乐观状态
      setOptimisticStarred(null);
      console.error('Failed to unstar repository:', error);
      if (isGitHubArchivedRepositoryError(error)) {
        toast(t('useDiscoveryRepoActions.archived-repository-star-restricted'), 'warning');
      } else {
        const errorMessage = t(
          'useDiscoveryRepoActions.failed-to-unstar-repository-please-check-your-ne',
        );
        toast(errorMessage, 'error');
      }
    } finally {
      setIsStarring(false);
    }
  }, [githubToken, isArchived, repo, deleteRepository, t, toast]);

  const openInRepositories = useCallback(() => {
    const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
    store?.setSearchFilters?.({
      ...createResetSearchFilters(),
      query: repo.full_name,
    });
    store?.setCurrentView?.('repositories');
  }, [repo.full_name]);

  const saveTriage = useCallback(
    async (categoryId: string | undefined, tags: string[]) => {
      const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
      const matched = store ? findIdentityMatch(repo, store.repositories ?? []) : undefined;
      if (!matched || !store?.updateRepository) return;
      const normalizedTags = Array.from(new Set(tags.map((tag) => tag.trim()).filter(Boolean)));
      store.updateRepository({
        ...matched,
        custom_category: categoryId || undefined,
        category_locked: Boolean(categoryId),
        custom_tags: normalizedTags,
      });
      await forceSyncToBackend();
    },
    [repo],
  );

  // 添加Star（取消Star路径由 View 确认 Modal 承担，不在本方法内）
  const star = useCallback(
    async (onStar?: (repo: DiscoveryRepo) => void): Promise<boolean> => {
      if (!githubToken || isStarring) return false;
      if (isArchived) {
        toast(t('useDiscoveryRepoActions.archived-repository-star-restricted'), 'warning');
        return false;
      }

      setIsStarring(true);

      try {
        const githubApi = createGitHubApiService(githubToken);
        const [owner, name] = repo.full_name.split('/');

        // 乐观更新：立即更新UI状态
        setOptimisticStarred(true);

        await githubApi.starRepository(owner, name);

        addRepository(discoveryRepoToRepository(repo, new Date().toISOString()));

        if (onStar) {
          onStar(repo);
        }

        await forceSyncToBackend();

        // 操作成功，清除乐观状态
        setOptimisticStarred(null);

        toast(t('useDiscoveryRepoActions.successfully-starred'), 'success', {
          action: {
            label: t('useDiscoveryRepoActions.open-in-repositories'),
            onClick: openInRepositories,
          },
        });
        return true;
      } catch (error) {
        // 操作失败，回滚乐观状态
        setOptimisticStarred(null);
        console.error('Failed to star repository:', error);
        if (isGitHubArchivedRepositoryError(error)) {
          toast(t('useDiscoveryRepoActions.archived-repository-star-restricted'), 'warning');
        } else {
          const errorMessage = t(
            'useDiscoveryRepoActions.failed-to-star-repository-please-check-your-netw',
          );
          toast(errorMessage, 'error');
        }
        return false;
      } finally {
        setIsStarring(false);
      }
    },
    [githubToken, isArchived, isStarring, repo, t, toast, addRepository, openInRepositories],
  );

  // 单卡 AI 分析（无 forceSync、成功无 toast、重新分析无 confirm——与 RepositoryCard 不同，勿"补齐"）
  const analyze = useCallback(
    async (onAnalyzed?: (repo: DiscoveryRepo) => void) => {
      if (!githubToken) {
        toast(t('useDiscoveryRepoActions.github-token-not-found-please-login-again'), 'error');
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

      if (isAnalyzing) return;

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsAnalyzing(true);

      try {
        const allCategories = getAllCategories(customCategories, language);

        const result = await analyzeRepository({
          repository: repo,
          githubToken,
          aiConfig: activeConfig,
          language,
          categories: allCategories,
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        const updatedRepo = applyDiscoveryAnalysisSuccess(repo, {
          summary: result.summary,
          tags: result.tags,
          platforms: result.platforms,
          analyzedAt: result.analyzed_at,
          analysisFailed: result.analysis_failed,
        });
        updateDiscoveryRepo(updatedRepo);

        if (onAnalyzed) {
          onAnalyzed(updatedRepo);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error('AI analysis error:', error);
          const errorMsg =
            error instanceof Error && error.message
              ? error.message
              : t('useDiscoveryRepoActions.ai-analysis-failed-please-check-ai-configuration');
          const failedResult = createFailedAnalysisResult(errorMsg);
          const failedRepo = applyDiscoveryAnalysisFailure(repo, {
            analyzedAt: failedResult.analyzed_at,
            analysisFailed: failedResult.analysis_failed,
            analysisError: failedResult.analysis_error,
          });
          updateDiscoveryRepo(failedRepo);
          toast(
            t('useDiscoveryRepoActions.ai-analysis-failed-please-check-your-ai-configur'),
            'error',
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsAnalyzing(false);
        }
      }
    },
    [
      githubToken,
      aiConfigs,
      activeAIConfig,
      language,
      repo,
      isAnalyzing,
      customCategories,
      updateDiscoveryRepo,
      t,
      toast,
    ],
  );

  const aiConfigStatus = useAIConfigStatus();

  return useMemo(
    () => ({
      analyze,
      star,
      executeUnstar,
      saveTriage,
      openInRepositories,
      isAnalyzing,
      isStarring,
      isStarred,
      isArchived,
      optimisticStarred,
      aiConfigStatus,
    }),
    [
      aiConfigStatus,
      analyze,
      star,
      executeUnstar,
      saveTriage,
      openInRepositories,
      isAnalyzing,
      isStarring,
      isStarred,
      isArchived,
      optimisticStarred,
    ],
  );
};

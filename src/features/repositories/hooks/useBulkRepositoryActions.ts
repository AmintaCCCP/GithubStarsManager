import { makeT, useT } from '../../../i18n/useT';
import type { AppLanguage } from '../../../i18n/languages';
import { useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AdoptionStatus, Category, Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useBatchJob, type BatchJobProgress } from '../../../hooks/useBatchJob';
import { useDialog } from '../../../hooks/useDialog';
import { forceSyncToBackend } from '../../../services/autoSync';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { isGitHubArchivedRepositoryError } from '../../../services/githubApi';
import { mapPool } from '../../../services/githubListsApi';
import { isAbortError } from '../../../utils/abortUtils';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import {
  computeCustomCategory,
  getAICategory,
  getDefaultCategory,
} from '../../../utils/categoryUtils';
import {
  applyAdoptionStatus,
  applyCategoryAssignment,
  lockRepositoryCategory,
  restoreRepositoryFields,
  setReleaseSubscriptionMarker,
  unlockRepositoryCategory,
} from '../application/repositoryPatches';

export interface RepositoryRestoreConfig {
  description: { enabled: boolean; target: 'original' | 'ai' };
  tags: { enabled: boolean; target: 'original' | 'ai' };
  category: { enabled: boolean; target: 'original' | 'ai' };
}

interface UseBulkRepositoryActionsOptions {
  allCategories: Category[];
}

export interface BulkRepositoryActions {
  unstar: (repositories: Repository[], options?: { skipConfirm?: boolean }) => Promise<boolean>;
  isUnstarring: boolean;
  unstarProgress: BatchJobProgress;
  requestStopUnstar: () => void;
  restore: (repositories: Repository[], config: RepositoryRestoreConfig) => Promise<boolean>;
  categorize: (repositories: Repository[], categoryName: string) => Promise<boolean>;
  subscribe: (repositories: Repository[]) => Promise<boolean>;
  unsubscribe: (repositories: Repository[]) => Promise<boolean>;
  lockCategory: (repositories: Repository[]) => Promise<boolean>;
  unlockCategory: (repositories: Repository[]) => Promise<boolean>;
  setAdoptionStatus: (
    repositories: Repository[],
    adoptionStatus: AdoptionStatus,
  ) => Promise<boolean>;
}

const BULK_UNSTAR_CONCURRENCY = 3;

const formatFailures = (language: AppLanguage, failedRepositories: string[]) => {
  const t = makeT(language, 'repositories');
  if (failedRepositories.length === 0) return '';
  return t('useBulkRepositoryActions.failed-v1-v2', {
    v1: failedRepositories.length,
    v2: failedRepositories.join('\n'),
  });
};

/**
 * Encapsulates RepositoryList's non-AI bulk workflows. Every completed logical
 * batch owns exactly one backend synchronization call and uses the repository
 * patch module for local state transitions.
 */
export const useBulkRepositoryActions = ({
  allCategories,
}: UseBulkRepositoryActionsOptions): BulkRepositoryActions => {
  const {
    githubToken,
    language,
    updateRepositoriesMetadata,
    deleteRepositories,
    batchSubscribeReleases,
    batchUnsubscribeReleases,
    releaseSubscriptions,
  } = useAppStore(
    useShallow((state) => ({
      githubToken: state.githubToken,
      language: state.language,
      updateRepositoriesMetadata: state.updateRepositoriesMetadata,
      deleteRepositories: state.deleteRepositories,
      batchSubscribeReleases: state.batchSubscribeReleases,
      batchUnsubscribeReleases: state.batchUnsubscribeReleases,
      releaseSubscriptions: state.releaseSubscriptions,
    })),
  );

  const { toast, confirm } = useDialog();
  const unstarJob = useBatchJob();
  const t = useT('repositories');

  const unstar = useCallback(
    async (repositories: Repository[], options?: { skipConfirm?: boolean }) => {
      if (unstarJob.isRunning) return false;

      if (!githubToken) {
        toast(t('useBulkRepositoryActions.github-token-not-found-please-login-again'), 'error');
        return false;
      }

      if (repositories.length === 0) return false;

      const archivedRepos = repositories.filter((repo) => isArchivedRepository(repo) === true);
      const unstarTargets = repositories.filter((repo) => isArchivedRepository(repo) !== true);
      if (unstarTargets.length === 0) {
        toast(t('useBulkRepositoryActions.all-selected-archived'), 'warning');
        return false;
      }

      if (!options?.skipConfirm) {
        const confirmed = await confirm(
          t('useBulkRepositoryActions.unstar-confirmation'),
          t('useBulkRepositoryActions.are-you-sure-you-want-to-unstar-v1-repositories', {
            v1: unstarTargets.length,
          }),
          { type: 'danger', confirmText: t('useBulkRepositoryActions.unstar') },
        );
        if (!confirmed) return false;
      }

      const githubApi = createGitHubApiService(githubToken);
      const successIds: number[] = [];
      const failedRepositories: string[] = [];
      let processedCount = 0;

      const runResult = await unstarJob.run(unstarTargets.length, async (ctx) => {
        try {
          await mapPool(
            unstarTargets,
            async (repository) => {
              if (ctx.isStopRequested()) {
                return;
              }
              try {
                const [owner, name] = repository.full_name.split('/');
                await githubApi.unstarRepository(owner, name, ctx.signal);
                successIds.push(repository.id);
              } catch (error) {
                if (isAbortError(error)) {
                  if (!ctx.isStopRequested()) {
                    unstarJob.requestStop();
                  }
                  return;
                }
                console.error(`Failed to unstar ${repository.full_name}:`, error);
                if (isGitHubArchivedRepositoryError(error)) {
                  failedRepositories.push(
                    t('useBulkRepositoryActions.failed-archived-reason', {
                      repo: repository.full_name,
                    }),
                  );
                } else {
                  failedRepositories.push(repository.full_name);
                }
              }
              processedCount += 1;
              ctx.setProgress(processedCount, unstarTargets.length);
            },
            BULK_UNSTAR_CONCURRENCY,
            ctx.signal,
          );
        } catch (error) {
          if (!isAbortError(error, ctx.signal)) {
            throw error;
          }
        }
      });

      if (!runResult.completed) return false;

      if (successIds.length > 0) {
        deleteRepositories(successIds);
      }

      await forceSyncToBackend();
      const failures = formatFailures(language, failedRepositories);
      const skippedArchived =
        archivedRepos.length > 0
          ? t('useBulkRepositoryActions.archived-repositories-skipped', {
              count: archivedRepos.length,
              repos: archivedRepos.map((repo) => repo.full_name).join('\n'),
            })
          : '';

      if (runResult.stopped) {
        const remainingCount = Math.max(0, unstarTargets.length - processedCount);
        toast(
          `${t('useBulkRepositoryActions.bulk-unstar-stopped', {
            unstarred: successIds.length,
            failed: failedRepositories.length,
            remaining: remainingCount,
            failures,
          })}${skippedArchived}`,
          failedRepositories.length > 0 ? 'error' : 'warning',
        );
        return true;
      }

      toast(
        `${t('useBulkRepositoryActions.successfully-unstarred-v1-repositories-failures', { v1: successIds.length, failures })}${skippedArchived}`,
        failedRepositories.length > 0 ? 'error' : archivedRepos.length > 0 ? 'warning' : 'success',
      );
      return true;
    },
    [confirm, deleteRepositories, githubToken, language, t, toast, unstarJob],
  );

  const restore = useCallback(
    async (repositories: Repository[], config: RepositoryRestoreConfig) => {
      if (repositories.length === 0) return false;

      let successCount = 0;
      const updates: Array<{ id: number; patch: Partial<Repository> }> = [];
      const failedRepositories: string[] = [];
      for (const repository of repositories) {
        try {
          const updatedRepository = restoreRepositoryFields(
            repository,
            config,
            new Date().toISOString(),
          );
          if (updatedRepository) {
            updates.push({ id: repository.id, patch: updatedRepository });
          }
          successCount += 1;
        } catch (error) {
          console.error(`Failed to restore ${repository.full_name}:`, error);
          failedRepositories.push(repository.full_name);
        }
      }

      if (updates.length > 0) {
        updateRepositoriesMetadata(updates);
      }

      await forceSyncToBackend();
      const failures = formatFailures(language, failedRepositories);
      toast(
        t('useBulkRepositoryActions.successfully-restored-successcount-repositories', {
          successCount: successCount,
          failures: failures,
        }),
        failedRepositories.length > 0 ? 'error' : 'success',
      );
      return true;
    },
    [language, toast, updateRepositoriesMetadata, t],
  );

  const categorize = useCallback(
    async (repositories: Repository[], categoryName: string) => {
      const updates: Array<{ id: number; patch: Partial<Repository> }> = [];
      const failedRepositories: string[] = [];
      for (const repository of repositories) {
        try {
          const aiCategory = getAICategory(repository, allCategories);
          const defaultCategory = getDefaultCategory(repository, allCategories);
          const customCategory = computeCustomCategory(categoryName, aiCategory, defaultCategory);
          updates.push({
            id: repository.id,
            patch: applyCategoryAssignment(repository, customCategory, new Date().toISOString()),
          });
        } catch (error) {
          console.error(`Failed to categorize ${repository.full_name}:`, error);
          failedRepositories.push(repository.full_name);
        }
      }

      if (updates.length > 0) {
        updateRepositoriesMetadata(updates);
      }

      await forceSyncToBackend();
      const successCount = repositories.length - failedRepositories.length;
      const failures = formatFailures(language, failedRepositories);
      toast(
        t('useBulkRepositoryActions.successfully-categorized-successcount-repositori', {
          successCount: successCount,
          categoryName: categoryName,
          failures: failures,
        }),
        failedRepositories.length > 0 ? 'error' : 'success',
      );
      return true;
    },
    [allCategories, language, toast, updateRepositoriesMetadata, t],
  );

  const subscribe = useCallback(
    async (repositories: Repository[]) => {
      let successCount = 0;
      const updates: Array<{ id: number; patch: Partial<Repository> }> = [];
      const idsToSubscribe: number[] = [];
      for (const repository of repositories) {
        try {
          updates.push({
            id: repository.id,
            patch: setReleaseSubscriptionMarker(repository, true),
          });
          if (!releaseSubscriptions.has(repository.id)) {
            idsToSubscribe.push(repository.id);
          }
          successCount += 1;
        } catch (error) {
          console.error(`Failed to subscribe ${repository.full_name}:`, error);
        }
      }

      if (updates.length > 0) {
        updateRepositoriesMetadata(updates);
      }
      if (idsToSubscribe.length > 0) {
        batchSubscribeReleases(idsToSubscribe);
      }

      await forceSyncToBackend();
      toast(
        t('useBulkRepositoryActions.successfully-subscribed-to-successcount-reposito', {
          successCount: successCount,
        }),
        'success',
      );
      return true;
    },
    [batchSubscribeReleases, releaseSubscriptions, toast, updateRepositoriesMetadata, t],
  );

  const unsubscribe = useCallback(
    async (repositories: Repository[]) => {
      const subscribedRepositories = repositories.filter((repository) =>
        releaseSubscriptions.has(repository.id),
      );
      if (subscribedRepositories.length === 0) {
        toast(
          t('useBulkRepositoryActions.none-of-the-selected-repositories-are-subscribed'),
          'info',
        );
        return false;
      }

      batchUnsubscribeReleases(subscribedRepositories.map((repository) => repository.id));
      const updates: Array<{ id: number; patch: Partial<Repository> }> = [];
      const failedRepositories: string[] = [];
      for (const repository of subscribedRepositories) {
        try {
          updates.push({
            id: repository.id,
            patch: setReleaseSubscriptionMarker(repository, false),
          });
        } catch (error) {
          console.error(`Failed to update repository ${repository.full_name}:`, error);
          failedRepositories.push(repository.full_name);
        }
      }

      if (updates.length > 0) {
        updateRepositoriesMetadata(updates);
      }

      await forceSyncToBackend();
      const successCount = subscribedRepositories.length - failedRepositories.length;
      const failures = formatFailures(language, failedRepositories);
      toast(
        t('useBulkRepositoryActions.successfully-unsubscribed-successcount-repositor', {
          successCount: successCount,
          failures: failures,
        }),
        failedRepositories.length > 0 ? 'error' : 'success',
      );
      return true;
    },
    [
      batchUnsubscribeReleases,
      language,
      releaseSubscriptions,
      t,
      toast,
      updateRepositoriesMetadata,
    ],
  );

  const lockCategory = useCallback(
    async (repositories: Repository[]) => {
      let successCount = 0;
      let skippedCount = 0;
      const updates: Array<{ id: number; patch: Partial<Repository> }> = [];
      const failedRepositories: string[] = [];
      for (const repository of repositories) {
        try {
          const updatedRepository = lockRepositoryCategory(repository, new Date().toISOString());
          if (updatedRepository) {
            updates.push({ id: repository.id, patch: updatedRepository });
            successCount += 1;
          } else {
            skippedCount += 1;
          }
        } catch (error) {
          console.error(`Failed to lock category for ${repository.full_name}:`, error);
          failedRepositories.push(repository.full_name);
        }
      }

      if (updates.length > 0) {
        updateRepositoriesMetadata(updates);
      }

      await forceSyncToBackend();
      const skipped =
        skippedCount > 0
          ? t('useBulkRepositoryActions.skipped-skippedcount-repositories-without-custom', {
              skippedCount: skippedCount,
            })
          : '';
      const failures = formatFailures(language, failedRepositories);
      toast(
        t('useBulkRepositoryActions.successfully-locked-categories-for-successcount', {
          successCount: successCount,
          failures: failures,
          skipped: skipped,
        }),
        failedRepositories.length > 0 ? 'error' : 'success',
      );
      return true;
    },
    [language, toast, updateRepositoriesMetadata, t],
  );

  const unlockCategory = useCallback(
    async (repositories: Repository[]) => {
      let successCount = 0;
      const updates: Array<{ id: number; patch: Partial<Repository> }> = [];
      const failedRepositories: string[] = [];
      for (const repository of repositories) {
        try {
          updates.push({
            id: repository.id,
            patch: unlockRepositoryCategory(repository, new Date().toISOString()),
          });
          successCount += 1;
        } catch (error) {
          console.error(`Failed to unlock category for ${repository.full_name}:`, error);
          failedRepositories.push(repository.full_name);
        }
      }

      if (updates.length > 0) {
        updateRepositoriesMetadata(updates);
      }

      await forceSyncToBackend();
      const failures = formatFailures(language, failedRepositories);
      toast(
        t('useBulkRepositoryActions.successfully-unlocked-categories-for-successcoun', {
          successCount: successCount,
          failures: failures,
        }),
        failedRepositories.length > 0 ? 'error' : 'success',
      );
      return true;
    },
    [language, toast, updateRepositoriesMetadata, t],
  );

  const setAdoptionStatus = useCallback(
    async (repositories: Repository[], adoptionStatus: AdoptionStatus) => {
      if (repositories.length === 0) return false;
      const now = new Date().toISOString();
      const updates: Array<{ id: number; patch: Partial<Repository> }> = [];
      const failedRepositories: string[] = [];

      for (const repository of repositories) {
        try {
          updates.push({
            id: repository.id,
            patch: applyAdoptionStatus(repository, adoptionStatus, now),
          });
        } catch (error) {
          console.error(`Failed to update adoption status for ${repository.full_name}:`, error);
          failedRepositories.push(repository.full_name);
        }
      }

      if (updates.length > 0) {
        updateRepositoriesMetadata(updates);
      }

      await forceSyncToBackend();
      const successCount = repositories.length - failedRepositories.length;
      const failures = formatFailures(language, failedRepositories);
      toast(
        t('useBulkRepositoryActions.successfully-updated-adoption-status', {
          successCount,
          status: t(`adoption.status-${adoptionStatus}`),
          failures,
        }),
        failedRepositories.length > 0 ? 'error' : 'success',
      );
      return true;
    },
    [language, t, toast, updateRepositoriesMetadata],
  );

  return {
    unstar,
    isUnstarring: unstarJob.isRunning,
    unstarProgress: unstarJob.progress,
    requestStopUnstar: unstarJob.requestStop,
    restore,
    categorize,
    subscribe,
    unsubscribe,
    lockCategory,
    unlockCategory,
    setAdoptionStatus,
  };
};

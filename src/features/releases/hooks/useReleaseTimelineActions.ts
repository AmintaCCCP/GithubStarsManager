import { useT } from "../../../i18n/useT";
import { useCallback, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../../store/useAppStore';
import { selectReleaseTimelineState } from '../../../store/selectors';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { forceSyncToBackend } from '../../../services/autoSync';
import { backend } from '../../../services/backendAdapter';
import { useDialog } from '../../../hooks/useDialog';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  getReleaseSourceLabel,
  getSourcesForReleaseRepository,
  normalizeRepoKey,
  releaseBelongsToResolvedSources,
  resolveReleaseSources,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
} from '../../../utils/releaseSources';
import type { AppState, CustomReleaseRepository, Release, ReleaseSourceId, Repository } from '../../../types';
import { findReleasesWithChangedAssets } from '../../../utils/releaseAssets';

interface ScopedEntryRollback {
  entry: CustomReleaseRepository;
  index: number;
}

interface ScopedUnsubscribeRollbackRecord {
  repoKey: string;
  starredRepoRollback?: {
    repoId: number;
    previousSubscribedToReleases: boolean | undefined;
  };
  removedSubscriptionId?: number;
  watchEntryRollback?: ScopedEntryRollback;
  customEntryRollback?: ScopedEntryRollback;
  removedReleases: Release[];
  removedReadReleaseIds: number[];
  removedExpandedRepoIds: number[];
}

const findEntryRollback = (
  list: CustomReleaseRepository[] | undefined,
  repoKey: string,
): ScopedEntryRollback | undefined => {
  if (!Array.isArray(list)) return undefined;
  const index = list.findIndex(item => normalizeRepoKey(item.full_name) === repoKey);
  return index !== -1 ? { entry: { ...list[index] }, index } : undefined;
};

const patchSubscribedRepoInList = (
  list: Repository[],
  repoId: number,
  previousSubscribedToReleases: boolean | undefined,
): Repository[] => {
  let changed = false;
  const next = list.map((repo) => {
    if (repo.id !== repoId) return repo;
    changed = true;
    return { ...repo, subscribed_to_releases: previousSubscribedToReleases };
  });
  return changed ? next : list;
};

const insertEntryAtIndex = (
  list: CustomReleaseRepository[],
  entry: CustomReleaseRepository,
  index: number,
): CustomReleaseRepository[] => {
  const next = list.slice();
  next.splice(Math.min(Math.max(index, 0), next.length), 0, entry);
  return next;
};

const applyScopedUnsubscribeRollback = (record: ScopedUnsubscribeRollbackRecord): void => {
  useAppStore.setState((current) => {
    const nextState: Partial<AppState> = {};

    if (record.starredRepoRollback) {
      const { repoId, previousSubscribedToReleases } = record.starredRepoRollback;
      nextState.repositories = patchSubscribedRepoInList(
        current.repositories,
        repoId,
        previousSubscribedToReleases,
      );
      if (Array.isArray(current.searchResults)) {
        nextState.searchResults = patchSubscribedRepoInList(
          current.searchResults,
          repoId,
          previousSubscribedToReleases,
        );
      }
      if (current.similarView) {
        nextState.similarView = {
          ...current.similarView,
          similarResults: patchSubscribedRepoInList(
            current.similarView.similarResults,
            repoId,
            previousSubscribedToReleases,
          ),
        };
      }
    }

    if (record.removedSubscriptionId !== undefined) {
      const nextSubscriptions = new Set(current.releaseSubscriptions);
      nextSubscriptions.add(record.removedSubscriptionId);
      nextState.releaseSubscriptions = nextSubscriptions;
    }

    if (record.watchEntryRollback || record.customEntryRollback) {
      const currentSettings = current.releaseSourceSettings;
      let watchCustomReleaseRepos = currentSettings.watchCustomReleaseRepos;
      let customReleaseRepos = currentSettings.customReleaseRepos;

      if (record.watchEntryRollback) {
        const { entry, index } = record.watchEntryRollback;
        const existingIdx = watchCustomReleaseRepos.findIndex(
          item => normalizeRepoKey(item.full_name) === record.repoKey,
        );
        if (existingIdx !== -1) {
          watchCustomReleaseRepos = watchCustomReleaseRepos.map((item, idx) =>
            idx === existingIdx
              ? { ...item, release_hidden: entry.release_hidden }
              : item,
          );
        } else {
          watchCustomReleaseRepos = insertEntryAtIndex(watchCustomReleaseRepos, entry, index);
        }
      }

      if (record.customEntryRollback) {
        const { entry, index } = record.customEntryRollback;
        const alreadyExists = customReleaseRepos.some(
          item => normalizeRepoKey(item.full_name) === record.repoKey,
        );
        if (!alreadyExists) {
          customReleaseRepos = insertEntryAtIndex(customReleaseRepos, entry, index);
        }
      }

      nextState.releaseSourceSettings = {
        ...currentSettings,
        watchCustomReleaseRepos,
        customReleaseRepos,
      };
    }

    if (record.removedReleases.length > 0) {
      const existingReleaseIds = new Set(current.releases.map(release => release.id));
      const releasesToRestore = record.removedReleases.filter(
        release => !existingReleaseIds.has(release.id),
      );
      const mergedReleases = releasesToRestore.length > 0
        ? [...current.releases, ...releasesToRestore]
        : current.releases;
      nextState.releases = mergedReleases;

      if (record.removedReadReleaseIds.length > 0) {
        const mergedReleaseIds = new Set(mergedReleases.map(release => release.id));
        const nextReadReleases = new Set(current.readReleases);
        record.removedReadReleaseIds.forEach((releaseId) => {
          if (mergedReleaseIds.has(releaseId)) {
            nextReadReleases.add(releaseId);
          }
        });
        nextState.readReleases = nextReadReleases;
      }

      if (record.removedExpandedRepoIds.length > 0) {
        const nextExpandedRepositories = new Set(current.releaseExpandedRepositories);
        record.removedExpandedRepoIds.forEach((repoId) => {
          nextExpandedRepositories.add(repoId);
        });
        nextState.releaseExpandedRepositories = nextExpandedRepositories;
      }
    }

    return Object.keys(nextState).length > 0 ? nextState : current;
  });
};

/**
 * Keeps ReleaseTimeline presentation-only by owning remote refresh, optimistic
 * unsubscribe with rollback, and backend read-state synchronization.
 */
export const useReleaseTimelineActions = () => {
  const state = useAppStore(useShallow(selectReleaseTimelineState));
  const { toast, confirm } = useDialog();
  const [lastRefreshTime, setLastRefreshTime] = useState<string | null>(null);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);
  const t = useT('releases');

  const handleRefresh = useCallback(async () => {
    const {
      githubToken,
      setReleaseIsRefreshing,
      updateRepository,
      updateReleaseSourceRepository,
      addReleases,
      upsertReleases,
      includePreRelease,
    } = state;
    if (!githubToken) {
      toast(t('useReleaseTimelineActions.github-token-not-found-please-login-again'), 'error');
      return;
    }

    const currentState = useAppStore.getState();
    const resolvedSources = resolveReleaseSources(currentState);
    const subscribedRepos = resolvedSources.repositories;
    if (resolvedSources.enabledSourceIds.length === 0) {
      toast(t('useReleaseTimelineActions.no-release-sources-enabled'), 'error');
      return;
    }
    if (subscribedRepos.length === 0) {
      toast(t('useReleaseTimelineActions.no-repositories-to-check-in-the-selected-sources'), 'error');
      return;
    }

    setReleaseIsRefreshing(true);
    try {
      const githubApi = createGitHubApiService(githubToken);
      const { releases: newReleases, latestReleases, failedRepos } = await githubApi.getMultipleRepositoryReleases(
        subscribedRepos,
        { includePreRelease, refreshExistingAssets: true },
      );
      const now = new Date().toISOString();
      const failedRepoIds = new Set(failedRepos.map(repo => repo.repoId));
      for (const entry of resolvedSources.entries) {
        const repo = entry.repository;
        if (failedRepoIds.has(repo.id)) continue;
        if (entry.sources.includes(STARRED_RELEASE_SOURCE_ID)) {
          const starredRepo = currentState.repositories.find(item => normalizeRepoKey(item.full_name) === normalizeRepoKey(repo.full_name));
          if (starredRepo) {
            updateRepository({ ...starredRepo, has_fetched_releases: true, last_release_fetch_time: now });
          }
        }
        if (entry.sources.includes(WATCH_CUSTOM_RELEASE_SOURCE_ID)) {
          updateReleaseSourceRepository(WATCH_CUSTOM_RELEASE_SOURCE_ID, repo.full_name, { has_fetched_releases: true, last_release_fetch_time: now });
        }
        if (entry.sources.includes(CUSTOM_RELEASE_SOURCE_ID)) {
          updateReleaseSourceRepository(CUSTOM_RELEASE_SOURCE_ID, repo.full_name, { has_fetched_releases: true, last_release_fetch_time: now });
        }
      }

      const existingReleases = useAppStore.getState().releases;
      const existingReleaseIds = new Set(existingReleases.map(item => item.id));
      const actuallyNewReleases = newReleases.filter(release => !existingReleaseIds.has(release.id));
      const updatedReleases = findReleasesWithChangedAssets(latestReleases, existingReleases);
      if (actuallyNewReleases.length > 0) addReleases(actuallyNewReleases);
      if (updatedReleases.length > 0) upsertReleases(updatedReleases);
      setLastRefreshTime(now);

      // updatedReleases 既含资产变化也含正文回填（空日志补回），文案不再只提资产。
      const updatedPart = updatedReleases.length > 0
        ? t('useReleaseTimelineActions.releases-updated', { count: updatedReleases.length })
        : '';
      const message = failedRepos.length > 0
        ? (t('useReleaseTimelineActions.refresh-completed-found-v1-new-releases-updatedp', { v1: actuallyNewReleases.length, updatedPart: updatedPart, v3: failedRepos.length }))
        : (t('useReleaseTimelineActions.refresh-completed-found-v1-new-releases-updatedp-2', { v1: actuallyNewReleases.length, updatedPart: updatedPart }));
      toast(message, actuallyNewReleases.length > 0 || updatedReleases.length > 0 ? 'success' : 'info');
    } catch (error) {
      console.error('Refresh failed:', error);
      toast(t('useReleaseTimelineActions.release-refresh-failed-please-check-your-network'), 'error');
    } finally {
      setReleaseIsRefreshing(false);
    }
  }, [state, toast, t]);

  const handleMarkAllRead = useCallback(async () => {
    const readReleasesBeforeUpdate = new Set(useAppStore.getState().readReleases);
    setIsMarkingAllRead(true);
    try {
      state.markAllReleasesAsRead();
      await backend.markAllReleasesAsRead();
      toast(t('useReleaseTimelineActions.all-marked-as-read'), 'success');
    } catch {
      useAppStore.setState({ readReleases: readReleasesBeforeUpdate });
      toast(t('useReleaseTimelineActions.failed-to-mark-all-as-read'), 'error');
    } finally {
      setIsMarkingAllRead(false);
    }
  }, [state, t, toast]);

  const executeScopedUnsubscribe = useCallback(async (
    repository: Pick<Repository, 'id' | 'full_name'>,
    sourcesToRemove: ReleaseSourceId[],
    watchAction: 'remove' | 'hide',
    errorContext: string,
  ): Promise<boolean> => {
    const stateBeforeMutation = useAppStore.getState();
    const repoKey = normalizeRepoKey(repository.full_name);
    const starredRepo = stateBeforeMutation.repositories.find(
      item => normalizeRepoKey(item.full_name) === repoKey || item.id === repository.id,
    );

    const record: ScopedUnsubscribeRollbackRecord = {
      repoKey,
      removedReleases: [],
      removedReadReleaseIds: [],
      removedExpandedRepoIds: [],
    };

    if (sourcesToRemove.includes(STARRED_RELEASE_SOURCE_ID)) {
      if (starredRepo) {
        record.starredRepoRollback = {
          repoId: starredRepo.id,
          previousSubscribedToReleases: starredRepo.subscribed_to_releases,
        };
        if (stateBeforeMutation.releaseSubscriptions.has(starredRepo.id)) {
          record.removedSubscriptionId = starredRepo.id;
        }
        state.updateRepository({ ...starredRepo, subscribed_to_releases: false });
        state.batchUnsubscribeReleases([starredRepo.id]);
      } else if (stateBeforeMutation.releaseSubscriptions.has(repository.id)) {
        record.removedSubscriptionId = repository.id;
        state.batchUnsubscribeReleases([repository.id]);
      }
    }

    if (sourcesToRemove.includes(WATCH_CUSTOM_RELEASE_SOURCE_ID)) {
      record.watchEntryRollback = findEntryRollback(
        stateBeforeMutation.releaseSourceSettings?.watchCustomReleaseRepos,
        repoKey,
      );
      if (watchAction === 'hide') {
        state.updateReleaseSourceRepository(WATCH_CUSTOM_RELEASE_SOURCE_ID, repository.full_name, { release_hidden: true });
      } else {
        state.removeReleaseSourceRepository(WATCH_CUSTOM_RELEASE_SOURCE_ID, repository.full_name);
      }
    }

    if (sourcesToRemove.includes(CUSTOM_RELEASE_SOURCE_ID)) {
      record.customEntryRollback = findEntryRollback(
        stateBeforeMutation.releaseSourceSettings?.customReleaseRepos,
        repoKey,
      );
      state.removeReleaseSourceRepository(CUSTOM_RELEASE_SOURCE_ID, repository.full_name);
    }

    const stateBeforeReleaseRemoval = useAppStore.getState();
    const stillActive = resolveReleaseSources(stateBeforeReleaseRemoval).entries.some(
      entry => normalizeRepoKey(entry.repository.full_name) === repoKey,
    );
    if (!stillActive) {
      const matchingReleases = stateBeforeReleaseRemoval.releases.filter(
        release => normalizeRepoKey(release.repository.full_name) === repoKey,
      );
      record.removedReleases = matchingReleases;
      record.removedReadReleaseIds = matchingReleases
        .map(release => release.id)
        .filter(releaseId => stateBeforeReleaseRemoval.readReleases.has(releaseId));
      record.removedExpandedRepoIds = Array.from(
        new Set(
          matchingReleases
            .map(release => release.repository.id)
            .filter(id => stateBeforeReleaseRemoval.releaseExpandedRepositories.has(id)),
        ),
      );
      state.removeReleasesByRepoFullName(repository.full_name);
    }

    try {
      await forceSyncToBackend({ reportFailures: true });
    } catch (error) {
      console.error(errorContext, error);
      applyScopedUnsubscribeRollback(record);
      toast(t('useReleaseTimelineActions.failed-to-unsubscribe-please-check-backend-conne'), 'error');
      return false;
    }

    toast(t('useReleaseTimelineActions.unsubscribed-from-repository-releases'), 'success');
    return true;
  }, [state, t, toast]);

  const handleUnsubscribeRelease = useCallback(async (repoId: number) => {
    const release = state.releases.find(item => item.repository.id === repoId);
    const releaseRepo = release?.repository;
    if (!releaseRepo) {
      toast(t('useReleaseTimelineActions.repository-information-missing-cannot-unsubscrib'), 'error');
      return;
    }

    const stateBeforeConfirm = useAppStore.getState();
    const sourcesToRemove = getSourcesForReleaseRepository(stateBeforeConfirm, releaseRepo);
    const sourceLabels = sourcesToRemove.map(sourceId => getReleaseSourceLabel(sourceId, state.language));
    let confirmMessage: string;
    if (sourcesToRemove.length === 0) {
      confirmMessage = t('useReleaseTimelineActions.v1-is-not-in-any-release-source-confirming-will', { v1: releaseRepo.full_name });
    } else if (sourcesToRemove.length > 1) {
      confirmMessage = t('useReleaseTimelineActions.v1-comes-from-multiple-release-sources-v2-confir', { v1: releaseRepo.full_name, v2: sourceLabels.join('、') });
    } else if (sourcesToRemove[0] === WATCH_CUSTOM_RELEASE_SOURCE_ID) {
      confirmMessage = t('useReleaseTimelineActions.unsubscribe-from-v1-this-will-also-remove-it-fro', { v1: releaseRepo.full_name });
    } else if (sourcesToRemove[0] === CUSTOM_RELEASE_SOURCE_ID) {
      confirmMessage = t('useReleaseTimelineActions.unsubscribe-from-v1-this-will-remove-it-from-the', { v1: releaseRepo.full_name });
    } else {
      confirmMessage = t('useReleaseTimelineActions.unsubscribe-from-releases-for-v1', { v1: releaseRepo.full_name });
    }
    const confirmed = await confirm(t('useReleaseTimelineActions.unsubscribe-confirmation'), confirmMessage, { type: 'warning' });
    if (!confirmed) return;

    const stateBeforeMutation = useAppStore.getState();
    const activeSourcesAfterConfirm = getSourcesForReleaseRepository(stateBeforeMutation, releaseRepo);
    const currentSourcesToRemove = sourcesToRemove.filter(
      sourceId => activeSourcesAfterConfirm.includes(sourceId),
    );
    await executeScopedUnsubscribe(
      releaseRepo,
      currentSourcesToRemove,
      'remove',
      'Failed to unsubscribe release:',
    );
  }, [state.releases, state.language, t, toast, confirm, executeScopedUnsubscribe]);

  const handleUnsubscribeReleaseSource = useCallback(async (
    repository: Pick<Repository, 'id' | 'full_name'>,
    sourcesToRemove: ReleaseSourceId[],
  ): Promise<boolean> => {
    if (sourcesToRemove.length === 0) return false;
    return executeScopedUnsubscribe(
      repository,
      sourcesToRemove,
      'hide',
      'Failed to unsubscribe release source:',
    );
  }, [executeScopedUnsubscribe]);

  return {
    ...state,
    lastRefreshTime,
    isMarkingAllRead,
    handleRefresh,
    handleMarkAllRead,
    handleUnsubscribeRelease,
    handleUnsubscribeReleaseSource,
  };
};

export { releaseBelongsToResolvedSources };

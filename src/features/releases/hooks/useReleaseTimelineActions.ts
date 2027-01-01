import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../../store/useAppStore';
import { selectReleaseTimelineState } from '../../../store/selectors';
import {
  applyMarkReleasesAsReadByIds,
  applyRestoreReleasesReadSnapshot,
  captureReleaseReadSnapshot,
} from '../../../store/slices/timelineSlice';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import type { LocalReleaseSnapshot, ReleaseRefreshProgress } from '../../../services/githubApi';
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
import type {
  AccountWorkspace,
  AppState,
  CustomReleaseRepository,
  Release,
  ReleaseSourceId,
  ReleaseSourceSettings,
  Repository,
} from '../../../types';
import { findReleasesWithChangedAssets } from '../../../utils/releaseAssets';
import { accountIdKey } from '../../../store/helpers/accountWorkspace';
import {
  isAbortError,
  isGitHubRateLimitError,
  isGitHubTokenInvalidError,
} from '../../../utils/userFacingError';
import { navigateToSettingsTab } from '../../../utils/settingsNavigation';
import type {
  ReleaseMonitorConfig,
  RepoMonitorHealth,
  RepoReleaseRule,
  WebhookChannelConfig,
  WebhookDeliveryFailure,
} from '../../../types/releaseMonitor';
import {
  appendFailedWebhookDeliveries,
  loadReleaseMonitorSnapshot,
  removeFailedWebhookDelivery,
  saveReleaseMonitorConfig as persistReleaseMonitorConfig,
  saveRepoReleaseRule as persistRepoReleaseRule,
  updateRepoMonitorHealthBatch,
} from '../../../services/releaseMonitorStorage';
import {
  classifyWebhookError,
  dispatchReleaseWebhooks,
  getWebhookErrorSummaryKey,
  isInQuietHours,
  sendWebhookPayload,
  sendWebhookTest,
  type ReleaseNotificationPayload,
  type WebhookSendResult,
} from '../../../services/releaseWebhookService';
import { loadPeriodicDigestConfig, savePeriodicDigestConfig } from './usePeriodicReleaseDigest';

interface ElectronReleaseMonitorBridge {
  updateConfig?: (payload: Record<string, unknown>) => Promise<unknown>;
  runNow?: () => Promise<unknown>;
  testWebhook?: (channel: WebhookChannelConfig) => Promise<WebhookSendResult>;
  resendWebhook?: (
    channel: WebhookChannelConfig,
    payload: ReleaseNotificationPayload,
  ) => Promise<WebhookSendResult>;
  onNewReleases?: (
    listener: (payload: {
      releases?: Release[];
      repoHealthUpdates?: Record<string, RepoMonitorHealth>;
      failedDeliveries?: WebhookDeliveryFailure[];
    }) => void,
  ) => () => void;
}

const getElectronReleaseMonitor = (): ElectronReleaseMonitorBridge | undefined => {
  if (typeof window === 'undefined') return undefined;
  const api = (
    window as unknown as { electronAPI?: { releaseMonitor?: ElectronReleaseMonitorBridge } }
  ).electronAPI;
  return api?.releaseMonitor;
};

interface ScopedEntryRollback {
  entry: CustomReleaseRepository;
  index: number;
}

interface ScopedWatchEntryRollback extends ScopedEntryRollback {
  action: 'hide' | 'remove';
}

interface ScopedUnsubscribeRollbackRecord {
  originAccountId: string | null;
  repoKey: string;
  starredRepoRollback?: {
    repoId: number;
    previousSubscribedToReleases: boolean | undefined;
    previousHasFetchedReleases: boolean | undefined;
    previousLastReleaseFetchTime: string | undefined;
  };
  removedSubscriptionId?: number;
  watchEntryRollback?: ScopedWatchEntryRollback;
  customEntryRollback?: ScopedEntryRollback;
  removedReleases: Release[];
  removedReadReleaseIds: number[];
  removedExpandedRepoIds: number[];
}

interface WorkspaceRollbackTarget {
  repositories: Repository[];
  releaseSubscriptions: Iterable<number>;
  releaseSourceSettings: ReleaseSourceSettings;
  releases: Release[];
  readReleases: Iterable<number>;
}

interface WorkspaceRollbackPatch {
  repositories?: Repository[];
  releaseSubscriptions?: Set<number>;
  releaseSourceSettings?: ReleaseSourceSettings;
  releases?: Release[];
  readReleases?: Set<number>;
}

const findEntryRollback = (
  list: CustomReleaseRepository[] | undefined,
  repoKey: string,
): ScopedEntryRollback | undefined => {
  if (!Array.isArray(list)) return undefined;
  const index = list.findIndex((item) => normalizeRepoKey(item.full_name) === repoKey);
  return index !== -1 ? { entry: { ...list[index] }, index } : undefined;
};

const patchStarredRepoRollbackInList = (
  list: Repository[],
  rollback: NonNullable<ScopedUnsubscribeRollbackRecord['starredRepoRollback']>,
): Repository[] => {
  let changed = false;
  const next = list.map((repo) => {
    if (repo.id !== rollback.repoId) return repo;
    changed = true;
    return {
      ...repo,
      subscribed_to_releases: rollback.previousSubscribedToReleases,
      has_fetched_releases: rollback.previousHasFetchedReleases,
      last_release_fetch_time: rollback.previousLastReleaseFetchTime,
    };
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

const computeWorkspaceRollbackPatch = (
  target: WorkspaceRollbackTarget,
  record: ScopedUnsubscribeRollbackRecord,
): WorkspaceRollbackPatch => {
  const patch: WorkspaceRollbackPatch = {};

  if (record.starredRepoRollback) {
    const nextRepositories = patchStarredRepoRollbackInList(
      target.repositories,
      record.starredRepoRollback,
    );
    if (nextRepositories !== target.repositories) {
      patch.repositories = nextRepositories;
    }
  }

  if (record.removedSubscriptionId !== undefined) {
    const nextSubscriptions = new Set(target.releaseSubscriptions);
    if (!nextSubscriptions.has(record.removedSubscriptionId)) {
      nextSubscriptions.add(record.removedSubscriptionId);
      patch.releaseSubscriptions = nextSubscriptions;
    }
  }

  if (record.watchEntryRollback || record.customEntryRollback) {
    const currentSettings = target.releaseSourceSettings;
    let watchCustomReleaseRepos = currentSettings.watchCustomReleaseRepos;
    let customReleaseRepos = currentSettings.customReleaseRepos;

    if (record.watchEntryRollback) {
      const { entry, index, action } = record.watchEntryRollback;
      const existingIdx = watchCustomReleaseRepos.findIndex(
        (item) => normalizeRepoKey(item.full_name) === record.repoKey,
      );
      if (existingIdx !== -1) {
        watchCustomReleaseRepos = watchCustomReleaseRepos.map((item, idx) =>
          idx === existingIdx
            ? {
                ...item,
                release_hidden: entry.release_hidden,
                has_fetched_releases: entry.has_fetched_releases,
                last_release_fetch_time: entry.last_release_fetch_time,
              }
            : item,
        );
      } else if (action === 'remove') {
        watchCustomReleaseRepos = insertEntryAtIndex(watchCustomReleaseRepos, entry, index);
      }
    }

    if (record.customEntryRollback) {
      const { entry, index } = record.customEntryRollback;
      const alreadyExists = customReleaseRepos.some(
        (item) => normalizeRepoKey(item.full_name) === record.repoKey,
      );
      if (!alreadyExists) {
        customReleaseRepos = insertEntryAtIndex(customReleaseRepos, entry, index);
      }
    }

    if (
      watchCustomReleaseRepos !== currentSettings.watchCustomReleaseRepos ||
      customReleaseRepos !== currentSettings.customReleaseRepos
    ) {
      patch.releaseSourceSettings = {
        ...currentSettings,
        watchCustomReleaseRepos,
        customReleaseRepos,
      };
    }
  }

  if (record.removedReleases.length > 0) {
    const currentReleaseById = new Map(target.releases.map((release) => [release.id, release]));
    const removedReleaseById = new Map(
      record.removedReleases.map((release) => [release.id, release]),
    );
    const releasesToRestore = record.removedReleases.filter(
      (release) => !currentReleaseById.has(release.id),
    );
    const mergedReleases =
      releasesToRestore.length > 0 ? [...target.releases, ...releasesToRestore] : target.releases;
    if (releasesToRestore.length > 0) {
      patch.releases = mergedReleases;
    }

    if (record.removedReadReleaseIds.length > 0) {
      const mergedReleaseIds = new Set(mergedReleases.map((release) => release.id));
      const nextReadReleases = new Set(target.readReleases);
      let readChanged = false;
      record.removedReadReleaseIds.forEach((releaseId) => {
        if (!mergedReleaseIds.has(releaseId)) return;
        const existingCurrent = currentReleaseById.get(releaseId);
        if (!existingCurrent) {
          if (!nextReadReleases.has(releaseId)) {
            nextReadReleases.add(releaseId);
            readChanged = true;
          }
          return;
        }
        const originalRemoved = removedReleaseById.get(releaseId);
        if (
          originalRemoved &&
          findReleasesWithChangedAssets([existingCurrent], [originalRemoved]).length === 0 &&
          (existingCurrent.updated_asset_ids?.length ?? 0) === 0
        ) {
          if (!nextReadReleases.has(releaseId)) {
            nextReadReleases.add(releaseId);
            readChanged = true;
          }
        }
      });
      if (readChanged) {
        patch.readReleases = nextReadReleases;
      }
    }
  }

  return patch;
};

const applyScopedUnsubscribeRollback = (record: ScopedUnsubscribeRollbackRecord): void => {
  useAppStore.setState((current) => {
    const currentAccountId = accountIdKey(current.user);

    if (currentAccountId !== record.originAccountId) {
      const parked = record.originAccountId
        ? current.accountWorkspaces?.[record.originAccountId]
        : undefined;
      if (!parked) return current;

      const patch = computeWorkspaceRollbackPatch(parked, record);
      if (Object.keys(patch).length === 0) return current;

      const updatedWorkspace: AccountWorkspace = {
        ...parked,
        ...(patch.repositories !== undefined ? { repositories: patch.repositories } : {}),
        ...(patch.releaseSubscriptions !== undefined
          ? { releaseSubscriptions: Array.from(patch.releaseSubscriptions) }
          : {}),
        ...(patch.releaseSourceSettings !== undefined
          ? { releaseSourceSettings: patch.releaseSourceSettings }
          : {}),
        ...(patch.releases !== undefined ? { releases: patch.releases } : {}),
        ...(patch.readReleases !== undefined
          ? { readReleases: Array.from(patch.readReleases) }
          : {}),
      };

      return {
        accountWorkspaces: {
          ...current.accountWorkspaces,
          [record.originAccountId!]: updatedWorkspace,
        },
      };
    }

    const patch = computeWorkspaceRollbackPatch(current, record);
    const nextState: Partial<AppState> = {
      ...patch,
    };

    if (record.starredRepoRollback) {
      if (Array.isArray(current.searchResults)) {
        const nextSearchResults = patchStarredRepoRollbackInList(
          current.searchResults,
          record.starredRepoRollback,
        );
        if (nextSearchResults !== current.searchResults) {
          nextState.searchResults = nextSearchResults;
        }
      }
      if (current.similarView) {
        const nextSimilarResults = patchStarredRepoRollbackInList(
          current.similarView.similarResults,
          record.starredRepoRollback,
        );
        if (nextSimilarResults !== current.similarView.similarResults) {
          nextState.similarView = {
            ...current.similarView,
            similarResults: nextSimilarResults,
          };
        }
      }
    }

    if (record.removedReleases.length > 0 && record.removedExpandedRepoIds.length > 0) {
      const nextExpandedRepositories = new Set(current.releaseExpandedRepositories);
      let expandedChanged = false;
      record.removedExpandedRepoIds.forEach((repoId) => {
        if (!nextExpandedRepositories.has(repoId)) {
          nextExpandedRepositories.add(repoId);
          expandedChanged = true;
        }
      });
      if (expandedChanged) {
        nextState.releaseExpandedRepositories = nextExpandedRepositories;
      }
    }

    return Object.keys(nextState).length > 0 ? nextState : current;
  });
};

const buildLocalReleaseIndex = (
  releases: Release[],
  includePreRelease: boolean,
): {
  localLatestReleasesByRepo: Map<string, LocalReleaseSnapshot>;
  localReleaseIdsByRepo: Map<string, Set<number>>;
} => {
  const latestByRepo = new Map<string, LocalReleaseSnapshot>();
  const latestTimeByRepo = new Map<string, number>();
  const idsByRepo = new Map<string, Set<number>>();

  for (const release of releases) {
    if (!includePreRelease && release.prerelease) continue;
    const repoKey = normalizeRepoKey(release.repository.full_name);
    if (!repoKey) continue;

    let repoIds = idsByRepo.get(repoKey);
    if (!repoIds) {
      repoIds = new Set<number>();
      idsByRepo.set(repoKey, repoIds);
    }
    repoIds.add(release.id);

    const publishedMs = Date.parse(release.published_at);
    const normalizedTime = Number.isNaN(publishedMs) ? -Infinity : publishedMs;
    const existingTime = latestTimeByRepo.get(repoKey);
    const existing = latestByRepo.get(repoKey);

    if (
      existing === undefined ||
      normalizedTime > (existingTime ?? -Infinity) ||
      (normalizedTime === existingTime && release.id > existing.id)
    ) {
      latestByRepo.set(repoKey, release);
      latestTimeByRepo.set(repoKey, normalizedTime);
    }
  }

  return {
    localLatestReleasesByRepo: latestByRepo,
    localReleaseIdsByRepo: idsByRepo,
  };
};

export interface UseReleaseTimelineActionsOptions {
  isActive?: boolean;
}

export interface MarkReleasesReadOptions {
  scope?: 'all' | 'filtered';
  releaseIds?: number[];
}

const MARK_READ_UNDO_TOAST_DURATION_MS = 8000;

/**
 * Persists release read flags for a scoped batch. Falls back to single-release
 * patches when batch-read is unsupported and upserts releases the backend does
 * not know about yet, matching the incremental auto-sync path.
 */
const persistReleaseReadUpdates = async (
  updates: Array<{ id: number; is_read: boolean }>,
): Promise<void> => {
  if (updates.length === 0) return;

  let remaining = updates;
  if (typeof backend.updateReleasesReadStatus === 'function') {
    const batchResult = await backend.updateReleasesReadStatus(updates);
    if (batchResult.status === 'ok') {
      if (batchResult.missingIds.length === 0) return;
      const missingIdSet = new Set(batchResult.missingIds);
      remaining = updates.filter((update) => missingIdSet.has(update.id));
    }
  }

  const missingIds = new Set<number>();
  if (typeof backend.updateReleaseReadStatus === 'function') {
    for (const update of remaining) {
      const updated = await backend.updateReleaseReadStatus(update.id, update.is_read);
      if (!updated) missingIds.add(update.id);
    }
  } else {
    for (const update of remaining) missingIds.add(update.id);
  }

  if (missingIds.size === 0) return;
  const releasesToUpsert = useAppStore
    .getState()
    .releases.filter((release) => missingIds.has(release.id));
  if (releasesToUpsert.length === 0) return;
  if (typeof backend.syncReleases !== 'function') {
    throw new Error('Release read state fallback is unavailable');
  }
  await backend.syncReleases(releasesToUpsert);
};

/**
 * Keeps ReleaseTimeline presentation-only by owning remote refresh, optimistic
 * unsubscribe with rollback, and backend read-state synchronization.
 */
export const useReleaseTimelineActions = ({
  isActive = true,
}: UseReleaseTimelineActionsOptions = {}) => {
  const frozenStateRef = useRef<ReturnType<typeof selectReleaseTimelineState> | null>(null);
  const state = useAppStore(
    useShallow((storeState) => {
      if (!isActive && frozenStateRef.current !== null) {
        return frozenStateRef.current;
      }
      const next = selectReleaseTimelineState(storeState);
      frozenStateRef.current = next;
      return next;
    }),
  );
  const { toast, confirm } = useDialog();
  const [lastRefreshTime, setLastRefreshTime] = useState<string | null>(null);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);
  const t = useT('releases');
  const refreshControllerRef = useRef<AbortController | null>(null);
  const batchReadRevisionRef = useRef(0);
  const currentAccountId = useAppStore((storeState) => accountIdKey(storeState.user));
  const authSessionIdentity = useAppStore(
    (storeState) => `${storeState.githubToken ?? ''}\u0000${accountIdKey(storeState.user) ?? ''}`,
  );
  const [monitorSnapshot, setMonitorSnapshot] = useState<
    ReturnType<typeof loadReleaseMonitorSnapshot>
  >(() => {
    const scope = accountIdKey(useAppStore.getState().user);
    const snap = loadReleaseMonitorSnapshot(scope);
    return {
      ...snap,
      config: {
        ...snap.config,
        periodicDigest: loadPeriodicDigestConfig(scope),
      },
    };
  });

  const lastMonitorAccountIdRef = useRef(currentAccountId);

  useEffect(() => {
    if (lastMonitorAccountIdRef.current === currentAccountId) return;
    lastMonitorAccountIdRef.current = currentAccountId;
    const snap = loadReleaseMonitorSnapshot(currentAccountId);
    setMonitorSnapshot({
      ...snap,
      config: {
        ...snap.config,
        periodicDigest: loadPeriodicDigestConfig(currentAccountId),
      },
    });
  }, [currentAccountId]);

  useEffect(() => {
    batchReadRevisionRef.current += 1;
  }, [authSessionIdentity]);

  useEffect(
    () => () => {
      refreshControllerRef.current?.abort();
      refreshControllerRef.current = null;
    },
    [],
  );

  const [refreshProgress, setRefreshProgress] = useState<ReleaseRefreshProgress | null>(null);

  const handleCancelRefresh = useCallback(() => {
    const controller = refreshControllerRef.current;
    if (!controller) return;
    refreshControllerRef.current = null;
    controller.abort();
    setRefreshProgress(null);
    state.setReleaseIsRefreshing(false);
  }, [state]);

  const handleRefresh = useCallback(
    async (options?: { repoFullNames?: string[]; silent?: boolean }) => {
      const {
        githubToken,
        setReleaseIsRefreshing,
        updateRepositoriesMetadata,
        updateReleaseSourceRepositories,
        addReleases,
        upsertReleases,
      } = state;
      const silent = Boolean(options?.silent);
      if (!githubToken) {
        if (!silent) {
          toast(t('useReleaseTimelineActions.github-token-not-found-please-login-again'), 'error');
        }
        return;
      }

      const currentState = useAppStore.getState();
      const originAccountId = accountIdKey(currentState.user);
      const { includePreRelease } = currentState;
      const resolvedSources = resolveReleaseSources(currentState);
      const targetKeyFilter =
        options?.repoFullNames && options.repoFullNames.length > 0
          ? new Set(options.repoFullNames.map((name) => normalizeRepoKey(name)))
          : null;
      const subscribedRepos = targetKeyFilter
        ? resolvedSources.repositories.filter((repo) =>
            targetKeyFilter.has(normalizeRepoKey(repo.full_name)),
          )
        : resolvedSources.repositories;
      if (resolvedSources.enabledSourceIds.length === 0) {
        if (!silent) {
          toast(t('useReleaseTimelineActions.no-release-sources-enabled'), 'error');
        }
        return;
      }
      if (subscribedRepos.length === 0) {
        if (!silent) {
          toast(
            t('useReleaseTimelineActions.no-repositories-to-check-in-the-selected-sources'),
            'error',
          );
        }
        return;
      }

      refreshControllerRef.current?.abort();
      const controller = new AbortController();
      refreshControllerRef.current = controller;

      setReleaseIsRefreshing(true);
      setRefreshProgress({
        stage: 'preflight',
        completed: 0,
        total: subscribedRepos.length,
        foundCount: 0,
        failedCount: 0,
      });
      try {
        const githubApi = createGitHubApiService(githubToken);
        const latestSnapshot = loadReleaseMonitorSnapshot(originAccountId);
        const repoEtags: Record<string, string> = {};
        for (const [key, health] of Object.entries(latestSnapshot.repoHealth)) {
          if (health.last_etag) {
            repoEtags[key] = health.last_etag;
          }
        }
        const { localLatestReleasesByRepo, localReleaseIdsByRepo } = buildLocalReleaseIndex(
          currentState.releases,
          includePreRelease,
        );
        const {
          releases: newReleases,
          latestReleases,
          failedRepos,
          repoHealthUpdates,
        } = await githubApi.getMultipleRepositoryReleases(subscribedRepos, {
          includePreRelease,
          refreshExistingAssets: true,
          localLatestReleasesByRepo,
          localReleaseIdsByRepo,
          repoEtags,
          repoRules: latestSnapshot.repoRules,
          signal: controller.signal,
          onProgress: (progress) => {
            if (controller.signal.aborted || refreshControllerRef.current !== controller) {
              return;
            }
            setRefreshProgress(progress);
          },
        });
        if (controller.signal.aborted || refreshControllerRef.current !== controller) {
          return;
        }
        const stateAfterFetch = useAppStore.getState();
        if (accountIdKey(stateAfterFetch.user) !== originAccountId) {
          return;
        }
        if (repoHealthUpdates && Object.keys(repoHealthUpdates).length > 0) {
          const updatedSnapshot = updateRepoMonitorHealthBatch(originAccountId, repoHealthUpdates);
          setMonitorSnapshot(updatedSnapshot);
        }
        const activeSourcesAfterFetch = resolveReleaseSources(stateAfterFetch);
        const activeRepoKeysAfterFetch = activeSourcesAfterFetch.entryKeys;
        const activeEntriesByKey = new Map(
          activeSourcesAfterFetch.entries.map((entry) => [
            normalizeRepoKey(entry.repository.full_name),
            entry,
          ]),
        );

        const now = new Date().toISOString();
        const failedRepoIds = new Set(failedRepos.map((repo) => repo.repoId));
        const starredReposByKey = new Map<string, Repository>();
        for (const item of stateAfterFetch.repositories) {
          const key = normalizeRepoKey(item.full_name);
          if (!starredReposByKey.has(key)) {
            starredReposByKey.set(key, item);
          }
        }

        const starredUpdates: Array<{ id: number; patch: Partial<Repository> }> = [];
        const sourceUpdates: Array<{
          sourceId: ReleaseSourceId;
          fullName: string;
          updates: Partial<CustomReleaseRepository>;
        }> = [];

        for (const entry of resolvedSources.entries) {
          const repo = entry.repository;
          const repoKey = normalizeRepoKey(repo.full_name);
          if (targetKeyFilter && !targetKeyFilter.has(repoKey)) continue;
          if (failedRepoIds.has(repo.id) || !activeRepoKeysAfterFetch.has(repoKey)) continue;
          const activeSourcesForRepo = activeEntriesByKey.get(repoKey)?.sources ?? [];
          if (activeSourcesForRepo.includes(STARRED_RELEASE_SOURCE_ID)) {
            const starredRepo = starredReposByKey.get(repoKey);
            if (starredRepo) {
              starredUpdates.push({
                id: starredRepo.id,
                patch: { has_fetched_releases: true, last_release_fetch_time: now },
              });
            }
          }
          if (activeSourcesForRepo.includes(WATCH_CUSTOM_RELEASE_SOURCE_ID)) {
            sourceUpdates.push({
              sourceId: WATCH_CUSTOM_RELEASE_SOURCE_ID,
              fullName: repo.full_name,
              updates: { has_fetched_releases: true, last_release_fetch_time: now },
            });
          }
          if (activeSourcesForRepo.includes(CUSTOM_RELEASE_SOURCE_ID)) {
            sourceUpdates.push({
              sourceId: CUSTOM_RELEASE_SOURCE_ID,
              fullName: repo.full_name,
              updates: { has_fetched_releases: true, last_release_fetch_time: now },
            });
          }
        }

        if (starredUpdates.length > 0) {
          updateRepositoriesMetadata(starredUpdates);
        }
        if (sourceUpdates.length > 0) {
          updateReleaseSourceRepositories(sourceUpdates);
        }

        const latestState = useAppStore.getState();
        const activeRepoKeys = resolveReleaseSources(latestState).entryKeys;
        const existingReleases = latestState.releases;
        const existingReleaseIds = new Set(existingReleases.map((item) => item.id));
        const actuallyNewById = new Map<number, Release>();
        for (const release of newReleases) {
          if (
            !existingReleaseIds.has(release.id) &&
            activeRepoKeys.has(normalizeRepoKey(release.repository.full_name))
          ) {
            actuallyNewById.set(release.id, release);
          }
        }
        const activeLatestReleases = (latestReleases || []).filter((release) =>
          activeRepoKeys.has(normalizeRepoKey(release.repository.full_name)),
        );
        for (const latest of activeLatestReleases) {
          if (!existingReleaseIds.has(latest.id) && !actuallyNewById.has(latest.id)) {
            actuallyNewById.set(latest.id, latest);
          }
        }
        const actuallyNewReleases = Array.from(actuallyNewById.values());
        const updatedReleases = findReleasesWithChangedAssets(
          activeLatestReleases,
          existingReleases,
        );
        if (actuallyNewReleases.length > 0) addReleases(actuallyNewReleases);
        if (updatedReleases.length > 0) upsertReleases(updatedReleases);
        setLastRefreshTime(now);

        // Dispatch webhooks and optional browser notification when new releases arrive
        if (actuallyNewReleases.length > 0) {
          const currentConfig = loadReleaseMonitorSnapshot(originAccountId).config;
          if (currentConfig.webhooks.some((ch) => ch.enabled && ch.url.trim())) {
            const dispatchResult = await dispatchReleaseWebhooks({
              releases: actuallyNewReleases,
              channels: currentConfig.webhooks,
              aggregateSummary: currentConfig.aggregateSummary,
              quietHours: currentConfig.quietHours,
              signal: controller.signal,
            });
            if (
              dispatchResult.failures.length > 0 &&
              !controller.signal.aborted &&
              accountIdKey(useAppStore.getState().user) === originAccountId
            ) {
              const nextSnap = appendFailedWebhookDeliveries(
                originAccountId,
                dispatchResult.failures,
              );
              setMonitorSnapshot(nextSnap);
            }
          }
          if (
            silent &&
            currentConfig.desktopNotificationEnabled &&
            !isInQuietHours(currentConfig.quietHours) &&
            typeof window !== 'undefined' &&
            'Notification' in window &&
            window.Notification.permission === 'granted' &&
            !getElectronReleaseMonitor()
          ) {
            const first = actuallyNewReleases[0];
            const title =
              actuallyNewReleases.length === 1
                ? `${first.repository.full_name} ${first.tag_name}`
                : t(
                    'useReleaseTimelineActions.refresh-completed-found-v1-new-releases-updatedp-2',
                    {
                      v1: actuallyNewReleases.length,
                      updatedPart: '',
                    },
                  );
            const body =
              actuallyNewReleases.length === 1
                ? first.name || first.tag_name
                : actuallyNewReleases
                    .slice(0, 3)
                    .map((r) => `${r.repository.full_name} ${r.tag_name}`)
                    .join(' · ');
            try {
              new window.Notification(title, { body });
            } catch {
              // Ignore browser notification errors
            }
          }
        }

        if (!silent) {
          // updatedReleases 既含资产变化也含正文回填（空日志补回），文案不再只提资产。
          const updatedPart =
            updatedReleases.length > 0
              ? t('useReleaseTimelineActions.releases-updated', { count: updatedReleases.length })
              : '';
          const message =
            failedRepos.length > 0
              ? t('useReleaseTimelineActions.refresh-completed-found-v1-new-releases-updatedp', {
                  v1: actuallyNewReleases.length,
                  updatedPart: updatedPart,
                  v3: failedRepos.length,
                })
              : t('useReleaseTimelineActions.refresh-completed-found-v1-new-releases-updatedp-2', {
                  v1: actuallyNewReleases.length,
                  updatedPart: updatedPart,
                });
          toast(
            message,
            actuallyNewReleases.length > 0 || updatedReleases.length > 0 ? 'success' : 'info',
          );
        }
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted) {
          return;
        }
        console.error('Refresh failed:', error);
        if (!silent) {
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
              t('useReleaseTimelineActions.release-refresh-failed-please-check-your-network'),
              'error',
            );
          }
        }
      } finally {
        if (refreshControllerRef.current === controller) {
          refreshControllerRef.current = null;
          setRefreshProgress(null);
          setReleaseIsRefreshing(false);
        }
      }
    },
    [state, toast, t],
  );

  const handleMarkAllRead = useCallback(
    async (options: MarkReleasesReadOptions = {}) => {
      const scope = options.scope ?? 'all';
      const stateBefore = useAppStore.getState();
      const originAccountId = accountIdKey(stateBefore.user);

      const affectedIds =
        scope === 'filtered'
          ? Array.from(new Set(options.releaseIds ?? []))
          : stateBefore.releases
              .filter(
                (release) =>
                  !stateBefore.readReleases.has(release.id) ||
                  release.is_read !== true ||
                  (release.updated_asset_ids?.length ?? 0) > 0,
              )
              .map((release) => release.id);

      if (scope === 'filtered' && affectedIds.length === 0) {
        return;
      }

      const snapshot = captureReleaseReadSnapshot(stateBefore, affectedIds);
      const unreadCountMarked = snapshot.filter((item) => !item.wasInReadReleases).length;
      const revision = ++batchReadRevisionRef.current;

      setIsMarkingAllRead(true);
      try {
        if (affectedIds.length > 0) {
          useAppStore.setState((current) => applyMarkReleasesAsReadByIds(current, affectedIds));
        }
        if (scope === 'filtered') {
          await persistReleaseReadUpdates(affectedIds.map((id) => ({ id, is_read: true })));
        } else {
          await backend.markAllReleasesAsRead();
        }

        if (batchReadRevisionRef.current !== revision) {
          return;
        }
        if (accountIdKey(useAppStore.getState().user) !== originAccountId) {
          return;
        }

        const unreadRestoredIds = snapshot
          .filter((item) => !item.wasInReadReleases)
          .map((item) => item.id);

        const handleUndo = async () => {
          if (batchReadRevisionRef.current !== revision) {
            return;
          }
          if (accountIdKey(useAppStore.getState().user) !== originAccountId) {
            return;
          }
          // Invalidate immediately so rapid double-clicks cannot trigger undo twice.
          batchReadRevisionRef.current += 1;

          useAppStore.setState((current) => applyRestoreReleasesReadSnapshot(current, snapshot));
          try {
            if (unreadRestoredIds.length > 0) {
              await persistReleaseReadUpdates(
                unreadRestoredIds.map((id) => ({ id, is_read: false })),
              );
            }
            if (accountIdKey(useAppStore.getState().user) === originAccountId) {
              toast(t('useReleaseTimelineActions.undo-mark-read-success'), 'info');
            }
          } catch {
            if (accountIdKey(useAppStore.getState().user) === originAccountId) {
              useAppStore.setState((current) => applyMarkReleasesAsReadByIds(current, affectedIds));
              toast(t('useReleaseTimelineActions.undo-mark-read-failed'), 'error');
            }
          }
        };

        const displayCount = unreadCountMarked > 0 ? unreadCountMarked : affectedIds.length;
        const successMessage =
          scope === 'filtered'
            ? t('useReleaseTimelineActions.filtered-marked-as-read', { count: displayCount })
            : displayCount > 0
              ? t('useReleaseTimelineActions.all-marked-as-read-count', { count: displayCount })
              : t('useReleaseTimelineActions.all-marked-as-read');

        toast(successMessage, 'success', {
          duration: MARK_READ_UNDO_TOAST_DURATION_MS,
          ...(snapshot.length > 0
            ? {
                action: {
                  label: t('useReleaseTimelineActions.undo'),
                  onClick: () => {
                    void handleUndo();
                  },
                },
              }
            : {}),
        });
      } catch {
        if (accountIdKey(useAppStore.getState().user) === originAccountId) {
          useAppStore.setState((current) => applyRestoreReleasesReadSnapshot(current, snapshot));
        }
        toast(
          scope === 'filtered'
            ? t('useReleaseTimelineActions.failed-to-mark-filtered-as-read')
            : t('useReleaseTimelineActions.failed-to-mark-all-as-read'),
          'error',
        );
      } finally {
        setIsMarkingAllRead(false);
      }
    },
    [t, toast],
  );

  const {
    updateRepository,
    batchUnsubscribeReleases,
    updateReleaseSourceRepository,
    removeReleaseSourceRepository,
    removeReleasesByRepoFullName,
  } = state;

  const executeScopedUnsubscribe = useCallback(
    async (
      repository: Pick<Repository, 'id' | 'full_name'>,
      sourcesToRemove: ReleaseSourceId[],
      watchAction: 'remove' | 'hide',
      errorContext: string,
    ): Promise<boolean> => {
      const stateBeforeMutation = useAppStore.getState();
      const repoKey = normalizeRepoKey(repository.full_name);
      const starredRepo = stateBeforeMutation.repositories.find(
        (item) => normalizeRepoKey(item.full_name) === repoKey || item.id === repository.id,
      );

      const record: ScopedUnsubscribeRollbackRecord = {
        originAccountId: accountIdKey(stateBeforeMutation.user),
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
            previousHasFetchedReleases: starredRepo.has_fetched_releases,
            previousLastReleaseFetchTime: starredRepo.last_release_fetch_time,
          };
          if (stateBeforeMutation.releaseSubscriptions.has(starredRepo.id)) {
            record.removedSubscriptionId = starredRepo.id;
          }
          updateRepository({
            ...starredRepo,
            subscribed_to_releases: false,
            has_fetched_releases: false,
            last_release_fetch_time: undefined,
          });
          batchUnsubscribeReleases([starredRepo.id]);
        } else if (stateBeforeMutation.releaseSubscriptions.has(repository.id)) {
          record.removedSubscriptionId = repository.id;
          batchUnsubscribeReleases([repository.id]);
        }
      }

      if (sourcesToRemove.includes(WATCH_CUSTOM_RELEASE_SOURCE_ID)) {
        const watchEntry = findEntryRollback(
          stateBeforeMutation.releaseSourceSettings?.watchCustomReleaseRepos,
          repoKey,
        );
        if (watchEntry) {
          record.watchEntryRollback = { ...watchEntry, action: watchAction };
        }
        if (watchAction === 'hide') {
          updateReleaseSourceRepository(WATCH_CUSTOM_RELEASE_SOURCE_ID, repository.full_name, {
            release_hidden: true,
            has_fetched_releases: false,
            last_release_fetch_time: undefined,
          });
        } else {
          removeReleaseSourceRepository(WATCH_CUSTOM_RELEASE_SOURCE_ID, repository.full_name);
        }
      }

      if (sourcesToRemove.includes(CUSTOM_RELEASE_SOURCE_ID)) {
        record.customEntryRollback = findEntryRollback(
          stateBeforeMutation.releaseSourceSettings?.customReleaseRepos,
          repoKey,
        );
        removeReleaseSourceRepository(CUSTOM_RELEASE_SOURCE_ID, repository.full_name);
      }

      const stateBeforeReleaseRemoval = useAppStore.getState();
      const stillActive = resolveReleaseSources(stateBeforeReleaseRemoval).entryKeys.has(repoKey);
      if (!stillActive) {
        const matchingReleases = stateBeforeReleaseRemoval.releases.filter(
          (release) => normalizeRepoKey(release.repository.full_name) === repoKey,
        );
        record.removedReleases = matchingReleases;
        record.removedReadReleaseIds = matchingReleases
          .map((release) => release.id)
          .filter((releaseId) => stateBeforeReleaseRemoval.readReleases.has(releaseId));
        record.removedExpandedRepoIds = Array.from(
          new Set(
            matchingReleases
              .map((release) => release.repository.id)
              .filter((id) => stateBeforeReleaseRemoval.releaseExpandedRepositories.has(id)),
          ),
        );
        removeReleasesByRepoFullName(repository.full_name);
      }

      try {
        await forceSyncToBackend({ reportFailures: true });
      } catch (error) {
        console.error(errorContext, error);
        applyScopedUnsubscribeRollback(record);
        if (accountIdKey(useAppStore.getState().user) === record.originAccountId) {
          toast(
            t('useReleaseTimelineActions.failed-to-unsubscribe-please-check-backend-conne'),
            'error',
          );
        }
        return false;
      }

      if (accountIdKey(useAppStore.getState().user) === record.originAccountId) {
        toast(t('useReleaseTimelineActions.unsubscribed-from-repository-releases'), 'success');
      }
      return true;
    },
    [
      updateRepository,
      batchUnsubscribeReleases,
      updateReleaseSourceRepository,
      removeReleaseSourceRepository,
      removeReleasesByRepoFullName,
      t,
      toast,
    ],
  );

  const handleUnsubscribeRelease = useCallback(
    async (repoId: number) => {
      const stateBeforeConfirm = useAppStore.getState();
      const release = stateBeforeConfirm.releases.find((item) => item.repository.id === repoId);
      const releaseRepo = release?.repository;
      if (!releaseRepo) {
        toast(
          t('useReleaseTimelineActions.repository-information-missing-cannot-unsubscrib'),
          'error',
        );
        return;
      }

      const sourcesToRemove = getSourcesForReleaseRepository(stateBeforeConfirm, releaseRepo);
      const sourceLabels = sourcesToRemove.map((sourceId) =>
        getReleaseSourceLabel(sourceId, state.language),
      );
      let confirmMessage: string;
      if (sourcesToRemove.length === 0) {
        confirmMessage = t(
          'useReleaseTimelineActions.v1-is-not-in-any-release-source-confirming-will',
          { v1: releaseRepo.full_name },
        );
      } else if (sourcesToRemove.length > 1) {
        confirmMessage = t(
          'useReleaseTimelineActions.v1-comes-from-multiple-release-sources-v2-confir',
          { v1: releaseRepo.full_name, v2: sourceLabels.join('、') },
        );
      } else if (sourcesToRemove[0] === WATCH_CUSTOM_RELEASE_SOURCE_ID) {
        confirmMessage = t(
          'useReleaseTimelineActions.unsubscribe-from-v1-this-will-also-remove-it-fro',
          { v1: releaseRepo.full_name },
        );
      } else if (sourcesToRemove[0] === CUSTOM_RELEASE_SOURCE_ID) {
        confirmMessage = t(
          'useReleaseTimelineActions.unsubscribe-from-v1-this-will-remove-it-from-the',
          { v1: releaseRepo.full_name },
        );
      } else {
        confirmMessage = t('useReleaseTimelineActions.unsubscribe-from-releases-for-v1', {
          v1: releaseRepo.full_name,
        });
      }
      const confirmed = await confirm(
        t('useReleaseTimelineActions.unsubscribe-confirmation'),
        confirmMessage,
        { type: 'warning' },
      );
      if (!confirmed) return;

      const stateBeforeMutation = useAppStore.getState();
      if (accountIdKey(stateBeforeMutation.user) !== accountIdKey(stateBeforeConfirm.user)) {
        return;
      }
      const activeSourcesAfterConfirm = getSourcesForReleaseRepository(
        stateBeforeMutation,
        releaseRepo,
      );
      const currentSourcesToRemove = sourcesToRemove.filter((sourceId) =>
        activeSourcesAfterConfirm.includes(sourceId),
      );
      await executeScopedUnsubscribe(
        releaseRepo,
        currentSourcesToRemove,
        'remove',
        'Failed to unsubscribe release:',
      );
    },
    [state.language, t, toast, confirm, executeScopedUnsubscribe],
  );

  const handleUnsubscribeReleaseSource = useCallback(
    async (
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
    },
    [executeScopedUnsubscribe],
  );

  // Sync monitor config to Electron main process or browser background timer
  const syncMonitorToRuntime = useCallback(
    (nextConfig: ReleaseMonitorConfig, nextRules: Record<string, RepoReleaseRule>) => {
      const electronBridge = getElectronReleaseMonitor();
      if (!electronBridge?.updateConfig) return;
      const storeState = useAppStore.getState();
      const resolved = resolveReleaseSources(storeState);
      void electronBridge.updateConfig({
        config: nextConfig,
        githubToken: storeState.githubToken ?? '',
        includePreRelease: storeState.includePreRelease,
        repoRules: nextRules,
        repositories: resolved.repositories.map((repo) => ({
          id: repo.id,
          full_name: repo.full_name,
          name: repo.name,
        })),
      });
    },
    [],
  );

  useEffect(() => {
    const electronBridge = getElectronReleaseMonitor();
    if (!electronBridge?.onNewReleases) return undefined;
    return electronBridge.onNewReleases((payload) => {
      if (payload.releases && payload.releases.length > 0) {
        state.addReleases(payload.releases);
        setLastRefreshTime(new Date().toISOString());
      }
      if (payload.repoHealthUpdates && Object.keys(payload.repoHealthUpdates).length > 0) {
        const nextSnap = updateRepoMonitorHealthBatch(currentAccountId, payload.repoHealthUpdates);
        setMonitorSnapshot(nextSnap);
      }
      if (payload.failedDeliveries && payload.failedDeliveries.length > 0) {
        const nextSnap = appendFailedWebhookDeliveries(currentAccountId, payload.failedDeliveries);
        setMonitorSnapshot(nextSnap);
      }
    });
  }, [currentAccountId, state]);

  useEffect(() => {
    if (!monitorSnapshot.config.enabled) return undefined;
    const electronBridge = getElectronReleaseMonitor();
    if (electronBridge?.updateConfig) {
      syncMonitorToRuntime(monitorSnapshot.config, monitorSnapshot.repoRules);
      return undefined;
    }
    const intervalMs = Math.max(15, monitorSnapshot.config.intervalMinutes) * 60 * 1000;
    const timer = window.setInterval(() => {
      if (useAppStore.getState().releaseIsRefreshing) return;
      void handleRefresh({ silent: true });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [monitorSnapshot.config, monitorSnapshot.repoRules, syncMonitorToRuntime, handleRefresh]);

  const saveMonitorConfig = useCallback(
    (nextConfig: ReleaseMonitorConfig) => {
      const savedPeriodicDigest = nextConfig.periodicDigest
        ? savePeriodicDigestConfig(currentAccountId, nextConfig.periodicDigest)
        : loadPeriodicDigestConfig(currentAccountId);
      const persistedSnap = persistReleaseMonitorConfig(currentAccountId, nextConfig);
      const nextSnap = {
        ...persistedSnap,
        config: {
          ...persistedSnap.config,
          periodicDigest: savedPeriodicDigest,
        },
      };
      setMonitorSnapshot(nextSnap);
      syncMonitorToRuntime(nextSnap.config, nextSnap.repoRules);
      toast(t('releaseMonitor.config-saved'), 'success');
    },
    [currentAccountId, syncMonitorToRuntime, toast, t],
  );

  const saveRepoRule = useCallback(
    (repoFullName: string, rule: RepoReleaseRule) => {
      const nextSnap = persistRepoReleaseRule(currentAccountId, repoFullName, rule);
      setMonitorSnapshot(nextSnap);
      syncMonitorToRuntime(nextSnap.config, nextSnap.repoRules);
      toast(t('releaseMonitor.rule-saved'), 'success');
    },
    [currentAccountId, syncMonitorToRuntime, toast, t],
  );

  const syncRepoRules = useCallback((nextRepoRules: Record<string, RepoReleaseRule>) => {
    setMonitorSnapshot((prev) => ({
      ...prev,
      repoRules: nextRepoRules,
    }));
  }, []);

  const formatLocalizedWebhookError = useCallback(
    (message: string, statusCode?: number) => {
      const classified = classifyWebhookError({ message, statusCode });
      return t(getWebhookErrorSummaryKey(classified.code), {
        statusCode: classified.statusCode ?? '',
      });
    },
    [t],
  );

  const testWebhookChannel = useCallback(
    async (channel: WebhookChannelConfig): Promise<WebhookSendResult> => {
      const electronBridge = getElectronReleaseMonitor();
      const result = electronBridge?.testWebhook
        ? await electronBridge.testWebhook(channel)
        : await sendWebhookTest(channel);
      if (result.ok) {
        toast(t('releaseMonitor.webhook-test-success', { detail: result.message }), 'success');
      } else {
        const localized = formatLocalizedWebhookError(result.message, result.statusCode);
        toast(t('releaseMonitor.webhook-test-failed', { detail: localized }), 'error');
      }
      return result;
    },
    [formatLocalizedWebhookError, toast, t],
  );

  const resendFailedWebhook = useCallback(
    async (failure: WebhookDeliveryFailure): Promise<boolean> => {
      const originAccountId = currentAccountId;
      const channel = monitorSnapshot.config.webhooks.find((ch) => ch.id === failure.channelId);
      if (!channel) {
        toast(t('releaseMonitor.webhook-channel-missing'), 'error');
        return false;
      }
      const payload: ReleaseNotificationPayload = {
        repo: failure.repoFullName,
        tag: failure.tagName,
        name: failure.releaseName,
        url: failure.releaseUrl,
        published_at: failure.publishedAt,
        summary: failure.summary,
      };
      const electronBridge = getElectronReleaseMonitor();
      const result = electronBridge?.resendWebhook
        ? await electronBridge.resendWebhook(channel, payload)
        : await sendWebhookPayload(channel, payload);
      if (accountIdKey(useAppStore.getState().user) !== originAccountId) {
        return result.ok;
      }
      if (result.ok) {
        const nextSnap = removeFailedWebhookDelivery(originAccountId, failure.id);
        setMonitorSnapshot((prev) => ({
          ...nextSnap,
          config: {
            ...nextSnap.config,
            periodicDigest: prev.config.periodicDigest ?? loadPeriodicDigestConfig(originAccountId),
          },
        }));
        toast(t('releaseMonitor.webhook-resend-success'), 'success');
        return true;
      }
      setMonitorSnapshot((prev) => ({
        ...prev,
        failedDeliveries: prev.failedDeliveries.map((item) =>
          item.id === failure.id
            ? {
                ...item,
                error: result.message,
                statusCode: result.statusCode,
                failedAt: new Date().toISOString(),
              }
            : item,
        ),
      }));
      const localized = formatLocalizedWebhookError(result.message, result.statusCode);
      toast(t('releaseMonitor.webhook-test-failed', { detail: localized }), 'error');
      return false;
    },
    [currentAccountId, formatLocalizedWebhookError, monitorSnapshot.config.webhooks, toast, t],
  );

  const dismissFailedWebhook = useCallback(
    (failureId: string) => {
      const nextSnap = removeFailedWebhookDelivery(currentAccountId, failureId);
      setMonitorSnapshot(nextSnap);
    },
    [currentAccountId],
  );

  const retryFailedRepos = useCallback(async () => {
    const failedFullNames = Object.entries(monitorSnapshot.repoHealth)
      .filter(([, health]) => health.monitor_status === 'error')
      .map(([repoKey]) => repoKey);
    if (failedFullNames.length === 0) return;
    await handleRefresh({ repoFullNames: failedFullNames });
  }, [monitorSnapshot.repoHealth, handleRefresh]);

  const runMonitorNow = useCallback(async () => {
    const electronBridge = getElectronReleaseMonitor();
    if (electronBridge?.runNow) {
      await electronBridge.runNow();
    }
    await handleRefresh();
  }, [handleRefresh]);

  return {
    ...state,
    refreshProgress,
    lastRefreshTime,
    isMarkingAllRead,
    monitorConfig: monitorSnapshot.config,
    repoRules: monitorSnapshot.repoRules,
    repoHealth: monitorSnapshot.repoHealth,
    failedDeliveries: monitorSnapshot.failedDeliveries,
    saveMonitorConfig,
    saveRepoRule,
    syncRepoRules,
    testWebhookChannel,
    resendFailedWebhook,
    dismissFailedWebhook,
    retryFailedRepos,
    runMonitorNow,
    handleRefresh,
    handleCancelRefresh,
    handleMarkAllRead,
    handleUnsubscribeRelease,
    handleUnsubscribeReleaseSource,
  };
};

export { releaseBelongsToResolvedSources };

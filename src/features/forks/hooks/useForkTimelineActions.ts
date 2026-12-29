import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type {
  ForkBatchSyncItemResult,
  ForkBatchSyncTarget,
  ForkRepo,
  ForkSyncCheckResult,
  GitHubOrganization,
  UpstreamContributionPr,
  UpstreamContributionPrMap,
  WorkflowDefinition,
} from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { selectForkTimelineState } from '../../../store/selectors';
import type { GitHubApiService, GitHubSyncPullRequestSummary } from '../../../services/githubApi';
import { GitHubRepositoryPermissionError } from '../../../services/githubApi';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { mapPool } from '../../../services/githubListsApi';
import { logger } from '../../../services/logger';
import { useDialog } from '../../../hooks/useDialog';
import {
  useAuthSessionGeneration,
  type AuthSessionGeneration,
} from '../../../hooks/useAuthSessionGeneration';
import { isAbortError } from '../../../utils/abortUtils';
import {
  isAbortError as isUserAbortError,
  isGitHubRateLimitError,
  isGitHubTokenInvalidError,
  useUserFacingError,
} from '../../../utils/userFacingError';
import { navigateToSettingsTab } from '../../../utils/settingsNavigation';
import { DEFAULT_BULK_CONCURRENCY, runBulkPool } from '../../../utils/bulkConcurrency';
import {
  createFailedForkResult,
  createSyncedForkResult,
  isSafeBatchSyncCandidate,
} from '../application/forkSyncClassification';
import { getWorkflowRunKey, parseWorkflowTriggerError } from '../application/forkWorkflowStatus';
import {
  MAX_TRACKED_FORK_BRANCHES,
  applyForkBranchSyncSnapshots,
  applyForkSyncSnapshots,
  extractForkBranchSnapshotsMap,
  extractForkSyncMap,
  getForkBranchSnapshots,
  getForkSyncSnapshot,
  getForkTrackedBranches,
  removeForkBranchRecord,
  toggleForkTrackedBranch,
  type ForkBranchSnapshotUpdate,
  type ForkRepoWithSyncSnapshot,
  type ForkSyncSnapshot,
} from '../../../store/slices/timelineSlice';

export const FORK_SYNC_CHECK_CONCURRENCY = 5;
export const FORK_SYNC_STATE_BATCH_SIZE = 10;
export const FORK_BATCH_SYNC_CONCURRENCY = 3;

interface SyncModalState {
  isOpen: boolean;
  forkId: number | null;
  owner: string;
  repo: string;
  branch: string;
  full_name: string;
}

export interface SyncModalBranchCheckState {
  branch: string;
  isLoading: boolean;
  result?: ForkSyncSnapshot;
  error?: string;
}

export interface BatchSyncRunState {
  isRunning: boolean;
  isCancelled: boolean;
  items: ForkBatchSyncItemResult[];
  completedCount: number;
  totalCount: number;
}

export type ForkHygieneActionMode = 'archive' | 'delete';

export interface ForkHygieneItemResult {
  forkId: number;
  fullName: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'cancelled';
  error?: string;
  permissionMissing?: boolean;
}

export interface WorkflowTriggerErrorState {
  workflowName: string;
  workflowPath: string;
  message: string;
  status?: number;
}

export interface HygieneCleanupRunState {
  isRunning: boolean;
  isCancelled: boolean;
  mode: ForkHygieneActionMode;
  items: ForkHygieneItemResult[];
  completedCount: number;
  totalCount: number;
}

const INITIAL_HYGIENE_RUN_STATE: HygieneCleanupRunState = {
  isRunning: false,
  isCancelled: false,
  mode: 'archive',
  items: [],
  completedCount: 0,
  totalCount: 0,
};

const INITIAL_BATCH_SYNC_STATE: BatchSyncRunState = {
  isRunning: false,
  isCancelled: false,
  items: [],
  completedCount: 0,
  totalCount: 0,
};

const isSameGitHubLogin = (left?: string | null, right?: string | null): boolean =>
  Boolean(left && right && left.toLowerCase() === right.toLowerCase());

const matchesOwnerLogins = (login: string, owners: Iterable<string>): boolean =>
  [...owners].some((owner) => isSameGitHubLogin(login, owner));

const stampSyncResult = (result: ForkSyncCheckResult, branch: string): ForkSyncSnapshot => ({
  ...result,
  checkedAt: new Date().toISOString(),
  checkedBranch: branch,
});

const getUpstreamDefaultBranch = (fork: ForkRepo): string | undefined =>
  fork.parent?.default_branch?.trim() || fork.source?.default_branch?.trim() || undefined;

/** Owns ForkTimeline's remote GitHub workflows while the view remains presentational. */
export const useForkTimelineActions = () => {
  const state = useAppStore(useShallow(selectForkTimelineState));
  const { setForkIsRefreshing } = state;
  const { toast, confirm } = useDialog();
  const [organizations, setOrganizations] = useState<GitHubOrganization[]>([]);
  const [isLoadingOrganizations, setIsLoadingOrganizations] = useState(false);
  const personalOwnerLogin = state.user?.login || '';
  const [selectedForkOwner, setSelectedForkOwner] = useState(personalOwnerLogin);
  const [lastRefreshTime, setLastRefreshTime] = useState<string | null>(null);
  const [expandedWorkflows, setExpandedWorkflows] = useState<Set<number>>(new Set());
  const [workflowsMap, setWorkflowsMap] = useState<Record<number, WorkflowDefinition[]>>({});
  const [workflowErrors, setWorkflowErrors] = useState<Record<number, string>>({});
  const [loadingWorkflows, setLoadingWorkflows] = useState<Set<number>>(new Set());
  const workflowLoadInFlightRef = useRef<Map<number, AuthSessionGeneration>>(new Map());
  const refreshRequestRef = useRef<{
    id: number;
    session: AuthSessionGeneration;
    controller: AbortController;
  } | null>(null);
  const refreshRequestIdRef = useRef(0);
  const branchRequestRef = useRef<{
    id: number;
    forkId: number;
    session: AuthSessionGeneration;
  } | null>(null);
  const branchRequestIdRef = useRef(0);
  const syncModalBranchCheckRef = useRef<{
    id: number;
    forkId: number;
    branch: string;
    session: AuthSessionGeneration;
    controller: AbortController;
  } | null>(null);
  const syncModalBranchCheckIdRef = useRef(0);
  const [syncModalBranchCheck, setSyncModalBranchCheck] =
    useState<SyncModalBranchCheckState | null>(null);
  const [upstreamPrsMap, setUpstreamPrsMap] = useState<UpstreamContributionPrMap>({});
  const [cleaningPrBranches, setCleaningPrBranches] = useState<Set<string>>(new Set());
  const [forkBranchSyncMap, setForkBranchSyncMap] = useState<
    Record<number, Record<string, ForkSyncSnapshot>>
  >(() => extractForkBranchSnapshotsMap(state.forks));
  const prevRawBranchSnapshotsRef = useRef<Map<number, unknown>>(
    new Map(
      state.forks.map((fork) => [fork.id, (fork as ForkRepoWithSyncSnapshot).branchSnapshots]),
    ),
  );
  const forkBranchSyncMapRef = useRef(forkBranchSyncMap);
  useEffect(() => {
    forkBranchSyncMapRef.current = forkBranchSyncMap;
  }, [forkBranchSyncMap]);
  useEffect(() => {
    const prevRaw = prevRawBranchSnapshotsRef.current;
    const nextRaw = new Map<number, unknown>();
    const changed = new Map<number, Record<string, ForkSyncSnapshot>>();
    const removed: number[] = [];

    for (const fork of state.forks) {
      const raw = (fork as ForkRepoWithSyncSnapshot).branchSnapshots;
      nextRaw.set(fork.id, raw);
      if (!prevRaw.has(fork.id) || prevRaw.get(fork.id) !== raw) {
        const snapshots = getForkBranchSnapshots(fork);
        if (Object.keys(snapshots).length > 0) {
          changed.set(fork.id, snapshots);
        } else {
          removed.push(fork.id);
        }
      }
    }
    for (const prevId of prevRaw.keys()) {
      if (!nextRaw.has(prevId)) {
        removed.push(prevId);
      }
    }
    prevRawBranchSnapshotsRef.current = nextRaw;

    if (changed.size === 0 && removed.length === 0) return;

    setForkBranchSyncMap((previous) => {
      const next = { ...previous };
      for (const id of removed) {
        delete next[id];
      }
      changed.forEach((snapshots, id) => {
        next[id] = snapshots;
      });
      return next;
    });
  }, [state.forks]);
  const [syncingForks, setSyncingForks] = useState<Set<number>>(new Set());
  const [retryingForks, setRetryingForks] = useState<Set<number>>(new Set());
  const [runningWorkflows, setRunningWorkflows] = useState<Set<string>>(new Set());
  const runningWorkflowsRef = useRef<Set<string>>(new Set());
  const [workflowTriggerErrors, setWorkflowTriggerErrors] = useState<
    Record<number, WorkflowTriggerErrorState>
  >({});
  const [forkSyncMap, setForkSyncMap] = useState<Record<number, ForkSyncSnapshot>>(() =>
    extractForkSyncMap(state.forks),
  );
  const prevRawSnapshotsRef = useRef<Map<number, unknown>>(
    new Map(state.forks.map((fork) => [fork.id, (fork as ForkRepoWithSyncSnapshot).syncSnapshot])),
  );
  const forkSyncMapRef = useRef(forkSyncMap);
  useEffect(() => {
    forkSyncMapRef.current = forkSyncMap;
  }, [forkSyncMap]);
  useEffect(() => {
    const prevRaw = prevRawSnapshotsRef.current;
    const nextRaw = new Map<number, unknown>();
    const changed = new Map<number, ForkSyncSnapshot>();
    const removed: number[] = [];

    for (const fork of state.forks) {
      const raw = (fork as ForkRepoWithSyncSnapshot).syncSnapshot;
      nextRaw.set(fork.id, raw);
      if (!prevRaw.has(fork.id) || prevRaw.get(fork.id) !== raw) {
        const snapshot = getForkSyncSnapshot(fork);
        if (snapshot) {
          changed.set(fork.id, snapshot);
        } else {
          removed.push(fork.id);
        }
      }
    }
    for (const prevId of prevRaw.keys()) {
      if (!nextRaw.has(prevId)) {
        removed.push(prevId);
      }
    }
    prevRawSnapshotsRef.current = nextRaw;

    if (changed.size === 0 && removed.length === 0) return;

    // Only patch keys whose persisted snapshot reference changed or was removed,
    // preserving in-flight refresh results that have not yet been flushed to the store.
    setForkSyncMap((previous) => {
      const next = { ...previous };
      for (const id of removed) {
        delete next[id];
      }
      changed.forEach((snapshot, id) => {
        next[id] = snapshot;
      });
      return next;
    });
  }, [state.forks]);
  const [loadedForkOwners, setLoadedForkOwners] = useState<Set<string>>(new Set());
  const [syncModal, setSyncModal] = useState<SyncModalState>({
    isOpen: false,
    forkId: null,
    owner: '',
    repo: '',
    branch: 'main',
    full_name: '',
  });
  const syncModalRef = useRef(syncModal);
  syncModalRef.current = syncModal;
  useEffect(() => {
    if (!syncModal.isOpen) {
      syncModalBranchCheckRef.current?.controller.abort();
      syncModalBranchCheckRef.current = null;
      syncModalBranchCheckIdRef.current += 1;
      setIsCheckingSyncPr(false);
      // confirmSyncUpstream flips isOpen to false before writing branchSnapshots;
      // a stale cached result here would make that write reuse the pre-sync snapshot.
      setSyncModalBranchCheck(null);
    }
  }, [syncModal.isOpen]);
  const [syncModalBranches, setSyncModalBranches] = useState<string[]>([]);
  const [isFetchingBranches, setIsFetchingBranches] = useState(false);
  const [existingSyncPr, setExistingSyncPr] = useState<GitHubSyncPullRequestSummary | null>(null);
  const [isCheckingSyncPr, setIsCheckingSyncPr] = useState(false);
  const [isCreatingSyncPr, setIsCreatingSyncPr] = useState(false);
  const [createdSyncPr, setCreatedSyncPr] = useState<GitHubSyncPullRequestSummary | null>(null);
  const [isBatchSyncOpen, setIsBatchSyncOpen] = useState(false);
  const [batchSyncState, setBatchSyncState] = useState<BatchSyncRunState>(INITIAL_BATCH_SYNC_STATE);
  const batchCancelRequestedRef = useRef(false);
  const batchSyncControllerRef = useRef<AbortController | null>(null);
  const batchSyncInFlightIdRef = useRef<number | null>(null);
  const nextBatchSyncRunIdRef = useRef(0);
  const [isHygieneModalOpen, setIsHygieneModalOpen] = useState(false);
  const [hygieneRunState, setHygieneRunState] =
    useState<HygieneCleanupRunState>(INITIAL_HYGIENE_RUN_STATE);
  const hygieneControllerRef = useRef<AbortController | null>(null);
  const t = useT('common');
  const formatUserFacingError = useUserFacingError();
  const activeForkOwner = selectedForkOwner || personalOwnerLogin;

  useEffect(() => {
    setSelectedForkOwner(personalOwnerLogin);
    setLoadedForkOwners(new Set());
  }, [personalOwnerLogin]);

  const authSessionIdentity = `${state.githubToken ?? ''}\u0000${state.user?.id ?? ''}`;
  const { captureSession, isCurrentSession } = useAuthSessionGeneration(authSessionIdentity);

  useEffect(() => {
    if (refreshRequestRef.current && !isCurrentSession(refreshRequestRef.current.session)) {
      refreshRequestRef.current.controller.abort();
      refreshRequestRef.current = null;
      setForkIsRefreshing(false);
    }
    if (branchRequestRef.current && !isCurrentSession(branchRequestRef.current.session)) {
      branchRequestRef.current = null;
      setIsFetchingBranches(false);
      setSyncModalBranches([]);
    }
    if (
      syncModalBranchCheckRef.current &&
      !isCurrentSession(syncModalBranchCheckRef.current.session)
    ) {
      syncModalBranchCheckRef.current.controller.abort();
      syncModalBranchCheckRef.current = null;
      setSyncModalBranchCheck(null);
    }
    batchCancelRequestedRef.current = true;
    batchSyncControllerRef.current?.abort();
    batchSyncControllerRef.current = null;
    batchSyncInFlightIdRef.current = null;
    setSyncingForks(new Set());
    setRetryingForks(new Set());
    setUpstreamPrsMap({});
    setCleaningPrBranches(new Set());
    runningWorkflowsRef.current = new Set();
    setRunningWorkflows(new Set());
    setWorkflowsMap({});
    setWorkflowErrors({});
    setWorkflowTriggerErrors({});
    setLoadingWorkflows(new Set());
    workflowLoadInFlightRef.current.clear();
    setBatchSyncState(INITIAL_BATCH_SYNC_STATE);
    setIsBatchSyncOpen(false);
    hygieneControllerRef.current?.abort();
    hygieneControllerRef.current = null;
    setHygieneRunState(INITIAL_HYGIENE_RUN_STATE);
    setIsHygieneModalOpen(false);
    setExistingSyncPr(null);
    setCreatedSyncPr(null);
    setIsCheckingSyncPr(false);
    const currentForks = useAppStore.getState().forks;
    prevRawSnapshotsRef.current = new Map(
      currentForks.map((fork) => [fork.id, (fork as ForkRepoWithSyncSnapshot).syncSnapshot]),
    );
    setForkSyncMap(extractForkSyncMap(currentForks));
    prevRawBranchSnapshotsRef.current = new Map(
      currentForks.map((fork) => [fork.id, (fork as ForkRepoWithSyncSnapshot).branchSnapshots]),
    );
    setForkBranchSyncMap(extractForkBranchSnapshotsMap(currentForks));
  }, [authSessionIdentity, isCurrentSession, setForkIsRefreshing]);

  useEffect(() => {
    return () => {
      refreshRequestRef.current?.controller.abort();
      syncModalBranchCheckRef.current?.controller.abort();
      syncModalBranchCheckRef.current = null;
      batchCancelRequestedRef.current = true;
      batchSyncControllerRef.current?.abort();
      batchSyncControllerRef.current = null;
      hygieneControllerRef.current?.abort();
      hygieneControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!state.githubToken || !personalOwnerLogin) {
      setOrganizations([]);
      setIsLoadingOrganizations(false);
      return;
    }
    let isCancelled = false;
    const loadOrganizations = async () => {
      setIsLoadingOrganizations(true);
      try {
        const api = createGitHubApiService(state.githubToken!);
        const userOrganizations = await api.getUserOrganizations();
        if (!isCancelled) setOrganizations(userOrganizations);
      } catch (error) {
        logger.warn('githubApi', 'Failed to load fork owner organizations', error);
        if (!isCancelled) {
          setOrganizations([]);
          toast(
            t('useForkTimelineActions.failed-to-load-organizations-please-check-github'),
            'error',
          );
        }
      } finally {
        if (!isCancelled) setIsLoadingOrganizations(false);
      }
    };
    void loadOrganizations();
    return () => {
      isCancelled = true;
    };
  }, [state.githubToken, state.language, personalOwnerLogin, toast, t]);

  const ownerForks = useMemo(
    () =>
      activeForkOwner
        ? state.forks.filter(
            (fork) => fork.fork === true && isSameGitHubLogin(fork.owner.login, activeForkOwner),
          )
        : [],
    [state.forks, activeForkOwner],
  );

  const forkOwnerOptions = useMemo(() => {
    const options = new Map<string, { id: string; login: string; isPersonal: boolean }>();
    if (personalOwnerLogin)
      options.set(personalOwnerLogin, {
        id: `user-${personalOwnerLogin}`,
        login: personalOwnerLogin,
        isPersonal: true,
      });
    organizations.forEach((org) =>
      options.set(org.login, { id: `org-${org.id}`, login: org.login, isPersonal: false }),
    );
    state.forks.forEach((fork) => {
      if (
        fork.fork &&
        !isSameGitHubLogin(fork.owner.login, personalOwnerLogin) &&
        !options.has(fork.owner.login)
      ) {
        options.set(fork.owner.login, {
          id: `cached-${fork.owner.login}`,
          login: fork.owner.login,
          isPersonal: false,
        });
      }
    });
    return Array.from(options.values());
  }, [state.forks, organizations, personalOwnerLogin]);

  const loadWorkflows = useCallback(
    async (forkId: number) => {
      const requestSession = captureSession();
      const fork = useAppStore.getState().forks.find((item) => item.id === forkId);
      const githubToken = useAppStore.getState().githubToken;
      if (
        !fork ||
        !githubToken ||
        workflowLoadInFlightRef.current.get(forkId)?.generation === requestSession.generation
      )
        return;
      workflowLoadInFlightRef.current.set(forkId, requestSession);
      setWorkflowErrors((previous) => {
        if (!(forkId in previous)) return previous;
        const next = { ...previous };
        delete next[forkId];
        return next;
      });
      setLoadingWorkflows((previous) => new Set(previous).add(forkId));
      try {
        const [owner, repo] = fork.full_name.split('/');
        const workflows = await createGitHubApiService(githubToken).getRepositoryWorkflows(
          owner,
          repo,
        );
        if (!isCurrentSession(requestSession)) return;
        setWorkflowsMap((previous) => ({ ...previous, [forkId]: workflows }));
      } catch (error) {
        if (!isCurrentSession(requestSession)) return;
        console.error('Failed to load workflows:', error);
        const errorMessage = formatUserFacingError(error);
        setWorkflowErrors((previous) => ({ ...previous, [forkId]: errorMessage }));
      } finally {
        const isLatestRequest =
          workflowLoadInFlightRef.current.get(forkId)?.generation === requestSession.generation;
        if (isLatestRequest) workflowLoadInFlightRef.current.delete(forkId);
        if (isLatestRequest && isCurrentSession(requestSession)) {
          setLoadingWorkflows((previous) => {
            const next = new Set(previous);
            next.delete(forkId);
            return next;
          });
        }
      }
    },
    [captureSession, formatUserFacingError, isCurrentSession],
  );

  const retryLoadWorkflows = useCallback(
    (forkId: number) => loadWorkflows(forkId),
    [loadWorkflows],
  );

  const loadForksForOwner = useCallback(
    async (ownerLogin: string) => {
      if (!state.githubToken) {
        toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      if (!ownerLogin) {
        toast(t('useForkTimelineActions.fork-owner-not-found-please-login-again'), 'error');
        return;
      }
      refreshRequestRef.current?.controller.abort();
      const controller = new AbortController();
      const requestSession = captureSession();
      const refreshRequest = {
        id: ++refreshRequestIdRef.current,
        session: requestSession,
        controller,
      };
      refreshRequestRef.current = refreshRequest;
      const isActiveRefresh = () =>
        refreshRequestRef.current?.id === refreshRequest.id &&
        isCurrentSession(requestSession) &&
        !controller.signal.aborted;

      const startTime = Date.now();
      state.setForkIsRefreshing(true);
      try {
        const api = createGitHubApiService(state.githubToken);
        const isPersonalOwner = isSameGitHubLogin(ownerLogin, personalOwnerLogin);
        const fetchedForks = isPersonalOwner
          ? await api.getUserForks(controller.signal)
          : await api.getOrganizationForks(ownerLogin, controller.signal);
        if (!isActiveRefresh()) return;

        let resolvedOwnerLogin = ownerLogin;
        let refreshedUser: Awaited<ReturnType<GitHubApiService['getCurrentUser']>> | null = null;
        if (isPersonalOwner) {
          const matchingFork = fetchedForks.find(
            (fork) => fork.fork === true && isSameGitHubLogin(fork.owner.login, ownerLogin),
          );
          if (matchingFork) {
            resolvedOwnerLogin = matchingFork.owner.login;
          } else {
            refreshedUser = await api.getCurrentUser(controller.signal);
            if (!isActiveRefresh()) return;
            if (refreshedUser.login) resolvedOwnerLogin = refreshedUser.login;
          }
          if (!isSameGitHubLogin(resolvedOwnerLogin, ownerLogin)) {
            setSelectedForkOwner(resolvedOwnerLogin);
          }
        }

        const newForks = fetchedForks.filter(
          (fork) => fork.fork === true && isSameGitHubLogin(fork.owner.login, resolvedOwnerLogin),
        );
        const replacedOwnerLogins = new Set([ownerLogin, resolvedOwnerLogin]);
        logger.info('githubApi', 'Refresh forks completed', {
          owner: resolvedOwnerLogin,
          forkCount: newForks.length,
          durationMs: Date.now() - startTime,
        });

        let updatedForks: ForkRepo[] = [];
        let newCount = 0;
        useAppStore.setState((current) => {
          const existingForkMap = new Map(current.forks.map((fork) => [fork.id, fork]));
          const nextReadForks = new Set(current.readForks);
          newCount = newForks.filter((fork) => !existingForkMap.has(fork.id)).length;
          updatedForks = newForks.map((newFork) => {
            const existing = existingForkMap.get(newFork.id);
            if (!existing)
              return {
                ...newFork,
                has_unread: false,
                upstream_updated_at: newFork.source?.updated_at,
              };
            const preservedParent = newFork.parent ?? existing.parent;
            const rawSnapshot = (existing as ForkRepoWithSyncSnapshot).syncSnapshot;
            const preservedSnapshot = getForkSyncSnapshot(existing) ? rawSnapshot : undefined;
            const preservedTrackedBranches = getForkTrackedBranches(existing);
            const preservedBranchSnapshots = getForkBranchSnapshots(existing);
            const hasTrackedBranches = preservedTrackedBranches.length > 0;
            const hasBranchSnapshots = Object.keys(preservedBranchSnapshots).length > 0;
            const previousTime = existing.upstream_updated_at;
            const currentTime = newFork.source?.updated_at;
            const hasNewUpdates =
              !!previousTime && !!currentTime && new Date(currentTime) > new Date(previousTime);
            if (hasNewUpdates) {
              nextReadForks.delete(newFork.id);
              return {
                ...newFork,
                ...(preservedParent ? { parent: preservedParent } : {}),
                ...(preservedSnapshot ? { syncSnapshot: preservedSnapshot } : {}),
                ...(hasTrackedBranches ? { trackedBranches: preservedTrackedBranches } : {}),
                ...(hasBranchSnapshots ? { branchSnapshots: preservedBranchSnapshots } : {}),
                has_unread: existing.has_unread,
                upstream_updated_at: currentTime,
              };
            }
            return {
              ...newFork,
              ...(preservedParent ? { parent: preservedParent } : {}),
              ...(preservedSnapshot ? { syncSnapshot: preservedSnapshot } : {}),
              ...(hasTrackedBranches ? { trackedBranches: preservedTrackedBranches } : {}),
              ...(hasBranchSnapshots ? { branchSnapshots: preservedBranchSnapshots } : {}),
              has_unread: existing.has_unread,
              upstream_updated_at: existing.upstream_updated_at || currentTime,
            };
          });
          return {
            forks: [
              ...current.forks.filter(
                (fork) =>
                  fork.fork !== true || !matchesOwnerLogins(fork.owner.login, replacedOwnerLogins),
              ),
              ...updatedForks,
            ],
            readForks: nextReadForks,
          };
        });

        setLoadedForkOwners((previous) => {
          const next = new Set(previous);
          replacedOwnerLogins.forEach((login) => next.add(login));
          return next;
        });
        setLastRefreshTime(new Date().toISOString());

        // Bounded worker pool with batched state flushes
        const pendingSyncUpdates = new Map<number, ForkSyncSnapshot>();
        const pendingBranchUpdates: ForkBranchSnapshotUpdate[] = [];
        const pendingParentPatches = new Map<number, NonNullable<ForkRepo['parent']>>();
        const unpersistedSyncSnapshots = new Map<number, ForkSyncSnapshot>();
        const unpersistedBranchSnapshots: ForkBranchSnapshotUpdate[] = [];
        let completedSinceFlush = 0;

        const flushPendingUpdates = () => {
          if (!isActiveRefresh()) {
            pendingSyncUpdates.clear();
            pendingBranchUpdates.length = 0;
            pendingParentPatches.clear();
            unpersistedSyncSnapshots.clear();
            unpersistedBranchSnapshots.length = 0;
            completedSinceFlush = 0;
            return;
          }
          if (pendingSyncUpdates.size > 0) {
            const syncSnapshot = new Map(pendingSyncUpdates);
            pendingSyncUpdates.clear();
            syncSnapshot.forEach((value, forkId) => {
              unpersistedSyncSnapshots.set(forkId, value);
            });
            setForkSyncMap((previous) => {
              const next = { ...previous };
              syncSnapshot.forEach((value, forkId) => {
                next[forkId] = value;
              });
              return next;
            });
          }
          if (pendingBranchUpdates.length > 0) {
            const branchBatch = pendingBranchUpdates.splice(0, pendingBranchUpdates.length);
            unpersistedBranchSnapshots.push(...branchBatch);
            setForkBranchSyncMap((previous) => {
              const next = { ...previous };
              for (const update of branchBatch) {
                next[update.forkId] = {
                  ...(next[update.forkId] ?? {}),
                  [update.branch]: update.snapshot,
                };
              }
              return next;
            });
          }
          if (pendingParentPatches.size > 0) {
            const parentSnapshot = new Map(pendingParentPatches);
            const snapshotsToPersist = new Map(unpersistedSyncSnapshots);
            const branchSnapshotsToPersist = unpersistedBranchSnapshots.splice(
              0,
              unpersistedBranchSnapshots.length,
            );
            pendingParentPatches.clear();
            unpersistedSyncSnapshots.clear();
            useAppStore.setState((current) => {
              const withParents = current.forks.map((item) => {
                const parentPatch = parentSnapshot.get(item.id);
                return parentPatch ? { ...item, parent: parentPatch } : item;
              });
              let nextForks =
                snapshotsToPersist.size > 0
                  ? applyForkSyncSnapshots(withParents, snapshotsToPersist)
                  : withParents;
              if (branchSnapshotsToPersist.length > 0) {
                nextForks = applyForkBranchSyncSnapshots(nextForks, branchSnapshotsToPersist);
              }
              return { forks: nextForks };
            });
          }
          completedSinceFlush = 0;
        };

        const checkQueue = updatedForks.filter((fork) => fork.fork);
        let nextIndex = 0;
        const workerCount = Math.min(FORK_SYNC_CHECK_CONCURRENCY, checkQueue.length);

        const runWorker = async () => {
          while (nextIndex < checkQueue.length) {
            if (!isActiveRefresh()) return;
            const fork = checkQueue[nextIndex++];
            const [owner, repo] = fork.full_name.split('/');
            const defaultBranch = fork.default_branch || 'main';
            const upstreamDefaultBranch = getUpstreamDefaultBranch(fork) || defaultBranch;
            let resolvedParentFullName = fork.parent?.full_name || fork.source?.full_name;
            let resolvedParentHtmlUrl = fork.parent?.html_url || fork.source?.html_url;
            let resolvedParentDefaultBranch = upstreamDefaultBranch;
            let resolvedParentArchived = fork.parent?.archived ?? fork.source?.archived;
            try {
              const result = await api.checkForkSyncNeeded(
                owner,
                repo,
                defaultBranch,
                resolvedParentFullName,
                controller.signal,
                {
                  forkArchived: fork.archived,
                  parentArchived: resolvedParentArchived,
                  parentHtmlUrl: resolvedParentHtmlUrl,
                  parentDefaultBranch: upstreamDefaultBranch,
                  upstreamBranch: upstreamDefaultBranch,
                },
              );
              if (!isActiveRefresh()) return;
              pendingSyncUpdates.set(fork.id, stampSyncResult(result, defaultBranch));
              if (result.parentFullName) resolvedParentFullName = result.parentFullName;
              if (result.parentHtmlUrl) resolvedParentHtmlUrl = result.parentHtmlUrl;
              if (result.parentDefaultBranch) {
                resolvedParentDefaultBranch = result.parentDefaultBranch;
              }
              if (result.parentArchived !== undefined) {
                resolvedParentArchived = result.parentArchived;
              }
              if (result.parentFullName && result.parentHtmlUrl && !fork.parent && !fork.source) {
                pendingParentPatches.set(fork.id, {
                  id: 0,
                  full_name: result.parentFullName,
                  name: result.parentFullName.split('/')[1] || result.parentFullName,
                  html_url: result.parentHtmlUrl,
                  default_branch: result.parentDefaultBranch,
                  archived: result.parentArchived,
                });
              }
            } catch (error) {
              if (isAbortError(error, controller.signal) || !isActiveRefresh()) return;
              logger.error('githubApi', 'Check fork sync failed', { repo: fork.full_name, error });
              const errorReason = formatUserFacingError(error);
              pendingSyncUpdates.set(
                fork.id,
                stampSyncResult(
                  createFailedForkResult(errorReason, {
                    parentFullName: resolvedParentFullName,
                    parentHtmlUrl: resolvedParentHtmlUrl,
                    parentDefaultBranch: resolvedParentDefaultBranch,
                    forkArchived: fork.archived,
                    parentArchived: resolvedParentArchived,
                  }),
                  defaultBranch,
                ),
              );
            }

            const trackedBranches = getForkTrackedBranches(fork);
            for (const branch of trackedBranches) {
              if (!isActiveRefresh()) return;
              try {
                const branchResult = await api.checkForkSyncNeeded(
                  owner,
                  repo,
                  branch,
                  resolvedParentFullName,
                  controller.signal,
                  {
                    forkArchived: fork.archived,
                    parentArchived: resolvedParentArchived,
                    parentHtmlUrl: resolvedParentHtmlUrl,
                    parentDefaultBranch: resolvedParentDefaultBranch,
                    upstreamBranch: branch,
                    isNonDefaultBranch: true,
                  },
                );
                if (!isActiveRefresh()) return;
                pendingBranchUpdates.push({
                  forkId: fork.id,
                  branch,
                  snapshot: stampSyncResult(branchResult, branch),
                });
              } catch (branchError) {
                if (isAbortError(branchError, controller.signal) || !isActiveRefresh()) return;
                logger.error('githubApi', 'Check tracked fork branch sync failed', {
                  repo: fork.full_name,
                  branch,
                  error: branchError,
                });
                pendingBranchUpdates.push({
                  forkId: fork.id,
                  branch,
                  snapshot: stampSyncResult(
                    createFailedForkResult(formatUserFacingError(branchError), {
                      parentFullName: resolvedParentFullName,
                      parentHtmlUrl: resolvedParentHtmlUrl,
                      forkArchived: fork.archived,
                      parentArchived: resolvedParentArchived,
                    }),
                    branch,
                  ),
                });
              }
            }

            completedSinceFlush += 1;
            if (completedSinceFlush >= FORK_SYNC_STATE_BATCH_SIZE) {
              flushPendingUpdates();
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
        flushPendingUpdates();
        if (
          isActiveRefresh() &&
          (unpersistedSyncSnapshots.size > 0 || unpersistedBranchSnapshots.length > 0)
        ) {
          const finalSnapshots = new Map(unpersistedSyncSnapshots);
          const finalBranchSnapshots = unpersistedBranchSnapshots.splice(
            0,
            unpersistedBranchSnapshots.length,
          );
          unpersistedSyncSnapshots.clear();
          useAppStore.setState((current) => {
            let nextForks =
              finalSnapshots.size > 0
                ? applyForkSyncSnapshots(current.forks, finalSnapshots)
                : current.forks;
            if (finalBranchSnapshots.length > 0) {
              nextForks = applyForkBranchSyncSnapshots(nextForks, finalBranchSnapshots);
            }
            return { forks: nextForks };
          });
        }

        if (
          isActiveRefresh() &&
          typeof api.graphqlFetchViewerUpstreamPullRequests === 'function' &&
          updatedForks.length > 0
        ) {
          const updatedForkIdSet = new Set(updatedForks.map((fork) => fork.id));
          const latestStoreForks = useAppStore
            .getState()
            .forks.filter((fork) => updatedForkIdSet.has(fork.id));
          const forksForUpstreamPrs = latestStoreForks.length > 0 ? latestStoreForks : updatedForks;
          try {
            const prMap = await api.graphqlFetchViewerUpstreamPullRequests(forksForUpstreamPrs, {
              signal: controller.signal,
            });
            if (isActiveRefresh()) {
              setUpstreamPrsMap((previous) => {
                const next = { ...previous };
                for (const fork of forksForUpstreamPrs) {
                  if (prMap[fork.id] && prMap[fork.id].length > 0) {
                    next[fork.id] = prMap[fork.id];
                  } else {
                    delete next[fork.id];
                  }
                }
                return next;
              });
            }
          } catch (error) {
            if (!isAbortError(error, controller.signal)) {
              logger.warn('githubApi', 'Fetch upstream contribution PRs failed', error);
            }
          }
        }

        if (!isActiveRefresh()) return;
        if (refreshedUser?.login) {
          const storedUser = useAppStore.getState().user;
          if (storedUser && storedUser.login !== refreshedUser.login) {
            useAppStore.getState().setUser({
              ...storedUser,
              id: refreshedUser.id || storedUser.id,
              login: refreshedUser.login,
              name: refreshedUser.name ?? storedUser.name,
              avatar_url: refreshedUser.avatar_url || storedUser.avatar_url,
              email: refreshedUser.email ?? storedUser.email,
            });
          }
        }
        toast(
          newCount > 0
            ? t('useForkTimelineActions.refresh-completed-found-newcount-new-forks', {
                newCount: newCount,
              })
            : t('useForkTimelineActions.refresh-completed'),
          newCount > 0 ? 'success' : 'info',
        );
      } catch (error) {
        if (isAbortError(error, controller.signal) || isUserAbortError(error) || !isActiveRefresh())
          return;
        console.error('Fork refresh failed:', error);
        logger.error('githubApi', 'Refresh forks failed', {
          owner: ownerLogin,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startTime,
        });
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
            t('useForkTimelineActions.fork-refresh-failed-please-check-your-network-co'),
            'error',
          );
        }
      } finally {
        if (refreshRequestRef.current?.id === refreshRequest.id) {
          refreshRequestRef.current = null;
          state.setForkIsRefreshing(false);
        }
      }
    },
    [captureSession, formatUserFacingError, isCurrentSession, state, personalOwnerLogin, t, toast],
  );

  const handleCancelRefresh = useCallback(() => {
    const active = refreshRequestRef.current;
    if (!active) return;
    refreshRequestRef.current = null;
    active.controller.abort();
    state.setForkIsRefreshing(false);
  }, [state]);

  const retryForkSyncCheck = useCallback(
    async (fork: ForkRepo, specificBranch?: string) => {
      const githubToken = useAppStore.getState().githubToken;
      if (!githubToken) {
        toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      const requestSession = captureSession();
      let modalAbortController: AbortController | null = null;
      setRetryingForks((previous) => new Set(previous).add(fork.id));
      const clearRetrying = () =>
        setRetryingForks((previous) => {
          if (!previous.has(fork.id)) return previous;
          const next = new Set(previous);
          next.delete(fork.id);
          return next;
        });
      try {
        const api = createGitHubApiService(githubToken);
        const [owner, repo] = fork.full_name.split('/');
        const defaultBranch = fork.default_branch || 'main';
        const upstreamDefaultBranch = getUpstreamDefaultBranch(fork) || defaultBranch;
        const targetBranch = specificBranch?.trim();
        let resolvedParentFullName = fork.parent?.full_name || fork.source?.full_name;
        let resolvedParentHtmlUrl = fork.parent?.html_url || fork.source?.html_url;
        let resolvedParentDefaultBranch = upstreamDefaultBranch;
        let resolvedParentArchived = fork.parent?.archived ?? fork.source?.archived;

        if (targetBranch && targetBranch !== defaultBranch) {
          const isActiveModalBranch = () =>
            syncModalRef.current.isOpen &&
            syncModalRef.current.forkId === fork.id &&
            syncModalRef.current.branch === targetBranch;
          const modalRequestId = isActiveModalBranch() ? ++syncModalBranchCheckIdRef.current : null;
          const modalController = modalRequestId !== null ? new AbortController() : null;
          modalAbortController = modalController;

          if (modalRequestId !== null && modalController) {
            syncModalBranchCheckRef.current?.controller.abort();
            syncModalBranchCheckRef.current = {
              id: modalRequestId,
              forkId: fork.id,
              branch: targetBranch,
              session: requestSession,
              controller: modalController,
            };
            const cachedBranchResult = forkBranchSyncMapRef.current[fork.id]?.[targetBranch];
            setSyncModalBranchCheck({
              branch: targetBranch,
              isLoading: true,
              ...(cachedBranchResult ? { result: cachedBranchResult } : {}),
            });
            setExistingSyncPr(null);
            setCreatedSyncPr(null);
            setIsCheckingSyncPr(false);
          }

          const branchResult = await api.checkForkSyncNeeded(
            owner,
            repo,
            targetBranch,
            resolvedParentFullName,
            modalController?.signal,
            {
              forkArchived: fork.archived,
              parentArchived: resolvedParentArchived,
              parentHtmlUrl: resolvedParentHtmlUrl,
              parentDefaultBranch: resolvedParentDefaultBranch,
              upstreamBranch: targetBranch,
              isNonDefaultBranch: true,
            },
          );
          if (!isCurrentSession(requestSession)) return;
          if (modalController?.signal.aborted) {
            clearRetrying();
            return;
          }
          clearRetrying();
          const stampedBranch = stampSyncResult(branchResult, targetBranch);
          setForkBranchSyncMap((previous) => ({
            ...previous,
            [fork.id]: {
              ...(previous[fork.id] ?? {}),
              [targetBranch]: stampedBranch,
            },
          }));
          useAppStore.setState((current) => ({
            forks: applyForkBranchSyncSnapshots(current.forks, [
              { forkId: fork.id, branch: targetBranch, snapshot: stampedBranch },
            ]),
          }));
          if (
            isActiveModalBranch() &&
            (modalRequestId === null || syncModalBranchCheckIdRef.current === modalRequestId)
          ) {
            setSyncModalBranchCheck({
              branch: targetBranch,
              isLoading: false,
              result: stampedBranch,
            });
            const resolvedParent = branchResult.parentFullName || resolvedParentFullName;
            if (
              stampedBranch.status === 'diverged' &&
              resolvedParent &&
              typeof api.findOpenSyncPullRequest === 'function'
            ) {
              const prCheckId = modalRequestId ?? ++syncModalBranchCheckIdRef.current;
              const prController = modalController ?? new AbortController();
              const isCurrentPrCheck = () =>
                syncModalBranchCheckIdRef.current === prCheckId &&
                isCurrentSession(requestSession) &&
                !prController.signal.aborted &&
                syncModalRef.current.isOpen &&
                syncModalRef.current.forkId === fork.id &&
                syncModalRef.current.branch === targetBranch;
              const [parentOwner] = resolvedParent.split('/');
              setIsCheckingSyncPr(true);
              void api
                .findOpenSyncPullRequest(
                  owner,
                  repo,
                  parentOwner,
                  targetBranch,
                  targetBranch,
                  prController.signal,
                )
                .then((existing) => {
                  if (isCurrentPrCheck()) {
                    setExistingSyncPr(existing);
                  }
                })
                .catch(() => {
                  // Non-blocking check
                })
                .finally(() => {
                  if (isCurrentPrCheck()) {
                    setIsCheckingSyncPr(false);
                  }
                });
            }
          }
          if (modalRequestId !== null && syncModalBranchCheckRef.current?.id === modalRequestId) {
            syncModalBranchCheckRef.current = null;
          }
          return;
        }

        const result = await api.checkForkSyncNeeded(
          owner,
          repo,
          defaultBranch,
          resolvedParentFullName,
          undefined,
          {
            forkArchived: fork.archived,
            parentArchived: resolvedParentArchived,
            parentHtmlUrl: resolvedParentHtmlUrl,
            parentDefaultBranch: upstreamDefaultBranch,
            upstreamBranch: upstreamDefaultBranch,
          },
        );
        if (!isCurrentSession(requestSession)) return;
        const stamped = stampSyncResult(result, defaultBranch);
        if (result.parentFullName) resolvedParentFullName = result.parentFullName;
        if (result.parentHtmlUrl) resolvedParentHtmlUrl = result.parentHtmlUrl;
        if (result.parentDefaultBranch) {
          resolvedParentDefaultBranch = result.parentDefaultBranch;
        }
        if (result.parentArchived !== undefined) resolvedParentArchived = result.parentArchived;
        setForkSyncMap((previous) => ({ ...previous, [fork.id]: stamped }));

        const branchUpdates: ForkBranchSnapshotUpdate[] = [];
        const trackedBranches = getForkTrackedBranches(fork);
        for (const branch of trackedBranches) {
          if (!isCurrentSession(requestSession)) return;
          try {
            const branchResult = await api.checkForkSyncNeeded(
              owner,
              repo,
              branch,
              resolvedParentFullName,
              undefined,
              {
                forkArchived: fork.archived,
                parentArchived: resolvedParentArchived,
                parentHtmlUrl: resolvedParentHtmlUrl,
                parentDefaultBranch: resolvedParentDefaultBranch,
                upstreamBranch: branch,
                isNonDefaultBranch: true,
              },
            );
            if (!isCurrentSession(requestSession)) return;
            branchUpdates.push({
              forkId: fork.id,
              branch,
              snapshot: stampSyncResult(branchResult, branch),
            });
          } catch (branchError) {
            if (!isCurrentSession(requestSession)) return;
            branchUpdates.push({
              forkId: fork.id,
              branch,
              snapshot: stampSyncResult(
                createFailedForkResult(formatUserFacingError(branchError), {
                  parentFullName: resolvedParentFullName,
                  parentHtmlUrl: resolvedParentHtmlUrl,
                  parentDefaultBranch: resolvedParentDefaultBranch,
                  forkArchived: fork.archived,
                  parentArchived: resolvedParentArchived,
                }),
                branch,
              ),
            });
          }
        }

        if (branchUpdates.length > 0) {
          setForkBranchSyncMap((previous) => {
            const next = { ...previous };
            const currentMap = { ...(next[fork.id] ?? {}) };
            for (const update of branchUpdates) {
              currentMap[update.branch] = update.snapshot;
            }
            next[fork.id] = currentMap;
            return next;
          });
        }

        useAppStore.setState((current) => {
          const withParent =
            result.parentFullName && result.parentHtmlUrl && !fork.parent && !fork.source
              ? current.forks.map((item) =>
                  item.id === fork.id
                    ? {
                        ...item,
                        parent: {
                          id: 0,
                          full_name: result.parentFullName!,
                          name: result.parentFullName!.split('/')[1] || result.parentFullName!,
                          html_url: result.parentHtmlUrl!,
                          default_branch: result.parentDefaultBranch,
                          archived: result.parentArchived,
                        },
                      }
                    : item,
                )
              : current.forks;
          let nextForks = applyForkSyncSnapshots(withParent, new Map([[fork.id, stamped]]));
          if (branchUpdates.length > 0) {
            nextForks = applyForkBranchSyncSnapshots(nextForks, branchUpdates);
          }
          return { forks: nextForks };
        });
      } catch (error) {
        if (
          !isCurrentSession(requestSession) ||
          (modalAbortController && isAbortError(error, modalAbortController.signal))
        ) {
          return;
        }
        clearRetrying();
        logger.error('githubApi', 'Retry fork sync check failed', { repo: fork.full_name, error });
        const errorReason = formatUserFacingError(error);
        const defaultBranch = fork.default_branch || 'main';
        const upstreamDefaultBranch = getUpstreamDefaultBranch(fork) || defaultBranch;
        const targetBranch = specificBranch?.trim();
        if (targetBranch && targetBranch !== defaultBranch) {
          const failedBranchSnapshot = stampSyncResult(
            createFailedForkResult(errorReason, {
              parentFullName: fork.parent?.full_name || fork.source?.full_name,
              parentHtmlUrl: fork.parent?.html_url || fork.source?.html_url,
              parentDefaultBranch: upstreamDefaultBranch,
              forkArchived: fork.archived,
              parentArchived: fork.parent?.archived ?? fork.source?.archived,
            }),
            targetBranch,
          );
          setForkBranchSyncMap((previous) => ({
            ...previous,
            [fork.id]: {
              ...(previous[fork.id] ?? {}),
              [targetBranch]: failedBranchSnapshot,
            },
          }));
          useAppStore.setState((current) => ({
            forks: applyForkBranchSyncSnapshots(current.forks, [
              { forkId: fork.id, branch: targetBranch, snapshot: failedBranchSnapshot },
            ]),
          }));
          if (
            syncModalRef.current.isOpen &&
            syncModalRef.current.forkId === fork.id &&
            syncModalRef.current.branch === targetBranch
          ) {
            setSyncModalBranchCheck({
              branch: targetBranch,
              isLoading: false,
              result: failedBranchSnapshot,
              error: errorReason,
            });
          }
          return;
        }
        const failedSnapshot = stampSyncResult(
          createFailedForkResult(errorReason, {
            parentFullName: fork.parent?.full_name || fork.source?.full_name,
            parentHtmlUrl: fork.parent?.html_url || fork.source?.html_url,
            parentDefaultBranch: upstreamDefaultBranch,
            forkArchived: fork.archived,
            parentArchived: fork.parent?.archived ?? fork.source?.archived,
          }),
          defaultBranch,
        );
        setForkSyncMap((previous) => ({ ...previous, [fork.id]: failedSnapshot }));
        useAppStore.setState((current) => ({
          forks: applyForkSyncSnapshots(current.forks, new Map([[fork.id, failedSnapshot]])),
        }));
      }
    },
    [captureSession, formatUserFacingError, isCurrentSession, t, toast],
  );

  const handleForkOwnerChange = useCallback(
    (ownerLogin: string) => {
      setSelectedForkOwner(ownerLogin);
      const hasCachedOwnerForks = useAppStore
        .getState()
        .forks.some(
          (fork) => fork.fork === true && isSameGitHubLogin(fork.owner.login, ownerLogin),
        );
      if (!hasCachedOwnerForks && !loadedForkOwners.has(ownerLogin))
        void loadForksForOwner(ownerLogin);
    },
    [loadedForkOwners, loadForksForOwner],
  );

  const toggleWorkflows = useCallback(
    (forkId: number) => {
      const isExpanding = !expandedWorkflows.has(forkId);
      const nextExpandedWorkflows = new Set(expandedWorkflows);
      if (isExpanding) nextExpandedWorkflows.add(forkId);
      else nextExpandedWorkflows.delete(forkId);
      setExpandedWorkflows(nextExpandedWorkflows);

      if (isExpanding && (!workflowsMap[forkId] || Boolean(workflowErrors[forkId]))) {
        void loadWorkflows(forkId);
      }
    },
    [expandedWorkflows, workflowsMap, workflowErrors, loadWorkflows],
  );

  const checkSyncModalBranch = useCallback(
    async (fork: ForkRepo, branch: string) => {
      const githubToken = useAppStore.getState().githubToken;
      if (!githubToken || !branch.trim()) return;

      syncModalBranchCheckRef.current?.controller.abort();
      const controller = new AbortController();
      const request = {
        id: ++syncModalBranchCheckIdRef.current,
        forkId: fork.id,
        branch,
        session: captureSession(),
        controller,
      };
      syncModalBranchCheckRef.current = request;
      const isCurrentCheck = () =>
        syncModalBranchCheckRef.current?.id === request.id &&
        isCurrentSession(request.session) &&
        !controller.signal.aborted;

      const defaultBranch = fork.default_branch || 'main';
      const isDefaultBranch = branch === defaultBranch;
      const upstreamDefaultBranch = getUpstreamDefaultBranch(fork) || defaultBranch;
      const cached = isDefaultBranch
        ? forkSyncMapRef.current[fork.id]
        : forkBranchSyncMapRef.current[fork.id]?.[branch];

      setSyncModalBranchCheck({
        branch,
        isLoading: true,
        ...(cached ? { result: cached } : {}),
      });
      setExistingSyncPr(null);
      setCreatedSyncPr(null);
      setIsCheckingSyncPr(false);

      const [owner, repo] = fork.full_name.split('/');
      const parentFullName =
        fork.parent?.full_name ||
        fork.source?.full_name ||
        forkSyncMapRef.current[fork.id]?.parentFullName;

      try {
        const api = createGitHubApiService(githubToken);
        const result = await api.checkForkSyncNeeded(
          owner,
          repo,
          branch,
          parentFullName,
          controller.signal,
          {
            forkArchived: fork.archived,
            parentArchived: fork.parent?.archived ?? fork.source?.archived,
            parentHtmlUrl: fork.parent?.html_url || fork.source?.html_url,
            parentDefaultBranch: upstreamDefaultBranch,
            upstreamBranch: isDefaultBranch ? upstreamDefaultBranch : branch,
            isNonDefaultBranch: !isDefaultBranch,
          },
        );
        if (!isCurrentCheck()) return;
        const stamped = stampSyncResult(result, branch);
        setSyncModalBranchCheck({
          branch,
          isLoading: false,
          result: stamped,
        });

        if (isDefaultBranch) {
          setForkSyncMap((previous) => ({ ...previous, [fork.id]: stamped }));
          useAppStore.setState((current) => ({
            forks: applyForkSyncSnapshots(current.forks, new Map([[fork.id, stamped]])),
          }));
        } else {
          setForkBranchSyncMap((previous) => ({
            ...previous,
            [fork.id]: {
              ...(previous[fork.id] ?? {}),
              [branch]: stamped,
            },
          }));
          useAppStore.setState((current) => ({
            forks: applyForkBranchSyncSnapshots(current.forks, [
              { forkId: fork.id, branch, snapshot: stamped },
            ]),
          }));
        }

        const resolvedParent = result.parentFullName || parentFullName;
        if (
          stamped.status === 'diverged' &&
          resolvedParent &&
          typeof api.findOpenSyncPullRequest === 'function'
        ) {
          const isCurrentPrCheck = () =>
            syncModalBranchCheckIdRef.current === request.id &&
            isCurrentSession(request.session) &&
            !controller.signal.aborted &&
            syncModalRef.current.isOpen &&
            syncModalRef.current.forkId === fork.id &&
            syncModalRef.current.branch === branch;
          const [parentOwner] = resolvedParent.split('/');
          setIsCheckingSyncPr(true);
          void api
            .findOpenSyncPullRequest(owner, repo, parentOwner, branch, branch, controller.signal)
            .then((existing) => {
              if (isCurrentPrCheck()) {
                setExistingSyncPr(existing);
              }
            })
            .catch(() => {
              // Non-blocking check
            })
            .finally(() => {
              if (isCurrentPrCheck()) {
                setIsCheckingSyncPr(false);
              }
            });
        }
      } catch (error) {
        if (isAbortError(error, controller.signal) || !isCurrentCheck()) return;
        const errorReason = formatUserFacingError(error);
        const failedSnapshot = stampSyncResult(
          createFailedForkResult(errorReason, {
            parentFullName,
            parentHtmlUrl: fork.parent?.html_url || fork.source?.html_url,
            parentDefaultBranch: upstreamDefaultBranch,
            forkArchived: fork.archived,
            parentArchived: fork.parent?.archived ?? fork.source?.archived,
          }),
          branch,
        );
        setSyncModalBranchCheck({
          branch,
          isLoading: false,
          result: failedSnapshot,
          error: errorReason,
        });
      } finally {
        if (syncModalBranchCheckRef.current?.id === request.id) {
          syncModalBranchCheckRef.current = null;
        }
      }
    },
    [captureSession, formatUserFacingError, isCurrentSession],
  );

  const handleSyncModalBranchChange = useCallback(
    (branch: string) => {
      syncModalRef.current = { ...syncModalRef.current, branch };
      setSyncModal((previous) => ({ ...previous, branch }));
      setExistingSyncPr(null);
      setCreatedSyncPr(null);
      setIsCheckingSyncPr(false);
      if (!syncModal.forkId) return;
      const fork = useAppStore.getState().forks.find((item) => item.id === syncModal.forkId);
      if (!fork) return;
      const defaultBranch = fork.default_branch || 'main';
      if (branch === defaultBranch) {
        syncModalBranchCheckRef.current?.controller.abort();
        syncModalBranchCheckRef.current = null;
        const prCheckId = ++syncModalBranchCheckIdRef.current;
        const requestSession = captureSession();
        setSyncModalBranchCheck(null);
        const syncResult = forkSyncMapRef.current[fork.id];
        const parentFullName =
          fork.parent?.full_name || fork.source?.full_name || syncResult?.parentFullName;
        const githubToken = useAppStore.getState().githubToken;
        if (syncResult?.status === 'diverged' && parentFullName && githubToken) {
          const [owner, repo] = fork.full_name.split('/');
          const [parentOwner] = parentFullName.split('/');
          const api = createGitHubApiService(githubToken);
          if (typeof api.findOpenSyncPullRequest === 'function') {
            const controller = new AbortController();
            syncModalBranchCheckRef.current = {
              id: prCheckId,
              forkId: fork.id,
              branch: defaultBranch,
              session: requestSession,
              controller,
            };
            const isCurrentPrCheck = () =>
              syncModalBranchCheckIdRef.current === prCheckId &&
              isCurrentSession(requestSession) &&
              !controller.signal.aborted &&
              syncModalRef.current.isOpen &&
              syncModalRef.current.forkId === fork.id &&
              syncModalRef.current.branch === defaultBranch;
            setIsCheckingSyncPr(true);
            void api
              .findOpenSyncPullRequest(
                owner,
                repo,
                parentOwner,
                defaultBranch,
                defaultBranch,
                controller.signal,
              )
              .then((existing) => {
                if (isCurrentPrCheck()) {
                  setExistingSyncPr(existing);
                }
              })
              .catch(() => {
                // Non-blocking check
              })
              .finally(() => {
                if (isCurrentPrCheck()) {
                  setIsCheckingSyncPr(false);
                }
                if (syncModalBranchCheckRef.current?.id === prCheckId) {
                  syncModalBranchCheckRef.current = null;
                }
              });
          }
        }
        return;
      }
      void checkSyncModalBranch(fork, branch);
    },
    [captureSession, checkSyncModalBranch, isCurrentSession, syncModal.forkId],
  );

  const handleSyncUpstream = useCallback(
    async (fork: ForkRepo, initialBranch?: string) => {
      if (!state.githubToken) {
        toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      syncModalBranchCheckRef.current?.controller.abort();
      syncModalBranchCheckRef.current = null;
      setSyncModalBranchCheck(null);
      const request = {
        id: ++branchRequestIdRef.current,
        forkId: fork.id,
        session: captureSession(),
      };
      branchRequestRef.current = request;
      const isCurrentBranchRequest = () =>
        branchRequestRef.current?.id === request.id &&
        branchRequestRef.current.forkId === request.forkId &&
        isCurrentSession(request.session);
      const defaultBranch = fork.default_branch || 'main';
      const targetBranch = initialBranch?.trim() || defaultBranch;
      const [owner, repo] = fork.full_name.split('/');
      const nextSyncModal: SyncModalState = {
        isOpen: true,
        forkId: fork.id,
        owner,
        repo,
        branch: targetBranch,
        full_name: fork.full_name,
      };
      syncModalRef.current = nextSyncModal;
      setSyncModal(nextSyncModal);
      setSyncModalBranches([]);
      setExistingSyncPr(null);
      setCreatedSyncPr(null);
      setIsCheckingSyncPr(false);
      setIsFetchingBranches(true);
      if (targetBranch !== defaultBranch) {
        void checkSyncModalBranch(fork, targetBranch);
      } else {
        const syncResult = forkSyncMapRef.current[fork.id];
        const parentFullName =
          fork.parent?.full_name || fork.source?.full_name || syncResult?.parentFullName;
        if (syncResult?.status === 'diverged' && parentFullName) {
          const [parentOwner] = parentFullName.split('/');
          const api = createGitHubApiService(state.githubToken);
          if (typeof api.findOpenSyncPullRequest === 'function') {
            setIsCheckingSyncPr(true);
            void api
              .findOpenSyncPullRequest(owner, repo, parentOwner, defaultBranch, defaultBranch)
              .then((existing) => {
                if (isCurrentBranchRequest()) {
                  setExistingSyncPr(existing);
                }
              })
              .catch(() => {
                // Non-blocking check
              })
              .finally(() => {
                if (isCurrentBranchRequest()) {
                  setIsCheckingSyncPr(false);
                }
              });
          }
        }
      }
      try {
        const branches = await createGitHubApiService(state.githubToken).getBranches(owner, repo);
        if (!isCurrentBranchRequest()) return;
        setSyncModalBranches(branches);
        if (branches.length > 0 && !branches.includes(targetBranch)) {
          setSyncModal((previous) => ({ ...previous, branch: branches[0] }));
          if (branches[0] !== defaultBranch) {
            void checkSyncModalBranch(fork, branches[0]);
          }
        }
      } catch (error) {
        if (!isCurrentBranchRequest()) return;
        logger.error('githubApi', 'Failed to load fork branches for upstream sync', {
          repo: fork.full_name,
          error: error instanceof Error ? error.message : String(error),
        });
        setSyncModal((previous) => ({ ...previous, isOpen: false, forkId: null }));
        setSyncModalBranches([]);
        toast(
          t('useForkTimelineActions.failed-to-load-branches-please-check-your-networ'),
          'error',
        );
      } finally {
        if (branchRequestRef.current?.id === request.id) {
          branchRequestRef.current = null;
          if (isCurrentSession(request.session)) setIsFetchingBranches(false);
        }
      }
    },
    [captureSession, checkSyncModalBranch, isCurrentSession, state.githubToken, t, toast],
  );

  const confirmSyncUpstream = useCallback(async () => {
    const githubToken = useAppStore.getState().githubToken;
    if (!githubToken || !syncModal.forkId) return;
    const fork = useAppStore.getState().forks.find((item) => item.id === syncModal.forkId);
    if (!fork) return;
    const syncStartTime = Date.now();
    const requestSession = captureSession();
    setSyncModal((previous) => ({ ...previous, isOpen: false }));
    setSyncingForks((previous) => new Set(previous).add(fork.id));
    try {
      const result = await createGitHubApiService(githubToken).syncFork(
        syncModal.owner,
        syncModal.repo,
        syncModal.branch,
      );
      if (!isCurrentSession(requestSession)) return;
      logger.info('githubApi', 'Sync fork completed', {
        repo: fork.full_name,
        branch: syncModal.branch,
        mergeType: result.mergeType,
        durationMs: Date.now() - syncStartTime,
      });
      const defaultBranch = fork.default_branch || 'main';
      const isDefaultBranch = syncModal.branch === defaultBranch;
      const syncedSnapshot = isDefaultBranch
        ? stampSyncResult(createSyncedForkResult(forkSyncMapRef.current[fork.id]), defaultBranch)
        : null;
      const syncedBranchSnapshot = !isDefaultBranch
        ? stampSyncResult(
            createSyncedForkResult(forkBranchSyncMapRef.current[fork.id]?.[syncModal.branch]),
            syncModal.branch,
          )
        : null;
      if (syncedSnapshot) {
        setForkSyncMap((previous) => ({ ...previous, [fork.id]: syncedSnapshot }));
      }
      if (syncedBranchSnapshot) {
        setForkBranchSyncMap((previous) => ({
          ...previous,
          [fork.id]: {
            ...(previous[fork.id] ?? {}),
            [syncModal.branch]: syncedBranchSnapshot,
          },
        }));
      }
      useAppStore.setState((current) => {
        const readForks = new Set(current.readForks);
        readForks.add(fork.id);
        const updatedForks = current.forks.map((item) =>
          item.id === fork.id
            ? {
                ...item,
                has_unread: false,
                upstream_updated_at: isDefaultBranch
                  ? result.sourceUpdatedAt || item.upstream_updated_at
                  : item.upstream_updated_at,
              }
            : item,
        );
        let nextForks = syncedSnapshot
          ? applyForkSyncSnapshots(updatedForks, new Map([[fork.id, syncedSnapshot]]))
          : updatedForks;
        if (syncedBranchSnapshot) {
          nextForks = applyForkBranchSyncSnapshots(nextForks, [
            { forkId: fork.id, branch: syncModal.branch, snapshot: syncedBranchSnapshot },
          ]);
        }
        return {
          forks: nextForks,
          readForks,
        };
      });
      toast(
        isDefaultBranch
          ? result.mergeType === 'none'
            ? t('useForkTimelineActions.v1-is-already-up-to-date', { v1: fork.name })
            : t('useForkTimelineActions.v1-has-been-successfully-updated-from-upstream', {
                v1: fork.name,
              })
          : result.mergeType === 'none'
            ? t('services:forkTimeline.branch-already-up-to-date', {
                repo: fork.name,
                branch: syncModal.branch,
              })
            : t('services:forkTimeline.branch-updated-from-upstream', {
                repo: fork.name,
                branch: syncModal.branch,
              }),
        result.mergeType === 'none' ? 'info' : 'success',
      );
    } catch (error) {
      if (!isCurrentSession(requestSession)) return;
      console.error('Sync failed:', error);
      const rawCode = error instanceof Error ? error.message : '';
      logger.error('githubApi', 'Sync fork failed', {
        repo: fork.full_name,
        error,
        durationMs: Date.now() - syncStartTime,
      });
      const userMessage =
        rawCode === 'NOT_A_FORK'
          ? t('useForkTimelineActions.v1-is-not-a-fork-cannot-sync-upstream', { v1: fork.name })
          : rawCode === 'MERGE_CONFLICT'
            ? t('useForkTimelineActions.sync-failed-v1-has-merge-conflicts-with-upstream', {
                v1: fork.name,
              })
            : t('useForkTimelineActions.sync-failed-message', {
                message: formatUserFacingError(error),
              });
      toast(userMessage, 'error');
    } finally {
      if (isCurrentSession(requestSession)) {
        setSyncingForks((previous) => {
          const next = new Set(previous);
          next.delete(fork.id);
          return next;
        });
      }
    }
  }, [captureSession, formatUserFacingError, isCurrentSession, syncModal, t, toast]);

  const openBatchSync = useCallback(() => {
    setBatchSyncState(INITIAL_BATCH_SYNC_STATE);
    batchCancelRequestedRef.current = false;
    setIsBatchSyncOpen(true);
  }, []);

  const closeBatchSync = useCallback(() => {
    if (batchSyncState.isRunning) {
      batchCancelRequestedRef.current = true;
      batchSyncControllerRef.current?.abort();
      return;
    }
    setIsBatchSyncOpen(false);
    setBatchSyncState(INITIAL_BATCH_SYNC_STATE);
  }, [batchSyncState.isRunning]);

  const cancelSafeBatchSync = useCallback(() => {
    batchCancelRequestedRef.current = true;
    batchSyncControllerRef.current?.abort();
  }, []);

  const runSafeBatchSync = useCallback(
    async (rawTargets: Array<number | ForkBatchSyncTarget>) => {
      if (batchSyncInFlightIdRef.current !== null) return;

      const githubToken = useAppStore.getState().githubToken;
      if (!githubToken) {
        toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      if (rawTargets.length === 0) return;

      const requestSession = captureSession();
      const currentForks = useAppStore.getState().forks;
      const forkById = new Map(currentForks.map((fork) => [fork.id, fork]));
      const selectedEntries: Array<{ fork: ForkRepo; branch: string; isDefaultBranch: boolean }> =
        [];
      const seenKeys = new Set<string>();

      for (const entry of rawTargets) {
        const forkId = typeof entry === 'number' ? entry : entry.forkId;
        const fork = forkById.get(forkId);
        if (!fork) continue;
        const defaultBranch = fork.default_branch || 'main';
        const branch =
          typeof entry === 'number' ? defaultBranch : entry.branch?.trim() || defaultBranch;
        const key = `${fork.id}:${branch}`;
        if (seenKeys.has(key)) continue;
        const isDefaultBranch = branch === defaultBranch;
        const snapshot = isDefaultBranch
          ? forkSyncMapRef.current[fork.id]
          : forkBranchSyncMapRef.current[fork.id]?.[branch];
        if (!isSafeBatchSyncCandidate(fork, snapshot)) continue;
        seenKeys.add(key);
        selectedEntries.push({ fork, branch, isDefaultBranch });
      }

      if (selectedEntries.length === 0) return;

      const runId = ++nextBatchSyncRunIdRef.current;
      const controller = new AbortController();
      batchSyncInFlightIdRef.current = runId;
      batchSyncControllerRef.current = controller;
      batchCancelRequestedRef.current = false;

      const initialItems: ForkBatchSyncItemResult[] = selectedEntries.map(({ fork, branch }) => ({
        forkId: fork.id,
        fullName: fork.full_name,
        branch,
        status: 'pending',
      }));

      setBatchSyncState({
        isRunning: true,
        isCancelled: false,
        items: initialItems,
        completedCount: 0,
        totalCount: selectedEntries.length,
      });

      try {
        const api = createGitHubApiService(githubToken);
        const workingItems: ForkBatchSyncItemResult[] = initialItems.map((item) => ({ ...item }));
        let completedCount = 0;
        const pendingSyncedDefaultForks = new Map<
          number,
          { sourceUpdatedAt: string | null; branch: string }
        >();
        const pendingSyncedBranches: ForkBranchSnapshotUpdate[] = [];
        let completedSinceFlush = 0;

        const flushPendingBatchUpdates = () => {
          if (!isCurrentSession(requestSession)) {
            pendingSyncedDefaultForks.clear();
            pendingSyncedBranches.length = 0;
            completedSinceFlush = 0;
            return;
          }
          if (pendingSyncedDefaultForks.size > 0 || pendingSyncedBranches.length > 0) {
            const syncedSnapshot = new Map(pendingSyncedDefaultForks);
            const branchBatch = pendingSyncedBranches.splice(0, pendingSyncedBranches.length);
            pendingSyncedDefaultForks.clear();
            const snapshotsById = new Map<number, ForkSyncSnapshot>();
            syncedSnapshot.forEach((meta, forkId) => {
              snapshotsById.set(
                forkId,
                stampSyncResult(
                  createSyncedForkResult(forkSyncMapRef.current[forkId]),
                  meta.branch,
                ),
              );
            });
            if (snapshotsById.size > 0) {
              setForkSyncMap((previous) => {
                const next = { ...previous };
                snapshotsById.forEach((snapshot, forkId) => {
                  next[forkId] = snapshot;
                });
                return next;
              });
            }
            if (branchBatch.length > 0) {
              setForkBranchSyncMap((previous) => {
                const next = { ...previous };
                for (const update of branchBatch) {
                  next[update.forkId] = {
                    ...(next[update.forkId] ?? {}),
                    [update.branch]: update.snapshot,
                  };
                }
                return next;
              });
            }
            useAppStore.setState((current) => {
              const readForks = new Set(current.readForks);
              syncedSnapshot.forEach((_meta, forkId) => {
                readForks.add(forkId);
              });
              for (const update of branchBatch) {
                readForks.add(update.forkId);
              }
              const updatedForks = current.forks.map((item) => {
                const meta = syncedSnapshot.get(item.id);
                if (!meta) return item;
                return {
                  ...item,
                  has_unread: false,
                  upstream_updated_at: meta.sourceUpdatedAt || item.upstream_updated_at,
                };
              });
              let nextForks =
                snapshotsById.size > 0
                  ? applyForkSyncSnapshots(updatedForks, snapshotsById)
                  : updatedForks;
              if (branchBatch.length > 0) {
                nextForks = applyForkBranchSyncSnapshots(nextForks, branchBatch);
              }
              return {
                forks: nextForks,
                readForks,
              };
            });
          }
          completedSinceFlush = 0;
        };

        try {
          await mapPool(
            selectedEntries,
            async ({ fork, branch, isDefaultBranch }, index) => {
              if (
                !isCurrentSession(requestSession) ||
                batchCancelRequestedRef.current ||
                controller.signal.aborted
              ) {
                return;
              }

              const [owner, repo] = fork.full_name.split('/');

              workingItems[index] = { ...workingItems[index], status: 'syncing' };
              setBatchSyncState({
                isRunning: true,
                isCancelled: false,
                items: workingItems.map((item) => ({ ...item })),
                completedCount,
                totalCount: selectedEntries.length,
              });
              setSyncingForks((previous) => new Set(previous).add(fork.id));

              try {
                const result = await api.syncFork(owner, repo, branch, controller.signal);
                if (!isCurrentSession(requestSession)) return;

                if (isDefaultBranch) {
                  pendingSyncedDefaultForks.set(fork.id, {
                    sourceUpdatedAt: result.sourceUpdatedAt,
                    branch,
                  });
                } else {
                  pendingSyncedBranches.push({
                    forkId: fork.id,
                    branch,
                    snapshot: stampSyncResult(
                      createSyncedForkResult(forkBranchSyncMapRef.current[fork.id]?.[branch]),
                      branch,
                    ),
                  });
                }
                workingItems[index] = {
                  ...workingItems[index],
                  status: result.mergeType === 'none' ? 'up_to_date' : 'updated',
                };
                completedCount += 1;
                completedSinceFlush += 1;
              } catch (error) {
                if (!isCurrentSession(requestSession)) return;
                if (isAbortError(error)) {
                  batchCancelRequestedRef.current = true;
                  controller.abort();
                  workingItems[index] = { ...workingItems[index], status: 'cancelled' };
                  return;
                }
                const rawCode = error instanceof Error ? error.message : '';
                logger.error('githubApi', 'Batch sync fork failed', {
                  repo: fork.full_name,
                  branch,
                  error,
                });
                workingItems[index] = {
                  ...workingItems[index],
                  status: rawCode === 'MERGE_CONFLICT' ? 'conflict' : 'failed',
                  error: formatUserFacingError(error),
                };
                completedCount += 1;
                completedSinceFlush += 1;
              } finally {
                if (isCurrentSession(requestSession)) {
                  setSyncingForks((previous) => {
                    const next = new Set(previous);
                    next.delete(fork.id);
                    return next;
                  });
                }
              }

              if (completedSinceFlush >= FORK_SYNC_STATE_BATCH_SIZE) {
                flushPendingBatchUpdates();
              }

              if (isCurrentSession(requestSession) && !batchCancelRequestedRef.current) {
                setBatchSyncState({
                  isRunning: true,
                  isCancelled: false,
                  items: workingItems.map((item) => ({ ...item })),
                  completedCount,
                  totalCount: selectedEntries.length,
                });
              }
            },
            FORK_BATCH_SYNC_CONCURRENCY,
            controller.signal,
          );
        } catch (error) {
          if (!isAbortError(error, controller.signal)) {
            throw error;
          }
        }

        flushPendingBatchUpdates();

        if (!isCurrentSession(requestSession)) return;

        if (batchCancelRequestedRef.current || controller.signal.aborted) {
          for (let j = 0; j < workingItems.length; j += 1) {
            if (workingItems[j].status === 'pending' || workingItems[j].status === 'syncing') {
              workingItems[j] = { ...workingItems[j], status: 'cancelled' };
            }
          }
          setBatchSyncState({
            isRunning: false,
            isCancelled: true,
            items: workingItems.map((item) => ({ ...item })),
            completedCount,
            totalCount: selectedEntries.length,
          });
          toast(
            t('useForkTimelineActions.batch-sync-cancelled', {
              completed: completedCount,
              total: selectedEntries.length,
            }),
            'info',
          );
          return;
        }

        const updatedCount = workingItems.filter((item) => item.status === 'updated').length;
        const failedCount = workingItems.filter(
          (item) => item.status === 'failed' || item.status === 'conflict',
        ).length;
        setBatchSyncState({
          isRunning: false,
          isCancelled: false,
          items: workingItems.map((item) => ({ ...item })),
          completedCount,
          totalCount: selectedEntries.length,
        });
        toast(
          t('useForkTimelineActions.batch-sync-completed', {
            updated: updatedCount,
            total: selectedEntries.length,
            failed: failedCount,
          }),
          failedCount > 0 ? 'info' : 'success',
        );
      } finally {
        if (batchSyncControllerRef.current === controller) {
          batchSyncControllerRef.current = null;
        }
        if (batchSyncInFlightIdRef.current === runId) {
          batchSyncInFlightIdRef.current = null;
        }
      }
    },
    [captureSession, formatUserFacingError, isCurrentSession, t, toast],
  );

  const dismissWorkflowTriggerError = useCallback((forkId: number) => {
    setWorkflowTriggerErrors((previous) => {
      if (!(forkId in previous)) return previous;
      const next = { ...previous };
      delete next[forkId];
      return next;
    });
  }, []);

  const applyExternalSyncSnapshots = useCallback((updates: Map<number, ForkSyncSnapshot>) => {
    if (updates.size === 0) return;
    setForkSyncMap((previous) => {
      const next = { ...previous };
      updates.forEach((snapshot, id) => {
        next[id] = snapshot;
      });
      return next;
    });
  }, []);

  const applyExternalBranchSyncSnapshots = useCallback((updates: ForkBranchSnapshotUpdate[]) => {
    if (updates.length === 0) return;
    setForkBranchSyncMap((previous) => {
      const next = { ...previous };
      for (const update of updates) {
        next[update.forkId] = {
          ...(next[update.forkId] ?? {}),
          [update.branch]: update.snapshot,
        };
      }
      return next;
    });
  }, []);

  const toggleTrackedBranch = useCallback(
    (forkId: number, branch: string) => {
      const trimmed = branch.trim();
      if (!trimmed) return;
      const fork = useAppStore.getState().forks.find((item) => item.id === forkId);
      if (!fork) return;
      const defaultBranch = fork.default_branch || 'main';
      if (trimmed === defaultBranch) return;

      const currentTracked = getForkTrackedBranches(fork);
      const isCurrentlyTracked = currentTracked.includes(trimmed);
      if (!isCurrentlyTracked && currentTracked.length >= MAX_TRACKED_FORK_BRANCHES) {
        toast(
          t('releases:forkPinnedBranches.limit-reached', { max: MAX_TRACKED_FORK_BRANCHES }),
          'warning',
        );
        return;
      }

      const result = toggleForkTrackedBranch(useAppStore.getState().forks, forkId, trimmed);
      if (result.limitReached) {
        toast(
          t('releases:forkPinnedBranches.limit-reached', { max: MAX_TRACKED_FORK_BRANCHES }),
          'warning',
        );
        return;
      }

      useAppStore.setState({ forks: result.forks });
      toast(
        result.tracked
          ? t('releases:forkPinnedBranches.pinned-toast', { branch: trimmed })
          : t('releases:forkPinnedBranches.unpinned-toast', { branch: trimmed }),
        'info',
      );
    },
    [t, toast],
  );

  const cleanMergedPrBranch = useCallback(
    async (fork: ForkRepo, pr: UpstreamContributionPr) => {
      const githubToken = useAppStore.getState().githubToken;
      if (!githubToken) {
        toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      const defaultBranch = fork.default_branch || 'main';
      const branch = pr.headRefName.trim();
      if (!branch || branch === defaultBranch || pr.state !== 'MERGED') {
        toast(t('releases:forkUpstreamPrs.cannot-clean-default-branch'), 'error');
        return;
      }

      const confirmed = await confirm(
        t('releases:forkUpstreamPrs.clean-branch-confirm-title'),
        t('releases:forkUpstreamPrs.clean-branch-confirm-message', {
          branch,
          repo: fork.full_name,
          number: pr.number,
        }),
        {
          confirmText: t('releases:forkUpstreamPrs.clean-branch'),
          cancelText: t('releases:forkTimeline.cancel'),
          type: 'danger',
        },
      );
      if (!confirmed) return;

      const cleanKey = `${fork.id}:${branch}`;
      const requestSession = captureSession();
      setCleaningPrBranches((previous) => new Set(previous).add(cleanKey));
      try {
        const [owner, repo] = fork.full_name.split('/');
        const api = createGitHubApiService(githubToken);
        await api.deleteBranchRef(owner, repo, branch, { defaultBranch });
        if (!isCurrentSession(requestSession)) return;

        // Branch is gone, so the merge-base check downstream cannot confirm "merged";
        // keeping the PR listed would strand a forever-disabled "Clean branch" row.
        setUpstreamPrsMap((previous) => {
          const remaining = (previous[fork.id] ?? []).filter((item) => item.headRefName !== branch);
          const next = { ...previous };
          if (remaining.length > 0) next[fork.id] = remaining;
          else delete next[fork.id];
          return next;
        });
        setForkBranchSyncMap((previous) => {
          const branchMap = previous[fork.id];
          if (!branchMap || !(branch in branchMap)) return previous;
          const nextBranchMap = { ...branchMap };
          delete nextBranchMap[branch];
          const next = { ...previous };
          if (Object.keys(nextBranchMap).length > 0) {
            next[fork.id] = nextBranchMap;
          } else {
            delete next[fork.id];
          }
          return next;
        });
        useAppStore.setState((current) => ({
          forks: removeForkBranchRecord(current.forks, fork.id, branch),
        }));
        toast(t('releases:forkUpstreamPrs.clean-branch-success', { branch }), 'success');
      } catch (error) {
        if (!isCurrentSession(requestSession)) return;
        logger.error('githubApi', 'Failed to delete merged PR branch', {
          repo: fork.full_name,
          branch,
          error,
        });
        toast(
          t('releases:forkUpstreamPrs.clean-branch-failed', {
            branch,
            error: formatUserFacingError(error),
          }),
          'error',
        );
      } finally {
        if (isCurrentSession(requestSession)) {
          setCleaningPrBranches((previous) => {
            if (!previous.has(cleanKey)) return previous;
            const next = new Set(previous);
            next.delete(cleanKey);
            return next;
          });
        }
      }
    },
    [captureSession, confirm, formatUserFacingError, isCurrentSession, t, toast],
  );

  const handleRunWorkflow = useCallback(
    async (forkId: number, workflowPath: string, workflowName: string) => {
      const current = useAppStore.getState();
      if (!current.githubToken) {
        toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      const fork = current.forks.find((item) => item.id === forkId);
      if (!fork) return;
      const runKey = getWorkflowRunKey(forkId, workflowPath);
      if (runningWorkflowsRef.current.has(runKey)) return;

      const requestSession = captureSession();
      const branch = fork.default_branch || 'main';
      const startTime = Date.now();
      runningWorkflowsRef.current.add(runKey);
      setRunningWorkflows((previous) => new Set(previous).add(runKey));
      setWorkflowTriggerErrors((previous) => {
        if (!(forkId in previous)) return previous;
        const next = { ...previous };
        delete next[forkId];
        return next;
      });
      try {
        const [owner, repo] = fork.full_name.split('/');
        await createGitHubApiService(current.githubToken).triggerWorkflowRun(
          owner,
          repo,
          workflowPath,
          branch,
        );
        if (!isCurrentSession(requestSession)) return;
        logger.info('githubApi', 'Trigger workflow completed', {
          repo: fork.full_name,
          workflow: workflowName,
          branch,
          durationMs: Date.now() - startTime,
        });
        toast(
          t('useForkTimelineActions.triggered-workflow-workflowname-on-branch-branch', {
            workflowName: workflowName,
            branch: branch,
          }),
          'success',
        );
        await loadWorkflows(forkId);
      } catch (error) {
        if (!isCurrentSession(requestSession)) return;
        console.error('Failed to run workflow:', error);
        logger.error('githubApi', 'Trigger workflow failed', {
          repo: fork.full_name,
          workflow: workflowName,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startTime,
        });
        const parsed = parseWorkflowTriggerError(error);
        let userMessage: string;
        switch (parsed.kind) {
          case '403':
            userMessage = t('services:forkWorkflow.error-403');
            break;
          case '404':
            userMessage = t('services:forkWorkflow.error-404');
            break;
          case '422':
            userMessage = t('services:forkWorkflow.error-422');
            break;
          case '429':
            userMessage = t('services:forkWorkflow.error-429');
            break;
          default:
            userMessage = formatUserFacingError(error, {
              fallback: t('useForkTimelineActions.failed-to-run-workflow'),
            });
            break;
        }
        toast(userMessage, 'error');
        setWorkflowTriggerErrors((previous) => ({
          ...previous,
          [forkId]: {
            workflowName,
            workflowPath,
            message: userMessage,
            ...(parsed.status !== undefined ? { status: parsed.status } : {}),
          },
        }));
      } finally {
        if (isCurrentSession(requestSession)) {
          runningWorkflowsRef.current.delete(runKey);
          setRunningWorkflows((previous) => {
            if (!previous.has(runKey)) return previous;
            const next = new Set(previous);
            next.delete(runKey);
            return next;
          });
        }
      }
    },
    [captureSession, formatUserFacingError, isCurrentSession, loadWorkflows, t, toast],
  );

  const createSyncPr = useCallback(
    async (title: string, body: string): Promise<GitHubSyncPullRequestSummary | null> => {
      const githubToken = useAppStore.getState().githubToken;
      if (!githubToken || !syncModal.forkId) return null;
      const fork = useAppStore.getState().forks.find((item) => item.id === syncModal.forkId);
      if (!fork) return null;
      const syncResult =
        syncModal.branch === (fork.default_branch || 'main')
          ? forkSyncMapRef.current[fork.id]
          : forkBranchSyncMapRef.current[fork.id]?.[syncModal.branch];
      const parentFullName =
        fork.parent?.full_name || fork.source?.full_name || syncResult?.parentFullName;
      if (!parentFullName) {
        toast(t('releases:forkSyncPr.missing-upstream'), 'error');
        return null;
      }
      const [parentOwner] = parentFullName.split('/');
      const headRef = `${parentOwner}:${syncModal.branch}`;
      const requestSession = captureSession();
      setIsCreatingSyncPr(true);
      try {
        const api = createGitHubApiService(githubToken);
        const existing = await api.findOpenSyncPullRequest(
          syncModal.owner,
          syncModal.repo,
          parentOwner,
          syncModal.branch,
          syncModal.branch,
        );
        if (!isCurrentSession(requestSession)) return null;
        if (existing) {
          setExistingSyncPr(existing);
          setCreatedSyncPr(existing);
          toast(t('releases:forkSyncPr.existing-pr-reused', { number: existing.number }), 'info');
          return existing;
        }
        const pr = await api.createSyncPullRequest(syncModal.owner, syncModal.repo, {
          base: syncModal.branch,
          head: headRef,
          title: title.trim() || `Sync upstream ${parentFullName}:${syncModal.branch}`,
          body: body.trim(),
        });
        if (!isCurrentSession(requestSession)) return null;
        setCreatedSyncPr(pr);
        setExistingSyncPr(pr);
        toast(t('releases:forkSyncPr.created-success', { number: pr.number }), 'success');
        return pr;
      } catch (error) {
        if (!isCurrentSession(requestSession)) return null;
        logger.error('githubApi', 'Create fork sync PR failed', { repo: fork.full_name, error });
        toast(
          t('releases:forkSyncPr.create-failed', { error: formatUserFacingError(error) }),
          'error',
        );
        return null;
      } finally {
        if (isCurrentSession(requestSession)) {
          setIsCreatingSyncPr(false);
        }
      }
    },
    [captureSession, formatUserFacingError, isCurrentSession, syncModal, t, toast],
  );

  const openHygieneModal = useCallback(() => {
    setHygieneRunState(INITIAL_HYGIENE_RUN_STATE);
    setIsHygieneModalOpen(true);
  }, []);

  const closeHygieneModal = useCallback(() => {
    if (hygieneRunState.isRunning) {
      hygieneControllerRef.current?.abort();
      return;
    }
    setIsHygieneModalOpen(false);
    setHygieneRunState(INITIAL_HYGIENE_RUN_STATE);
  }, [hygieneRunState.isRunning]);

  const cancelHygieneCleanup = useCallback(() => {
    hygieneControllerRef.current?.abort();
  }, []);

  const runHygieneCleanup = useCallback(
    async (forkIds: number[], mode: ForkHygieneActionMode) => {
      const githubToken = useAppStore.getState().githubToken;
      if (!githubToken) {
        toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
        return;
      }
      if (forkIds.length === 0) return;

      const requestSession = captureSession();
      const currentForks = useAppStore.getState().forks;
      const forkById = new Map(currentForks.map((f) => [f.id, f]));
      const targets = forkIds
        .map((id) => forkById.get(id))
        .filter((f): f is ForkRepo => f !== undefined);
      if (targets.length === 0) return;

      hygieneControllerRef.current?.abort();
      const controller = new AbortController();
      hygieneControllerRef.current = controller;

      const workingItems: ForkHygieneItemResult[] = targets.map((fork) => ({
        forkId: fork.id,
        fullName: fork.full_name,
        status: 'pending',
      }));

      setHygieneRunState({
        isRunning: true,
        isCancelled: false,
        mode,
        items: workingItems.map((item) => ({ ...item })),
        completedCount: 0,
        totalCount: targets.length,
      });

      const api = createGitHubApiService(githubToken);
      let completedCount = 0;
      const succeededForkIds = new Set<number>();

      await runBulkPool(
        targets,
        async (fork, _idx, signal) => {
          const [owner, repo] = fork.full_name.split('/');
          if (mode === 'archive') {
            await api.archiveRepository(owner, repo, signal);
          } else {
            await api.deleteRepository(owner, repo, signal);
          }
        },
        {
          concurrency: DEFAULT_BULK_CONCURRENCY,
          signal: controller.signal,
          isActive: () => isCurrentSession(requestSession) && !controller.signal.aborted,
          onItemStart: (_fork, idx) => {
            workingItems[idx] = { ...workingItems[idx], status: 'running' };
          },
          onItemSuccess: (fork, idx) => {
            succeededForkIds.add(fork.id);
            workingItems[idx] = { ...workingItems[idx], status: 'success' };
            completedCount += 1;
          },
          onItemError: (fork, idx, error) => {
            const permissionMissing = error instanceof GitHubRepositoryPermissionError;
            logger.error('githubApi', 'Fork hygiene action failed', {
              repo: fork.full_name,
              mode,
              error,
            });
            workingItems[idx] = {
              ...workingItems[idx],
              status: 'failed',
              error: formatUserFacingError(error),
              permissionMissing,
            };
            completedCount += 1;
          },
          onItemCancelled: (_fork, idx) => {
            if (workingItems[idx].status === 'pending' || workingItems[idx].status === 'running') {
              workingItems[idx] = { ...workingItems[idx], status: 'cancelled' };
            }
          },
          onProgress: () => {
            if (hygieneControllerRef.current === controller && isCurrentSession(requestSession)) {
              setHygieneRunState({
                isRunning: true,
                isCancelled: false,
                mode,
                items: workingItems.map((item) => ({ ...item })),
                completedCount,
                totalCount: targets.length,
              });
            }
          },
        },
      );

      const isLatestRun = hygieneControllerRef.current === controller;
      if (isLatestRun) {
        hygieneControllerRef.current = null;
      }
      if (!isLatestRun || !isCurrentSession(requestSession)) return;

      if (succeededForkIds.size > 0) {
        if (mode === 'archive') {
          useAppStore.setState((current) => ({
            forks: current.forks.map((item) =>
              succeededForkIds.has(item.id) ? { ...item, archived: true } : item,
            ),
          }));
        } else {
          useAppStore.setState((current) => ({
            forks: current.forks.filter((item) => !succeededForkIds.has(item.id)),
          }));
        }
      }

      const wasCancelled = controller.signal.aborted;
      const successCount = workingItems.filter((item) => item.status === 'success').length;
      const failedCount = workingItems.filter((item) => item.status === 'failed').length;

      setHygieneRunState({
        isRunning: false,
        isCancelled: wasCancelled,
        mode,
        items: workingItems.map((item) => ({ ...item })),
        completedCount,
        totalCount: targets.length,
      });

      toast(
        t('releases:forkHygiene.cleanup-summary-toast', {
          success: successCount,
          failed: failedCount,
        }),
        failedCount > 0 ? 'info' : 'success',
      );
    },
    [captureSession, formatUserFacingError, isCurrentSession, t, toast],
  );

  return {
    ...state,
    organizations,
    isLoadingOrganizations,
    personalOwnerLogin,
    activeForkOwner,
    ownerForks,
    forkOwnerOptions,
    lastRefreshTime,
    expandedWorkflows,
    workflowsMap,
    workflowErrors,
    workflowTriggerErrors,
    loadingWorkflows,
    syncingForks,
    retryingForks,
    runningWorkflows,
    forkSyncMap,
    forkBranchSyncMap,
    upstreamPrsMap,
    cleaningPrBranches,
    applyExternalSyncSnapshots,
    applyExternalBranchSyncSnapshots,
    dismissWorkflowTriggerError,
    syncModal,
    setSyncModal,
    syncModalBranches,
    syncModalBranchCheck,
    isFetchingBranches,
    existingSyncPr,
    isCheckingSyncPr,
    isCreatingSyncPr,
    createdSyncPr,
    isBatchSyncOpen,
    batchSyncState,
    isHygieneModalOpen,
    hygieneRunState,
    t,
    loadForksForOwner,
    handleRefresh: () => loadForksForOwner(activeForkOwner),
    handleCancelRefresh,
    retryForkSyncCheck,
    handleForkOwnerChange,
    toggleWorkflows,
    retryLoadWorkflows,
    handleSyncUpstream,
    handleSyncModalBranchChange,
    toggleTrackedBranch,
    cleanMergedPrBranch,
    confirmSyncUpstream,
    createSyncPr,
    openBatchSync,
    closeBatchSync,
    runSafeBatchSync,
    cancelSafeBatchSync,
    openHygieneModal,
    closeHygieneModal,
    runHygieneCleanup,
    cancelHygieneCleanup,
    handleRunWorkflow,
  };
};

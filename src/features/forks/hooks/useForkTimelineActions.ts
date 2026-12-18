import { useT } from "../../../i18n/useT";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ForkRepo, GitHubOrganization, WorkflowDefinition } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { selectForkTimelineState } from '../../../store/selectors';
import type { GitHubApiService } from '../../../services/githubApi';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { logger } from '../../../services/logger';
import { useDialog } from '../../../hooks/useDialog';
import { useAuthSessionGeneration, type AuthSessionGeneration } from '../../../hooks/useAuthSessionGeneration';

interface SyncModalState {
  isOpen: boolean;
  forkId: number | null;
  owner: string;
  repo: string;
  branch: string;
  full_name: string;
}

export const FORK_SYNC_CHECK_CONCURRENCY = 5;
export const FORK_SYNC_STATE_BATCH_SIZE = 10;

const isSameGitHubLogin = (left?: string | null, right?: string | null): boolean =>
  Boolean(left && right && left.toLowerCase() === right.toLowerCase());

const matchesOwnerLogins = (login: string, owners: Iterable<string>): boolean =>
  [...owners].some(owner => isSameGitHubLogin(login, owner));

/** Owns ForkTimeline's remote GitHub workflows while the view remains presentational. */
export const useForkTimelineActions = () => {
  const state = useAppStore(useShallow(selectForkTimelineState));
  const { setForkIsRefreshing } = state;
  const { toast } = useDialog();
  const [organizations, setOrganizations] = useState<GitHubOrganization[]>([]);
  const [isLoadingOrganizations, setIsLoadingOrganizations] = useState(false);
  const personalOwnerLogin = state.user?.login || '';
  const [selectedForkOwner, setSelectedForkOwner] = useState(personalOwnerLogin);
  const [lastRefreshTime, setLastRefreshTime] = useState<string | null>(null);
  const [expandedWorkflows, setExpandedWorkflows] = useState<Set<number>>(new Set());
  const [workflowsMap, setWorkflowsMap] = useState<Record<number, WorkflowDefinition[]>>({});
  const [loadingWorkflows, setLoadingWorkflows] = useState<Set<number>>(new Set());
  const workflowLoadInFlightRef = useRef<Map<number, AuthSessionGeneration>>(new Map());
  const refreshRequestRef = useRef<{ id: number; session: AuthSessionGeneration; abortController: AbortController } | null>(null);
  const refreshRequestIdRef = useRef(0);
  const branchRequestRef = useRef<{ id: number; forkId: number; session: AuthSessionGeneration } | null>(null);
  const branchRequestIdRef = useRef(0);
  const [syncingForks, setSyncingForks] = useState<Set<number>>(new Set());
  const [runningWorkflows, setRunningWorkflows] = useState<Set<number>>(new Set());
  const [needsSyncMap, setNeedsSyncMap] = useState<Record<number, boolean>>({});
  const [loadedForkOwners, setLoadedForkOwners] = useState<Set<string>>(new Set());
  const [syncModal, setSyncModal] = useState<SyncModalState>({
    isOpen: false, forkId: null, owner: '', repo: '', branch: 'main', full_name: '',
  });
  const [syncModalBranches, setSyncModalBranches] = useState<string[]>([]);
  const [isFetchingBranches, setIsFetchingBranches] = useState(false);
  const t = useT('common');
  const activeForkOwner = selectedForkOwner || personalOwnerLogin;

  useEffect(() => {
    setSelectedForkOwner(personalOwnerLogin);
    setLoadedForkOwners(new Set());
  }, [personalOwnerLogin]);

  const authSessionIdentity = `${state.githubToken ?? ''}\u0000${state.user?.id ?? ''}`;
  const { captureSession, isCurrentSession } = useAuthSessionGeneration(authSessionIdentity);
  useEffect(() => {
    if (refreshRequestRef.current && !isCurrentSession(refreshRequestRef.current.session)) {
      refreshRequestRef.current.abortController.abort();
      refreshRequestRef.current = null;
      setForkIsRefreshing(false);
    }
    if (branchRequestRef.current && !isCurrentSession(branchRequestRef.current.session)) {
      branchRequestRef.current = null;
      setIsFetchingBranches(false);
      setSyncModalBranches([]);
    }
    setSyncingForks(new Set());
  }, [authSessionIdentity, isCurrentSession, setForkIsRefreshing]);

  useEffect(() => () => {
    refreshRequestRef.current?.abortController.abort();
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
          toast(t('useForkTimelineActions.failed-to-load-organizations-please-check-github'), 'error');
        }
      } finally {
        if (!isCancelled) setIsLoadingOrganizations(false);
      }
    };
    void loadOrganizations();
    return () => { isCancelled = true; };
  }, [state.githubToken, state.language, personalOwnerLogin, toast, t]);

  const ownerForks = useMemo(() => activeForkOwner
    ? state.forks.filter(fork => fork.fork === true && isSameGitHubLogin(fork.owner.login, activeForkOwner))
    : [], [state.forks, activeForkOwner]);
  const forkOwnerOptions = useMemo(() => {
    const options = new Map<string, { id: string; login: string; isPersonal: boolean }>();
    if (personalOwnerLogin) options.set(personalOwnerLogin, { id: `user-${personalOwnerLogin}`, login: personalOwnerLogin, isPersonal: true });
    organizations.forEach(org => options.set(org.login, { id: `org-${org.id}`, login: org.login, isPersonal: false }));
    state.forks.forEach(fork => {
      if (fork.fork && !isSameGitHubLogin(fork.owner.login, personalOwnerLogin) && !options.has(fork.owner.login)) {
        options.set(fork.owner.login, { id: `cached-${fork.owner.login}`, login: fork.owner.login, isPersonal: false });
      }
    });
    return Array.from(options.values());
  }, [state.forks, organizations, personalOwnerLogin]);

  const loadWorkflows = useCallback(async (forkId: number) => {
    const requestSession = captureSession();
    const fork = useAppStore.getState().forks.find(item => item.id === forkId);
    const githubToken = useAppStore.getState().githubToken;
    if (!fork || !githubToken || workflowLoadInFlightRef.current.get(forkId)?.generation === requestSession.generation) return;
    workflowLoadInFlightRef.current.set(forkId, requestSession);
    setLoadingWorkflows(previous => new Set(previous).add(forkId));
    try {
      const [owner, repo] = fork.full_name.split('/');
      const workflows = await createGitHubApiService(githubToken).getRepositoryWorkflows(owner, repo);
      if (!isCurrentSession(requestSession)) return;
      setWorkflowsMap(previous => ({ ...previous, [forkId]: workflows }));
    } catch (error) {
      if (!isCurrentSession(requestSession)) return;
      console.error('Failed to load workflows:', error);
    } finally {
      const isLatestRequest = workflowLoadInFlightRef.current.get(forkId)?.generation === requestSession.generation;
      if (isLatestRequest) workflowLoadInFlightRef.current.delete(forkId);
      if (isLatestRequest && isCurrentSession(requestSession)) {
        setLoadingWorkflows(previous => {
          const next = new Set(previous);
          next.delete(forkId);
          return next;
        });
      }
    }
  }, [captureSession, isCurrentSession]);

  const loadForksForOwner = useCallback(async (ownerLogin: string) => {
    if (!state.githubToken) {
      toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
      return;
    }
    if (!ownerLogin) {
      toast(t('useForkTimelineActions.fork-owner-not-found-please-login-again'), 'error');
      return;
    }
    const requestSession = captureSession();
    refreshRequestRef.current?.abortController.abort();
    const abortController = new AbortController();
    const refreshRequest = { id: ++refreshRequestIdRef.current, session: requestSession, abortController };
    refreshRequestRef.current = refreshRequest;
    const isCurrentRefresh = () => (
      isCurrentSession(requestSession)
      && refreshRequestRef.current?.id === refreshRequest.id
      && !abortController.signal.aborted
    );
    const startTime = Date.now();
    state.setForkIsRefreshing(true);
    try {
      const api = createGitHubApiService(state.githubToken);
      const isPersonalOwner = isSameGitHubLogin(ownerLogin, personalOwnerLogin);
      const fetchedForks = isPersonalOwner ? await api.getUserForks() : await api.getOrganizationForks(ownerLogin);
      if (!isCurrentRefresh()) return;
      let resolvedOwnerLogin = ownerLogin;
      let refreshedUser: Awaited<ReturnType<GitHubApiService['getCurrentUser']>> | null = null;
      if (isPersonalOwner) {
        const matchingFork = fetchedForks.find(fork => fork.fork === true && isSameGitHubLogin(fork.owner.login, ownerLogin));
        if (matchingFork) {
          resolvedOwnerLogin = matchingFork.owner.login;
        } else {
          refreshedUser = await api.getCurrentUser();
          if (!isCurrentRefresh()) return;
          if (refreshedUser.login) resolvedOwnerLogin = refreshedUser.login;
        }
        if (!isSameGitHubLogin(resolvedOwnerLogin, ownerLogin)) {
          setSelectedForkOwner(resolvedOwnerLogin);
        }
      }
      const newForks = fetchedForks.filter(fork => fork.fork === true && isSameGitHubLogin(fork.owner.login, resolvedOwnerLogin));
      const replacedOwnerLogins = new Set([ownerLogin, resolvedOwnerLogin]);
      logger.info('githubApi', 'Refresh forks completed', { owner: resolvedOwnerLogin, forkCount: newForks.length, durationMs: Date.now() - startTime });
      let updatedForks: ForkRepo[] = [];
      let newCount = 0;
      useAppStore.setState(current => {
        const existingForkMap = new Map(current.forks.map(fork => [fork.id, fork]));
        const nextReadForks = new Set(current.readForks);
        newCount = newForks.filter(fork => !existingForkMap.has(fork.id)).length;
        updatedForks = newForks.map(newFork => {
          const existing = existingForkMap.get(newFork.id);
          if (!existing) return { ...newFork, has_unread: false, upstream_updated_at: newFork.source?.updated_at };
          const preservedParent = newFork.parent ?? existing.parent;
          const previousTime = existing.upstream_updated_at;
          const currentTime = newFork.source?.updated_at;
          const hasNewUpdates = !!previousTime && !!currentTime && new Date(currentTime) > new Date(previousTime);
          if (hasNewUpdates) {
            nextReadForks.delete(newFork.id);
            return {
              ...newFork,
              ...(preservedParent ? { parent: preservedParent } : {}),
              has_unread: existing.has_unread,
              upstream_updated_at: currentTime,
            };
          }
          return {
            ...newFork,
            ...(preservedParent ? { parent: preservedParent } : {}),
            has_unread: existing.has_unread,
            upstream_updated_at: existing.upstream_updated_at || currentTime,
          };
        });
        return {
          forks: [
            ...current.forks.filter(fork => fork.fork !== true || !matchesOwnerLogins(fork.owner.login, replacedOwnerLogins)),
            ...updatedForks,
          ],
          readForks: nextReadForks,
        };
      });
      setLoadedForkOwners(previous => {
        const next = new Set(previous);
        replacedOwnerLogins.forEach(login => next.add(login));
        return next;
      });
      setLastRefreshTime(new Date().toISOString());

      const forksToCheck = updatedForks.filter(fork => fork.fork);
      const pendingNeedsSync = new Map<number, boolean | undefined>();
      const pendingParentPatches = new Map<number, NonNullable<ForkRepo['parent']>>();
      let completedSinceFlush = 0;

      const flushPendingBatch = () => {
        if (!isCurrentRefresh()) {
          pendingNeedsSync.clear();
          pendingParentPatches.clear();
          completedSinceFlush = 0;
          return;
        }
        if (pendingNeedsSync.size > 0) {
          const needsSyncEntries = Array.from(pendingNeedsSync.entries());
          pendingNeedsSync.clear();
          setNeedsSyncMap(previous => {
            const next = { ...previous };
            for (const [forkId, needsSync] of needsSyncEntries) {
              if (needsSync === undefined) delete next[forkId];
              else next[forkId] = needsSync;
            }
            return next;
          });
        }
        if (pendingParentPatches.size > 0) {
          const parentPatches = new Map(pendingParentPatches);
          pendingParentPatches.clear();
          useAppStore.setState(current => ({
            forks: current.forks.map(item => {
              const patch = parentPatches.get(item.id);
              return patch ? { ...item, parent: patch } : item;
            }),
          }));
        }
        completedSinceFlush = 0;
      };

      let nextIndex = 0;
      const workerCount = Math.min(FORK_SYNC_CHECK_CONCURRENCY, forksToCheck.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          if (!isCurrentRefresh()) break;
          const currentIndex = nextIndex++;
          if (currentIndex >= forksToCheck.length) break;
          const fork = forksToCheck[currentIndex];
          const [owner, repo] = fork.full_name.split('/');
          try {
            const result = await api.checkForkSyncNeeded(
              owner,
              repo,
              fork.default_branch || 'main',
              fork.parent?.full_name || fork.source?.full_name,
              abortController.signal,
            );
            if (!isCurrentRefresh()) return;
            pendingNeedsSync.set(fork.id, result.needsSync);
            if (result.parentFullName && result.parentHtmlUrl && !fork.parent && !fork.source) {
              pendingParentPatches.set(fork.id, {
                id: 0,
                full_name: result.parentFullName,
                name: result.parentFullName.split('/')[1],
                html_url: result.parentHtmlUrl,
              });
            }
          } catch {
            if (!isCurrentRefresh()) return;
            pendingNeedsSync.set(fork.id, undefined);
          }
          completedSinceFlush += 1;
          if (completedSinceFlush >= FORK_SYNC_STATE_BATCH_SIZE) {
            flushPendingBatch();
          }
        }
      });

      await Promise.all(workers);
      flushPendingBatch();
      if (!isCurrentRefresh()) return;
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
      toast(newCount > 0 ? t('useForkTimelineActions.refresh-completed-found-newcount-new-forks', { newCount: newCount }) : t('useForkTimelineActions.refresh-completed'), newCount > 0 ? 'success' : 'info');
    } catch (error) {
      if (!isCurrentRefresh()) return;
      console.error('Fork refresh failed:', error);
      logger.error('githubApi', 'Refresh forks failed', { owner: ownerLogin, error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - startTime });
      toast(t('useForkTimelineActions.fork-refresh-failed-please-check-your-network-co'), 'error');
    } finally {
      if (refreshRequestRef.current?.id === refreshRequest.id) {
        refreshRequestRef.current = null;
        state.setForkIsRefreshing(false);
      }
    }
  }, [captureSession, isCurrentSession, state, personalOwnerLogin, t, toast]);

  const handleForkOwnerChange = useCallback((ownerLogin: string) => {
    setSelectedForkOwner(ownerLogin);
    const hasCachedOwnerForks = useAppStore.getState().forks.some(fork => fork.fork === true && isSameGitHubLogin(fork.owner.login, ownerLogin));
    if (!hasCachedOwnerForks && !loadedForkOwners.has(ownerLogin)) void loadForksForOwner(ownerLogin);
  }, [loadedForkOwners, loadForksForOwner]);

  const toggleWorkflows = useCallback((forkId: number) => {
    const isExpanding = !expandedWorkflows.has(forkId);
    const nextExpandedWorkflows = new Set(expandedWorkflows);
    if (isExpanding) nextExpandedWorkflows.add(forkId);
    else nextExpandedWorkflows.delete(forkId);
    setExpandedWorkflows(nextExpandedWorkflows);

    if (isExpanding && !workflowsMap[forkId]) {
      void loadWorkflows(forkId);
    }
  }, [expandedWorkflows, workflowsMap, loadWorkflows]);

  const handleSyncUpstream = useCallback(async (fork: ForkRepo) => {
    if (!state.githubToken) {
      toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
      return;
    }
    const request = {
      id: ++branchRequestIdRef.current,
      forkId: fork.id,
      session: captureSession(),
    };
    branchRequestRef.current = request;
    const isCurrentBranchRequest = () => branchRequestRef.current?.id === request.id
      && branchRequestRef.current.forkId === request.forkId
      && isCurrentSession(request.session);
    const defaultBranch = fork.default_branch || 'main';
    const [owner, repo] = fork.full_name.split('/');
    setSyncModal({ isOpen: true, forkId: fork.id, owner, repo, branch: defaultBranch, full_name: fork.full_name });
    setSyncModalBranches([]);
    setIsFetchingBranches(true);
    try {
      const branches = await createGitHubApiService(state.githubToken).getBranches(owner, repo);
      if (!isCurrentBranchRequest()) return;
      setSyncModalBranches(branches);
      if (branches.length > 0 && !branches.includes(defaultBranch)) setSyncModal(previous => ({ ...previous, branch: branches[0] }));
    } catch (error) {
      if (!isCurrentBranchRequest()) return;
      logger.error('githubApi', 'Failed to load fork branches for upstream sync', { repo: fork.full_name, error: error instanceof Error ? error.message : String(error) });
      setSyncModal(previous => ({ ...previous, isOpen: false, forkId: null }));
      setSyncModalBranches([]);
      toast(t('useForkTimelineActions.failed-to-load-branches-please-check-your-networ'), 'error');
    } finally {
      if (branchRequestRef.current?.id === request.id) {
        branchRequestRef.current = null;
        if (isCurrentSession(request.session)) setIsFetchingBranches(false);
      }
    }
  }, [captureSession, isCurrentSession, state.githubToken, t, toast]);

  const confirmSyncUpstream = useCallback(async () => {
    const githubToken = useAppStore.getState().githubToken;
    if (!githubToken || !syncModal.forkId) return;
    const fork = useAppStore.getState().forks.find(item => item.id === syncModal.forkId);
    if (!fork) return;
    const syncStartTime = Date.now();
    const requestSession = captureSession();
    setSyncModal(previous => ({ ...previous, isOpen: false }));
    setSyncingForks(previous => new Set(previous).add(fork.id));
    try {
      const result = await createGitHubApiService(githubToken).syncFork(syncModal.owner, syncModal.repo, syncModal.branch);
      if (!isCurrentSession(requestSession)) return;
      logger.info('githubApi', 'Sync fork completed', { repo: fork.full_name, mergeType: result.mergeType, durationMs: Date.now() - syncStartTime });
      useAppStore.setState(current => {
        const readForks = new Set(current.readForks);
        readForks.add(fork.id);
        return {
          forks: current.forks.map(item => item.id === fork.id ? {
            ...item,
            has_unread: false,
            upstream_updated_at: result.sourceUpdatedAt || item.upstream_updated_at,
          } : item),
          readForks,
        };
      });
      setNeedsSyncMap(previous => ({ ...previous, [fork.id]: false }));
      toast(result.mergeType === 'none' ? t('useForkTimelineActions.v1-is-already-up-to-date', { v1: fork.name }) : t('useForkTimelineActions.v1-has-been-successfully-updated-from-upstream', { v1: fork.name }), result.mergeType === 'none' ? 'info' : 'success');
    } catch (error) {
      if (!isCurrentSession(requestSession)) return;
      console.error('Sync failed:', error);
      const message = error instanceof Error ? error.message : String(error);
      logger.error('githubApi', 'Sync fork failed', { repo: fork.full_name, error: message, durationMs: Date.now() - syncStartTime });
      const userMessage = message === 'NOT_A_FORK'
        ? t('useForkTimelineActions.v1-is-not-a-fork-cannot-sync-upstream', { v1: fork.name })
        : message === 'MERGE_CONFLICT'
          ? t('useForkTimelineActions.sync-failed-v1-has-merge-conflicts-with-upstream', { v1: fork.name })
          : t('useForkTimelineActions.sync-failed-message', { message: message });
      toast(userMessage, 'error');
    } finally {
      if (isCurrentSession(requestSession)) {
        setSyncingForks(previous => { const next = new Set(previous); next.delete(fork.id); return next; });
      }
    }
  }, [captureSession, isCurrentSession, syncModal, t, toast]);

  const handleRunWorkflow = useCallback(async (forkId: number, workflowPath: string, workflowName: string) => {
    const current = useAppStore.getState();
    if (!current.githubToken) {
      toast(t('useForkTimelineActions.github-token-not-found-please-login-again'), 'error');
      return;
    }
    const fork = current.forks.find(item => item.id === forkId);
    if (!fork) return;
    const branch = fork.default_branch || 'main';
    const startTime = Date.now();
    setRunningWorkflows(previous => new Set(previous).add(forkId));
    try {
      const [owner, repo] = fork.full_name.split('/');
      await createGitHubApiService(current.githubToken).triggerWorkflowRun(owner, repo, workflowPath, branch);
      logger.info('githubApi', 'Trigger workflow completed', { repo: fork.full_name, workflow: workflowName, branch, durationMs: Date.now() - startTime });
      toast(t('useForkTimelineActions.triggered-workflow-workflowname-on-branch-branch', { workflowName: workflowName, branch: branch }), 'success');
      await loadWorkflows(forkId);
    } catch (error) {
      console.error('Failed to run workflow:', error);
      logger.error('githubApi', 'Trigger workflow failed', { repo: fork.full_name, workflow: workflowName, error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - startTime });
      toast(t('useForkTimelineActions.failed-to-run-workflow'), 'error');
    } finally {
      setRunningWorkflows(previous => { const next = new Set(previous); next.delete(forkId); return next; });
    }
  }, [loadWorkflows, t, toast]);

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
    loadingWorkflows,
    syncingForks,
    runningWorkflows,
    needsSyncMap,
    syncModal,
    setSyncModal,
    syncModalBranches,
    isFetchingBranches,
    t,
    loadForksForOwner,
    handleRefresh: () => loadForksForOwner(activeForkOwner),
    handleForkOwnerChange,
    toggleWorkflows,
    handleSyncUpstream,
    confirmSyncUpstream,
    handleRunWorkflow,
  };
};

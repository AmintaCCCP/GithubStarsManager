import { logger } from '../../services/logger';
import { resetSyncHashes } from '../../services/autoSync';
import type { AppStoreSlice } from '../types';
import {
  accountIdKey,
  applyAccountWorkspace,
  captureAccountWorkspace,
  switchAccountWorkspace,
} from '../helpers/accountWorkspace';
import {
  clearAuthMirror,
  clearPendingBackendSecret,
  readPendingBackendSecret,
  writeAuthMirror,
  writeSessionBackendSecret,
} from '../persistence/authStorage';
import {
  ACTIVE_PROFILE_ID,
  clearPendingSeed,
  syncActiveProfileMetadata,
} from '../../services/profileStorage';
import { githubStatusStore } from '../../hooks/githubStatusStore';
import {
  INITIAL_VECTOR_INDEXING_STATE,
  vectorIndexingJobController,
} from '../../hooks/vectorIndexingJobController';

export const createAuthSlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    'setUser' | 'setGitHubToken' | 'setBackendApiSecret' | 'logout'
  >
> = (set, get) => ({
  setUser: (user) => {
    logger.info('store.setUser', 'Setting user', { hasUser: !!user, userId: user?.id ?? null });
    const current = get();
    const previousAccountId = accountIdKey(current.user);
    const nextAccountId = accountIdKey(user);
    if (user && nextAccountId) {
      const switched = switchAccountWorkspace(current, previousAccountId, nextAccountId);
      const accountChanged = previousAccountId !== nextAccountId;
      set({
        user,
        isAuthenticated: true,
        accountWorkspaces: switched.accountWorkspaces,
        ...(switched.workspace ?? {}),
        ...(accountChanged
          ? {
              aiBatchReviewOpen: false,
              aiBatchUndoHistory: [],
              localRuleUndoSnapshot: null,
              searchMatchReasons: {},
              activeSmartViewId: null,
            }
          : {}),
      });
    } else {
      set({ user, isAuthenticated: !!user });
    }
    const { githubToken, backendApiSecret } = get();
    const pendingBackendApiSecret = readPendingBackendSecret();
    writeAuthMirror({
      user,
      githubToken,
      backendApiSecret,
      ...(pendingBackendApiSecret ? { pendingBackendApiSecret } : {}),
    });
    if (user) {
      syncActiveProfileMetadata({ user });
    }
  },
  setGitHubToken: (token) => {
    logger.info('store.setGitHubToken', 'Setting GitHub token', { hasToken: !!token });
    set({ githubToken: token });
    const { user, backendApiSecret } = get();
    const pendingBackendApiSecret = readPendingBackendSecret();
    writeAuthMirror({
      user,
      githubToken: token,
      backendApiSecret,
      ...(pendingBackendApiSecret ? { pendingBackendApiSecret } : {}),
    });
  },
  setBackendApiSecret: (backendApiSecret) => {
    writeSessionBackendSecret(backendApiSecret);
    set({ backendApiSecret });
    const { user, githubToken } = get();
    writeAuthMirror({ user, githubToken, backendApiSecret });
  },
  logout: () => {
    // Credential teardown only. Snapshot the GitHub-id workspace first, then
    // park the live lists so the login screen cannot inherit another account.
    const current = get();
    const accountId = accountIdKey(current.user);
    const accountWorkspaces = accountId
      ? { ...current.accountWorkspaces, [accountId]: captureAccountWorkspace(current) }
      : current.accountWorkspaces;
    clearAuthMirror();
    clearPendingBackendSecret();
    writeSessionBackendSecret(null);
    // A logout must not leave a seed behind: a later boot would silently
    // re-authenticate the account the user just signed out of.
    clearPendingSeed(ACTIVE_PROFILE_ID);
    // Reset sync fingerprints so the next force sync (e.g. backend
    // login restore) applies every shard even if the backend data has
    // not changed since this session.
    resetSyncHashes();
    githubStatusStore.resetSession();
    vectorIndexingJobController.abortSilentlyAndReset();
    set({
      user: null,
      githubToken: null,
      backendApiSecret: null,
      isAuthenticated: false,
      accountWorkspaces,
      vectorIndexingState: { ...INITIAL_VECTOR_INDEXING_STATE },
      aiBatchReviewOpen: false,
      aiBatchUndoHistory: [],
      localRuleUndoSnapshot: null,
      searchMatchReasons: {},
      activeSmartViewId: null,
      ...applyAccountWorkspace(undefined),
    });
  },
});

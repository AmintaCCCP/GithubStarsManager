import { backend, type CategoryEditConflictItem } from './backendAdapter';
import { useAppStore } from '../store/useAppStore';
import { mergeRepositoriesPreservingLocalMetadata, stripLocalRepositoryFields } from '../utils/repositoryMerge';
import { normalizeAssetFilters } from '../utils/assetFilters';
import { createGitHubApiService } from './githubApiFactory';
import { logger } from './logger';
import {
  findConflictingVectorProfile,
  findConflictingWebdavProfile,
  notifyProfileConflict,
} from './profileStorage';
import type { Repository } from '../types';

function buildProfileMeta(
  user: { login?: string; name?: string | null; avatar_url?: string } | null | undefined,
): Record<string, string> | undefined {
  if (!user || !user.login) return undefined;
  return {
    login: user.login,
    ...(user.name ? { name: user.name } : {}),
    ...(user.avatar_url ? { avatarUrl: user.avatar_url } : {}),
  };
}

// Prevent sync loops: when we pull data FROM backend and update store,
// the store subscription would trigger a push TO backend. This flag blocks that.
let _isSyncingFromBackend = false;
let _isSyncingFromBackendActive = false;

// Track store subscription for cleanup on restart
let _storeUnsubscribe: (() => void) | null = null;

// Prevent overlapping pushes to backend
let _isPushingToBackend = false;
let _pushPromise: Promise<boolean> | null = null;
// Serialized single-slice config repairs, awaited by full pushes for ordering.
let _configRepairQueue: Promise<void> = Promise.resolve();
let _configRepairsPending = 0;
// Queue a push if one is requested while a pull is in-flight
let _hasPendingPush = false;
// Track unsynced local edits so backend polling does not overwrite them.
let _hasPendingLocalChanges = false;

// Debounce timer for push-to-backend
let _debounceTimer: ReturnType<typeof setTimeout> | null = null;

// Polling timer for pull-from-backend
let _pollTimer: ReturnType<typeof setInterval> | null = null;

// Polling interval in milliseconds
const POLL_INTERVAL = 5000;

type ConfigSlice = 'ai' | 'embedding' | 'vectorSearch';

/**
 * Persist only one config slice. A full push would also send slices whose reads
 * failed in this cycle (e.g. an empty AI list), deleting them remotely.
 *
 * Ordered against full pushes: repairs are queued, each waits for an in-flight
 * push, and `syncToBackend` waits for the queue, so an older repair can never
 * land after a newer full push. The config is read after that wait, and the
 * Vector fingerprint is only adopted when the store still holds what was sent.
 */
function repairConfigSlice(slice: ConfigSlice): void {
  const run = async (): Promise<void> => {
    if (_pushPromise) await _pushPromise;
    const state = useAppStore.getState();
    try {
      if (slice === 'ai') {
        await backend.syncAIConfigs(state.aiConfigs);
      } else if (slice === 'embedding') {
        await backend.syncEmbeddingConfigs(state.embeddingConfigs);
      } else {
        await backend.syncVectorSearchConfig(state.vectorSearchConfig);
        const fingerprint = vectorSearchFingerprint(state.vectorSearchConfig);
        if (vectorSearchFingerprint(useAppStore.getState().vectorSearchConfig) === fingerprint) {
          _lastHash.vectorSearch = fingerprint;
        }
      }
    } catch (err) {
      logger.warn('sync.pushToBackend', `Config repair push failed (${slice})`, err);
    } finally {
      _configRepairsPending--;
    }
  };
  _configRepairsPending++;
  _configRepairQueue = _configRepairQueue.then(run, run);
}

// Last known backend data fingerprints — skip store update if unchanged
const _lastHash = {
  repos: '',
  releases: '',
  ai: '',
  webdav: '',
  embedding: '',
  vectorSearch: '',
  settings: '',
};

export interface SyncFromBackendResult {
  /** Whether the repositories slice is confirmed in sync with the backend. */
  repositoriesSynced: boolean;
  /** Whether any store slice was updated during this pull. */
  applied: boolean;
  /** Reason why repositories were not synced when repositoriesSynced is false. */
  reason?: 'unavailable' | 'busy' | 'pending_local_changes' | 'push_failed' | 'error';
}

// Track the current sync-from-backend promise so force sync can wait
let _syncPromise: Promise<SyncFromBackendResult> | null = null;

/**
 * Wait for any current syncFromBackend pull to finish.
 */
export async function waitForInFlightSync(): Promise<void> {
  while (_syncPromise) {
    try {
      await _syncPromise;
    } catch {
      // swallow error so waiting callers continue
    }
  }
}

// Drain and clean up any in-flight sync before switching backend URL
if (typeof backend.registerBeforeInitHook === 'function') {
  backend.registerBeforeInitHook(async () => {
    await waitForInFlightSync();
    _hasPendingPush = false;
    _hasPendingLocalChanges = false;
    if (_debounceTimer) {
      clearTimeout(_debounceTimer);
      _debounceTimer = null;
    }
  });
}

/**
 * Reset all sync fingerprints. Must be called on logout so that the next
 * force sync (e.g. backend login restore) applies every shard regardless of
 * whether the backend data has changed since the last session.
 */
export function resetSyncHashes(): void {
  _lastHash.repos = '';
  _lastHash.releases = '';
  _lastHash.ai = '';
  _lastHash.webdav = '';
  _lastHash.embedding = '';
  _lastHash.vectorSearch = '';
  _lastHash.settings = '';
}

function quickHash(data: unknown): string {
  return JSON.stringify(data);
}

function areStringArraysEqual(a?: string[], b?: string[]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function isCategoryEditConflictError(err: unknown): err is {
  status?: number;
  statusCode?: number;
  code?: string;
  conflicts: CategoryEditConflictItem[];
} {
  if (!err || typeof err !== 'object') return false;
  const record = err as Record<string, unknown>;
  const status = record.status ?? record.statusCode;
  return (
    status === 409
    && record.code === 'CATEGORY_EDIT_CONFLICT'
    && Array.isArray(record.conflicts)
    && record.conflicts.length > 0
  );
}

function applyCategoryConflictResolution(
  repo: Repository,
  conflict: CategoryEditConflictItem,
): Repository {
  if (repo.category_edited_at) {
    return repo;
  }
  const nextCustomCategory = conflict.server_custom_category ?? undefined;
  const categoryChanged = nextCustomCategory !== repo.custom_category;
  return {
    ...repo,
    custom_category: nextCustomCategory,
    category_locked: Boolean(conflict.server_category_locked),
    category_edited_at: conflict.server_category_edited_at ?? null,
    ...(categoryChanged ? { vector_indexed_at: undefined, vector_indexed_license: undefined } : {}),
  };
}

function reconcileConflictedRepositoriesInStore(
  conflictById: Map<number, CategoryEditConflictItem>,
): void {
  const currentRepositories = useAppStore.getState().repositories;
  let storeChanged = false;
  const updatedStoreRepositories = currentRepositories.map((repo) => {
    const conflict = conflictById.get(repo.id);
    if (!conflict || repo.category_edited_at) return repo;
    storeChanged = true;
    return applyCategoryConflictResolution(repo, conflict);
  });
  if (!storeChanged) return;

  const previousSyncingFlag = _isSyncingFromBackend;
  _isSyncingFromBackend = true;
  try {
    useAppStore.getState().setRepositories(updatedStoreRepositories);
  } finally {
    _isSyncingFromBackend = previousSyncingFlag;
  }
}

async function pushRepositoriesWithConflictReconciliation(
  repositories: Repository[],
  options?: { isFullSync?: boolean },
): Promise<Repository[]> {
  const sync = (payload: Repository[]) => (
    options ? backend.syncRepositories(payload, options) : backend.syncRepositories(payload)
  );
  try {
    await sync(repositories);
    return repositories;
  } catch (err) {
    if (!isCategoryEditConflictError(err)) {
      throw err;
    }

    const conflictById = new Map<number, CategoryEditConflictItem>();
    for (const conflict of err.conflicts) {
      conflictById.set(conflict.id, conflict);
    }

    const reconciledSnapshot = repositories.map((repo) => {
      const conflict = conflictById.get(repo.id);
      return conflict ? applyCategoryConflictResolution(repo, conflict) : repo;
    });

    reconcileConflictedRepositoriesInStore(conflictById);

    // Bounded max 1 retry per push using the reconciled snapshot (no pullFromBackend).
    await sync(reconciledSnapshot);
    return reconciledSnapshot;
  }
}

/**
 * The repository endpoint does not round-trip client-only fields. Keep them
 * out of sync fingerprints while still sending the unchanged store value.
 * Uses the same field set as stripLocalRepositoryFields so the pull and push
 * fingerprints always project the identical shape (Issue #304 loop-breaker).
 */
export function repositoryPayloadHash(repositories: Repository[]): string {
  return quickHash(stripLocalRepositoryFields(repositories));
}

/** Canonical fingerprint for the vector search config.
 *
 * The backend GET payload and the store config have different key sets/order
 * (backend adds authTokenStatus/status/lastSyncAt, the store always carries
 * embeddingFormatVersion). A naive quickHash over each raw side therefore never
 * matches, which kept the poll→push loop running forever. Fingerprinting only the
 * shared, meaningful fields makes both sides converge after one round-trip.
 */
export function vectorSearchFingerprint(config: unknown): string {
  const c = (config ?? {}) as Record<string, unknown>;
  return quickHash({
    enabled: !!c.enabled,
    workerUrl: c.workerUrl ?? '',
    authToken: c.authToken ?? '',
    embeddingConfigId: c.embeddingConfigId ?? '',
    indexMode: c.indexMode ?? 'readme',
    readmeMaxChars: c.readmeMaxChars ?? 6000,
    searchThreshold: c.searchThreshold ?? 0.35,
    searchTopK: c.searchTopK ?? 30,
    enableHyDE: c.enableHyDE ?? true,
    enableReranking: c.enableReranking ?? true,
    embeddingFormatVersion: c.embeddingFormatVersion ?? null,
  });
}

/**
 * Decide whether a fresh/empty backend must NOT overwrite a locally configured
 * vector search. Mirrors the repositories bootstrap guard: on the first-ever sync
 * in this session, an empty backend (nothing stored) must not wipe a working local
 * config — otherwise the local worker/embedding setup is lost and the follow-up
 * push then persists the wiped (empty) config to the backend. When true, the
 * caller keeps the local config and pushes it up instead.
 */
export function shouldPreserveLocalVectorSearch(
  backendConfig: unknown,
  localConfig: unknown,
  isFirstSync: boolean
): boolean {
  if (!isFirstSync) return false;
  const b = (backendConfig ?? {}) as Record<string, unknown>;
  const l = (localConfig ?? {}) as Record<string, unknown>;
  const backendEmpty = !b.enabled && !b.workerUrl && !b.embeddingConfigId;
  const localConfigured = !!(l.enabled || l.workerUrl || l.embeddingConfigId);
  return backendEmpty && localConfigured;
}

/**
 * True when the backend's stored vector-search authToken is unusable (empty or
 * failed to decrypt) but the local client has a working token to preserve. The
 * caller must then queue a repair push: during a pull the store subscription is
 * suppressed, so without it the preserved token would never reach the backend,
 * the stored fingerprint (with the local token) would never match the backend's
 * empty token, and the poll→push loop would run forever.
 */
export function shouldQueueVectorSearchRepairPush(backendConfig: unknown, localConfig: unknown): boolean {
  const b = (backendConfig ?? {}) as Record<string, unknown>;
  const l = (localConfig ?? {}) as Record<string, unknown>;
  const backendTokenUnusable = b.authTokenStatus === 'decrypt_failed' || !b.authToken;
  return backendTokenUnusable && !!l.authToken;
}

function setRepositorySyncVisualState(isSyncing: boolean): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('gsm:repository-sync-visual-state', { detail: { isSyncing } }));
}

let _isRestoringAuth = false;

/**
 * Cross-browser/device session recovery (Issue #259).
 *
 * Only runs on a genuine bootstrap: no local session AND the client already
 * holds the backend API_SECRET (so it can authenticate). It NEVER overwrites an
 * existing local session — existing users' credentials and data are untouched.
 *
 * Bootstrap guard: the caller must have configured backendApiSecret once in
 * this browser (BackendPanel). With that, the backend hands back the GitHub
 * token it stores, and we re-validate it against the GitHub API before logging in.
 */
export async function tryRestoreAuthFromBackend(): Promise<boolean> {
  if (!backend.isAvailable || _isRestoringAuth) return false;

  const state = useAppStore.getState();

  // Never clobber an existing session (single-account safety guard).
  if (state.user && state.githubToken) return false;

  // Without an authenticated backend we have nothing to restore from, unless
  // the server explicitly advertises ALLOW_INSECURE_NO_AUTH (authRequired === false).
  if (backend.authRequired !== false && !state.backendApiSecret) return false;

  _isRestoringAuth = true;
  try {
    const restored = await backend.restoreAuth();
    if (!restored?.github_token) return false;

    // Re-check right before applying: the user may have logged in meanwhile.
    const latest = useAppStore.getState();
    if (latest.user || latest.githubToken) return false;

    // 直连校验待恢复的 token 本身再采纳其身份；走代理时服务端用的是库里
    // 当前 token，校验的就不是即将写入本地的这份凭据了。
    const githubApi = createGitHubApiService(restored.github_token, { direct: true });
    const user = await githubApi.getCurrentUser();

    useAppStore.getState().setGitHubToken(restored.github_token);
    useAppStore.getState().setUser(user);
    logger.info('sync.restoreAuth', 'Restored session from backend', { login: user.login });
    return true;
  } catch (err) {
    logger.warn('sync.restoreAuth', 'Failed to restore session from backend', { error: err instanceof Error ? err.message : String(err) });
    return false;
  } finally {
    _isRestoringAuth = false;
  }
}

/**
 * Repair the backend copy of an already authenticated local GitHub token.
 *
 * Lists GraphQL requests use the backend proxy, which reads the encrypted token
 * from backend settings instead of receiving the frontend token. Existing local
 * sessions can therefore have a working token while the backend copy is absent
 * (for example, when the backend was enabled after login or a previous settings
 * sync failed). Keep this repair separate from session restoration so it never
 * overwrites the local account with backend auth data.
 */
const LOCAL_TOKEN_SYNC_TIMEOUT_MS = 5000;

export async function syncLocalGitHubTokenToBackend(
  timeoutMs = LOCAL_TOKEN_SYNC_TIMEOUT_MS,
): Promise<boolean> {
  if (!backend.isAvailable) return false;

  const { githubToken, user } = useAppStore.getState();
  if (!githubToken) return false;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const profileMeta = buildProfileMeta(user);
    const payload: Record<string, unknown> = { github_token: githubToken };
    if (profileMeta) {
      payload.profile_meta = profileMeta;
    }
    await backend.syncSettings(payload, controller.signal);
    logger.info('sync.githubToken', 'Synchronized local GitHub token to backend');
    return true;
  } catch (err) {
    logger.warn('sync.githubToken', 'Failed to synchronize local GitHub token to backend', {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Pull all data from backend and update local store.
 * Backend-first strategy: backend data overwrites local data.
 * Silent: errors logged to console only.
 */
export async function syncFromBackend(
  options: { force?: boolean; waitForInFlight?: boolean; flushPendingFirst?: boolean } = {},
): Promise<SyncFromBackendResult> {
  if (!backend.isAvailable) {
    return { repositoriesSynced: false, applied: false, reason: 'unavailable' };
  }
  if (options.waitForInFlight && !options.force) {
    while (_isSyncingFromBackendActive || _pushPromise) {
      if (!_syncPromise && !_pushPromise) break;
      if (_syncPromise) {
        await waitForInFlightSync();
      }
      if (_pushPromise) {
        try {
          await _pushPromise;
        } catch {
          // Pending local changes will be surfaced below without clobbering edits.
        }
      }
    }
  }
  if (!options.force && (_isSyncingFromBackendActive || _isPushingToBackend)) {
    return { repositoriesSynced: false, applied: false, reason: 'busy' };
  }
  if (!options.force && (_hasPendingLocalChanges || _debounceTimer)) {
    if (!options.flushPendingFirst) {
      return { repositoriesSynced: false, applied: false, reason: 'pending_local_changes' };
    }
    if (_debounceTimer) {
      clearTimeout(_debounceTimer);
      _debounceTimer = null;
    }
    _hasPendingLocalChanges = true;
    const pushed = await syncToBackend();
    if (!pushed) {
      return { repositoriesSynced: false, applied: false, reason: 'push_failed' };
    }
    if (_isSyncingFromBackendActive || _isPushingToBackend) {
      return { repositoriesSynced: false, applied: false, reason: 'busy' };
    }
    if (_hasPendingLocalChanges || _debounceTimer) {
      return { repositoriesSynced: false, applied: false, reason: 'pending_local_changes' };
    }
  }
  if (options.force) {
    if (_debounceTimer) {
      clearTimeout(_debounceTimer);
      _debounceTimer = null;
    }
    _hasPendingLocalChanges = false;
    _hasPendingPush = false;
    // Wait for any in-flight pull to finish before starting a forced one,
    // so the old pull's results are fully committed and we don't race.
    await waitForInFlightSync();
    // Reset fingerprints so every shard is applied regardless of prior hash.
    resetSyncHashes();
  }
  if (_isSyncingFromBackendActive) {
    return { repositoriesSynced: false, applied: false, reason: 'busy' };
  }

  _isSyncingFromBackendActive = true;

  const doSync = async (): Promise<SyncFromBackendResult> => {
  const startTime = Date.now();
  try {
    const repositoriesBeforeFetch = useAppStore.getState().repositories;
    const [reposResult, releasesResult, aiResult, webdavResult, embeddingResult, vectorSearchResult, settingsResult] = await Promise.allSettled([
      backend.fetchRepositories(),
      backend.fetchReleases(),
      backend.fetchAIConfigs(),
      backend.fetchWebDAVConfigs(),
      backend.fetchEmbeddingConfigs(),
      backend.fetchVectorSearchConfig(),
      backend.fetchSettings(),
    ]);

    // Local edits made during the fetch must be pushed before applying the
    // stale snapshot. The fetched repositories still matter: the queued full
    // push would otherwise delete remotely arrived repositories missing from
    // its request, so merge those into the store first. A fetched repository
    // counts as arrived only when it was absent before the pull started —
    // otherwise it was deleted locally during the fetch and must stay
    // deleted — and is still absent from the store now.
    if (_hasPendingLocalChanges) {
      if (reposResult.status === 'fulfilled') {
        const repositoriesNow = useAppStore.getState().repositories;
        const knownBeforeFetch = new Set(repositoriesBeforeFetch.map(repo => repo.id));
        const knownNow = new Set(repositoriesNow.map(repo => repo.id));
        const arrivedRemotely = reposResult.value.repositories.filter(repo =>
          !knownBeforeFetch.has(repo.id) && !knownNow.has(repo.id)
        );
        if (arrivedRemotely.length > 0) {
          useAppStore.getState().setRepositories([...repositoriesNow, ...arrivedRemotely]);
        }
        // A completed fetch — an empty list included — proves the store is
        // complete against the server, so its queued push is safe to drain.
        _hasPendingPush = true;
      }
      // A failed repositories fetch leaves the remote state unknown: the pull
      // must not trigger a push of an unverified list, which would delete
      // remotely arrived repositories. Pending local edits still sync through
      // their own change-driven push once the backend is reachable.
      return { repositoriesSynced: false, applied: false, reason: 'pending_local_changes' };
    }

    const changed = {
      repos: false, releases: false, ai: false, webdav: false,
      embedding: false, vectorSearch: false, settings: false,
    };

    // Compute hashes for each slice — only mark changed if hash differs
    const hashes: Record<string, string> = {};
    if (reposResult.status === 'fulfilled') {
      const hash = repositoryPayloadHash(reposResult.value.repositories);
      if (options.force || hash !== _lastHash.repos) {
        hashes.repos = hash;
        changed.repos = true;
      }
    }

    if (releasesResult.status === 'fulfilled') {
      const hash = quickHash(releasesResult.value.releases);
      if (options.force || hash !== _lastHash.releases) {
        hashes.releases = hash;
        changed.releases = true;
      }
    }

    if (aiResult.status === 'fulfilled') {
      const hash = quickHash(aiResult.value);
      if (options.force || hash !== _lastHash.ai) {
        hashes.ai = hash;
        changed.ai = true;
      }
    }

    if (webdavResult.status === 'fulfilled') {
      const hash = quickHash(webdavResult.value);
      if (options.force || hash !== _lastHash.webdav) {
        hashes.webdav = hash;
        changed.webdav = true;
      }
    }

    if (embeddingResult.status === 'fulfilled') {
      const hash = quickHash(embeddingResult.value);
      if (options.force || hash !== _lastHash.embedding) {
        hashes.embedding = hash;
        changed.embedding = true;
      }
    }

    if (vectorSearchResult.status === 'fulfilled') {
      const hash = vectorSearchFingerprint(vectorSearchResult.value);
      if (options.force || hash !== _lastHash.vectorSearch) {
        changed.vectorSearch = true;
      }
    }

    if (settingsResult.status === 'fulfilled') {
      const hash = quickHash(settingsResult.value);
      if (options.force || hash !== _lastHash.settings) {
        hashes.settings = hash;
        changed.settings = true;
      }
    }

    // Only update store if backend data actually changed
    if (!Object.values(changed).some(Boolean)) {
      _isSyncingFromBackendActive = false;
      return reposResult.status === 'fulfilled'
        ? { repositoriesSynced: true, applied: false }
        : { repositoriesSynced: false, applied: false, reason: 'error' };
    }

    _isSyncingFromBackend = true;
    if (changed.repos || changed.releases) {
      setRepositorySyncVisualState(true);
    }
    const state = useAppStore.getState();

    const reposFetched = reposResult.status === 'fulfilled';
    let repositoriesSynced = reposFetched;
    let applied = false;

    // Update store then commit hash — hash only changes if setter succeeds
    if (changed.repos && reposResult.status === 'fulfilled') {
      const backendRepos = reposResult.value.repositories;
      const localRepos = state.repositories;
      // Empty backend payloads never wipe local analysis during background
      // polling. A forced login restore must apply the backend copy, including
      // an empty list, because the user explicitly asked to restore from it.
      if (!options.force && backendRepos.length === 0 && localRepos.length > 0) {
        _hasPendingPush = true;
        repositoriesSynced = false;
      } else {
        const localById = new Map(localRepos.map((repo) => [repo.id, repo]));
        const backendById = new Map(backendRepos.map((repo) => [repo.id, repo]));
        const merged = options.force
          ? backendRepos
          : mergeRepositoriesPreservingLocalMetadata(backendRepos, localRepos).map((repo) => {
            const localRepo = localById.get(repo.id);
            const backendRepo = backendById.get(repo.id);
            if (!localRepo || !backendRepo) return repo;

            let nextRepo = repo;
            const backendAnalyzedAt = Date.parse(backendRepo.analyzed_at ?? '') || 0;
            const localAnalyzedAt = Date.parse(localRepo.analyzed_at ?? '') || 0;
            if (backendAnalyzedAt > localAnalyzedAt) {
              const isLocalCategoryProtected = Boolean(
                localRepo.category_edited_at
                || localRepo.category_locked
                || localRepo.custom_category === ''
              );
              nextRepo = {
                ...repo,
                ai_summary: backendRepo.ai_summary,
                ai_tags: backendRepo.ai_tags,
                ai_platforms: backendRepo.ai_platforms,
                analyzed_at: backendRepo.analyzed_at,
                analysis_failed: backendRepo.analysis_failed,
                analysis_error: backendRepo.analysis_failed ? repo.analysis_error : undefined,
                ...(isLocalCategoryProtected ? {} : { custom_category: backendRepo.custom_category }),
              };
            }

            const indexedFieldsChanged = (
              (nextRepo.ai_summary ?? '') !== (localRepo.ai_summary ?? '')
              || !areStringArraysEqual(nextRepo.ai_tags, localRepo.ai_tags)
              || !areStringArraysEqual(nextRepo.ai_platforms, localRepo.ai_platforms)
              || nextRepo.custom_category !== localRepo.custom_category
              || (nextRepo.analyzed_at ?? '') !== (localRepo.analyzed_at ?? '')
              || Boolean(nextRepo.analysis_failed) !== Boolean(localRepo.analysis_failed)
            );
            if (indexedFieldsChanged) {
              return {
                ...nextRepo,
                vector_indexed_at: undefined,
                vector_indexed_license: undefined,
              };
            }
            if (nextRepo.vector_indexed_license === undefined && localRepo.vector_indexed_license !== undefined) {
              return {
                ...nextRepo,
                vector_indexed_license: localRepo.vector_indexed_license,
              };
            }
            return nextRepo;
          });
        state.setRepositories(merged, options.force ? { allowEmpty: true } : undefined);
        // Commit the RAW backend hash, not the merged one. The merge preserves
        // local-only metadata (e.g. vector_indexed_at) the backend never stores,
        // so hashing `merged` here made the next poll's backend hash differ
        // forever — re-applying setRepositories every poll cycle.
        _lastHash.repos = hashes.repos;
        applied = true;
      }
    }
    if (changed.releases && releasesResult.status === 'fulfilled') {
      const backendReleases = releasesResult.value.releases;
      if (!options.force && backendReleases.length === 0 && state.releases.length > 0) {
        if (reposFetched) {
          _hasPendingPush = true;
        }
      } else {
        state.setReleases(backendReleases, options.force ? { allowEmpty: true } : undefined);
        _lastHash.releases = hashes.releases;
        applied = true;
      }
    }
    if (changed.ai && aiResult.status === 'fulfilled') {
      // Filter out configs with decrypt_failed status — preserve local apiKey values
      // to prevent backend decryption failures from overwriting valid local data.
      const backendConfigs = aiResult.value;
      const localConfigs = state.aiConfigs;
      if (!options.force && _lastHash.ai === '' && backendConfigs.length === 0 && localConfigs.length > 0) {
        logger.info('sync.pullFromBackend', 'Preserving local AI configs on empty backend bootstrap', {
          localCount: localConfigs.length,
        });
        // Push only this slice: a full push would also send slices whose reads
        // failed in this cycle (e.g. an empty embedding list), deleting them remotely.
        if (reposFetched) {
          repairConfigSlice('ai');
        }
      } else {
        const mergedConfigs = backendConfigs.map(bc => {
          if (bc.apiKeyStatus === 'decrypt_failed' || !bc.apiKey) {
            const local = localConfigs.find(lc => lc.id === bc.id);
            if (local && local.apiKey) {
              logger.warn('sync.decryptFailed', `Backend decrypt_failed for AI config "${bc.name}", preserving local apiKey`);
              return { ...bc, apiKey: local.apiKey, apiKeyStatus: 'ok' as const };
            }
          }
          return bc;
        });
        state.setAIConfigs(mergedConfigs);
        // Store raw backend hash so change detection compares against the same payload.
        // Using mergedConfigs would cause a mismatch and re-trigger on every poll.
        _lastHash.ai = hashes.ai;
      }
    }
    if (changed.webdav && webdavResult.status === 'fulfilled') {
      // Filter out configs with decrypt_failed status — preserve local password values
      // to prevent backend decryption failures from overwriting valid local data.
      const backendConfigs = webdavResult.value;
      const localConfigs = state.webdavConfigs;
      const mergedConfigs = backendConfigs.map(bc => {
        if (bc.passwordStatus === 'decrypt_failed' || !bc.password) {
          const local = localConfigs.find(lc => lc.id === bc.id);
          if (local && local.password) {
            logger.warn('sync.decryptFailed', `Backend decrypt_failed for WebDAV config "${bc.name}", preserving local password`);
            return { ...bc, password: local.password, passwordStatus: 'ok' as const };
          }
        }
        return bc;
      });
      // Never persist a target another profile already uses: keep this profile's
      // own config for the same id, otherwise drop the conflicting item entirely.
      const acceptedConfigs: typeof mergedConfigs = [];
      for (const cfg of mergedConfigs) {
        const conflict = findConflictingWebdavProfile(cfg.url, cfg.path);
        if (conflict) {
          const conflictingProfile = conflict.login || conflict.id;
          logger.warn('sync.profileConflict', `Pulled WebDAV config "${cfg.name}" conflicts with profile ${conflictingProfile}`);
          notifyProfileConflict({ kind: 'webdav', conflictingProfile });
          const local = localConfigs.find(lc => lc.id === cfg.id);
          if (local) acceptedConfigs.push(local);
          continue;
        }
        acceptedConfigs.push(cfg);
      }
      state.setWebDAVConfigs(acceptedConfigs);
      // Store raw backend hash for consistent change detection
      _lastHash.webdav = hashes.webdav;
    }
    if (changed.embedding && embeddingResult.status === 'fulfilled') {
      const backendConfigs = embeddingResult.value;
      const localConfigs = state.embeddingConfigs;
      if (!options.force && _lastHash.embedding === '' && backendConfigs.length === 0 && localConfigs.length > 0) {
        logger.info('sync.pullFromBackend', 'Preserving local embedding configs on empty backend bootstrap', {
          localCount: localConfigs.length,
        });
        // Push only this slice: a full push would also send slices whose reads
        // failed in this cycle (e.g. an empty AI list), deleting them remotely.
        if (reposFetched) {
          repairConfigSlice('embedding');
        }
      } else {
        const mergedConfigs = backendConfigs.map(bc => {
          if (bc.apiKeyStatus === 'decrypt_failed' || !bc.apiKey) {
            const local = localConfigs.find(lc => lc.id === bc.id);
            if (local && local.apiKey) {
              logger.warn('sync.decryptFailed', `Backend decrypt_failed for embedding config "${bc.name}", preserving local apiKey`);
              return { ...bc, apiKey: local.apiKey, apiKeyStatus: 'ok' as const };
            }
          }
          return bc;
        });
        state.setEmbeddingConfigs(mergedConfigs);
        _lastHash.embedding = hashes.embedding;
      }
    }
    if (changed.vectorSearch && vectorSearchResult.status === 'fulfilled') {
      const backendConfig = vectorSearchResult.value;
      const localConfig = state.vectorSearchConfig;
      // Bootstrap guard (mirrors repositories): a fresh/empty backend must not
      // wipe a locally-configured vector search — keep local and push it up.
      if (shouldPreserveLocalVectorSearch(backendConfig, localConfig, _lastHash.vectorSearch === '')) {
        if (reposFetched) {
          repairConfigSlice('vectorSearch');
        }
      } else {
        let needsRepairPush = false;
        // Preserve local authToken if backend returned empty or decrypt_failed,
        // and repair the backend with it. Without the push the preserved token
        // stays local-only and the poll loop keeps re-detecting the fingerprint
        // mismatch.
        if (shouldQueueVectorSearchRepairPush(backendConfig, localConfig)) {
          logger.warn('sync.decryptFailed', 'Backend decrypt_failed for vector search authToken, preserving local value');
          backendConfig.authToken = localConfig.authToken;
          needsRepairPush = true;
        }
        const vectorConflict = backendConfig.workerUrl
          ? findConflictingVectorProfile(backendConfig.workerUrl)
          : null;
        if (vectorConflict) {
          const conflictingProfile = vectorConflict.login || vectorConflict.id;
          logger.warn('sync.profileConflict', `Pulled Vector Search Worker URL conflicts with profile ${conflictingProfile}`);
          notifyProfileConflict({ kind: 'vector', conflictingProfile });
          // Keep the local config: applying a Worker URL another profile owns would
          // route this profile's searches and index writes into a shared index.
          needsRepairPush = true;
        } else {
          state.setVectorSearchConfig(backendConfig);
          // Fingerprint the effective store config (after merge/normalization) so it
          // matches the push fingerprint in syncToBackend(); hashing the raw backend
          // payload instead would leave the two sides forever unequal.
          _lastHash.vectorSearch = vectorSearchFingerprint(useAppStore.getState().vectorSearchConfig);
        }
        // Repair only after the merged config is in the store, so we push what the
        // profile actually accepted (e.g. backend workerUrl + preserved token).
        if (needsRepairPush && reposFetched) {
          repairConfigSlice('vectorSearch');
        }
      }
    }
    // Sync active selections from settings
    if (changed.settings && settingsResult.status === 'fulfilled') {
      const settings = settingsResult.value;
      if (typeof settings.activeAIConfig === 'string' || settings.activeAIConfig === null) {
        state.setActiveAIConfig(settings.activeAIConfig as string | null);
      }
      if (typeof settings.activeWebDAVConfig === 'string' || settings.activeWebDAVConfig === null) {
        const nextActive = settings.activeWebDAVConfig as string | null;
        // Validate against the configs actually kept in the store: a settings pull
        // that arrives later than the WebDAV list must not resurrect an id that a
        // previous pull filtered out as conflicting.
        const knownWebdavIds = new Set(useAppStore.getState().webdavConfigs.map((cfg) => cfg.id));
        state.setActiveWebDAVConfig(nextActive && !knownWebdavIds.has(nextActive) ? null : nextActive);
      }
      if (typeof settings.activeEmbeddingConfig === 'string' || settings.activeEmbeddingConfig === null) {
        state.setActiveEmbeddingConfig(settings.activeEmbeddingConfig as string | null);
      }
      if (Array.isArray(settings.hiddenDefaultCategoryIds)) {
        const nextHiddenIds = settings.hiddenDefaultCategoryIds.filter((id): id is string => typeof id === 'string');
        const currentHiddenIds = state.hiddenDefaultCategoryIds || [];
        for (const id of currentHiddenIds) {
          if (!nextHiddenIds.includes(id)) {
            state.showDefaultCategory(id);
          }
        }
        for (const id of nextHiddenIds) {
          if (!currentHiddenIds.includes(id)) {
            state.hideDefaultCategory(id);
          }
        }
      }
      if (Array.isArray(settings.categoryOrder)) {
        useAppStore.setState({ categoryOrder: settings.categoryOrder.filter((id: unknown): id is string => typeof id === 'string') });
      }
      if (Array.isArray(settings.customCategories)) {
        useAppStore.setState({ customCategories: settings.customCategories });
      }
      if (Array.isArray(settings.assetFilters)) {
        useAppStore.setState({ assetFilters: normalizeAssetFilters(settings.assetFilters) });
      }
      if (
        settings.defaultCategoryOverrides !== null
        && typeof settings.defaultCategoryOverrides === 'object'
        && !Array.isArray(settings.defaultCategoryOverrides)
      ) {
        useAppStore.setState({
          defaultCategoryOverrides: settings.defaultCategoryOverrides as typeof state.defaultCategoryOverrides,
        });
      }
      if (settings.releaseSourceSettings && typeof settings.releaseSourceSettings === 'object') {
        state.setReleaseSourceSettings(settings.releaseSourceSettings as typeof state.releaseSourceSettings);
      }
      if (typeof settings.collapsedSidebarCategoryCount === 'number' && settings.collapsedSidebarCategoryCount >= 1) {
        useAppStore.setState({ collapsedSidebarCategoryCount: settings.collapsedSidebarCategoryCount });
      }
      _lastHash.settings = hashes.settings;
    }

    logger.info('sync.pullFromBackend', 'Synced from backend (data changed)', { ...changed, durationMs: Date.now() - startTime });
    return repositoriesSynced
      ? { repositoriesSynced: true, applied: applied || changed.ai || changed.webdav || changed.embedding || changed.vectorSearch || changed.settings }
      : { repositoriesSynced: false, applied: applied || changed.ai || changed.webdav || changed.embedding || changed.vectorSearch || changed.settings, reason: 'error' };
  } catch (err) {
    logger.errorFromError('sync.pullFromBackend', 'Failed to sync from backend', err, { durationMs: Date.now() - startTime });
    return { repositoriesSynced: false, applied: false, reason: 'error' };
  } finally {
    setRepositorySyncVisualState(false);
    _isSyncingFromBackend = false;
    _isSyncingFromBackendActive = false;
    // Drain pending push that was queued during pull
    if (_hasPendingPush) {
      _hasPendingPush = false;
      void syncToBackend();
    }
  }
  }; // end doSync

  const currentPromise = doSync();
  _syncPromise = currentPromise;
  try {
    return await currentPromise;
  } finally {
    if (_syncPromise === currentPromise) {
      _syncPromise = null;
    }
  }
}

/**
 * Push current local state to backend.
 * Silent: errors are logged and reported as false, not thrown.
 * Queued callers wait for a push containing the latest local state.
 */
export async function syncToBackend(): Promise<boolean> {
  if (!backend.isAvailable) return true;
  // Let in-flight single-slice repairs land first; a full push that overtook one
  // could otherwise be overwritten by the older repair. The count check keeps
  // the no-repair path synchronous decidable (a bare await would defer the push
  // start and swallow edits made right after the call).
  if (_configRepairsPending > 0) await _configRepairQueue;
  if (_isSyncingFromBackendActive) {
    _hasPendingPush = true;
    await waitForInFlightSync();
    return syncToBackend();
  }
  if (_pushPromise) {
    _hasPendingPush = true;
    return _pushPromise;
  }

  const pushLatest = async (): Promise<boolean> => {
    let succeeded = await pushToBackend();
    // Requests and edits arriving after the snapshot need a fresh push.
    // Failed writes stay pending for retry without an automatic retry loop.
    while (_hasPendingPush || (succeeded && _hasPendingLocalChanges)) {
      succeeded = await pushToBackend();
    }
    return succeeded;
  };
  const currentPromise = pushLatest();
  _pushPromise = currentPromise;
  try {
    return await currentPromise;
  } finally {
    if (_pushPromise === currentPromise) _pushPromise = null;
  }
}

/**
 * Push one snapshot of the current store slices to the backend.
 * Reports per-slice write failures through the returned flag instead of
 * throwing; local edits made while the snapshot is in flight stay pending
 * for the next push.
 */
async function pushToBackend(): Promise<boolean> {
  _isPushingToBackend = true;
  _hasPendingPush = false;
  _hasPendingLocalChanges = false;
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  setRepositorySyncVisualState(true);
  const pushStartTime = Date.now();
  try {
    const state = useAppStore.getState();

    const profileMeta = buildProfileMeta(state.user);
    const settingsPayload: Record<string, unknown> = {
      activeAIConfig: state.activeAIConfig,
      activeWebDAVConfig: state.activeWebDAVConfig,
      activeEmbeddingConfig: state.activeEmbeddingConfig,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      categoryOrder: state.categoryOrder,
      customCategories: state.customCategories,
      assetFilters: state.assetFilters,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      releaseSourceSettings: state.releaseSourceSettings,
      collapsedSidebarCategoryCount: state.collapsedSidebarCategoryCount,
      ...(profileMeta ? { profile_meta: profileMeta } : {}),
    };

    const results = await Promise.allSettled([
      pushRepositoriesWithConflictReconciliation(state.repositories),
      backend.syncReleases(state.releases),
      backend.syncAIConfigs(state.aiConfigs),
      backend.syncWebDAVConfigs(state.webdavConfigs),
      backend.syncEmbeddingConfigs(state.embeddingConfigs),
      backend.syncVectorSearchConfig(state.vectorSearchConfig),
      backend.syncSettings(settingsPayload),
    ]);
    const [reposSync, releasesSync, aiSync, webdavSync, embeddingSync, vectorSearchSync, settingsSync] = results;

    const failures = results.filter(r => r.status === 'rejected');
    if (failures.length > 0) {
      logger.warn('sync.pushToBackend', `Synced to backend with ${failures.length} error(s)`, { failureCount: failures.length, durationMs: Date.now() - pushStartTime });
      _hasPendingLocalChanges = true;
    } else {
      logger.info('sync.pushToBackend', 'Synced to backend', { durationMs: Date.now() - pushStartTime });
    }

    // Only update _lastHash for successfully synced slices.
    // Hash the raw pushed payload (local-only fields like vector_indexed_at are
    // never stored by the backend), so the next pull compares against the same
    // projection and doesn't re-apply setRepositories after a push.
    if (reposSync.status === 'fulfilled') _lastHash.repos = quickHash(stripLocalRepositoryFields(reposSync.value));
    if (releasesSync.status === 'fulfilled') _lastHash.releases = quickHash(state.releases);
    if (aiSync.status === 'fulfilled') _lastHash.ai = quickHash(state.aiConfigs);
    if (webdavSync.status === 'fulfilled') _lastHash.webdav = quickHash(state.webdavConfigs);
    if (embeddingSync.status === 'fulfilled') _lastHash.embedding = quickHash(state.embeddingConfigs);
    if (vectorSearchSync.status === 'fulfilled') _lastHash.vectorSearch = vectorSearchFingerprint(state.vectorSearchConfig);
    if (settingsSync.status === 'fulfilled') {
      _lastHash.settings = quickHash({
        activeAIConfig: state.activeAIConfig,
        activeWebDAVConfig: state.activeWebDAVConfig,
        activeEmbeddingConfig: state.activeEmbeddingConfig,
        hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
        categoryOrder: state.categoryOrder,
        customCategories: state.customCategories,
        assetFilters: state.assetFilters,
        defaultCategoryOverrides: state.defaultCategoryOverrides,
        releaseSourceSettings: state.releaseSourceSettings,
        collapsedSidebarCategoryCount: state.collapsedSidebarCategoryCount,
      });
    }
    return failures.length === 0;
  } catch (err) {
    logger.errorFromError('sync.pushToBackend', 'Failed to sync to backend', err, { durationMs: Date.now() - pushStartTime });
    _hasPendingLocalChanges = true;
    return false;
  } finally {
    setRepositorySyncVisualState(false);
    _isPushingToBackend = false;
  }
}

/**
 * Immediately push current local state to backend.
 * Used for destructive/high-priority operations such as unstar/delete.
 * Silent by default: failures are logged and left pending for the next push,
 * the contract every pre-existing caller was written against. Pass
 * `reportFailures` to reject instead, so a caller can surface an explicit
 * synchronization warning (e.g. the batch star import dialog).
 */
export async function forceSyncToBackend(options: { reportFailures?: boolean } = {}): Promise<void> {
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  _hasPendingLocalChanges = true;
  if (!await syncToBackend() && options.reportFailures) {
    throw new Error('Failed to sync to backend');
  }
}

/**
 * Push ONLY the target repositories (with `isFullSync: false` so server repos
 * absent from the local cache are never deleted) along with the AI, proxy, and
 * category settings required by backend batch analysis. Throws if any required
 * write fails.
 */
export async function syncBatchAnalysisPrerequisites(targetRepositories: Repository[]): Promise<void> {
  if (!backend.isAvailable) return;

  while (_isSyncingFromBackendActive || _pushPromise) {
    if (!_syncPromise && !_pushPromise) break;
    if (_syncPromise) {
      await waitForInFlightSync();
    }
    if (_pushPromise) {
      try {
        await _pushPromise;
      } catch {
        // Unrelated slice failures in an earlier full push should not block
        // explicitly syncing batch prerequisites; required writes below will
        // throw if they fail.
      }
    }
  }

  const state = useAppStore.getState();
  const profileMeta = buildProfileMeta(state.user);
  const settingsPayload: Record<string, unknown> = {
    activeAIConfig: state.activeAIConfig,
    hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
    categoryOrder: state.categoryOrder,
    customCategories: state.customCategories,
    defaultCategoryOverrides: state.defaultCategoryOverrides,
    ...(state.githubToken ? { github_token: state.githubToken } : {}),
    ...(profileMeta ? { profile_meta: profileMeta } : {}),
  };

  const writes: Array<Promise<unknown>> = [
    backend.syncAIConfigs(state.aiConfigs),
    backend.syncSettings(settingsPayload),
  ];
  if (targetRepositories.length > 0) {
    writes.push(pushRepositoriesWithConflictReconciliation(targetRepositories, { isFullSync: false }));
  }
  if (typeof backend.syncProxyConfig === 'function' && state.proxyConfig) {
    writes.push(backend.syncProxyConfig(state.proxyConfig));
  }

  await Promise.all(writes);
}

/**
 * Subscribe to Zustand store changes and auto-push to backend with 2s debounce.
 * Returns an unsubscribe function for cleanup.
 *
 * `preservePending` keeps the pending-push markers set by a previous failed
 * push (used when a profile switch aborts and sync is restarted), so a poll
 * cannot overwrite edits that still need pushing.
 */
export function startAutoSync(options: { preservePending?: boolean } = {}): () => void {
  // Guard: if already running, stop previous instance first
  if (_storeUnsubscribe) {
    _storeUnsubscribe();
    _storeUnsubscribe = null;
  }
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  // Reset in-flight state flags to prevent permanent sync blocking,
  // but preserve pull activity if an actual pull Promise is currently executing.
  if (!_syncPromise) {
    _isSyncingFromBackend = false;
    _isSyncingFromBackendActive = false;
  }
  _isPushingToBackend = false;
  if (!options.preservePending) {
    _hasPendingPush = false;
    _hasPendingLocalChanges = false;
  } else if (_hasPendingLocalChanges) {
    // The switch aborted with edits still waiting to reach the backend. No new
    // store change will arm the debounce, so retry the preserved push here.
    _debounceTimer = setTimeout(() => {
      _debounceTimer = null;
      void syncToBackend();
    }, 2000);
  }
  // 1. Subscribe to local changes → push to backend (2s debounce)
  const unsubscribe = useAppStore.subscribe((state, prevState) => {
    if (_isSyncingFromBackend) return;

    const changed =
      state.repositories !== prevState.repositories ||
      state.releases !== prevState.releases ||
      state.aiConfigs !== prevState.aiConfigs ||
      state.webdavConfigs !== prevState.webdavConfigs ||
      state.embeddingConfigs !== prevState.embeddingConfigs ||
      state.vectorSearchConfig !== prevState.vectorSearchConfig ||
      state.activeAIConfig !== prevState.activeAIConfig ||
      state.activeWebDAVConfig !== prevState.activeWebDAVConfig ||
      state.activeEmbeddingConfig !== prevState.activeEmbeddingConfig ||
      state.hiddenDefaultCategoryIds !== prevState.hiddenDefaultCategoryIds ||
      state.categoryOrder !== prevState.categoryOrder ||
      state.customCategories !== prevState.customCategories ||
      state.assetFilters !== prevState.assetFilters ||
      state.defaultCategoryOverrides !== prevState.defaultCategoryOverrides ||
      state.releaseSourceSettings !== prevState.releaseSourceSettings ||
      state.collapsedSidebarCategoryCount !== prevState.collapsedSidebarCategoryCount;

    if (!changed) return;

    _hasPendingLocalChanges = true;

    // Debounce: wait 2s after last change before pushing
    if (_debounceTimer) {
      clearTimeout(_debounceTimer);
    }
    _debounceTimer = setTimeout(() => {
      _debounceTimer = null;
      void syncToBackend();
    }, 2000);
  });
  _storeUnsubscribe = unsubscribe;

  // 2. Poll backend every 5s → pull fresh data for cross-device sync
  _pollTimer = setInterval(() => {
    syncFromBackend();
  }, POLL_INTERVAL);

  logger.info('sync.start', 'Auto-sync started (push debounce: 2s, poll: 5s)');
  return unsubscribe;
}

/**
 * Stop auto-sync: clear debounce timer and unsubscribe from store.
 */
export function stopAutoSync(unsubscribe?: () => void): void {
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
  if (_storeUnsubscribe) {
    _storeUnsubscribe();
    _storeUnsubscribe = null;
  } else if (unsubscribe) {
    unsubscribe();
  }
  // Reset in-flight state flags, preserving active pull if running
  _isPushingToBackend = false;
  if (!_syncPromise) {
    _isSyncingFromBackendActive = false;
    _isSyncingFromBackend = false;
  }
  _hasPendingPush = false;
  // Keep _hasPendingLocalChanges while a pull is still running: that pull checks
  // it after the fetch and must not overwrite edits made during the wait.
  // Without an active pull there is nothing left to honour it.
  if (!_syncPromise) {
    _hasPendingLocalChanges = false;
  }
  logger.info('sync.stop', 'Auto-sync stopped');
}

/**
 * Stop auto-sync and perform a best-effort bounded push if there are pending
 * local changes before switching profiles and reloading the page.
 */
export async function flushAutoSyncBeforeSwitch(timeoutMs = 3000): Promise<void> {
  const hadPending = _hasPendingLocalChanges || _debounceTimer !== null || _pushPromise !== null;
  stopAutoSync();
  if (!hadPending || !backend.isAvailable) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      syncToBackend(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // Best-effort flush before profile switch; never block switching.
  } finally {
    if (timer) clearTimeout(timer);
  }
}

import { backend, type SyncRevisions, type SyncSlice } from './backendAdapter';
import { useAppStore } from '../store/useAppStore';
import {
  CLIENT_ONLY_REPOSITORY_FIELDS,
  mergeRepositoriesPreservingLocalMetadata,
} from '../utils/repositoryMerge';
import { recordLicenseChangesFromSync } from './licenseHistoryStorage';
import { normalizeAssetFilters } from '../utils/assetFilters';
import { createGitHubApiService } from './githubApiFactory';
import { logger } from './logger';
import {
  findConflictingVectorProfile,
  findConflictingWebdavProfile,
  notifyProfileConflict,
} from './profileStorage';
import type { Release, Repository } from '../types';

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
// Track dirty slices with unsynced local edits so backend polling does not
// overwrite them and pushToBackend only uploads mutated slices.
const ALL_SYNC_SLICES: readonly SyncSlice[] = [
  'repos',
  'releases',
  'ai',
  'webdav',
  'embedding',
  'vectorSearch',
  'settings',
];
const _dirtySlices = new Set<SyncSlice>();

// Track item-level deltas for repositories and releases so single-item edits
// and deletions upload only affected records instead of the entire collection.
const MAX_INCREMENTAL_DELETE_COUNT = 20;
const MAX_INCREMENTAL_RELEASE_PATCH_COUNT = 20;
const _dirtyRepoIds = new Set<number>();
const _deletedRepoIds = new Set<number>();
let _reposFullSync = false;
const _dirtyReleaseIds = new Set<number>();
const _dirtyReleaseReadIds = new Set<number>();
let _releasesFullSync = false;

function hasPendingLocalChanges(): boolean {
  return (
    _dirtySlices.size > 0 ||
    _reposFullSync ||
    _dirtyRepoIds.size > 0 ||
    _deletedRepoIds.size > 0 ||
    _releasesFullSync ||
    _dirtyReleaseIds.size > 0 ||
    _dirtyReleaseReadIds.size > 0
  );
}

function clearPendingChanges(): void {
  _dirtySlices.clear();
  _dirtyRepoIds.clear();
  _deletedRepoIds.clear();
  _reposFullSync = false;
  _dirtyReleaseIds.clear();
  _dirtyReleaseReadIds.clear();
  _releasesFullSync = false;
}

function markAllSlicesDirty(): void {
  for (const slice of ALL_SYNC_SLICES) {
    _dirtySlices.add(slice);
  }
  _reposFullSync = true;
  _releasesFullSync = true;
}

function areReleaseAssetsEqual(a: Release['assets'], b: Release['assets']): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function isReleaseReadOnlyChange(prev: Release, next: Release): boolean {
  if (typeof next.is_read !== 'boolean' || prev.is_read === next.is_read) {
    return false;
  }
  return (
    prev.tag_name === next.tag_name &&
    prev.name === next.name &&
    prev.body === next.body &&
    prev.published_at === next.published_at &&
    prev.html_url === next.html_url &&
    prev.zipball_url === next.zipball_url &&
    prev.tarball_url === next.tarball_url &&
    prev.prerelease === next.prerelease &&
    prev.repository?.id === next.repository?.id &&
    prev.repository?.full_name === next.repository?.full_name &&
    prev.repository?.name === next.repository?.name &&
    areReleaseAssetsEqual(prev.assets, next.assets)
  );
}

// Debounce and max-wait timers for push-to-backend
let _debounceTimer: ReturnType<typeof setTimeout> | null = null;
let _maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
let _pendingChangeCount = 0;

const PUSH_DEBOUNCE_MS = 2000;
const PUSH_MAX_WAIT_MS = 15_000;
const PUSH_MAX_PENDING_CHANGES = 10;

function clearPushTimers(): void {
  if (_debounceTimer) {
    clearTimeout(_debounceTimer);
    _debounceTimer = null;
  }
  if (_maxWaitTimer) {
    clearTimeout(_maxWaitTimer);
    _maxWaitTimer = null;
  }
  _pendingChangeCount = 0;
}

function triggerDebouncedPush(): void {
  clearPushTimers();
  void syncToBackend();
}

// Polling timer for pull-from-backend
let _pollTimer: ReturnType<typeof setInterval> | null = null;

// Visibility/focus listener cleanup for startAutoSync / stopAutoSync
let _visibilityCleanup: (() => void) | null = null;

// Polling interval in milliseconds
const POLL_INTERVAL = 5000;

function startPollInterval(): void {
  if (_pollTimer) return;
  _pollTimer = setInterval(() => {
    void syncFromBackend();
  }, POLL_INTERVAL);
}

function stopPollInterval(): void {
  if (!_pollTimer) return;
  clearInterval(_pollTimer);
  _pollTimer = null;
}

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

// Last synced per-slice server revision numbers and manifest ETag
const _lastRevision: Record<SyncSlice, number | null> = {
  repos: null,
  releases: null,
  ai: null,
  webdav: null,
  embedding: null,
  vectorSearch: null,
  settings: null,
};
let _lastRevisionsEtag: string | null = null;
let _revisionsUnsupported = false;

function resetSyncRevisions(): void {
  _lastRevision.repos = null;
  _lastRevision.releases = null;
  _lastRevision.ai = null;
  _lastRevision.webdav = null;
  _lastRevision.embedding = null;
  _lastRevision.vectorSearch = null;
  _lastRevision.settings = null;
  _lastRevisionsEtag = null;
  _revisionsUnsupported = false;
}

// Track the current sync-from-backend promise so force sync can wait
let _syncPromise: Promise<void> | null = null;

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
    clearPendingChanges();
    resetSyncRevisions();
    if (_debounceTimer) {
      clearTimeout(_debounceTimer);
      _debounceTimer = null;
    }
  });
}

/**
 * Reset all sync fingerprints and cached revision numbers. Must be called on
 * logout so that the next force sync (e.g. backend login restore) applies every
 * shard regardless of whether the backend data has changed since the last session.
 */
export function resetSyncHashes(): void {
  _lastHash.repos = '';
  _lastHash.releases = '';
  _lastHash.ai = '';
  _lastHash.webdav = '';
  _lastHash.embedding = '';
  _lastHash.vectorSearch = '';
  _lastHash.settings = '';
  resetSyncRevisions();
}

// Scratch buffer for zero-allocation finite number hashing (IEEE-754 float64 -> 2x uint32)
const _hashFloat64 = new Float64Array(1);
const _hashUint32 = new Uint32Array(_hashFloat64.buffer);

// Transient single-threaded accumulator state for streamHash (reset per call)
let _h1 = 0;
let _h2 = 0;
const _keyCacheRaw: Array<string[] | null> = [null, null, null, null];
const _keyCacheSorted: Array<string[] | null> = [null, null, null, null];
// Same raw keys can be hashed with or without the ignored-key projection
// (top-level repositories vs. a nested object that happens to share its key
// list), so the cache entry is only valid for the same ignoredKeys reference.
const _keyCacheIgnoredKeys: Array<ReadonlySet<string> | undefined | null> = [
  null,
  null,
  null,
  null,
];
let _keyCacheCursor = 0;

function mixHashInt(v: number): void {
  _h1 = Math.imul(_h1 ^ v, 0x01000193);
  _h2 = Math.imul(_h2 ^ ((v + 0x9e3779b9) | 0), 0x85ebca6b);
}

function mixHashString(str: string): void {
  let h1 = _h1;
  let h2 = _h2;
  const len = str.length;
  h1 = Math.imul(h1 ^ len, 0x01000193);
  h2 = Math.imul(h2 ^ ((len + 0x9e3779b9) | 0), 0x85ebca6b);
  let i = 0;
  const limit = len - 1;
  while (i < limit) {
    const pair = (str.charCodeAt(i) << 16) | str.charCodeAt(i + 1);
    h1 = Math.imul(h1 ^ pair, 0x01000193);
    h2 = Math.imul(h2 ^ ((pair + 0x9e3779b9) | 0), 0x85ebca6b);
    i += 2;
  }
  if (i < len) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ ((c + 0x9e3779b9) | 0), 0x85ebca6b);
  }
  _h1 = h1;
  _h2 = h2;
}

function getSortedHashKeys(rawKeys: string[], ignoredKeys?: ReadonlySet<string>): string[] {
  const len = rawKeys.length;
  for (let s = 0; s < 4; s++) {
    const cached = _keyCacheRaw[s];
    if (cached !== null && cached.length === len && _keyCacheIgnoredKeys[s] === ignoredKeys) {
      let match = true;
      for (let i = 0; i < len; i++) {
        if (cached[i] !== rawKeys[i]) {
          match = false;
          break;
        }
      }
      if (match) return _keyCacheSorted[s]!;
    }
  }

  let filtered: string[];
  if (ignoredKeys) {
    filtered = [];
    for (let i = 0; i < len; i++) {
      const k = rawKeys[i];
      if (!ignoredKeys.has(k)) filtered.push(k);
    }
  } else {
    filtered = rawKeys.slice();
  }
  if (filtered.length > 1) {
    filtered.sort();
  }
  _keyCacheRaw[_keyCacheCursor] = rawKeys;
  _keyCacheSorted[_keyCacheCursor] = filtered;
  _keyCacheIgnoredKeys[_keyCacheCursor] = ignoredKeys;
  _keyCacheCursor = (_keyCacheCursor + 1) & 3;
  return filtered;
}

// `depth` lets ignoredKeys mirror the legacy stripLocalRepositoryFields
// projection exactly: only direct elements of the top-level repositories array
// had their client-only fields deleted. Nested objects (e.g. GitHub's `parent` /
// `source` payloads on forked repos) keep every field in the fingerprint.
function walkHashValue(
  value: unknown,
  ignoredKeys: ReadonlySet<string> | undefined,
  depth: number,
): void {
  if (value === null) {
    mixHashInt(0x4e); // 'N'
    return;
  }

  const valueType = typeof value;
  if (valueType === 'string') {
    mixHashInt(0x53); // 'S'
    mixHashString(value as string);
    return;
  }
  if (valueType === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      mixHashInt(0x4e); // 'N' (JSON.stringify serializes NaN / ±Infinity as null)
      return;
    }
    mixHashInt(0x44); // 'D'
    _hashFloat64[0] = num === 0 ? 0 : num; // normalize -0 to +0
    mixHashInt(_hashUint32[0]);
    mixHashInt(_hashUint32[1]);
    return;
  }
  if (valueType === 'boolean') {
    mixHashInt(value ? 0x54 : 0x46); // 'T' / 'F'
    return;
  }
  if (valueType === 'undefined') {
    mixHashInt(0x55); // 'U' (top-level undefined)
    return;
  }
  if (valueType === 'bigint') {
    mixHashInt(0x49); // 'I'
    mixHashString((value as bigint).toString());
    return;
  }
  if (valueType !== 'object') {
    mixHashInt(0x55); // function / symbol at top level
    return;
  }

  if (Array.isArray(value)) {
    mixHashInt(0x41); // 'A'
    const len = value.length;
    mixHashInt(len);
    for (let i = 0; i < len; i++) {
      const item = value[i];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        mixHashInt(0x4e); // 'N' (JSON.stringify normalizes omitted array elements to null)
      } else {
        walkHashValue(item, ignoredKeys, depth + 1);
      }
    }
    mixHashInt(0x5d); // ']'
    return;
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      mixHashInt(0x4e); // 'N'
    } else {
      mixHashInt(0x53); // 'S'
      mixHashString(value.toISOString());
    }
    return;
  }

  mixHashInt(0x4f); // 'O'
  const record = value as Record<string, unknown>;
  const sortedKeys = getSortedHashKeys(Object.keys(record), depth === 1 ? ignoredKeys : undefined);
  for (let i = 0; i < sortedKeys.length; i++) {
    const key = sortedKeys[i];
    const propVal = record[key];
    if (propVal === undefined || typeof propVal === 'function' || typeof propVal === 'symbol') {
      continue;
    }
    mixHashInt(0x4b); // 'K'
    mixHashString(key);
    walkHashValue(propVal, ignoredKeys, depth + 1);
  }
  mixHashInt(0x7d); // '}'
}

/**
 * Stateless streaming dual 32-bit FNV-1a digest walker.
 *
 * Traverses primitives, arrays, and plain objects directly without allocating
 * intermediate JSON strings or shallow-cloned repository objects. Produces a
 * fixed 16-character (64-bit) lowercase hex digest while matching JSON.stringify
 * omission rules (skipping undefined/function/symbol object properties,
 * normalizing undefined/function/symbol array elements and non-finite numbers
 * to null, and sorting object keys deterministically).
 */
function streamHash(data: unknown, ignoredKeys?: ReadonlySet<string>): string {
  _h1 = 0x811c9dc5 | 0;
  _h2 = 0x811c9dc5 ^ 0x9e3779b9;
  _keyCacheCursor = 0;
  try {
    walkHashValue(data, ignoredKeys, 0);
  } finally {
    _keyCacheRaw[0] = _keyCacheRaw[1] = _keyCacheRaw[2] = _keyCacheRaw[3] = null;
    _keyCacheSorted[0] = _keyCacheSorted[1] = _keyCacheSorted[2] = _keyCacheSorted[3] = null;
    _keyCacheIgnoredKeys[0] =
      _keyCacheIgnoredKeys[1] =
      _keyCacheIgnoredKeys[2] =
      _keyCacheIgnoredKeys[3] =
        null;
  }

  // Final avalanche (Murmur3 fmix32) + cross-lane mixing
  let h1 = _h1;
  let h2 = _h2;
  h1 ^= h2 >>> 16;
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b);
  h1 = Math.imul(h1 ^ (h1 >>> 13), 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  h2 ^= h1 >>> 16;
  h2 = Math.imul(h2 ^ (h2 >>> 16), 0x85ebca6b);
  h2 = Math.imul(h2 ^ (h2 >>> 13), 0xc2b2ae35);
  h2 ^= h2 >>> 16;

  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function quickHash(data: unknown): string {
  return streamHash(data);
}

/**
 * The repository endpoint does not round-trip client-only fields. Keep them
 * out of sync fingerprints while still sending the unchanged store value.
 * Uses the same field set as stripLocalRepositoryFields so the pull and push
 * fingerprints always project the identical shape (Issue #304 loop-breaker).
 */
export function repositoryPayloadHash(repositories: Repository[]): string {
  return streamHash(repositories, CLIENT_ONLY_REPOSITORY_FIELDS);
}

function areNumberSetsEqual(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

/**
 * Reconcile the store's `releaseSubscriptions` Set with the `subscribed_to_releases`
 * markers on pulled repositories. Returns the updated Set if membership changed,
 * or `null` when already in sync.
 */
export function reconcileReleaseSubscriptionsFromRepositories(
  repositories: Repository[],
  currentSubscriptions: ReadonlySet<number>,
  options: { force?: boolean; previousRepositories?: Repository[] } = {},
): Set<number> | null {
  const next = options.force ? new Set<number>() : new Set<number>(currentSubscriptions);
  const currentRepoIds = new Set<number>();

  for (const repo of repositories) {
    currentRepoIds.add(repo.id);
    if (repo.subscribed_to_releases === true) {
      next.add(repo.id);
    } else if (repo.subscribed_to_releases === false) {
      next.delete(repo.id);
    }
  }

  if (!options.force && options.previousRepositories) {
    for (const prevRepo of options.previousRepositories) {
      if (!currentRepoIds.has(prevRepo.id)) {
        next.delete(prevRepo.id);
      }
    }
  }

  return areNumberSetsEqual(next, currentSubscriptions) ? null : next;
}

/**
 * Ensure outgoing repository payloads reflect `releaseSubscriptions` whenever
 * `subscribed_to_releases` diverges from the Set, without mutating unchanged entries.
 */
function alignRepositorySubscriptionsForPush(
  repositories: Repository[],
  releaseSubscriptions: ReadonlySet<number>,
): Repository[] {
  let aligned: Repository[] | null = null;
  for (let i = 0; i < repositories.length; i++) {
    const repo = repositories[i];
    const isSubscribed = releaseSubscriptions.has(repo.id);
    if (Boolean(repo.subscribed_to_releases) !== isSubscribed) {
      if (!aligned) aligned = repositories.slice();
      aligned[i] = { ...repo, subscribed_to_releases: isSubscribed };
    }
  }
  return aligned ?? repositories;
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
  const workerUrl = typeof c.workerUrl === 'string' ? c.workerUrl : '';
  const embeddingConfigId = typeof c.embeddingConfigId === 'string' ? c.embeddingConfigId : '';
  const storageBackend =
    c.storageBackend === 'local' || c.storageBackend === 'cloudflare'
      ? c.storageBackend
      : workerUrl.trim()
        ? 'cloudflare'
        : 'local';
  const embeddingProvider =
    c.embeddingProvider === 'builtin-onnx' || c.embeddingProvider === 'external-api'
      ? c.embeddingProvider
      : embeddingConfigId.trim() || workerUrl.trim()
        ? 'external-api'
        : 'builtin-onnx';
  return quickHash({
    enabled: !!c.enabled,
    storageBackend,
    embeddingProvider,
    builtinModelId:
      typeof c.builtinModelId === 'string' && c.builtinModelId.trim()
        ? c.builtinModelId.trim()
        : 'bge-small-zh-v1.5',
    modelDownloadMirror: typeof c.modelDownloadMirror === 'string' ? c.modelDownloadMirror : '',
    rerankEnabled: typeof c.rerankEnabled === 'boolean' ? c.rerankEnabled : false,
    rerankModelId:
      typeof c.rerankModelId === 'string' && c.rerankModelId.trim()
        ? c.rerankModelId.trim()
        : 'ms-marco-MiniLM-L-6-v2',
    workerUrl,
    authToken: c.authToken ?? '',
    embeddingConfigId,
    indexMode: c.indexMode ?? 'readme',
    readmeMaxChars: c.readmeMaxChars ?? 6000,
    batchSize: typeof c.batchSize === 'number' ? c.batchSize : 32,
    embedConcurrency: typeof c.embedConcurrency === 'number' ? c.embedConcurrency : 3,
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
  isFirstSync: boolean,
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
export function shouldQueueVectorSearchRepairPush(
  backendConfig: unknown,
  localConfig: unknown,
): boolean {
  const b = (backendConfig ?? {}) as Record<string, unknown>;
  const l = (localConfig ?? {}) as Record<string, unknown>;
  const backendTokenUnusable = b.authTokenStatus === 'decrypt_failed' || !b.authToken;
  return backendTokenUnusable && !!l.authToken;
}

function setRepositorySyncVisualState(isSyncing: boolean): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('gsm:repository-sync-visual-state', { detail: { isSyncing } }),
  );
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
    logger.warn('sync.restoreAuth', 'Failed to restore session from backend', {
      error: err instanceof Error ? err.message : String(err),
    });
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
export async function syncFromBackend(options: { force?: boolean } = {}): Promise<void> {
  if (!backend.isAvailable) return;
  if (
    !options.force &&
    (_isSyncingFromBackendActive ||
      _isPushingToBackend ||
      hasPendingLocalChanges() ||
      _debounceTimer)
  ) {
    return;
  }
  if (options.force) {
    if (_debounceTimer) {
      clearTimeout(_debounceTimer);
      _debounceTimer = null;
    }
    clearPendingChanges();
    _hasPendingPush = false;
    // Wait for any in-flight pull to finish before starting a forced one,
    // so the old pull's results are fully committed and we don't race.
    await waitForInFlightSync();
    // Reset fingerprints and cached revisions so every shard is applied regardless of prior state.
    resetSyncHashes();
  }
  if (_isSyncingFromBackendActive) return;

  _isSyncingFromBackendActive = true;

  const doSync = async () => {
    const startTime = Date.now();
    try {
      let fetchedRevisions: SyncRevisions | null = null;
      let fetchedRevisionsEtag: string | null = null;
      let needsFetch: Record<SyncSlice, boolean> = {
        repos: true,
        releases: true,
        ai: true,
        webdav: true,
        embedding: true,
        vectorSearch: true,
        settings: true,
      };

      const canUseRevisions =
        !_revisionsUnsupported && typeof backend.fetchSyncRevisions === 'function';

      if (!options.force && canUseRevisions) {
        let revResult: Awaited<ReturnType<typeof backend.fetchSyncRevisions>> | null = null;
        try {
          revResult = await backend.fetchSyncRevisions(_lastRevisionsEtag ?? undefined);
        } catch (revErr) {
          if (revErr instanceof Error && revErr.message === 'Backend not available') {
            revResult = null;
          } else {
            throw revErr;
          }
        }
        if (revResult?.status === 'not_modified') {
          return;
        }
        if (revResult?.status === 'unsupported') {
          _revisionsUnsupported = true;
        } else if (revResult?.status === 'ok') {
          fetchedRevisions = revResult.revisions;
          fetchedRevisionsEtag = revResult.etag;
          needsFetch = {
            repos: _lastRevision.repos === null || _lastRevision.repos !== fetchedRevisions.repos,
            releases:
              _lastRevision.releases === null ||
              _lastRevision.releases !== fetchedRevisions.releases,
            ai: _lastRevision.ai === null || _lastRevision.ai !== fetchedRevisions.ai,
            webdav:
              _lastRevision.webdav === null || _lastRevision.webdav !== fetchedRevisions.webdav,
            embedding:
              _lastRevision.embedding === null ||
              _lastRevision.embedding !== fetchedRevisions.embedding,
            vectorSearch:
              _lastRevision.vectorSearch === null ||
              _lastRevision.vectorSearch !== fetchedRevisions.vectorSearch,
            settings:
              _lastRevision.settings === null ||
              _lastRevision.settings !== fetchedRevisions.settings,
          };

          if (!Object.values(needsFetch).some(Boolean)) {
            if (fetchedRevisionsEtag) {
              _lastRevisionsEtag = fetchedRevisionsEtag;
            }
            return;
          }
        }
      }

      // If local edits arrived while checking revisions, let the push path run first.
      if (!options.force && hasPendingLocalChanges()) {
        return;
      }

      // Forced pulls must snapshot revisions BEFORE fetching slices. Fetching the
      // manifest in parallel with slices allows a write that lands between a
      // slice response and the manifest query to mark stale slice data as current,
      // so that write would never be pulled. A snapshot taken first can only be
      // older than the slice data; the next poll then detects the newer revision.
      if (options.force && canUseRevisions) {
        try {
          const revResult = await backend.fetchSyncRevisions();
          if (revResult.status === 'unsupported') {
            _revisionsUnsupported = true;
          } else if (revResult.status === 'ok') {
            fetchedRevisions = revResult.revisions;
            fetchedRevisionsEtag = revResult.etag;
          }
        } catch {
          // Keep the forced pull working if the manifest endpoint fails; cached
          // revisions stay unset and the next poll retries the manifest.
        }
      }

      const repositoriesBeforeFetch = useAppStore.getState().repositories;
      const [
        reposResult,
        releasesResult,
        aiResult,
        webdavResult,
        embeddingResult,
        vectorSearchResult,
        settingsResult,
      ] = await Promise.allSettled([
        needsFetch.repos ? backend.fetchRepositories() : Promise.resolve(null),
        needsFetch.releases ? backend.fetchReleases() : Promise.resolve(null),
        needsFetch.ai ? backend.fetchAIConfigs() : Promise.resolve(null),
        needsFetch.webdav ? backend.fetchWebDAVConfigs() : Promise.resolve(null),
        needsFetch.embedding ? backend.fetchEmbeddingConfigs() : Promise.resolve(null),
        needsFetch.vectorSearch ? backend.fetchVectorSearchConfig() : Promise.resolve(null),
        needsFetch.settings ? backend.fetchSettings() : Promise.resolve(null),
      ]);

      const commitSliceRevision = (slice: SyncSlice) => {
        if (fetchedRevisions) {
          _lastRevision[slice] = fetchedRevisions[slice];
        }
      };

      const finalizeRevisionsEtag = () => {
        if (!fetchedRevisions) return;
        if (
          fetchedRevisionsEtag &&
          ALL_SYNC_SLICES.every((slice) => _lastRevision[slice] === fetchedRevisions![slice])
        ) {
          _lastRevisionsEtag = fetchedRevisionsEtag;
        } else {
          _lastRevisionsEtag = null;
        }
      };

      // Local edits made during the fetch must be pushed before applying the
      // stale snapshot. The fetched repositories still matter: the queued full
      // push would otherwise delete remotely arrived repositories missing from
      // its request, so merge those into the store first. A fetched repository
      // counts as arrived only when it was absent before the pull started —
      // otherwise it was deleted locally during the fetch and must stay
      // deleted — and is still absent from the store now.
      if (hasPendingLocalChanges()) {
        if (!needsFetch.repos) {
          _hasPendingPush = true;
        } else if (reposResult.status === 'fulfilled' && reposResult.value !== null) {
          const repositoriesNow = useAppStore.getState().repositories;
          const knownBeforeFetch = new Set(repositoriesBeforeFetch.map((repo) => repo.id));
          const knownNow = new Set(repositoriesNow.map((repo) => repo.id));
          const arrivedRemotely = reposResult.value.repositories.filter(
            (repo) => !knownBeforeFetch.has(repo.id) && !knownNow.has(repo.id),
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
        return;
      }

      const changed = {
        repos: false,
        releases: false,
        ai: false,
        webdav: false,
        embedding: false,
        vectorSearch: false,
        settings: false,
      };

      // Compute hashes only for fetched slices — skip hashing unchanged slices
      const hashes: Record<string, string> = {};
      if (needsFetch.repos && reposResult.status === 'fulfilled' && reposResult.value !== null) {
        const hash = repositoryPayloadHash(reposResult.value.repositories);
        if (options.force || hash !== _lastHash.repos) {
          hashes.repos = hash;
          changed.repos = true;
        } else {
          commitSliceRevision('repos');
        }
      }

      if (
        needsFetch.releases &&
        releasesResult.status === 'fulfilled' &&
        releasesResult.value !== null
      ) {
        const hash = quickHash(releasesResult.value.releases);
        if (options.force || hash !== _lastHash.releases) {
          hashes.releases = hash;
          changed.releases = true;
        } else {
          commitSliceRevision('releases');
        }
      }

      if (needsFetch.ai && aiResult.status === 'fulfilled' && aiResult.value !== null) {
        const hash = quickHash(aiResult.value);
        if (options.force || hash !== _lastHash.ai) {
          hashes.ai = hash;
          changed.ai = true;
        } else {
          commitSliceRevision('ai');
        }
      }

      if (needsFetch.webdav && webdavResult.status === 'fulfilled' && webdavResult.value !== null) {
        const hash = quickHash(webdavResult.value);
        if (options.force || hash !== _lastHash.webdav) {
          hashes.webdav = hash;
          changed.webdav = true;
        } else {
          commitSliceRevision('webdav');
        }
      }

      if (
        needsFetch.embedding &&
        embeddingResult.status === 'fulfilled' &&
        embeddingResult.value !== null
      ) {
        const hash = quickHash(embeddingResult.value);
        if (options.force || hash !== _lastHash.embedding) {
          hashes.embedding = hash;
          changed.embedding = true;
        } else {
          commitSliceRevision('embedding');
        }
      }

      if (
        needsFetch.vectorSearch &&
        vectorSearchResult.status === 'fulfilled' &&
        vectorSearchResult.value !== null
      ) {
        const hash = vectorSearchFingerprint(vectorSearchResult.value);
        if (options.force || hash !== _lastHash.vectorSearch) {
          changed.vectorSearch = true;
        } else {
          commitSliceRevision('vectorSearch');
        }
      }

      if (
        needsFetch.settings &&
        settingsResult.status === 'fulfilled' &&
        settingsResult.value !== null
      ) {
        const hash = quickHash(settingsResult.value);
        if (options.force || hash !== _lastHash.settings) {
          hashes.settings = hash;
          changed.settings = true;
        } else {
          commitSliceRevision('settings');
        }
      }

      // Only update store if backend data actually changed
      if (!Object.values(changed).some(Boolean)) {
        finalizeRevisionsEtag();
        _isSyncingFromBackendActive = false;
        return;
      }

      _isSyncingFromBackend = true;
      if (changed.repos || changed.releases) {
        setRepositorySyncVisualState(true);
      }
      const state = useAppStore.getState();

      const reposHealthy =
        !needsFetch.repos || (reposResult.status === 'fulfilled' && reposResult.value !== null);

      // Update store then commit hash & revision — only commit if setter succeeds
      if (changed.repos && reposResult.status === 'fulfilled' && reposResult.value !== null) {
        const backendRepos = reposResult.value.repositories;
        const localRepos = state.repositories;
        // Empty backend payloads never wipe local analysis during background
        // polling. A forced login restore must apply the backend copy, including
        // an empty list, because the user explicitly asked to restore from it.
        if (!options.force && backendRepos.length === 0 && localRepos.length > 0) {
          markAllSlicesDirty();
          _hasPendingPush = true;
        } else {
          const mergedBase = options.force
            ? backendRepos
            : mergeRepositoriesPreservingLocalMetadata(backendRepos, localRepos);
          recordLicenseChangesFromSync(localRepos, mergedBase);
          const mergedIds = new Set(mergedBase.map((repo) => repo.id));
          const preservedLocalTombstones = options.force
            ? []
            : localRepos.filter(
                (repo) =>
                  !mergedIds.has(repo.id) &&
                  (repo.star_status === 'missing_remote' ||
                    repo.star_status === 'local_archived_unstarred'),
              );
          const merged =
            preservedLocalTombstones.length > 0
              ? [...mergedBase, ...preservedLocalTombstones]
              : mergedBase;
          state.setRepositories(merged, options.force ? { allowEmpty: true } : undefined);
          const reconciledSubscriptions = reconcileReleaseSubscriptionsFromRepositories(
            merged,
            useAppStore.getState().releaseSubscriptions,
            { force: Boolean(options.force), previousRepositories: localRepos },
          );
          if (reconciledSubscriptions) {
            useAppStore.setState({ releaseSubscriptions: reconciledSubscriptions });
          }
          // Commit the RAW backend hash, not the merged one. The merge preserves
          // local-only metadata (e.g. vector_indexed_at) the backend never stores,
          // so hashing `merged` here made the next poll's backend hash differ
          // forever — re-applying setRepositories every poll cycle.
          _lastHash.repos = hashes.repos;
          commitSliceRevision('repos');
        }
      }
      if (
        changed.releases &&
        releasesResult.status === 'fulfilled' &&
        releasesResult.value !== null
      ) {
        const backendReleases = releasesResult.value.releases;
        if (!options.force && backendReleases.length === 0 && state.releases.length > 0) {
          if (reposHealthy) {
            markAllSlicesDirty();
            _hasPendingPush = true;
          }
        } else {
          state.setReleases(backendReleases, options.force ? { allowEmpty: true } : undefined);
          _lastHash.releases = hashes.releases;
          commitSliceRevision('releases');
        }
      }
      if (changed.ai && aiResult.status === 'fulfilled' && aiResult.value !== null) {
        // Filter out configs with decrypt_failed status — preserve local apiKey values
        // to prevent backend decryption failures from overwriting valid local data.
        const backendConfigs = aiResult.value;
        const localConfigs = state.aiConfigs;
        if (
          !options.force &&
          _lastHash.ai === '' &&
          backendConfigs.length === 0 &&
          localConfigs.length > 0
        ) {
          logger.info(
            'sync.pullFromBackend',
            'Preserving local AI configs on empty backend bootstrap',
            {
              localCount: localConfigs.length,
            },
          );
          // Push only this slice: a full push would also send slices whose reads
          // failed in this cycle (e.g. an empty embedding list), deleting them remotely.
          if (reposHealthy) {
            repairConfigSlice('ai');
          }
        } else {
          const mergedConfigs = backendConfigs.map((bc) => {
            if (bc.apiKeyStatus === 'decrypt_failed' || !bc.apiKey) {
              const local = localConfigs.find((lc) => lc.id === bc.id);
              if (local && local.apiKey) {
                logger.warn(
                  'sync.decryptFailed',
                  `Backend decrypt_failed for AI config "${bc.name}", preserving local apiKey`,
                );
                return { ...bc, apiKey: local.apiKey, apiKeyStatus: 'ok' as const };
              }
            }
            return bc;
          });
          state.setAIConfigs(mergedConfigs);
          // Store raw backend hash so change detection compares against the same payload.
          // Using mergedConfigs would cause a mismatch and re-trigger on every poll.
          _lastHash.ai = hashes.ai;
          commitSliceRevision('ai');
        }
      }
      if (changed.webdav && webdavResult.status === 'fulfilled' && webdavResult.value !== null) {
        // Filter out configs with decrypt_failed status — preserve local password values
        // to prevent backend decryption failures from overwriting valid local data.
        const backendConfigs = webdavResult.value;
        const localConfigs = state.webdavConfigs;
        const mergedConfigs = backendConfigs.map((bc) => {
          if (bc.passwordStatus === 'decrypt_failed' || !bc.password) {
            const local = localConfigs.find((lc) => lc.id === bc.id);
            if (local && local.password) {
              logger.warn(
                'sync.decryptFailed',
                `Backend decrypt_failed for WebDAV config "${bc.name}", preserving local password`,
              );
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
            logger.warn(
              'sync.profileConflict',
              `Pulled WebDAV config "${cfg.name}" conflicts with profile ${conflictingProfile}`,
            );
            notifyProfileConflict({ kind: 'webdav', conflictingProfile });
            const local = localConfigs.find((lc) => lc.id === cfg.id);
            if (local) acceptedConfigs.push(local);
            continue;
          }
          acceptedConfigs.push(cfg);
        }
        state.setWebDAVConfigs(acceptedConfigs);
        // Store raw backend hash for consistent change detection
        _lastHash.webdav = hashes.webdav;
        commitSliceRevision('webdav');
      }
      if (
        changed.embedding &&
        embeddingResult.status === 'fulfilled' &&
        embeddingResult.value !== null
      ) {
        const backendConfigs = embeddingResult.value;
        const localConfigs = state.embeddingConfigs;
        if (
          !options.force &&
          _lastHash.embedding === '' &&
          backendConfigs.length === 0 &&
          localConfigs.length > 0
        ) {
          logger.info(
            'sync.pullFromBackend',
            'Preserving local embedding configs on empty backend bootstrap',
            {
              localCount: localConfigs.length,
            },
          );
          // Push only this slice: a full push would also send slices whose reads
          // failed in this cycle (e.g. an empty AI list), deleting them remotely.
          if (reposHealthy) {
            repairConfigSlice('embedding');
          }
        } else {
          const mergedConfigs = backendConfigs.map((bc) => {
            if (bc.apiKeyStatus === 'decrypt_failed' || !bc.apiKey) {
              const local = localConfigs.find((lc) => lc.id === bc.id);
              if (local && local.apiKey) {
                logger.warn(
                  'sync.decryptFailed',
                  `Backend decrypt_failed for embedding config "${bc.name}", preserving local apiKey`,
                );
                return { ...bc, apiKey: local.apiKey, apiKeyStatus: 'ok' as const };
              }
            }
            return bc;
          });
          state.setEmbeddingConfigs(mergedConfigs);
          _lastHash.embedding = hashes.embedding;
          commitSliceRevision('embedding');
        }
      }
      if (
        changed.vectorSearch &&
        vectorSearchResult.status === 'fulfilled' &&
        vectorSearchResult.value !== null
      ) {
        const backendConfig = vectorSearchResult.value;
        const localConfig = state.vectorSearchConfig;
        // Bootstrap guard (mirrors repositories): a fresh/empty backend must not
        // wipe a locally-configured vector search — keep local and push it up.
        if (
          shouldPreserveLocalVectorSearch(backendConfig, localConfig, _lastHash.vectorSearch === '')
        ) {
          if (reposHealthy) {
            repairConfigSlice('vectorSearch');
          }
        } else {
          let needsRepairPush = false;
          // Preserve local authToken if backend returned empty or decrypt_failed,
          // and repair the backend with it. Without the push the preserved token
          // stays local-only and the poll loop keeps re-detecting the fingerprint
          // mismatch.
          if (shouldQueueVectorSearchRepairPush(backendConfig, localConfig)) {
            logger.warn(
              'sync.decryptFailed',
              'Backend decrypt_failed for vector search authToken, preserving local value',
            );
            backendConfig.authToken = localConfig.authToken;
            needsRepairPush = true;
          }
          const vectorConflict = backendConfig.workerUrl
            ? findConflictingVectorProfile(backendConfig.workerUrl)
            : null;
          if (vectorConflict) {
            const conflictingProfile = vectorConflict.login || vectorConflict.id;
            logger.warn(
              'sync.profileConflict',
              `Pulled Vector Search Worker URL conflicts with profile ${conflictingProfile}`,
            );
            notifyProfileConflict({ kind: 'vector', conflictingProfile });
            // Keep the local config: applying a Worker URL another profile owns would
            // route this profile's searches and index writes into a shared index.
            needsRepairPush = true;
          } else {
            state.setVectorSearchConfig(backendConfig);
            // Fingerprint the effective store config (after merge/normalization) so it
            // matches the push fingerprint in syncToBackend(); hashing the raw backend
            // payload instead would leave the two sides forever unequal.
            _lastHash.vectorSearch = vectorSearchFingerprint(
              useAppStore.getState().vectorSearchConfig,
            );
            commitSliceRevision('vectorSearch');
          }
          // Repair only after the merged config is in the store, so we push what the
          // profile actually accepted (e.g. backend workerUrl + preserved token).
          if (needsRepairPush && reposHealthy) {
            repairConfigSlice('vectorSearch');
          }
        }
      }
      // Sync active selections from settings
      if (
        changed.settings &&
        settingsResult.status === 'fulfilled' &&
        settingsResult.value !== null
      ) {
        const settings = settingsResult.value;
        if (typeof settings.activeAIConfig === 'string' || settings.activeAIConfig === null) {
          state.setActiveAIConfig(settings.activeAIConfig as string | null);
        }
        if (
          typeof settings.activeWebDAVConfig === 'string' ||
          settings.activeWebDAVConfig === null
        ) {
          const nextActive = settings.activeWebDAVConfig as string | null;
          // Validate against the configs actually kept in the store: a settings pull
          // that arrives later than the WebDAV list must not resurrect an id that a
          // previous pull filtered out as conflicting.
          const knownWebdavIds = new Set(useAppStore.getState().webdavConfigs.map((cfg) => cfg.id));
          state.setActiveWebDAVConfig(
            nextActive && !knownWebdavIds.has(nextActive) ? null : nextActive,
          );
        }
        if (
          typeof settings.activeEmbeddingConfig === 'string' ||
          settings.activeEmbeddingConfig === null
        ) {
          state.setActiveEmbeddingConfig(settings.activeEmbeddingConfig as string | null);
        }
        if (Array.isArray(settings.hiddenDefaultCategoryIds)) {
          const nextHiddenIds = settings.hiddenDefaultCategoryIds.filter(
            (id): id is string => typeof id === 'string',
          );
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
          useAppStore.setState({
            categoryOrder: settings.categoryOrder.filter(
              (id: unknown): id is string => typeof id === 'string',
            ),
          });
        }
        if (Array.isArray(settings.customCategories)) {
          useAppStore.setState({ customCategories: settings.customCategories });
        }
        if (Array.isArray(settings.assetFilters)) {
          useAppStore.setState({ assetFilters: normalizeAssetFilters(settings.assetFilters) });
        }
        if (
          settings.defaultCategoryOverrides !== null &&
          typeof settings.defaultCategoryOverrides === 'object' &&
          !Array.isArray(settings.defaultCategoryOverrides)
        ) {
          useAppStore.setState({
            defaultCategoryOverrides:
              settings.defaultCategoryOverrides as typeof state.defaultCategoryOverrides,
          });
        }
        if (settings.releaseSourceSettings && typeof settings.releaseSourceSettings === 'object') {
          state.setReleaseSourceSettings(
            settings.releaseSourceSettings as typeof state.releaseSourceSettings,
          );
        }
        if (
          typeof settings.collapsedSidebarCategoryCount === 'number' &&
          settings.collapsedSidebarCategoryCount >= 1
        ) {
          useAppStore.setState({
            collapsedSidebarCategoryCount: settings.collapsedSidebarCategoryCount,
          });
        }
        _lastHash.settings = hashes.settings;
        commitSliceRevision('settings');
      }

      finalizeRevisionsEtag();
      logger.info('sync.pullFromBackend', 'Synced from backend (data changed)', {
        ...changed,
        durationMs: Date.now() - startTime,
      });
    } catch (err) {
      logger.errorFromError('sync.pullFromBackend', 'Failed to sync from backend', err, {
        durationMs: Date.now() - startTime,
      });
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
    await currentPromise;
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
    while (_hasPendingPush || (succeeded && hasPendingLocalChanges())) {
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
 * Push one snapshot of dirty (or all, when no specific dirty slices are tracked)
 * store slices to the backend.
 * Reports per-slice write failures through the returned flag instead of
 * throwing; local edits made while the snapshot is in flight stay pending
 * for the next push.
 */
async function pushToBackend(): Promise<boolean> {
  _isPushingToBackend = true;
  _hasPendingPush = false;
  const isImplicitFullPush = !hasPendingLocalChanges();
  const slicesToPush = isImplicitFullPush
    ? new Set<SyncSlice>(ALL_SYNC_SLICES)
    : new Set<SyncSlice>(_dirtySlices);
  _dirtySlices.clear();

  const snapshotReposFullSync = isImplicitFullPush || _reposFullSync;
  const snapshotDirtyRepoIds = new Set<number>(_dirtyRepoIds);
  const snapshotDeletedRepoIds = new Set<number>(_deletedRepoIds);
  _reposFullSync = false;
  _dirtyRepoIds.clear();
  _deletedRepoIds.clear();

  const snapshotReleasesFullSync = isImplicitFullPush || _releasesFullSync;
  const snapshotDirtyReleaseIds = new Set<number>(_dirtyReleaseIds);
  const snapshotDirtyReleaseReadIds = new Set<number>(_dirtyReleaseReadIds);
  _releasesFullSync = false;
  _dirtyReleaseIds.clear();
  _dirtyReleaseReadIds.clear();

  const requeueReposSnapshot = () => {
    _dirtySlices.add('repos');
    if (snapshotReposFullSync) {
      _reposFullSync = true;
      return;
    }
    for (const id of snapshotDirtyRepoIds) {
      if (!_deletedRepoIds.has(id)) {
        _dirtyRepoIds.add(id);
      }
    }
    for (const id of snapshotDeletedRepoIds) {
      if (!_dirtyRepoIds.has(id)) {
        _deletedRepoIds.add(id);
      }
    }
  };

  const requeueReleasesSnapshot = () => {
    _dirtySlices.add('releases');
    if (snapshotReleasesFullSync) {
      _releasesFullSync = true;
      return;
    }
    for (const id of snapshotDirtyReleaseIds) {
      _dirtyReleaseIds.add(id);
      _dirtyReleaseReadIds.delete(id);
    }
    for (const id of snapshotDirtyReleaseReadIds) {
      if (!_dirtyReleaseIds.has(id)) {
        _dirtyReleaseReadIds.add(id);
      }
    }
  };

  if (slicesToPush.has('repos') || slicesToPush.has('releases')) {
    setRepositorySyncVisualState(true);
  }
  const pushStartTime = Date.now();
  try {
    const state = useAppStore.getState();

    const alignedRepositories = alignRepositorySubscriptionsForPush(
      state.repositories,
      state.releaseSubscriptions,
    );

    const tasks: Array<{ slice: SyncSlice; promise: Promise<void> }> = [];
    if (slicesToPush.has('repos')) {
      const shouldFullSyncRepos =
        snapshotReposFullSync ||
        snapshotDeletedRepoIds.size > MAX_INCREMENTAL_DELETE_COUNT ||
        (snapshotDeletedRepoIds.size > 0 && typeof backend.deleteRepository !== 'function');

      if (shouldFullSyncRepos) {
        tasks.push({ slice: 'repos', promise: backend.syncRepositories(alignedRepositories) });
      } else {
        const currentRepoIds = new Set(alignedRepositories.map((repo) => repo.id));
        const protectedTombstoneIds = new Set(
          alignedRepositories
            .filter(
              (repo) =>
                repo.star_status === 'missing_remote' ||
                repo.star_status === 'local_archived_unstarred',
            )
            .map((repo) => repo.id),
        );
        const dirtyRepos = alignedRepositories.filter((repo) => snapshotDirtyRepoIds.has(repo.id));
        const deletedIds = [...snapshotDeletedRepoIds].filter(
          (id) => !currentRepoIds.has(id) && !protectedTombstoneIds.has(id),
        );

        if (dirtyRepos.length > 0 || deletedIds.length > 0) {
          const pushRepoDelta = async (): Promise<void> => {
            if (dirtyRepos.length > 0) {
              await backend.syncRepositories(dirtyRepos, { isFullSync: false });
            }
            if (deletedIds.length > 1 && typeof backend.deleteRepositories === 'function') {
              const batchResult = await backend.deleteRepositories(deletedIds);
              if (batchResult.status === 'ok') {
                return;
              }
            }
            for (const id of deletedIds) {
              await backend.deleteRepository(id);
            }
          };
          tasks.push({ slice: 'repos', promise: pushRepoDelta() });
        } else if (!_lastHash.repos) {
          _lastHash.repos = repositoryPayloadHash(alignedRepositories);
        }
      }
    }
    if (slicesToPush.has('releases')) {
      if (snapshotReleasesFullSync) {
        tasks.push({ slice: 'releases', promise: backend.syncReleases(state.releases) });
      } else {
        const dirtyMetadataReleases: Release[] = [];
        const dirtyReadReleases: Release[] = [];
        for (const release of state.releases) {
          if (snapshotDirtyReleaseIds.has(release.id)) {
            dirtyMetadataReleases.push(release);
          } else if (snapshotDirtyReleaseReadIds.has(release.id)) {
            dirtyReadReleases.push(release);
          }
        }

        const canPatchReadOnly =
          typeof backend.updateReleaseReadStatus === 'function' &&
          dirtyReadReleases.length <= MAX_INCREMENTAL_RELEASE_PATCH_COUNT;

        if (!canPatchReadOnly && dirtyReadReleases.length > 0) {
          dirtyMetadataReleases.push(...dirtyReadReleases);
          dirtyReadReleases.length = 0;
        }

        if (dirtyMetadataReleases.length > 0 || dirtyReadReleases.length > 0) {
          const pushReleaseDelta = async (): Promise<void> => {
            const fallbackToUpsert: Release[] = [];
            let batchHandled = false;
            if (
              dirtyReadReleases.length > 1 &&
              typeof backend.updateReleasesReadStatus === 'function'
            ) {
              const batchResult = await backend.updateReleasesReadStatus(
                dirtyReadReleases.map((release) => ({
                  id: release.id,
                  is_read: Boolean(release.is_read),
                })),
              );
              if (batchResult.status === 'ok') {
                batchHandled = true;
                if (batchResult.missingIds.length > 0) {
                  const missingIdSet = new Set(batchResult.missingIds);
                  for (const release of dirtyReadReleases) {
                    if (missingIdSet.has(release.id)) {
                      fallbackToUpsert.push(release);
                    }
                  }
                }
              }
            }
            if (!batchHandled) {
              for (const release of dirtyReadReleases) {
                const updated = await backend.updateReleaseReadStatus(
                  release.id,
                  Boolean(release.is_read),
                );
                if (!updated) {
                  fallbackToUpsert.push(release);
                }
              }
            }
            const toUpsert =
              fallbackToUpsert.length > 0
                ? [...dirtyMetadataReleases, ...fallbackToUpsert]
                : dirtyMetadataReleases;
            if (toUpsert.length > 0) {
              await backend.syncReleases(toUpsert);
            }
          };
          tasks.push({ slice: 'releases', promise: pushReleaseDelta() });
        } else if (!_lastHash.releases) {
          _lastHash.releases = quickHash(state.releases);
        }
      }
    }
    if (slicesToPush.has('ai')) {
      tasks.push({ slice: 'ai', promise: backend.syncAIConfigs(state.aiConfigs) });
    }
    if (slicesToPush.has('webdav')) {
      tasks.push({ slice: 'webdav', promise: backend.syncWebDAVConfigs(state.webdavConfigs) });
    }
    if (slicesToPush.has('embedding')) {
      tasks.push({
        slice: 'embedding',
        promise: backend.syncEmbeddingConfigs(state.embeddingConfigs),
      });
    }
    if (slicesToPush.has('vectorSearch')) {
      tasks.push({
        slice: 'vectorSearch',
        promise: backend.syncVectorSearchConfig(state.vectorSearchConfig),
      });
    }
    if (slicesToPush.has('settings')) {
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
      tasks.push({ slice: 'settings', promise: backend.syncSettings(settingsPayload) });
    }

    const results = await Promise.allSettled(tasks.map((task) => task.promise));

    let failureCount = 0;
    for (let i = 0; i < tasks.length; i++) {
      const { slice } = tasks[i];
      const result = results[i];
      if (result.status === 'rejected') {
        failureCount++;
        if (slice === 'repos') {
          requeueReposSnapshot();
        } else if (slice === 'releases') {
          requeueReleasesSnapshot();
        } else {
          _dirtySlices.add(slice);
        }
        continue;
      }

      // Only update _lastHash for successfully synced slices.
      // Hash the raw pushed payload (local-only fields like vector_indexed_at are
      // never stored by the backend), so the next pull compares against the same
      // projection and doesn't re-apply setRepositories after a push.
      if (slice === 'repos') {
        _lastHash.repos = repositoryPayloadHash(alignedRepositories);
        if (
          !slicesToPush.has('releases') &&
          snapshotDeletedRepoIds.size > 0 &&
          !_dirtySlices.has('releases')
        ) {
          _lastHash.releases = quickHash(state.releases);
        }
      } else if (slice === 'releases') {
        _lastHash.releases = quickHash(state.releases);
      } else if (slice === 'ai') {
        _lastHash.ai = quickHash(state.aiConfigs);
      } else if (slice === 'webdav') {
        _lastHash.webdav = quickHash(state.webdavConfigs);
      } else if (slice === 'embedding') {
        _lastHash.embedding = quickHash(state.embeddingConfigs);
      } else if (slice === 'vectorSearch') {
        _lastHash.vectorSearch = vectorSearchFingerprint(state.vectorSearchConfig);
      } else if (slice === 'settings') {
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
    }

    if (failureCount > 0) {
      logger.warn('sync.pushToBackend', `Synced to backend with ${failureCount} error(s)`, {
        failureCount,
        slices: [...slicesToPush],
        durationMs: Date.now() - pushStartTime,
      });
    } else {
      logger.info('sync.pushToBackend', 'Synced to backend', {
        slices: [...slicesToPush],
        durationMs: Date.now() - pushStartTime,
      });
    }

    return failureCount === 0;
  } catch (err) {
    logger.errorFromError('sync.pushToBackend', 'Failed to sync to backend', err, {
      durationMs: Date.now() - pushStartTime,
    });
    for (const slice of slicesToPush) {
      if (slice === 'repos') {
        requeueReposSnapshot();
      } else if (slice === 'releases') {
        requeueReleasesSnapshot();
      } else {
        _dirtySlices.add(slice);
      }
    }
    return false;
  } finally {
    setRepositorySyncVisualState(false);
    _isPushingToBackend = false;
  }
}

/**
 * Immediately push pending local changes to backend.
 * Used for destructive/high-priority operations such as unstar/delete or
 * single-item edits where waiting for the 2s debounce is undesirable.
 *
 * By default (`fullSync: false`), flushes only the tracked incremental dirty
 * slices/items and skips writing when there are no pending local changes
 * (still awaiting any in-flight push without triggering an implicit full sync).
 * Pass `fullSync: true` to explicitly mark all 7 slices dirty and push the
 * full collections.
 *
 * Silent by default: failures are logged and left pending for the next push,
 * the contract every pre-existing caller was written against. Pass
 * `reportFailures` to reject instead, so a caller can surface an explicit
 * synchronization warning (e.g. the batch star import dialog).
 */
export async function forceSyncToBackend(
  options: { reportFailures?: boolean; fullSync?: boolean } = {},
): Promise<void> {
  clearPushTimers();
  if (options.fullSync) {
    markAllSlicesDirty();
    if (!(await syncToBackend()) && options.reportFailures) {
      throw new Error('Failed to sync to backend');
    }
    return;
  }

  if (hasPendingLocalChanges()) {
    if (!(await syncToBackend()) && options.reportFailures) {
      throw new Error('Failed to sync to backend');
    }
    return;
  }

  if (_pushPromise) {
    const ok = await _pushPromise;
    if (!ok && options.reportFailures) {
      throw new Error('Failed to sync to backend');
    }
  }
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
  stopPollInterval();
  if (_visibilityCleanup) {
    _visibilityCleanup();
    _visibilityCleanup = null;
  }
  clearPushTimers();
  // Reset in-flight state flags to prevent permanent sync blocking,
  // but preserve pull activity if an actual pull Promise is currently executing.
  if (!_syncPromise) {
    _isSyncingFromBackend = false;
    _isSyncingFromBackendActive = false;
  }
  _isPushingToBackend = false;
  if (!options.preservePending) {
    _hasPendingPush = false;
    clearPendingChanges();
  } else if (hasPendingLocalChanges()) {
    // The switch aborted with edits still waiting to reach the backend. No new
    // store change will arm the debounce, so retry the preserved push here.
    _debounceTimer = setTimeout(() => {
      triggerDebouncedPush();
    }, PUSH_DEBOUNCE_MS);
  }
  // 1. Subscribe to local changes → push only dirty slices/items to backend (2s debounce)
  const unsubscribe = useAppStore.subscribe((state, prevState) => {
    if (_isSyncingFromBackend) return;

    let changed = false;
    if (state.repositories !== prevState.repositories) {
      if (_reposFullSync) {
        _dirtySlices.add('repos');
        changed = true;
      } else {
        const prevById = new Map<number, Repository>();
        for (const repo of prevState.repositories) {
          prevById.set(repo.id, repo);
        }
        const nextIds = new Set<number>();
        let repoChanged = false;
        for (const repo of state.repositories) {
          nextIds.add(repo.id);
          const prev = prevById.get(repo.id);
          if (!prev || prev !== repo) {
            _dirtyRepoIds.add(repo.id);
            _deletedRepoIds.delete(repo.id);
            repoChanged = true;
          }
        }
        for (const prevId of prevById.keys()) {
          if (!nextIds.has(prevId)) {
            _deletedRepoIds.add(prevId);
            _dirtyRepoIds.delete(prevId);
            repoChanged = true;
          }
        }
        if (repoChanged) {
          _dirtySlices.add('repos');
          changed = true;
        }
      }
    }
    if (state.releaseSubscriptions !== prevState.releaseSubscriptions) {
      const repoIds = new Set(state.repositories.map((repo) => repo.id));
      let subscriptionChanged = false;
      for (const id of state.releaseSubscriptions) {
        if (!prevState.releaseSubscriptions.has(id) && repoIds.has(id)) {
          _dirtyRepoIds.add(id);
          subscriptionChanged = true;
        }
      }
      for (const id of prevState.releaseSubscriptions) {
        if (!state.releaseSubscriptions.has(id) && repoIds.has(id)) {
          _dirtyRepoIds.add(id);
          subscriptionChanged = true;
        }
      }
      if (subscriptionChanged) {
        _dirtySlices.add('repos');
        changed = true;
      }
    }
    if (state.releases !== prevState.releases) {
      if (_releasesFullSync) {
        _dirtySlices.add('releases');
        changed = true;
      } else {
        const prevById = new Map<number, Release>();
        for (const release of prevState.releases) {
          prevById.set(release.id, release);
        }
        let releaseChanged = false;
        for (const release of state.releases) {
          const prev = prevById.get(release.id);
          if (!prev) {
            _dirtyReleaseIds.add(release.id);
            _dirtyReleaseReadIds.delete(release.id);
            releaseChanged = true;
          } else if (prev !== release) {
            if (isReleaseReadOnlyChange(prev, release) && !_dirtyReleaseIds.has(release.id)) {
              _dirtyReleaseReadIds.add(release.id);
            } else {
              _dirtyReleaseIds.add(release.id);
              _dirtyReleaseReadIds.delete(release.id);
            }
            releaseChanged = true;
          }
        }
        if (releaseChanged) {
          _dirtySlices.add('releases');
          changed = true;
        }
      }
    }
    if (state.aiConfigs !== prevState.aiConfigs) {
      _dirtySlices.add('ai');
      changed = true;
    }
    if (state.webdavConfigs !== prevState.webdavConfigs) {
      _dirtySlices.add('webdav');
      changed = true;
    }
    if (state.embeddingConfigs !== prevState.embeddingConfigs) {
      _dirtySlices.add('embedding');
      changed = true;
    }
    if (state.vectorSearchConfig !== prevState.vectorSearchConfig) {
      _dirtySlices.add('vectorSearch');
      changed = true;
    }
    if (
      state.activeAIConfig !== prevState.activeAIConfig ||
      state.activeWebDAVConfig !== prevState.activeWebDAVConfig ||
      state.activeEmbeddingConfig !== prevState.activeEmbeddingConfig ||
      state.hiddenDefaultCategoryIds !== prevState.hiddenDefaultCategoryIds ||
      state.categoryOrder !== prevState.categoryOrder ||
      state.customCategories !== prevState.customCategories ||
      state.assetFilters !== prevState.assetFilters ||
      state.defaultCategoryOverrides !== prevState.defaultCategoryOverrides ||
      state.releaseSourceSettings !== prevState.releaseSourceSettings ||
      state.collapsedSidebarCategoryCount !== prevState.collapsedSidebarCategoryCount
    ) {
      _dirtySlices.add('settings');
      changed = true;
    }

    if (!changed) return;

    _pendingChangeCount += 1;
    if (_pendingChangeCount >= PUSH_MAX_PENDING_CHANGES) {
      triggerDebouncedPush();
      return;
    }

    // Debounce: wait 2s after last change before pushing
    if (_debounceTimer) {
      clearTimeout(_debounceTimer);
    }
    _debounceTimer = setTimeout(() => {
      triggerDebouncedPush();
    }, PUSH_DEBOUNCE_MS);

    // Max-wait ceiling: ensure continuous updates faster than 2s still flush periodically
    if (!_maxWaitTimer) {
      _maxWaitTimer = setTimeout(() => {
        triggerDebouncedPush();
      }, PUSH_MAX_WAIT_MS);
    }
  });
  _storeUnsubscribe = unsubscribe;

  // 2. Poll backend every 5s while visible → pause when hidden, check immediately on resume/focus
  const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!isHidden) {
    startPollInterval();
  }

  const handleVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      stopPollInterval();
    } else if (document.visibilityState === 'visible') {
      startPollInterval();
      void syncFromBackend();
    }
  };

  const handleWindowFocus = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    startPollInterval();
    void syncFromBackend();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handleWindowFocus);
  }
  _visibilityCleanup = () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handleWindowFocus);
    }
  };

  logger.info('sync.start', 'Auto-sync started (push debounce: 2s, poll: 5s)');
  return unsubscribe;
}

/**
 * Stop auto-sync: clear debounce timer and unsubscribe from store.
 */
export function stopAutoSync(unsubscribe?: () => void): void {
  clearPushTimers();
  stopPollInterval();
  if (_visibilityCleanup) {
    _visibilityCleanup();
    _visibilityCleanup = null;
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
  // Keep _dirtySlices while a pull is still running: that pull checks
  // it after the fetch and must not overwrite edits made during the wait.
  // Without an active pull there is nothing left to honour it.
  if (!_syncPromise) {
    clearPendingChanges();
  }
  logger.info('sync.stop', 'Auto-sync stopped');
}

/**
 * Stop auto-sync and perform a best-effort bounded push if there are pending
 * local changes before switching profiles and reloading the page.
 */
export async function flushAutoSyncBeforeSwitch(timeoutMs = 3000): Promise<void> {
  const pendingSlices = new Set<SyncSlice>(_dirtySlices);
  const pendingReposFullSync = _reposFullSync;
  const pendingDirtyRepoIds = new Set<number>(_dirtyRepoIds);
  const pendingDeletedRepoIds = new Set<number>(_deletedRepoIds);
  const pendingReleasesFullSync = _releasesFullSync;
  const pendingDirtyReleaseIds = new Set<number>(_dirtyReleaseIds);
  const pendingDirtyReleaseReadIds = new Set<number>(_dirtyReleaseReadIds);
  const inFlightPush = _pushPromise;
  const debouncePending = _debounceTimer !== null || _maxWaitTimer !== null;
  const hadPending = pendingSlices.size > 0 || debouncePending || inFlightPush !== null;
  stopAutoSync();
  if (!hadPending || !backend.isAvailable) return;

  for (const slice of pendingSlices) {
    _dirtySlices.add(slice);
  }
  if (pendingReposFullSync) _reposFullSync = true;
  for (const id of pendingDirtyRepoIds) _dirtyRepoIds.add(id);
  for (const id of pendingDeletedRepoIds) _deletedRepoIds.add(id);
  if (pendingReleasesFullSync) _releasesFullSync = true;
  for (const id of pendingDirtyReleaseIds) _dirtyReleaseIds.add(id);
  for (const id of pendingDirtyReleaseReadIds) _dirtyReleaseReadIds.add(id);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // If only an in-flight push is pending, wait for that snapshot instead of
    // requesting another push: with no dirty slices left, pushToBackend would
    // fall back to uploading all 7 slices on a profile switch.
    const flushPromise =
      inFlightPush && pendingSlices.size === 0 && !debouncePending ? inFlightPush : syncToBackend();
    await Promise.race([
      flushPromise,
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

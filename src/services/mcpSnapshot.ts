import type { AdoptionStatus, AppState, Category, Gist, Release, Repository } from '../types';
import type {
  McpDataSnapshot,
  McpDataSnapshotPatch,
  McpSnapshotRelease,
  McpSnapshotRepository,
  McpVectorRuntimeConfig,
} from './electronProxy';
import { localSnippetStorage } from './localSnippetStorage';

export const MCP_RELEASE_BODY_MAX_CHARS = 8000;
export const MCP_SNIPPET_CONTENT_MAX_CHARS = 16000;
export const MCP_RELEASE_ASSETS_MAX_ITEMS = 30;

export interface McpSnapshotReleaseAssetSummary {
  id: number;
  name: string;
  size: number;
  download_count: number;
  content_type?: string;
}

export interface McpSnapshotSnippetFile {
  filename: string;
  language: string | null;
  size: number;
  content?: string;
}

export interface McpSnapshotSnippet {
  id: string;
  description: string | null;
  public: boolean;
  html_url: string;
  created_at: string;
  updated_at: string;
  storageScope: 'github' | 'local';
  files: McpSnapshotSnippetFile[];
}

export interface ExtendedMcpSnapshotRepository extends McpSnapshotRepository {
  custom_notes?: string;
  custom_alias?: string;
  adoption_status?: AdoptionStatus;
  last_edited?: string;
}

export interface ExtendedMcpSnapshotRelease extends McpSnapshotRelease {
  repo_full_name?: string;
  body?: string | null;
  assets?: McpSnapshotReleaseAssetSummary[];
}

export interface ExtendedMcpDataSnapshot extends Omit<
  McpDataSnapshot,
  'repositories' | 'releases'
> {
  repositories: ExtendedMcpSnapshotRepository[];
  releases: ExtendedMcpSnapshotRelease[];
  gists?: McpSnapshotSnippet[];
  localSnippets?: McpSnapshotSnippet[];
}

export type McpSnapshotState = Pick<
  AppState,
  | 'repositories'
  | 'customCategories'
  | 'releases'
  | 'vectorSearchConfig'
  | 'embeddingConfigs'
  | 'activeEmbeddingConfig'
> & {
  gists?: Gist[];
  localSnippets?: Gist[];
};

type ReleaseWithOptionalDraft = Release & { draft?: boolean };

interface CachedProjection<T> {
  projected: T;
  hash: string;
}

const repoProjectionCache = new WeakMap<
  Repository,
  CachedProjection<ExtendedMcpSnapshotRepository>
>();
const releaseProjectionCache = new WeakMap<Release, CachedProjection<ExtendedMcpSnapshotRelease>>();
const snippetProjectionCache = new WeakMap<Gist, CachedProjection<McpSnapshotSnippet>>();

function truncateBoundedText(value: string | null | undefined, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}…`;
}

function hashString(serialized: string): string {
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < serialized.length; i += 1) {
    const code = serialized.charCodeAt(i);
    fnv ^= code;
    fnv = Math.imul(fnv, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) ^ code) >>> 0;
  }
  return `${serialized.length}:${fnv.toString(16)}:${djb.toString(16)}`;
}

function projectRepository(repo: Repository): ExtendedMcpSnapshotRepository {
  return {
    id: repo.id,
    name: repo.name,
    full_name: repo.full_name,
    html_url: repo.html_url,
    description: repo.description,
    language: repo.language,
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count,
    forks: repo.forks,
    ...(repo.open_issues_count !== undefined ? { open_issues_count: repo.open_issues_count } : {}),
    ...(repo.default_branch !== undefined ? { default_branch: repo.default_branch } : {}),
    topics: repo.topics,
    ...(repo.license !== undefined ? { license: repo.license } : {}),
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    ...(repo.starred_at !== undefined ? { starred_at: repo.starred_at } : {}),
    ...(repo.archived !== undefined ? { archived: repo.archived } : {}),
    ...(repo.disabled !== undefined ? { disabled: repo.disabled } : {}),
    ...(repo.fork !== undefined ? { fork: repo.fork } : {}),
    ...(repo.is_template !== undefined ? { is_template: repo.is_template } : {}),
    ...(repo.has_fetched_releases !== undefined
      ? { has_fetched_releases: repo.has_fetched_releases }
      : {}),
    ...(repo.ai_summary !== undefined ? { ai_summary: repo.ai_summary } : {}),
    ...(repo.ai_tags !== undefined ? { ai_tags: repo.ai_tags } : {}),
    ...(repo.ai_platforms !== undefined ? { ai_platforms: repo.ai_platforms } : {}),
    ...(repo.analyzed_at !== undefined ? { analyzed_at: repo.analyzed_at } : {}),
    ...(repo.analysis_failed !== undefined ? { analysis_failed: repo.analysis_failed } : {}),
    ...(repo.subscribed_to_releases !== undefined
      ? { subscribed_to_releases: repo.subscribed_to_releases }
      : {}),
    ...(repo.custom_description !== undefined
      ? { custom_description: repo.custom_description }
      : {}),
    ...(repo.custom_alias !== undefined ? { custom_alias: repo.custom_alias } : {}),
    ...(repo.custom_notes !== undefined ? { custom_notes: repo.custom_notes } : {}),
    ...(repo.custom_tags !== undefined ? { custom_tags: repo.custom_tags } : {}),
    ...(repo.custom_category !== undefined ? { custom_category: repo.custom_category } : {}),
    ...(repo.category_locked !== undefined ? { category_locked: repo.category_locked } : {}),
    ...(repo.adoption_status !== undefined ? { adoption_status: repo.adoption_status } : {}),
  };
}

function projectRelease(release: ReleaseWithOptionalDraft): ExtendedMcpSnapshotRelease {
  const projectedAssets = Array.isArray(release.assets)
    ? release.assets.slice(0, MCP_RELEASE_ASSETS_MAX_ITEMS).map((asset) => ({
        id: asset.id,
        name: asset.name,
        size: asset.size,
        download_count: asset.download_count,
        ...(asset.content_type ? { content_type: asset.content_type } : {}),
      }))
    : undefined;
  const boundedBody =
    release.body !== undefined
      ? truncateBoundedText(release.body, MCP_RELEASE_BODY_MAX_CHARS)
      : undefined;

  return {
    id: release.id,
    repo_id: release.repository.id,
    ...(release.repository.full_name ? { repo_full_name: release.repository.full_name } : {}),
    tag_name: release.tag_name,
    name: release.name,
    html_url: release.html_url,
    published_at: release.published_at,
    ...(release.prerelease !== undefined ? { prerelease: release.prerelease } : {}),
    ...(typeof release.draft === 'boolean' ? { draft: release.draft } : {}),
    ...(boundedBody !== undefined ? { body: boundedBody } : {}),
    ...(projectedAssets && projectedAssets.length > 0 ? { assets: projectedAssets } : {}),
  };
}

function projectSnippet(gist: Gist, fallbackScope: 'github' | 'local'): McpSnapshotSnippet {
  const filesObj = gist.files && typeof gist.files === 'object' ? gist.files : {};
  const files: McpSnapshotSnippetFile[] = Object.entries(filesObj).map(([key, file]) => ({
    filename: file?.filename || key,
    language: file?.language ?? null,
    size: typeof file?.size === 'number' ? file.size : (file?.content?.length ?? 0),
    ...(typeof file?.content === 'string'
      ? { content: truncateBoundedText(file.content, MCP_SNIPPET_CONTENT_MAX_CHARS) ?? '' }
      : {}),
  }));
  return {
    id: gist.id,
    description: gist.description ?? null,
    public: Boolean(gist.public),
    html_url: gist.html_url || '',
    created_at: gist.created_at,
    updated_at: gist.updated_at,
    storageScope: gist.storageScope === 'local' ? 'local' : fallbackScope,
    files,
  };
}

function getCachedRepositoryProjection(
  repo: Repository,
): CachedProjection<ExtendedMcpSnapshotRepository> {
  const cached = repoProjectionCache.get(repo);
  if (cached) return cached;
  const projected = projectRepository(repo);
  const entry = { projected, hash: hashString(JSON.stringify(projected)) };
  repoProjectionCache.set(repo, entry);
  return entry;
}

function getCachedReleaseProjection(
  release: Release,
): CachedProjection<ExtendedMcpSnapshotRelease> {
  const cached = releaseProjectionCache.get(release);
  if (cached) return cached;
  const projected = projectRelease(release as ReleaseWithOptionalDraft);
  const entry = { projected, hash: hashString(JSON.stringify(projected)) };
  releaseProjectionCache.set(release, entry);
  return entry;
}

function getCachedSnippetProjection(
  gist: Gist,
  fallbackScope: 'github' | 'local',
): CachedProjection<McpSnapshotSnippet> {
  const cached = snippetProjectionCache.get(gist);
  if (
    cached &&
    cached.projected.storageScope === (gist.storageScope === 'local' ? 'local' : fallbackScope)
  ) {
    return cached;
  }
  const projected = projectSnippet(gist, fallbackScope);
  const entry = { projected, hash: hashString(JSON.stringify(projected)) };
  snippetProjectionCache.set(gist, entry);
  return entry;
}

function projectVectorSearchConfig(state: McpSnapshotState): McpVectorRuntimeConfig {
  const vectorSearchConfig = state.vectorSearchConfig;
  const embedding =
    state.embeddingConfigs.find((config) => config.id === vectorSearchConfig.embeddingConfigId) ||
    state.embeddingConfigs.find((config) => config.id === state.activeEmbeddingConfig) ||
    null;

  return {
    enabled: !!vectorSearchConfig.enabled,
    workerUrl: vectorSearchConfig.workerUrl || '',
    authToken: vectorSearchConfig.authToken || '',
    searchThreshold: vectorSearchConfig.searchThreshold,
    searchTopK: vectorSearchConfig.searchTopK,
    embedding: embedding
      ? {
          apiType: embedding.apiType,
          baseUrl: embedding.baseUrl || '',
          apiKey: embedding.apiKey || '',
          model: embedding.model || '',
          dimensions: embedding.dimensions,
        }
      : null,
  };
}

export async function loadLocalSnippetsForMcpSnapshot(): Promise<Gist[]> {
  try {
    return await localSnippetStorage.loadAll();
  } catch {
    return [];
  }
}

export function buildMcpDataSnapshot(
  state: McpSnapshotState,
  snapshotAt: string,
): ExtendedMcpDataSnapshot {
  const gists = Array.isArray(state.gists)
    ? state.gists.map((gist) => getCachedSnippetProjection(gist, 'github').projected)
    : [];
  const localSnippets = Array.isArray(state.localSnippets)
    ? state.localSnippets.map((snippet) => getCachedSnippetProjection(snippet, 'local').projected)
    : [];

  return {
    repositories: state.repositories.map((repo) => getCachedRepositoryProjection(repo).projected),
    customCategories: state.customCategories,
    releases: state.releases.map((release) => getCachedReleaseProjection(release).projected),
    vectorSearchConfig: projectVectorSearchConfig(state),
    ...(gists.length > 0 || state.gists !== undefined ? { gists } : {}),
    ...(localSnippets.length > 0 || state.localSnippets !== undefined ? { localSnippets } : {}),
    snapshotAt,
  };
}

export async function buildMcpDataSnapshotWithLocalSnippets(
  state: McpSnapshotState,
  snapshotAt: string,
): Promise<ExtendedMcpDataSnapshot> {
  const localSnippets =
    state.localSnippets !== undefined
      ? state.localSnippets
      : await loadLocalSnippetsForMcpSnapshot();
  return buildMcpDataSnapshot({ ...state, localSnippets }, snapshotAt);
}

/**
 * Computes a deterministic fingerprint of the projected MCP snapshot payload,
 * excluding `snapshotAt`, so non-MCP mutations (e.g. release read-state toggles)
 * produce identical fingerprints and skip redundant IPC pushes.
 */
export function computeMcpSnapshotFingerprint(
  snapshot: Pick<
    ExtendedMcpDataSnapshot,
    | 'repositories'
    | 'customCategories'
    | 'releases'
    | 'vectorSearchConfig'
    | 'gists'
    | 'localSnippets'
  >,
): string {
  const serialized = JSON.stringify({
    repositories: snapshot.repositories,
    customCategories: snapshot.customCategories,
    releases: snapshot.releases,
    vectorSearchConfig: snapshot.vectorSearchConfig,
    ...(snapshot.gists !== undefined ? { gists: snapshot.gists } : {}),
    ...(snapshot.localSnippets !== undefined ? { localSnippets: snapshot.localSnippets } : {}),
  });
  return hashString(serialized);
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function computeDefaultMergedOrder(
  prevOrder: readonly number[],
  removeSet: ReadonlySet<number>,
  upserts: ReadonlyArray<{ id: number }>,
): number[] {
  const merged: number[] = [];
  const seen = new Set<number>();
  for (const id of prevOrder) {
    if (removeSet.has(id)) continue;
    merged.push(id);
    seen.add(id);
  }
  for (const item of upserts) {
    if (!seen.has(item.id) && !removeSet.has(item.id)) {
      merged.push(item.id);
      seen.add(item.id);
    }
  }
  return merged;
}

export type McpSnapshotDiff =
  | { kind: 'full'; snapshot: ExtendedMcpDataSnapshot; commit: () => void }
  | { kind: 'patch'; patch: McpDataSnapshotPatch; commit: () => void }
  | { kind: 'noop'; commit: () => void };

export interface McpSnapshotTracker {
  diff: (state: McpSnapshotState, snapshotAt: string) => McpSnapshotDiff;
  buildFullAndCommit: (state: McpSnapshotState, snapshotAt: string) => ExtendedMcpDataSnapshot;
  reset: () => void;
}

/**
 * Tracks per-item projection hashes across store updates so the Electron MCP
 * bridge can skip non-projected mutations (e.g. `release.is_read`) without full
 * `JSON.stringify` and emit O(k) incremental patches for real changes.
 */
export function createMcpSnapshotTracker(): McpSnapshotTracker {
  let initialized = false;
  let prevRepositoriesRef: Repository[] | null = null;
  let prevReleasesRef: Release[] | null = null;
  let prevCategoriesRef: Category[] | null = null;
  let prevVectorSearchConfigRef: McpSnapshotState['vectorSearchConfig'] | null = null;
  let prevEmbeddingConfigsRef: McpSnapshotState['embeddingConfigs'] | null = null;
  let prevActiveEmbeddingConfig: string | null = null;
  let prevGistsRef: Gist[] | undefined;
  let prevLocalSnippetsRef: Gist[] | undefined;

  let repoHashes = new Map<number, string>();
  let repoOrder: number[] = [];
  let releaseHashes = new Map<number, string>();
  let releaseOrder: number[] = [];
  let categoriesHash: string | null = null;
  let vectorConfigHash: string | null = null;
  let gistsHash: string | null = null;
  let localSnippetsHash: string | null = null;

  function computeFullState(state: McpSnapshotState, snapshotAt: string) {
    const nextRepoHashes = new Map<number, string>();
    const nextRepoOrder: number[] = [];
    const projectedRepos: ExtendedMcpSnapshotRepository[] = new Array(state.repositories.length);
    for (let i = 0; i < state.repositories.length; i += 1) {
      const repo = state.repositories[i];
      const { projected, hash } = getCachedRepositoryProjection(repo);
      projectedRepos[i] = projected;
      nextRepoHashes.set(repo.id, hash);
      nextRepoOrder.push(repo.id);
    }

    const nextReleaseHashes = new Map<number, string>();
    const nextReleaseOrder: number[] = [];
    const projectedReleases: ExtendedMcpSnapshotRelease[] = new Array(state.releases.length);
    for (let i = 0; i < state.releases.length; i += 1) {
      const release = state.releases[i];
      const { projected, hash } = getCachedReleaseProjection(release);
      projectedReleases[i] = projected;
      nextReleaseHashes.set(release.id, hash);
      nextReleaseOrder.push(release.id);
    }

    const projectedGists = Array.isArray(state.gists)
      ? state.gists.map((gist) => getCachedSnippetProjection(gist, 'github').projected)
      : undefined;
    const projectedLocalSnippets = Array.isArray(state.localSnippets)
      ? state.localSnippets.map((snippet) => getCachedSnippetProjection(snippet, 'local').projected)
      : undefined;

    const nextCategoriesHash = hashString(JSON.stringify(state.customCategories));
    const projectedVector = projectVectorSearchConfig(state);
    const nextVectorHash = hashString(JSON.stringify(projectedVector));
    const nextGistsHash =
      projectedGists !== undefined ? hashString(JSON.stringify(projectedGists)) : null;
    const nextLocalSnippetsHash =
      projectedLocalSnippets !== undefined
        ? hashString(JSON.stringify(projectedLocalSnippets))
        : null;

    const snapshot: ExtendedMcpDataSnapshot = {
      repositories: projectedRepos,
      customCategories: state.customCategories,
      releases: projectedReleases,
      vectorSearchConfig: projectedVector,
      ...(projectedGists !== undefined ? { gists: projectedGists } : {}),
      ...(projectedLocalSnippets !== undefined ? { localSnippets: projectedLocalSnippets } : {}),
      snapshotAt,
    };

    const commit = () => {
      initialized = true;
      prevRepositoriesRef = state.repositories;
      prevReleasesRef = state.releases;
      prevCategoriesRef = state.customCategories;
      prevVectorSearchConfigRef = state.vectorSearchConfig;
      prevEmbeddingConfigsRef = state.embeddingConfigs;
      prevActiveEmbeddingConfig = state.activeEmbeddingConfig;
      prevGistsRef = state.gists;
      prevLocalSnippetsRef = state.localSnippets;
      repoHashes = nextRepoHashes;
      repoOrder = nextRepoOrder;
      releaseHashes = nextReleaseHashes;
      releaseOrder = nextReleaseOrder;
      categoriesHash = nextCategoriesHash;
      vectorConfigHash = nextVectorHash;
      gistsHash = nextGistsHash;
      localSnippetsHash = nextLocalSnippetsHash;
    };

    return { snapshot, commit };
  }

  return {
    diff(state: McpSnapshotState, snapshotAt: string): McpSnapshotDiff {
      if (!initialized) {
        const { snapshot, commit } = computeFullState(state, snapshotAt);
        return { kind: 'full', snapshot, commit };
      }

      // If gists or localSnippets changed, emit a full snapshot so the Electron
      // main process receives the updated snippet collections directly.
      if (state.gists !== prevGistsRef || state.localSnippets !== prevLocalSnippetsRef) {
        const nextGistsHash = Array.isArray(state.gists)
          ? hashString(
              JSON.stringify(
                state.gists.map((gist) => getCachedSnippetProjection(gist, 'github').projected),
              ),
            )
          : null;
        const nextLocalSnippetsHash = Array.isArray(state.localSnippets)
          ? hashString(
              JSON.stringify(
                state.localSnippets.map(
                  (snippet) => getCachedSnippetProjection(snippet, 'local').projected,
                ),
              ),
            )
          : null;
        if (nextGistsHash !== gistsHash || nextLocalSnippetsHash !== localSnippetsHash) {
          const { snapshot, commit } = computeFullState(state, snapshotAt);
          return { kind: 'full', snapshot, commit };
        }
      }

      let hasChanges = false;
      const patch: McpDataSnapshotPatch = { snapshotAt };

      // 1. Repositories slice
      let nextRepoHashes = repoHashes;
      let nextRepoOrder = repoOrder;
      if (state.repositories !== prevRepositoriesRef) {
        nextRepoHashes = new Map<number, string>();
        nextRepoOrder = new Array<number>(state.repositories.length);
        const upsertRepositories: McpSnapshotRepository[] = [];
        for (let i = 0; i < state.repositories.length; i += 1) {
          const repo = state.repositories[i];
          const { projected, hash } = getCachedRepositoryProjection(repo);
          nextRepoHashes.set(repo.id, hash);
          nextRepoOrder[i] = repo.id;
          if (repoHashes.get(repo.id) !== hash) {
            upsertRepositories.push(projected);
          }
        }
        const removeRepositoryIds: number[] = [];
        for (const oldId of repoHashes.keys()) {
          if (!nextRepoHashes.has(oldId)) {
            removeRepositoryIds.push(oldId);
          }
        }
        const removeSet = new Set(removeRepositoryIds);
        const defaultOrder = computeDefaultMergedOrder(repoOrder, removeSet, upsertRepositories);
        const orderChanged = !arraysEqual(defaultOrder, nextRepoOrder);

        if (upsertRepositories.length > 0) {
          patch.upsertRepositories = upsertRepositories;
          hasChanges = true;
        }
        if (removeRepositoryIds.length > 0) {
          patch.removeRepositoryIds = removeRepositoryIds;
          hasChanges = true;
        }
        if (orderChanged) {
          patch.repositoryOrder = nextRepoOrder;
          hasChanges = true;
        }
      }

      // 2. Releases slice
      let nextReleaseHashes = releaseHashes;
      let nextReleaseOrder = releaseOrder;
      if (state.releases !== prevReleasesRef) {
        nextReleaseHashes = new Map<number, string>();
        nextReleaseOrder = new Array<number>(state.releases.length);
        const upsertReleases: McpSnapshotRelease[] = [];
        for (let i = 0; i < state.releases.length; i += 1) {
          const release = state.releases[i];
          const { projected, hash } = getCachedReleaseProjection(release);
          nextReleaseHashes.set(release.id, hash);
          nextReleaseOrder[i] = release.id;
          if (releaseHashes.get(release.id) !== hash) {
            upsertReleases.push(projected);
          }
        }
        const removeReleaseIds: number[] = [];
        for (const oldId of releaseHashes.keys()) {
          if (!nextReleaseHashes.has(oldId)) {
            removeReleaseIds.push(oldId);
          }
        }
        const removeSet = new Set(removeReleaseIds);
        const defaultOrder = computeDefaultMergedOrder(releaseOrder, removeSet, upsertReleases);
        const orderChanged = !arraysEqual(defaultOrder, nextReleaseOrder);

        if (upsertReleases.length > 0) {
          patch.upsertReleases = upsertReleases;
          hasChanges = true;
        }
        if (removeReleaseIds.length > 0) {
          patch.removeReleaseIds = removeReleaseIds;
          hasChanges = true;
        }
        if (orderChanged) {
          patch.releaseOrder = nextReleaseOrder;
          hasChanges = true;
        }
      }

      // 3. Custom categories slice
      let nextCategoriesHash = categoriesHash;
      if (state.customCategories !== prevCategoriesRef) {
        const computed = hashString(JSON.stringify(state.customCategories));
        if (computed !== categoriesHash) {
          patch.customCategories = state.customCategories;
          nextCategoriesHash = computed;
          hasChanges = true;
        }
      }

      // 4. Vector search config + embeddings slice
      let nextVectorHash = vectorConfigHash;
      if (
        state.vectorSearchConfig !== prevVectorSearchConfigRef ||
        state.embeddingConfigs !== prevEmbeddingConfigsRef ||
        state.activeEmbeddingConfig !== prevActiveEmbeddingConfig
      ) {
        const projectedVector = projectVectorSearchConfig(state);
        const computed = hashString(JSON.stringify(projectedVector));
        if (computed !== vectorConfigHash) {
          patch.vectorSearchConfig = projectedVector;
          nextVectorHash = computed;
          hasChanges = true;
        }
      }

      const commit = () => {
        prevRepositoriesRef = state.repositories;
        prevReleasesRef = state.releases;
        prevCategoriesRef = state.customCategories;
        prevVectorSearchConfigRef = state.vectorSearchConfig;
        prevEmbeddingConfigsRef = state.embeddingConfigs;
        prevActiveEmbeddingConfig = state.activeEmbeddingConfig;
        prevGistsRef = state.gists;
        prevLocalSnippetsRef = state.localSnippets;
        repoHashes = nextRepoHashes;
        repoOrder = nextRepoOrder;
        releaseHashes = nextReleaseHashes;
        releaseOrder = nextReleaseOrder;
        categoriesHash = nextCategoriesHash;
        vectorConfigHash = nextVectorHash;
      };

      if (!hasChanges) {
        return { kind: 'noop', commit };
      }
      return { kind: 'patch', patch, commit };
    },

    buildFullAndCommit(state: McpSnapshotState, snapshotAt: string): ExtendedMcpDataSnapshot {
      const { snapshot, commit } = computeFullState(state, snapshotAt);
      commit();
      return snapshot;
    },

    reset() {
      initialized = false;
      prevRepositoriesRef = null;
      prevReleasesRef = null;
      prevCategoriesRef = null;
      prevVectorSearchConfigRef = null;
      prevEmbeddingConfigsRef = null;
      prevActiveEmbeddingConfig = null;
      prevGistsRef = undefined;
      prevLocalSnippetsRef = undefined;
      repoHashes = new Map();
      repoOrder = [];
      releaseHashes = new Map();
      releaseOrder = [];
      categoriesHash = null;
      vectorConfigHash = null;
      gistsHash = null;
      localSnippetsHash = null;
    },
  };
}

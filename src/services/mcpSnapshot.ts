import type { AppState, Category, Release, Repository } from '../types';
import type {
  McpDataSnapshot,
  McpDataSnapshotPatch,
  McpSnapshotRelease,
  McpSnapshotRepository,
  McpVectorRuntimeConfig,
} from './electronProxy';

export type McpSnapshotState = Pick<
  AppState,
  | 'repositories'
  | 'customCategories'
  | 'releases'
  | 'vectorSearchConfig'
  | 'embeddingConfigs'
  | 'activeEmbeddingConfig'
>;

type ReleaseWithOptionalDraft = Release & { draft?: boolean };

interface CachedProjection<T> {
  projected: T;
  hash: string;
}

const repoProjectionCache = new WeakMap<Repository, CachedProjection<McpSnapshotRepository>>();
const releaseProjectionCache = new WeakMap<Release, CachedProjection<McpSnapshotRelease>>();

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

function projectRepository(repo: Repository): McpSnapshotRepository {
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
    ...(repo.custom_tags !== undefined ? { custom_tags: repo.custom_tags } : {}),
    ...(repo.custom_category !== undefined ? { custom_category: repo.custom_category } : {}),
    ...(repo.category_locked !== undefined ? { category_locked: repo.category_locked } : {}),
  };
}

function projectRelease(release: ReleaseWithOptionalDraft): McpSnapshotRelease {
  return {
    id: release.id,
    repo_id: release.repository.id,
    tag_name: release.tag_name,
    name: release.name,
    html_url: release.html_url,
    published_at: release.published_at,
    ...(release.prerelease !== undefined ? { prerelease: release.prerelease } : {}),
    ...(typeof release.draft === 'boolean' ? { draft: release.draft } : {}),
  };
}

function getCachedRepositoryProjection(repo: Repository): CachedProjection<McpSnapshotRepository> {
  const cached = repoProjectionCache.get(repo);
  if (cached) return cached;
  const projected = projectRepository(repo);
  const entry = { projected, hash: hashString(JSON.stringify(projected)) };
  repoProjectionCache.set(repo, entry);
  return entry;
}

function getCachedReleaseProjection(release: Release): CachedProjection<McpSnapshotRelease> {
  const cached = releaseProjectionCache.get(release);
  if (cached) return cached;
  const projected = projectRelease(release as ReleaseWithOptionalDraft);
  const entry = { projected, hash: hashString(JSON.stringify(projected)) };
  releaseProjectionCache.set(release, entry);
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

export function buildMcpDataSnapshot(state: McpSnapshotState, snapshotAt: string): McpDataSnapshot {
  return {
    repositories: state.repositories.map((repo) => getCachedRepositoryProjection(repo).projected),
    customCategories: state.customCategories,
    releases: state.releases.map((release) => getCachedReleaseProjection(release).projected),
    vectorSearchConfig: projectVectorSearchConfig(state),
    snapshotAt,
  };
}

/**
 * Computes a deterministic fingerprint of the projected MCP snapshot payload,
 * excluding `snapshotAt`, so non-MCP mutations (e.g. release read-state toggles)
 * produce identical fingerprints and skip redundant IPC pushes.
 */
export function computeMcpSnapshotFingerprint(
  snapshot: Pick<
    McpDataSnapshot,
    'repositories' | 'customCategories' | 'releases' | 'vectorSearchConfig'
  >,
): string {
  const serialized = JSON.stringify({
    repositories: snapshot.repositories,
    customCategories: snapshot.customCategories,
    releases: snapshot.releases,
    vectorSearchConfig: snapshot.vectorSearchConfig,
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
  | { kind: 'full'; snapshot: McpDataSnapshot; commit: () => void }
  | { kind: 'patch'; patch: McpDataSnapshotPatch; commit: () => void }
  | { kind: 'noop'; commit: () => void };

export interface McpSnapshotTracker {
  diff: (state: McpSnapshotState, snapshotAt: string) => McpSnapshotDiff;
  buildFullAndCommit: (state: McpSnapshotState, snapshotAt: string) => McpDataSnapshot;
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

  let repoHashes = new Map<number, string>();
  let repoOrder: number[] = [];
  let releaseHashes = new Map<number, string>();
  let releaseOrder: number[] = [];
  let categoriesHash: string | null = null;
  let vectorConfigHash: string | null = null;

  function computeFullState(state: McpSnapshotState, snapshotAt: string) {
    const nextRepoHashes = new Map<number, string>();
    const nextRepoOrder: number[] = [];
    const projectedRepos: McpSnapshotRepository[] = new Array(state.repositories.length);
    for (let i = 0; i < state.repositories.length; i += 1) {
      const repo = state.repositories[i];
      const { projected, hash } = getCachedRepositoryProjection(repo);
      projectedRepos[i] = projected;
      nextRepoHashes.set(repo.id, hash);
      nextRepoOrder.push(repo.id);
    }

    const nextReleaseHashes = new Map<number, string>();
    const nextReleaseOrder: number[] = [];
    const projectedReleases: McpSnapshotRelease[] = new Array(state.releases.length);
    for (let i = 0; i < state.releases.length; i += 1) {
      const release = state.releases[i];
      const { projected, hash } = getCachedReleaseProjection(release);
      projectedReleases[i] = projected;
      nextReleaseHashes.set(release.id, hash);
      nextReleaseOrder.push(release.id);
    }

    const nextCategoriesHash = hashString(JSON.stringify(state.customCategories));
    const projectedVector = projectVectorSearchConfig(state);
    const nextVectorHash = hashString(JSON.stringify(projectedVector));

    const snapshot: McpDataSnapshot = {
      repositories: projectedRepos,
      customCategories: state.customCategories,
      releases: projectedReleases,
      vectorSearchConfig: projectedVector,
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
      repoHashes = nextRepoHashes;
      repoOrder = nextRepoOrder;
      releaseHashes = nextReleaseHashes;
      releaseOrder = nextReleaseOrder;
      categoriesHash = nextCategoriesHash;
      vectorConfigHash = nextVectorHash;
    };

    return { snapshot, commit };
  }

  return {
    diff(state: McpSnapshotState, snapshotAt: string): McpSnapshotDiff {
      if (!initialized) {
        const { snapshot, commit } = computeFullState(state, snapshotAt);
        return { kind: 'full', snapshot, commit };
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

    buildFullAndCommit(state: McpSnapshotState, snapshotAt: string): McpDataSnapshot {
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
      repoHashes = new Map();
      repoOrder = [];
      releaseHashes = new Map();
      releaseOrder = [];
      categoriesHash = null;
      vectorConfigHash = null;
    },
  };
}

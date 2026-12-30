import type { Release, Repository } from '../types';
import type {
  PluginDataSnapshot,
  PluginDataSnapshotPatch,
  PluginSnapshotRelease,
  PluginSnapshotRepository,
} from './types';

export interface PluginSnapshotNeeds {
  repositories: boolean;
  releases: boolean;
}

const MAX_RELEASE_ASSETS = 500;
const MAX_RELEASE_BODY_LENGTH = 32 * 1024;
const MAX_TOPICS = 100;
/**
 * Keep the serialized plugin snapshot safely below the main process 64 MiB
 * `MAX_SNAPSHOT_BYTES` guard so large release histories never fail IPC sync.
 */
export const MAX_PLUGIN_SNAPSHOT_BYTES = 48 * 1024 * 1024;
const RECENT_RELEASES_KEEP_BODIES = 200;
const RECENT_RELEASES_KEEP_ASSETS = 500;

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function measureUtf8Bytes(text: string): number {
  if (utf8Encoder) return utf8Encoder.encode(text).byteLength;
  return text.length * 2;
}

function estimateSnapshotBytes(
  repositories: readonly PluginSnapshotRepository[],
  releases: readonly PluginSnapshotRelease[],
): number {
  return measureUtf8Bytes(JSON.stringify({ repositories, releases }));
}

function sortIndicesByNewestRelease(releases: readonly PluginSnapshotRelease[]): number[] {
  return releases
    .map((release, index) => ({
      index,
      ts: Date.parse(release.published_at || '') || 0,
    }))
    .sort((a, b) => b.ts - a.ts)
    .map((entry) => entry.index);
}

/**
 * Enforce a hard serialized byte budget on a plugin data snapshot.
 * Progressively trims older release bodies, then older release assets, and
 * finally oldest release entries so the payload stays within `maxBytes`.
 */
export function enforcePluginSnapshotBudget(
  repositories: PluginSnapshotRepository[],
  releases: PluginSnapshotRelease[],
  maxBytes: number = MAX_PLUGIN_SNAPSHOT_BYTES,
): {
  repositories: PluginSnapshotRepository[];
  releases: PluginSnapshotRelease[];
  trimmed: boolean;
} {
  if (releases.length === 0) {
    return { repositories, releases, trimmed: false };
  }
  if (estimateSnapshotBytes(repositories, releases) <= maxBytes) {
    return { repositories, releases, trimmed: false };
  }

  const newestOrder = sortIndicesByNewestRelease(releases);
  const keepBodySet = new Set(newestOrder.slice(0, RECENT_RELEASES_KEEP_BODIES));

  // Pass 1: strip release bodies from older releases first
  let workingReleases = releases.map((release, index) =>
    keepBodySet.has(index) || release.body === null ? release : { ...release, body: null },
  );
  if (estimateSnapshotBytes(repositories, workingReleases) <= maxBytes) {
    return { repositories, releases: workingReleases, trimmed: true };
  }

  // Pass 2: strip all remaining release bodies
  workingReleases = workingReleases.map((release) =>
    release.body === null ? release : { ...release, body: null },
  );
  if (estimateSnapshotBytes(repositories, workingReleases) <= maxBytes) {
    return { repositories, releases: workingReleases, trimmed: true };
  }

  // Pass 3: strip assets from older releases
  const keepAssetsSet = new Set(newestOrder.slice(0, RECENT_RELEASES_KEEP_ASSETS));
  workingReleases = workingReleases.map((release, index) =>
    keepAssetsSet.has(index) || release.assets.length === 0 ? release : { ...release, assets: [] },
  );
  if (estimateSnapshotBytes(repositories, workingReleases) <= maxBytes) {
    return { repositories, releases: workingReleases, trimmed: true };
  }

  // Pass 4: strip all release assets
  workingReleases = workingReleases.map((release) =>
    release.assets.length === 0 ? release : { ...release, assets: [] },
  );
  if (estimateSnapshotBytes(repositories, workingReleases) <= maxBytes) {
    return { repositories, releases: workingReleases, trimmed: true };
  }

  // Pass 5: binary-search the maximum count of newest releases that fits in budget
  const newestFirst = newestOrder.map((index) => workingReleases[index]);
  let low = 0;
  let high = newestFirst.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (estimateSnapshotBytes(repositories, newestFirst.slice(0, mid)) <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return {
    repositories,
    releases: newestFirst.slice(0, low),
    trimmed: true,
  };
}

interface CachedProjection<T> {
  projected: T;
  hash: string;
}

const repoProjectionCache = new WeakMap<Repository, CachedProjection<PluginSnapshotRepository>>();
const releaseProjectionCache = new WeakMap<Release, CachedProjection<PluginSnapshotRelease>>();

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

export function projectPluginRepository(repo: Repository): PluginSnapshotRepository {
  return {
    id: repo.id,
    name: repo.name,
    full_name: repo.full_name,
    description: typeof repo.description === 'string' ? repo.description : null,
    html_url: repo.html_url,
    stargazers_count: Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : 0,
    forks_count: Number.isFinite(repo.forks_count) ? repo.forks_count : 0,
    language: typeof repo.language === 'string' ? repo.language : null,
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    owner: { login: repo.owner?.login ?? '' },
    topics: Array.isArray(repo.topics)
      ? repo.topics
          .filter((topic): topic is string => typeof topic === 'string')
          .slice(0, MAX_TOPICS)
      : [],
    license: typeof repo.license === 'string' ? repo.license : null,
    archived: typeof repo.archived === 'boolean' ? repo.archived : null,
    disabled: typeof repo.disabled === 'boolean' ? repo.disabled : null,
    fork: typeof repo.fork === 'boolean' ? repo.fork : null,
    is_template: typeof repo.is_template === 'boolean' ? repo.is_template : null,
    open_issues_count: Number.isFinite(repo.open_issues_count) ? repo.open_issues_count! : null,
    default_branch: typeof repo.default_branch === 'string' ? repo.default_branch : null,
    has_fetched_releases: repo.has_fetched_releases === true,
  };
}

export function projectPluginRelease(release: Release): PluginSnapshotRelease {
  const rawAssets = Array.isArray(release.assets)
    ? release.assets.slice(0, MAX_RELEASE_ASSETS)
    : [];
  const assets = rawAssets.map((asset) => ({
    id: asset.id,
    name: asset.name,
    size: Number.isFinite(asset.size) && asset.size >= 0 ? asset.size : 0,
    download_count:
      Number.isFinite(asset.download_count) && asset.download_count >= 0 ? asset.download_count : 0,
    browser_download_url: asset.browser_download_url,
    content_type: asset.content_type,
    created_at: asset.created_at,
    updated_at: asset.updated_at,
  }));

  return {
    id: release.id,
    tag_name: release.tag_name,
    name: typeof release.name === 'string' ? release.name : null,
    body: typeof release.body === 'string' ? release.body.slice(0, MAX_RELEASE_BODY_LENGTH) : null,
    published_at: release.published_at,
    html_url: release.html_url,
    prerelease: release.prerelease === true,
    repository: {
      id: release.repository.id,
      full_name: release.repository.full_name,
      name: release.repository.name,
    },
    assets,
  };
}

export function getCachedPluginRepositoryProjection(
  repo: Repository,
): CachedProjection<PluginSnapshotRepository> {
  const cached = repoProjectionCache.get(repo);
  if (cached) return cached;
  const projected = projectPluginRepository(repo);
  const entry: CachedProjection<PluginSnapshotRepository> = {
    projected,
    hash: hashString(JSON.stringify(projected)),
  };
  repoProjectionCache.set(repo, entry);
  return entry;
}

export function getCachedPluginReleaseProjection(
  release: Release,
): CachedProjection<PluginSnapshotRelease> {
  const cached = releaseProjectionCache.get(release);
  if (cached) return cached;
  const projected = projectPluginRelease(release);
  const entry: CachedProjection<PluginSnapshotRelease> = {
    projected,
    hash: hashString(JSON.stringify(projected)),
  };
  releaseProjectionCache.set(release, entry);
  return entry;
}

export type PluginSnapshotSyncPlan =
  | { kind: 'noop' }
  | { kind: 'full'; snapshot: PluginDataSnapshot; commit: () => void }
  | { kind: 'patch'; patch: PluginDataSnapshotPatch; commit: () => void };

export interface PluginSnapshotTracker {
  planSync(input: {
    repositories: readonly Repository[];
    releases: readonly Release[];
    needs: PluginSnapshotNeeds;
    allowPatch: boolean;
  }): PluginSnapshotSyncPlan;
  buildFullSync(input: {
    repositories: readonly Repository[];
    releases: readonly Release[];
    needs: PluginSnapshotNeeds;
  }): { snapshot: PluginDataSnapshot; commit: () => void };
  reset(): void;
}

interface ShardProjection<TProjected> {
  items: TProjected[];
  hashes: Map<number, string>;
}

function projectRepositoriesShard(
  repositories: readonly Repository[],
): ShardProjection<PluginSnapshotRepository> {
  const items: PluginSnapshotRepository[] = [];
  const hashes = new Map<number, string>();
  for (const repo of repositories) {
    const cached = getCachedPluginRepositoryProjection(repo);
    items.push(cached.projected);
    hashes.set(cached.projected.id, cached.hash);
  }
  return { items, hashes };
}

function projectReleasesShard(
  releases: readonly Release[],
): ShardProjection<PluginSnapshotRelease> {
  const items: PluginSnapshotRelease[] = [];
  const hashes = new Map<number, string>();
  for (const release of releases) {
    const cached = getCachedPluginReleaseProjection(release);
    items.push(cached.projected);
    hashes.set(cached.projected.id, cached.hash);
  }
  return { items, hashes };
}

function diffProjectedShard<TProjected extends { id: number }>(
  prevHashes: Map<number, string>,
  items: readonly TProjected[],
  hashes: Map<number, string>,
): {
  upserts: TProjected[];
  removeIds: number[];
  nextHashes: Map<number, string>;
} {
  const latestProjected = new Map<number, TProjected>();
  for (const item of items) {
    latestProjected.set(item.id, item);
  }

  const upserts: TProjected[] = [];
  for (const [id, hash] of hashes.entries()) {
    if (prevHashes.get(id) !== hash) {
      const projected = latestProjected.get(id);
      if (projected) upserts.push(projected);
    }
  }

  const removeIds: number[] = [];
  for (const id of prevHashes.keys()) {
    if (!hashes.has(id)) {
      removeIds.push(id);
    }
  }

  return { upserts, removeIds, nextHashes: hashes };
}

function hashesEqual(first: Map<number, string>, second: Map<number, string>): boolean {
  if (first.size !== second.size) return false;
  for (const [id, hash] of first) {
    if (second.get(id) !== hash) return false;
  }
  return true;
}

export function createPluginSnapshotTracker(
  maxSnapshotBytes: number = MAX_PLUGIN_SNAPSHOT_BYTES,
): PluginSnapshotTracker {
  let initialized = false;
  let trackedRepoHashes = new Map<number, string>();
  let trackedReleaseHashes = new Map<number, string>();
  let trackedNeeds: PluginSnapshotNeeds = { repositories: false, releases: false };

  function computeShards(input: {
    repositories: readonly Repository[];
    releases: readonly Release[];
    needs: PluginSnapshotNeeds;
  }): {
    repoShard: ShardProjection<PluginSnapshotRepository>;
    releaseShard: ShardProjection<PluginSnapshotRelease>;
  } {
    const repoShard = input.needs.repositories
      ? projectRepositoriesShard(input.repositories)
      : { items: [] as PluginSnapshotRepository[], hashes: new Map<number, string>() };
    const releaseShard = input.needs.releases
      ? projectReleasesShard(input.releases)
      : { items: [] as PluginSnapshotRelease[], hashes: new Map<number, string>() };

    const budgeted = enforcePluginSnapshotBudget(
      repoShard.items,
      releaseShard.items,
      maxSnapshotBytes,
    );
    if (budgeted.trimmed) {
      return {
        repoShard,
        releaseShard: {
          items: budgeted.releases,
          hashes: new Map(
            budgeted.releases.map((release) => [release.id, hashString(JSON.stringify(release))]),
          ),
        },
      };
    }
    return { repoShard, releaseShard };
  }

  function buildFullSync(input: {
    repositories: readonly Repository[];
    releases: readonly Release[];
    needs: PluginSnapshotNeeds;
  }): { snapshot: PluginDataSnapshot; commit: () => void } {
    const { repoShard, releaseShard } = computeShards(input);
    const nextNeeds = {
      repositories: input.needs.repositories,
      releases: input.needs.releases,
    };

    return {
      snapshot: {
        repositories: repoShard.items,
        releases: releaseShard.items,
      },
      commit: () => {
        initialized = nextNeeds.repositories || nextNeeds.releases;
        trackedNeeds = nextNeeds;
        trackedRepoHashes = repoShard.hashes;
        trackedReleaseHashes = releaseShard.hashes;
      },
    };
  }

  return {
    planSync(input): PluginSnapshotSyncPlan {
      const nextAny = input.needs.repositories || input.needs.releases;

      if (!nextAny) {
        if (!initialized) {
          return { kind: 'noop' };
        }
        return {
          kind: 'full',
          snapshot: { repositories: [], releases: [] },
          commit: () => {
            initialized = false;
            trackedNeeds = { repositories: false, releases: false };
            trackedRepoHashes = new Map();
            trackedReleaseHashes = new Map();
          },
        };
      }

      if (!initialized || !input.allowPatch) {
        const full = buildFullSync(input);
        if (initialized && !input.allowPatch) {
          // Even when falling back to pushSnapshot, skip IPC if projected hashes are unchanged
          // and needs did not change.
          const { repoShard, releaseShard } = computeShards(input);
          const repoSame =
            trackedNeeds.repositories === input.needs.repositories &&
            hashesEqual(trackedRepoHashes, repoShard.hashes);
          const releaseSame =
            trackedNeeds.releases === input.needs.releases &&
            hashesEqual(trackedReleaseHashes, releaseShard.hashes);
          if (repoSame && releaseSame) {
            return { kind: 'noop' };
          }
        }
        return { kind: 'full', ...full };
      }

      const patch: PluginDataSnapshotPatch = {};
      let hasChanges = false;
      let nextRepoHashes = trackedRepoHashes;
      let nextReleaseHashes = trackedReleaseHashes;
      const { repoShard, releaseShard } = computeShards(input);

      if (input.needs.repositories) {
        const diff = diffProjectedShard(trackedRepoHashes, repoShard.items, repoShard.hashes);
        nextRepoHashes = diff.nextHashes;
        if (diff.upserts.length > 0) {
          patch.upsertRepositories = diff.upserts;
          hasChanges = true;
        }
        if (diff.removeIds.length > 0) {
          patch.removeRepositoryIds = diff.removeIds;
          hasChanges = true;
        }
      } else if (trackedNeeds.repositories || trackedRepoHashes.size > 0) {
        patch.clearRepositories = true;
        nextRepoHashes = new Map();
        hasChanges = true;
      }

      if (input.needs.releases) {
        const diff = diffProjectedShard(
          trackedReleaseHashes,
          releaseShard.items,
          releaseShard.hashes,
        );
        nextReleaseHashes = diff.nextHashes;
        if (diff.upserts.length > 0) {
          patch.upsertReleases = diff.upserts;
          hasChanges = true;
        }
        if (diff.removeIds.length > 0) {
          patch.removeReleaseIds = diff.removeIds;
          hasChanges = true;
        }
      } else if (trackedNeeds.releases || trackedReleaseHashes.size > 0) {
        patch.clearReleases = true;
        nextReleaseHashes = new Map();
        hasChanges = true;
      }

      if (!hasChanges) {
        // Still update trackedNeeds in case a shard was enabled with 0 items.
        trackedNeeds = {
          repositories: input.needs.repositories,
          releases: input.needs.releases,
        };
        return { kind: 'noop' };
      }

      const nextNeeds = {
        repositories: input.needs.repositories,
        releases: input.needs.releases,
      };

      return {
        kind: 'patch',
        patch,
        commit: () => {
          initialized = true;
          trackedNeeds = nextNeeds;
          trackedRepoHashes = nextRepoHashes;
          trackedReleaseHashes = nextReleaseHashes;
        },
      };
    },

    buildFullSync,

    reset() {
      initialized = false;
      trackedNeeds = { repositories: false, releases: false };
      trackedRepoHashes = new Map();
      trackedReleaseHashes = new Map();
    },
  };
}

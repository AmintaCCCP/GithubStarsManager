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
const MAX_RELEASE_BODY_LENGTH = 256 * 1024;
const MAX_TOPICS = 100;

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

function diffShard<TRaw, TProjected extends { id: number }>(
  prevHashes: Map<number, string>,
  items: readonly TRaw[],
  projectFn: (item: TRaw) => CachedProjection<TProjected>,
): {
  upserts: TProjected[];
  removeIds: number[];
  nextHashes: Map<number, string>;
} {
  const nextHashes = new Map<number, string>();
  const latestProjected = new Map<number, TProjected>();

  for (const item of items) {
    const cached = projectFn(item);
    nextHashes.set(cached.projected.id, cached.hash);
    latestProjected.set(cached.projected.id, cached.projected);
  }

  const upserts: TProjected[] = [];
  for (const [id, hash] of nextHashes.entries()) {
    if (prevHashes.get(id) !== hash) {
      const projected = latestProjected.get(id);
      if (projected) upserts.push(projected);
    }
  }

  const removeIds: number[] = [];
  for (const id of prevHashes.keys()) {
    if (!nextHashes.has(id)) {
      removeIds.push(id);
    }
  }

  return { upserts, removeIds, nextHashes };
}

export function createPluginSnapshotTracker(): PluginSnapshotTracker {
  let initialized = false;
  let trackedRepoHashes = new Map<number, string>();
  let trackedReleaseHashes = new Map<number, string>();
  let trackedNeeds: PluginSnapshotNeeds = { repositories: false, releases: false };

  function buildFullSync(input: {
    repositories: readonly Repository[];
    releases: readonly Release[];
    needs: PluginSnapshotNeeds;
  }): { snapshot: PluginDataSnapshot; commit: () => void } {
    const repoShard = input.needs.repositories
      ? projectRepositoriesShard(input.repositories)
      : { items: [] as PluginSnapshotRepository[], hashes: new Map<number, string>() };
    const releaseShard = input.needs.releases
      ? projectReleasesShard(input.releases)
      : { items: [] as PluginSnapshotRelease[], hashes: new Map<number, string>() };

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
          const repoSame =
            trackedNeeds.repositories === input.needs.repositories &&
            (!input.needs.repositories ||
              (trackedRepoHashes.size ===
                projectRepositoriesShard(input.repositories).hashes.size &&
                diffShard(
                  trackedRepoHashes,
                  input.repositories,
                  getCachedPluginRepositoryProjection,
                ).upserts.length === 0));
          const releaseSame =
            trackedNeeds.releases === input.needs.releases &&
            (!input.needs.releases ||
              (trackedReleaseHashes.size === projectReleasesShard(input.releases).hashes.size &&
                diffShard(trackedReleaseHashes, input.releases, getCachedPluginReleaseProjection)
                  .upserts.length === 0));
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

      if (input.needs.repositories) {
        const diff = diffShard(
          trackedRepoHashes,
          input.repositories,
          getCachedPluginRepositoryProjection,
        );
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
        const diff = diffShard(
          trackedReleaseHashes,
          input.releases,
          getCachedPluginReleaseProjection,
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

'use strict';

const {
  MAX_RELEASE_ASSETS,
  protocolError,
  sanitizeRelease,
  sanitizeRepository,
} = require('./pluginProtocol');

const MAX_SNAPSHOT_REPOSITORIES = 10000;
const MAX_SNAPSHOT_RELEASES = 20000;
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const REPOSITORY_FIXED_BYTES = 360;
const RELEASE_FIXED_BYTES = 180;
const ASSET_FIXED_BYTES = 130;
// Canonical GitHub release asset URLs whose WHATWG URL serialization is
// guaranteed to be byte-for-byte identical (no dot-segments, credentials,
// non-ASCII characters, or uppercase host). Any other string falls back to
// `new URL(value)` for full RFC/WHATWG parsing and validation.
const CANONICAL_GITHUB_ASSET_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\/releases\/download\/[A-Za-z0-9_+-][A-Za-z0-9._+-]*\/[A-Za-z0-9_+-][A-Za-z0-9._+-]*$/;

function utf8Bytes(value) {
  return typeof value === 'string' && value.length > 0 ? Buffer.byteLength(value, 'utf8') : 0;
}

function measureRepositoryBytes(repository) {
  let bytes =
    REPOSITORY_FIXED_BYTES +
    utf8Bytes(repository.name) +
    utf8Bytes(repository.full_name) +
    utf8Bytes(repository.description) +
    utf8Bytes(repository.html_url) +
    utf8Bytes(repository.language) +
    utf8Bytes(repository.created_at) +
    utf8Bytes(repository.updated_at) +
    utf8Bytes(repository.pushed_at) +
    utf8Bytes(repository.owner.login) +
    utf8Bytes(repository.license) +
    utf8Bytes(repository.default_branch);
  for (let i = 0; i < repository.topics.length; i += 1) {
    bytes += 3 + utf8Bytes(repository.topics[i]);
  }
  return bytes;
}

function measureReleaseBytes(normalized) {
  const pub = normalized.public;
  let bytes =
    RELEASE_FIXED_BYTES +
    utf8Bytes(pub.tag_name) +
    utf8Bytes(pub.name) +
    utf8Bytes(pub.body) +
    utf8Bytes(pub.published_at) +
    utf8Bytes(pub.html_url) +
    utf8Bytes(pub.repository.full_name) +
    utf8Bytes(pub.repository.name);
  const { assets } = pub;
  const { assetUrls } = normalized;
  for (let i = 0; i < assets.length; i += 1) {
    const asset = assets[i];
    // Validated URLs are always canonical ASCII, so `.length` equals UTF-8 bytes.
    bytes +=
      ASSET_FIXED_BYTES +
      utf8Bytes(asset.name) +
      utf8Bytes(asset.content_type) +
      utf8Bytes(asset.created_at) +
      utf8Bytes(asset.updated_at) +
      assetUrls[i].length;
  }
  return bytes;
}

function validateAssetDownloadUrl(value) {
  if (typeof value === 'string' && CANONICAL_GITHUB_ASSET_URL_RE.test(value)) {
    return value;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Release asset download URL is invalid');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hostname.toLowerCase() !== 'github.com'
  ) {
    throw protocolError(
      'PLUGIN_SNAPSHOT_INVALID',
      'Release asset download URL must be an HTTPS github.com URL',
    );
  }
  return url.toString();
}

function createPluginCatalog() {
  let repositories = new Map();
  let releases = new Map();
  let repoSizes = new Map();
  let releaseSizes = new Map();
  let repoTotalBytes = 0;
  let releaseTotalBytes = 0;
  let initialized = false;

  function truncateReleaseAssets(release) {
    return release !== null &&
      typeof release === 'object' &&
      !Array.isArray(release) &&
      Array.isArray(release.assets) &&
      release.assets.length > MAX_RELEASE_ASSETS
      ? { ...release, assets: release.assets.slice(0, MAX_RELEASE_ASSETS) }
      : release;
  }

  function normalizeRelease(release) {
    const sanitized = sanitizeRelease(release);
    const assetUrls = new Array(sanitized.assets.length);
    for (let i = 0; i < sanitized.assets.length; i += 1) {
      assetUrls[i] = validateAssetDownloadUrl(release.assets[i]?.browser_download_url);
    }
    return { public: sanitized, assetUrls };
  }

  return {
    update(snapshot) {
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin data snapshot must be an object');
      }
      if (
        !Array.isArray(snapshot.repositories) ||
        snapshot.repositories.length > MAX_SNAPSHOT_REPOSITORIES
      ) {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin repository snapshot is invalid');
      }
      if (!Array.isArray(snapshot.releases) || snapshot.releases.length > MAX_SNAPSHOT_RELEASES) {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin release snapshot is invalid');
      }
      // The documented budget (docs/wiki/Plugin-Development.md) caps the
      // *retained* snapshot at 64 MiB. Accumulate retained UTF-8 bytes per
      // deduplicated record during map insertion (including validated asset
      // download URLs) so we enforce the cap without allocating a full-catalog
      // JSON string on the main thread.
      let nextRepoTotalBytes = 0;
      const nextRepositories = new Map();
      const nextRepoSizes = new Map();
      for (const repository of snapshot.repositories) {
        const sanitized = sanitizeRepository(repository);
        const bytes = measureRepositoryBytes(sanitized);
        const prevBytes = nextRepoSizes.get(sanitized.id) || 0;
        nextRepoTotalBytes += bytes - prevBytes;
        if (nextRepoTotalBytes > MAX_SNAPSHOT_BYTES) {
          throw protocolError(
            'PLUGIN_SNAPSHOT_INVALID',
            'Plugin data snapshot exceeds the size limit',
          );
        }
        nextRepoSizes.set(sanitized.id, bytes);
        nextRepositories.set(sanitized.id, sanitized);
      }
      let nextReleaseTotalBytes = 0;
      const nextReleases = new Map();
      const nextReleaseSizes = new Map();
      for (const release of snapshot.releases) {
        // Store data may legitimately carry more assets than the plugin budget;
        // snapshots truncate instead of rejecting, so one huge release cannot make
        // the Host drop the whole snapshot on every store change. Direct plugin
        // requests (upsert / release processors) keep the strict limit.
        const boundedRelease = truncateReleaseAssets(release);
        const normalized = normalizeRelease(boundedRelease);
        const bytes = measureReleaseBytes(normalized);
        const prevBytes = nextReleaseSizes.get(normalized.public.id) || 0;
        nextReleaseTotalBytes += bytes - prevBytes;
        if (nextRepoTotalBytes + nextReleaseTotalBytes > MAX_SNAPSHOT_BYTES) {
          throw protocolError(
            'PLUGIN_SNAPSHOT_INVALID',
            'Plugin data snapshot exceeds the size limit',
          );
        }
        nextReleaseSizes.set(normalized.public.id, bytes);
        nextReleases.set(normalized.public.id, normalized);
      }
      repositories = nextRepositories;
      releases = nextReleases;
      repoSizes = nextRepoSizes;
      releaseSizes = nextReleaseSizes;
      repoTotalBytes = nextRepoTotalBytes;
      releaseTotalBytes = nextReleaseTotalBytes;
      initialized = true;
      return { repositories: repositories.size, releases: releases.size };
    },
    patch(delta) {
      if (!initialized) {
        return { ok: false, needsFullSync: true };
      }
      if (!delta || typeof delta !== 'object' || Array.isArray(delta)) {
        throw protocolError(
          'PLUGIN_SNAPSHOT_INVALID',
          'Plugin data snapshot patch must be an object',
        );
      }
      const {
        upsertRepositories,
        removeRepositoryIds,
        clearRepositories,
        upsertReleases,
        removeReleaseIds,
        clearReleases,
      } = delta;

      if (upsertRepositories !== undefined && !Array.isArray(upsertRepositories)) {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin repository patch is invalid');
      }
      if (removeRepositoryIds !== undefined && !Array.isArray(removeRepositoryIds)) {
        throw protocolError(
          'PLUGIN_SNAPSHOT_INVALID',
          'Plugin repository removal patch is invalid',
        );
      }
      if (clearRepositories !== undefined && typeof clearRepositories !== 'boolean') {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin repository clear flag is invalid');
      }
      if (upsertReleases !== undefined && !Array.isArray(upsertReleases)) {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin release patch is invalid');
      }
      if (removeReleaseIds !== undefined && !Array.isArray(removeReleaseIds)) {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin release removal patch is invalid');
      }
      if (clearReleases !== undefined && typeof clearReleases !== 'boolean') {
        throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin release clear flag is invalid');
      }

      // Stage all repository mutations in O(k) without mutating live maps.
      let nextRepoCount = clearRepositories ? 0 : repositories.size;
      let nextRepoTotalBytes = clearRepositories ? 0 : repoTotalBytes;
      const removedRepoIds = new Set();
      if (removeRepositoryIds) {
        for (const id of removeRepositoryIds) {
          if (!Number.isSafeInteger(id)) {
            throw protocolError(
              'PLUGIN_SNAPSHOT_INVALID',
              'Plugin repository removal id must be a safe integer',
            );
          }
          if (!clearRepositories && repositories.has(id) && !removedRepoIds.has(id)) {
            removedRepoIds.add(id);
            nextRepoCount -= 1;
            nextRepoTotalBytes -= repoSizes.get(id) || 0;
          }
        }
      }

      const stagedRepos = new Map();
      const stagedRepoSizes = new Map();
      if (upsertRepositories) {
        for (const repository of upsertRepositories) {
          const sanitized = sanitizeRepository(repository);
          const bytes = measureRepositoryBytes(sanitized);
          if (stagedRepoSizes.has(sanitized.id)) {
            nextRepoTotalBytes += bytes - stagedRepoSizes.get(sanitized.id);
          } else if (
            !clearRepositories &&
            repositories.has(sanitized.id) &&
            !removedRepoIds.has(sanitized.id)
          ) {
            nextRepoTotalBytes += bytes - (repoSizes.get(sanitized.id) || 0);
          } else {
            nextRepoCount += 1;
            nextRepoTotalBytes += bytes;
          }
          if (nextRepoCount > MAX_SNAPSHOT_REPOSITORIES) {
            throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin repository snapshot is invalid');
          }
          stagedRepos.set(sanitized.id, sanitized);
          stagedRepoSizes.set(sanitized.id, bytes);
        }
      }

      // Stage all release mutations in O(k) without mutating live maps.
      let nextReleaseCount = clearReleases ? 0 : releases.size;
      let nextReleaseTotalBytes = clearReleases ? 0 : releaseTotalBytes;
      const removedReleaseIds = new Set();
      if (removeReleaseIds) {
        for (const id of removeReleaseIds) {
          if (!Number.isSafeInteger(id)) {
            throw protocolError(
              'PLUGIN_SNAPSHOT_INVALID',
              'Plugin release removal id must be a safe integer',
            );
          }
          if (!clearReleases && releases.has(id) && !removedReleaseIds.has(id)) {
            removedReleaseIds.add(id);
            nextReleaseCount -= 1;
            nextReleaseTotalBytes -= releaseSizes.get(id) || 0;
          }
        }
      }

      const stagedReleases = new Map();
      const stagedReleaseSizes = new Map();
      if (upsertReleases) {
        for (const release of upsertReleases) {
          const boundedRelease = truncateReleaseAssets(release);
          const normalized = normalizeRelease(boundedRelease);
          const bytes = measureReleaseBytes(normalized);
          if (stagedReleaseSizes.has(normalized.public.id)) {
            nextReleaseTotalBytes += bytes - stagedReleaseSizes.get(normalized.public.id);
          } else if (
            !clearReleases &&
            releases.has(normalized.public.id) &&
            !removedReleaseIds.has(normalized.public.id)
          ) {
            nextReleaseTotalBytes += bytes - (releaseSizes.get(normalized.public.id) || 0);
          } else {
            nextReleaseCount += 1;
            nextReleaseTotalBytes += bytes;
          }
          if (nextReleaseCount > MAX_SNAPSHOT_RELEASES) {
            throw protocolError('PLUGIN_SNAPSHOT_INVALID', 'Plugin release snapshot is invalid');
          }
          stagedReleases.set(normalized.public.id, normalized);
          stagedReleaseSizes.set(normalized.public.id, bytes);
        }
      }

      if (nextRepoTotalBytes + nextReleaseTotalBytes > MAX_SNAPSHOT_BYTES) {
        throw protocolError(
          'PLUGIN_SNAPSHOT_INVALID',
          'Plugin data snapshot exceeds the size limit',
        );
      }

      // Atomic commit in O(k).
      if (clearRepositories) {
        repositories.clear();
        repoSizes.clear();
      } else {
        for (const id of removedRepoIds) {
          repositories.delete(id);
          repoSizes.delete(id);
        }
      }
      for (const [id, sanitized] of stagedRepos.entries()) {
        repositories.set(id, sanitized);
        repoSizes.set(id, stagedRepoSizes.get(id));
      }
      repoTotalBytes = nextRepoTotalBytes;

      if (clearReleases) {
        releases.clear();
        releaseSizes.clear();
      } else {
        for (const id of removedReleaseIds) {
          releases.delete(id);
          releaseSizes.delete(id);
        }
      }
      for (const [id, normalized] of stagedReleases.entries()) {
        releases.set(id, normalized);
        releaseSizes.set(id, stagedReleaseSizes.get(id));
      }
      releaseTotalBytes = nextReleaseTotalBytes;

      return {
        ok: true,
        counts: { repositories: repositories.size, releases: releases.size },
      };
    },
    upsert(repository, release) {
      const sanitizedRepository = repository === undefined ? null : sanitizeRepository(repository);
      const normalizedRelease = normalizeRelease(release);
      if (sanitizedRepository) {
        const repoBytes = measureRepositoryBytes(sanitizedRepository);
        const prevRepoBytes = repoSizes.get(sanitizedRepository.id) || 0;
        repositories.set(sanitizedRepository.id, sanitizedRepository);
        repoSizes.set(sanitizedRepository.id, repoBytes);
        repoTotalBytes += repoBytes - prevRepoBytes;
      }
      const relBytes = measureReleaseBytes(normalizedRelease);
      const prevRelBytes = releaseSizes.get(normalizedRelease.public.id) || 0;
      releases.set(normalizedRelease.public.id, normalizedRelease);
      releaseSizes.set(normalizedRelease.public.id, relBytes);
      releaseTotalBytes += relBytes - prevRelBytes;
    },
    searchRepositories(query, limit = 20) {
      if (typeof query !== 'string' || query.trim().length === 0 || query.length > 200) {
        throw protocolError(
          'PLUGIN_CAPABILITY_REQUEST_INVALID',
          'GitHub repository query is invalid',
        );
      }
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw protocolError(
          'PLUGIN_CAPABILITY_REQUEST_INVALID',
          'GitHub repository result limit must be between 1 and 100',
        );
      }
      const needle = query.trim().toLowerCase();
      return [...repositories.values()]
        .filter((repository) =>
          `${repository.full_name} ${repository.description || ''} ${repository.topics.join(' ')}`
            .toLowerCase()
            .includes(needle),
        )
        .slice(0, limit);
    },
    getRepository(repositoryId) {
      if (!Number.isSafeInteger(repositoryId)) {
        throw protocolError('PLUGIN_CAPABILITY_REQUEST_INVALID', 'GitHub repository id is invalid');
      }
      return repositories.get(repositoryId) || null;
    },
    getRelease(releaseId) {
      if (!Number.isSafeInteger(releaseId)) {
        throw protocolError('PLUGIN_CAPABILITY_REQUEST_INVALID', 'GitHub release id is invalid');
      }
      return releases.get(releaseId)?.public || null;
    },
    getDownloadAsset(releaseId, assetId) {
      if (!Number.isSafeInteger(releaseId) || !Number.isSafeInteger(assetId)) {
        throw protocolError('PLUGIN_CAPABILITY_REQUEST_INVALID', 'Release or asset id is invalid');
      }
      const entry = releases.get(releaseId);
      if (!entry) return null;
      const index = entry.public.assets.findIndex((candidate) => candidate.id === assetId);
      if (index === -1) return null;
      return {
        release: entry.public,
        asset: { ...entry.public.assets[index], browser_download_url: entry.assetUrls[index] },
      };
    },
  };
}

module.exports = { createPluginCatalog };

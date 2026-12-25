'use strict';

/**
 * Pure main-process merger for incremental MCP snapshot patches.
 *
 * Keeps `mcpSnapshot` structurally identical to a full snapshot built by
 * `buildMcpDataSnapshot`, while signaling `{ ok: false, needsFullSync: true }`
 * whenever the baseline snapshot is missing or the patch payload is malformed.
 */

function mergeCollection(currentItems, upserts, removeIds, orderIds) {
  const existing = Array.isArray(currentItems) ? currentItems : [];
  const removeSet = new Set();
  if (Array.isArray(removeIds)) {
    for (const id of removeIds) {
      if (typeof id !== 'number' || !Number.isFinite(id)) {
        return null;
      }
      removeSet.add(id);
    }
  }
  const upsertMap = new Map();
  if (Array.isArray(upserts)) {
    for (const item of upserts) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof item.id !== 'number' ||
        !Number.isFinite(item.id)
      ) {
        return null;
      }
      upsertMap.set(item.id, item);
    }
  }

  const next = [];
  const seen = new Set();
  for (const item of existing) {
    if (!item || typeof item.id !== 'number') continue;
    if (removeSet.has(item.id)) continue;
    const replacement = upsertMap.get(item.id);
    next.push(replacement !== undefined ? replacement : item);
    seen.add(item.id);
  }
  for (const [id, item] of upsertMap.entries()) {
    if (!seen.has(id) && !removeSet.has(id)) {
      next.push(item);
      seen.add(id);
    }
  }

  if (Array.isArray(orderIds)) {
    const byId = new Map(next.map((item) => [item.id, item]));
    if (orderIds.length !== byId.size) {
      return null;
    }
    const ordered = [];
    const seenOrder = new Set();
    for (const id of orderIds) {
      if (typeof id !== 'number' || !Number.isFinite(id) || seenOrder.has(id)) return null;
      const item = byId.get(id);
      if (!item) return null;
      seenOrder.add(id);
      ordered.push(item);
    }
    return ordered;
  }

  return next;
}

const ARRAY_PATCH_FIELDS = [
  'upsertRepositories',
  'removeRepositoryIds',
  'repositoryOrder',
  'upsertReleases',
  'removeReleaseIds',
  'releaseOrder',
];

function applyMcpSnapshotPatch(currentSnapshot, patch) {
  if (!currentSnapshot || typeof currentSnapshot !== 'object') {
    return { ok: false, needsFullSync: true };
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, needsFullSync: true };
  }
  for (const field of ARRAY_PATCH_FIELDS) {
    if (patch[field] !== undefined && !Array.isArray(patch[field])) {
      return { ok: false, needsFullSync: true };
    }
  }
  if (patch.customCategories !== undefined && !Array.isArray(patch.customCategories)) {
    return { ok: false, needsFullSync: true };
  }
  if (
    patch.vectorSearchConfig !== undefined &&
    (!patch.vectorSearchConfig ||
      typeof patch.vectorSearchConfig !== 'object' ||
      Array.isArray(patch.vectorSearchConfig))
  ) {
    return { ok: false, needsFullSync: true };
  }

  const hasRepoChange =
    (Array.isArray(patch.upsertRepositories) && patch.upsertRepositories.length > 0) ||
    (Array.isArray(patch.removeRepositoryIds) && patch.removeRepositoryIds.length > 0) ||
    Array.isArray(patch.repositoryOrder);
  const nextRepositories = hasRepoChange
    ? mergeCollection(
        currentSnapshot.repositories,
        patch.upsertRepositories,
        patch.removeRepositoryIds,
        patch.repositoryOrder,
      )
    : currentSnapshot.repositories;
  if (nextRepositories === null) {
    return { ok: false, needsFullSync: true };
  }

  const hasReleaseChange =
    (Array.isArray(patch.upsertReleases) && patch.upsertReleases.length > 0) ||
    (Array.isArray(patch.removeReleaseIds) && patch.removeReleaseIds.length > 0) ||
    Array.isArray(patch.releaseOrder);
  const nextReleases = hasReleaseChange
    ? mergeCollection(
        currentSnapshot.releases,
        patch.upsertReleases,
        patch.removeReleaseIds,
        patch.releaseOrder,
      )
    : currentSnapshot.releases;
  if (nextReleases === null) {
    return { ok: false, needsFullSync: true };
  }

  const nextSnapshot = {
    ...currentSnapshot,
    repositories: nextRepositories,
    releases: nextReleases,
    customCategories:
      patch.customCategories !== undefined
        ? patch.customCategories
        : currentSnapshot.customCategories,
    vectorSearchConfig:
      patch.vectorSearchConfig !== undefined
        ? patch.vectorSearchConfig
        : currentSnapshot.vectorSearchConfig,
    snapshotAt:
      typeof patch.snapshotAt === 'string' ? patch.snapshotAt : currentSnapshot.snapshotAt,
  };

  return { ok: true, snapshot: nextSnapshot };
}

module.exports = {
  applyMcpSnapshotPatch,
};

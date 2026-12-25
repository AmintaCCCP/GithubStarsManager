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
  const removeSet = new Set(Array.isArray(removeIds) ? removeIds : []);
  const upsertMap = new Map();
  if (Array.isArray(upserts)) {
    for (const item of upserts) {
      if (item && typeof item.id === 'number') {
        upsertMap.set(item.id, item);
      }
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
    for (const id of orderIds) {
      const item = byId.get(id);
      if (!item) return null;
      ordered.push(item);
    }
    return ordered;
  }

  return next;
}

function applyMcpSnapshotPatch(currentSnapshot, patch) {
  if (!currentSnapshot || typeof currentSnapshot !== 'object') {
    return { ok: false, needsFullSync: true };
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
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

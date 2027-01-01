import type { Repository, RepositoryVectorIndexState } from '../types';
import { normalizeLicense } from './licenseFilter';

export type RepoVectorIndexFields = Pick<
  Repository,
  'vector_indexed_at' | 'vector_indexed_license' | 'vector_indexed_identity' | 'vector_index_states'
>;

export function isLocalVectorIndexIdentity(identity: string): boolean {
  const trimmed = identity.trim();
  if (!trimmed) return false;
  try {
    const parsed = JSON.parse(trimmed) as { storageBackend?: unknown } | null;
    if (parsed && typeof parsed === 'object') {
      if (parsed.storageBackend === 'local') return true;
      if (parsed.storageBackend === 'cloudflare') return false;
    }
  } catch {
    // Non-JSON legacy/synthetic identity string (e.g. 'local|model')
  }
  return trimmed === 'local' || trimmed.startsWith('local|');
}

export function normalizeRepositoryVectorIndexStates(
  raw: unknown,
): Record<string, RepositoryVectorIndexState> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const normalized: Record<string, RepositoryVectorIndexState> = {};
  for (const [identity, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!identity || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.indexedAt !== 'string' || !record.indexedAt) continue;
    const license =
      typeof record.license === 'string' || record.license === null ? record.license : null;
    const formatVersion =
      typeof record.formatVersion === 'number' &&
      Number.isInteger(record.formatVersion) &&
      record.formatVersion >= 1
        ? record.formatVersion
        : undefined;
    normalized[identity] = {
      indexedAt: record.indexedAt,
      license,
      ...(formatVersion !== undefined ? { formatVersion } : {}),
    };
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * Resolve the effective vector index record for a repository under a given
 * vector index identity. Falls back to legacy single-field metadata only when
 * per-identity records have not been populated yet.
 */
export function resolveRepoVectorIndexState(
  repo: RepoVectorIndexFields,
  currentIdentity?: string,
): RepositoryVectorIndexState | null {
  const states = repo.vector_index_states;
  if (currentIdentity) {
    const scoped = states?.[currentIdentity];
    if (scoped && typeof scoped.indexedAt === 'string' && scoped.indexedAt) {
      return scoped;
    }
    // If the repository already tracks per-identity states for other identities,
    // a missing entry for currentIdentity means it has not been indexed there yet.
    if (states && Object.keys(states).length > 0) {
      return null;
    }
    if (!repo.vector_indexed_at) return null;
    if (repo.vector_indexed_identity && repo.vector_indexed_identity !== currentIdentity) {
      return null;
    }
    return {
      indexedAt: repo.vector_indexed_at,
      license: repo.vector_indexed_license ?? null,
    };
  }

  if (repo.vector_indexed_at) {
    return {
      indexedAt: repo.vector_indexed_at,
      license: repo.vector_indexed_license ?? null,
    };
  }
  if (states) {
    const latest = pickLatestVectorIndexEntry(states);
    if (latest) return latest.record;
  }
  return null;
}

export function isRepoIndexedForIdentity(
  repo: RepoVectorIndexFields,
  currentIdentity?: string,
): boolean {
  return resolveRepoVectorIndexState(repo, currentIdentity) !== null;
}

function pickLatestVectorIndexEntry(
  states: Record<string, RepositoryVectorIndexState>,
): { identity: string; record: RepositoryVectorIndexState } | null {
  let latest: { identity: string; record: RepositoryVectorIndexState } | null = null;
  for (const [identity, record] of Object.entries(states)) {
    if (!record?.indexedAt) continue;
    if (!latest || record.indexedAt > latest.record.indexedAt) {
      latest = { identity, record };
    }
  }
  return latest;
}

function cloneExistingStates(
  repo: RepoVectorIndexFields | undefined,
): Record<string, RepositoryVectorIndexState> {
  const next: Record<string, RepositoryVectorIndexState> = {};
  if (repo?.vector_index_states && typeof repo.vector_index_states === 'object') {
    for (const [key, value] of Object.entries(repo.vector_index_states)) {
      if (key && value?.indexedAt) {
        next[key] = value;
      }
    }
  }
  // Preserve legacy single-field stamp under its identity before mutating so
  // upgrading or stamping a second config never loses the first config's state.
  if (
    repo?.vector_indexed_at &&
    repo.vector_indexed_identity &&
    !next[repo.vector_indexed_identity]
  ) {
    next[repo.vector_indexed_identity] = {
      indexedAt: repo.vector_indexed_at,
      license: repo.vector_indexed_license ?? null,
    };
  }
  return next;
}

/**
 * Build a repository metadata patch that records an index stamp for `identity`
 * without disturbing index stamps belonging to any other configuration identity.
 */
export function buildUpsertVectorIndexPatch(
  repo: RepoVectorIndexFields | undefined,
  identity: string,
  record: RepositoryVectorIndexState,
): Partial<Repository> {
  const normalizedRecord: RepositoryVectorIndexState = {
    indexedAt: record.indexedAt,
    license: normalizeLicense(record.license ?? null),
    ...(record.formatVersion !== undefined ? { formatVersion: record.formatVersion } : {}),
  };
  const nextStates = cloneExistingStates(repo);
  nextStates[identity] = normalizedRecord;
  return {
    vector_indexed_at: normalizedRecord.indexedAt,
    vector_indexed_license: normalizedRecord.license ?? null,
    vector_indexed_identity: identity,
    vector_index_states: nextStates,
  };
}

/**
 * Build a repository metadata patch that removes index stamps matching
 * `shouldRemoveIdentity`, while leaving all other identities intact.
 * Returns `null` when the repository has no matching stamps to remove.
 */
export function buildRemoveVectorIndexPatch(
  repo: RepoVectorIndexFields,
  shouldRemoveIdentity: (identity: string) => boolean,
  clearLegacyWithoutIdentity = false,
): Partial<Repository> | null {
  const existingStates = cloneExistingStates(repo);
  const existingKeys = Object.keys(existingStates);

  if (existingKeys.length === 0) {
    const hasLegacyStamp = Boolean(
      repo.vector_indexed_at ||
      repo.vector_indexed_license !== undefined ||
      repo.vector_indexed_identity !== undefined ||
      repo.vector_index_states !== undefined,
    );
    if (!hasLegacyStamp) return null;
    if (repo.vector_indexed_identity) {
      if (!shouldRemoveIdentity(repo.vector_indexed_identity)) return null;
    } else if (!clearLegacyWithoutIdentity) {
      return null;
    }
    return {
      vector_indexed_at: undefined,
      vector_indexed_license: undefined,
      vector_indexed_identity: undefined,
      vector_index_states: undefined,
    };
  }

  let removedAny = false;
  const remaining: Record<string, RepositoryVectorIndexState> = {};
  for (const [identity, record] of Object.entries(existingStates)) {
    if (shouldRemoveIdentity(identity)) {
      removedAny = true;
    } else {
      remaining[identity] = record;
    }
  }

  if (!removedAny) {
    return null;
  }

  const fallback = pickLatestVectorIndexEntry(remaining);
  if (!fallback) {
    return {
      vector_indexed_at: undefined,
      vector_indexed_license: undefined,
      vector_indexed_identity: undefined,
      vector_index_states: undefined,
    };
  }

  return {
    vector_indexed_at: fallback.record.indexedAt,
    vector_indexed_license: fallback.record.license ?? null,
    vector_indexed_identity: fallback.identity,
    vector_index_states: remaining,
  };
}

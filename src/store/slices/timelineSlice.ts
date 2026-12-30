import type {
  CustomReleaseRepository,
  ForkRepo,
  ForkSyncCheckResult,
  ForkSyncCommitPreview,
  ForkSyncDiffPreview,
  ForkSyncFilePreview,
  ForkSyncRiskSignals,
  ForkSyncStatus,
  Release,
  Repository,
} from '../../types';
import { logger } from '../../services/logger';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  normalizeReleaseSourceSettings,
  normalizeRepoKey,
} from '../../utils/releaseSources';
import type { AppStoreSlice } from '../types';
import { shouldPreserveExisting } from '../helpers/accountWorkspace';
import { areRepositoryRecordsEqual } from '../helpers/repositoryRecords';
import { compactRelease, compactReleasesIfNeeded } from '../../utils/releaseCompaction';

export const MAX_TRACKED_FORK_BRANCHES = 5;

export interface ForkSyncSnapshot extends ForkSyncCheckResult {
  checkedAt: string;
  checkedBranch: string;
}

export type ForkRepoWithSyncSnapshot = ForkRepo & {
  syncSnapshot?: ForkSyncSnapshot;
  trackedBranches?: string[];
  branchSnapshots?: Record<string, ForkSyncSnapshot>;
};

export interface ForkBranchSnapshotUpdate {
  forkId: number;
  branch: string;
  snapshot: ForkSyncSnapshot;
}

const VALID_FORK_SYNC_STATUSES: ReadonlySet<ForkSyncStatus> = new Set([
  'behind',
  'diverged',
  'ahead',
  'identical',
  'detached',
  'upstream_missing',
  'check_failed',
  'unchecked',
]);

const normalizeRiskSignals = (value: unknown): ForkSyncRiskSignals => {
  const raw =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const totalChangedFiles =
    typeof raw.totalChangedFiles === 'number' &&
    Number.isFinite(raw.totalChangedFiles) &&
    raw.totalChangedFiles >= 0
      ? raw.totalChangedFiles
      : 0;
  const removedFilesCount =
    typeof raw.removedFilesCount === 'number' &&
    Number.isFinite(raw.removedFilesCount) &&
    raw.removedFilesCount >= 0
      ? raw.removedFilesCount
      : 0;
  const removedFilesRatio =
    typeof raw.removedFilesRatio === 'number' &&
    Number.isFinite(raw.removedFilesRatio) &&
    raw.removedFilesRatio >= 0
      ? raw.removedFilesRatio
      : 0;
  const highDeletionRisk = Boolean(raw.highDeletionRisk);
  const workflowFilesChanged = Boolean(raw.workflowFilesChanged);
  const changedWorkflowPaths = Array.isArray(raw.changedWorkflowPaths)
    ? raw.changedWorkflowPaths.filter((item): item is string => typeof item === 'string')
    : [];
  const hasActiveWorkflows = Boolean(raw.hasActiveWorkflows);
  const forkArchived = Boolean(raw.forkArchived);
  const parentArchived = Boolean(raw.parentArchived);
  return {
    totalChangedFiles,
    removedFilesCount,
    removedFilesRatio,
    highDeletionRisk,
    workflowFilesChanged,
    changedWorkflowPaths,
    hasActiveWorkflows,
    forkArchived,
    parentArchived,
    hasAnyRisk:
      highDeletionRisk ||
      workflowFilesChanged ||
      hasActiveWorkflows ||
      forkArchived ||
      parentArchived,
  };
};

const areRiskSignalsEqual = (
  left: ForkSyncRiskSignals | undefined,
  right: ForkSyncRiskSignals,
): boolean => {
  if (!left) return false;
  if (
    left.totalChangedFiles !== right.totalChangedFiles ||
    left.removedFilesCount !== right.removedFilesCount ||
    left.removedFilesRatio !== right.removedFilesRatio ||
    left.highDeletionRisk !== right.highDeletionRisk ||
    left.workflowFilesChanged !== right.workflowFilesChanged ||
    left.hasActiveWorkflows !== right.hasActiveWorkflows ||
    left.forkArchived !== right.forkArchived ||
    left.parentArchived !== right.parentArchived ||
    left.hasAnyRisk !== right.hasAnyRisk
  ) {
    return false;
  }
  if (
    !Array.isArray(left.changedWorkflowPaths) ||
    left.changedWorkflowPaths.length !== right.changedWorkflowPaths.length
  ) {
    return false;
  }
  return left.changedWorkflowPaths.every(
    (path, index) => path === right.changedWorkflowPaths[index],
  );
};

const MAX_PERSISTED_DIFF_COMMITS = 15;
const MAX_PERSISTED_DIFF_FILES = 30;
const MAX_PERSISTED_COMMIT_MESSAGE_LENGTH = 200;

const normalizeDiffPreview = (value: unknown): ForkSyncDiffPreview | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const rawCommits = Array.isArray(raw.commits) ? raw.commits : [];
  const rawFiles = Array.isArray(raw.files) ? raw.files : [];

  const commits: ForkSyncCommitPreview[] = [];
  for (const item of rawCommits) {
    if (commits.length >= MAX_PERSISTED_DIFF_COMMITS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const sha = typeof rec.sha === 'string' ? rec.sha.trim() : '';
    if (!sha) continue;
    const shortSha =
      typeof rec.shortSha === 'string' && rec.shortSha.trim()
        ? rec.shortSha.trim().slice(0, 12)
        : sha.slice(0, 7);
    const rawMsg = typeof rec.message === 'string' ? rec.message.split(/\r?\n/, 1)[0].trim() : '';
    const message =
      rawMsg.length > MAX_PERSISTED_COMMIT_MESSAGE_LENGTH
        ? `${rawMsg.slice(0, MAX_PERSISTED_COMMIT_MESSAGE_LENGTH - 1)}…`
        : rawMsg;
    const author =
      typeof rec.author === 'string' && rec.author.trim() ? rec.author.trim() : undefined;
    const date = typeof rec.date === 'string' && rec.date.trim() ? rec.date.trim() : undefined;
    const htmlUrl =
      typeof rec.htmlUrl === 'string' && rec.htmlUrl.trim() ? rec.htmlUrl.trim() : undefined;
    commits.push({
      sha,
      shortSha,
      message,
      ...(author ? { author } : {}),
      ...(date ? { date } : {}),
      ...(htmlUrl ? { htmlUrl } : {}),
    });
  }

  const files: ForkSyncFilePreview[] = [];
  for (const item of rawFiles) {
    if (files.length >= MAX_PERSISTED_DIFF_FILES) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const filename = typeof rec.filename === 'string' ? rec.filename.trim() : '';
    if (!filename) continue;
    const status =
      typeof rec.status === 'string' && rec.status.trim() ? rec.status.trim() : 'modified';
    const additions =
      typeof rec.additions === 'number' && Number.isFinite(rec.additions) && rec.additions >= 0
        ? Math.floor(rec.additions)
        : 0;
    const deletions =
      typeof rec.deletions === 'number' && Number.isFinite(rec.deletions) && rec.deletions >= 0
        ? Math.floor(rec.deletions)
        : 0;
    const changes =
      typeof rec.changes === 'number' && Number.isFinite(rec.changes) && rec.changes >= 0
        ? Math.floor(rec.changes)
        : additions + deletions;
    const isWorkflow = Boolean(rec.isWorkflow || filename.startsWith('.github/workflows/'));
    files.push({
      filename,
      status,
      additions,
      deletions,
      changes,
      ...(isWorkflow ? { isWorkflow: true } : {}),
    });
  }

  if (commits.length === 0 && files.length === 0) return undefined;

  const totalCommits = Math.max(
    commits.length,
    typeof raw.totalCommits === 'number' &&
      Number.isFinite(raw.totalCommits) &&
      raw.totalCommits >= 0
      ? Math.floor(raw.totalCommits)
      : commits.length,
  );
  const totalFiles = Math.max(
    files.length,
    typeof raw.totalFiles === 'number' && Number.isFinite(raw.totalFiles) && raw.totalFiles >= 0
      ? Math.floor(raw.totalFiles)
      : files.length,
  );

  return {
    commits,
    totalCommits,
    commitsTruncated: Boolean(raw.commitsTruncated) || totalCommits > commits.length,
    files,
    totalFiles,
    filesTruncated: Boolean(raw.filesTruncated) || totalFiles > files.length,
  };
};

const areDiffPreviewsEqual = (
  left: ForkSyncDiffPreview | undefined,
  right: ForkSyncDiffPreview | undefined,
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.totalCommits !== right.totalCommits ||
    left.commitsTruncated !== right.commitsTruncated ||
    left.totalFiles !== right.totalFiles ||
    left.filesTruncated !== right.filesTruncated ||
    left.commits.length !== right.commits.length ||
    left.files.length !== right.files.length
  ) {
    return false;
  }
  for (let i = 0; i < left.commits.length; i += 1) {
    const a = left.commits[i];
    const b = right.commits[i];
    if (
      a.sha !== b.sha ||
      a.shortSha !== b.shortSha ||
      a.message !== b.message ||
      a.author !== b.author ||
      a.date !== b.date ||
      a.htmlUrl !== b.htmlUrl
    ) {
      return false;
    }
  }
  for (let i = 0; i < left.files.length; i += 1) {
    const a = left.files[i];
    const b = right.files[i];
    if (
      a.filename !== b.filename ||
      a.status !== b.status ||
      a.additions !== b.additions ||
      a.deletions !== b.deletions ||
      a.changes !== b.changes ||
      Boolean(a.isWorkflow) !== Boolean(b.isWorkflow)
    ) {
      return false;
    }
  }
  return true;
};

export const normalizeForkSyncSnapshot = (
  value: unknown,
  fallbackBranch = 'main',
): ForkSyncSnapshot | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.status !== 'string' ||
    !VALID_FORK_SYNC_STATUSES.has(raw.status as ForkSyncStatus) ||
    raw.status === 'unchecked'
  ) {
    return undefined;
  }
  const checkedAt =
    typeof raw.checkedAt === 'string' &&
    raw.checkedAt.trim() &&
    !Number.isNaN(Date.parse(raw.checkedAt))
      ? raw.checkedAt
      : '';
  if (!checkedAt) return undefined;
  const checkedBranch =
    typeof raw.checkedBranch === 'string' && raw.checkedBranch.trim()
      ? raw.checkedBranch.trim()
      : fallbackBranch || 'main';
  const behindBy =
    typeof raw.behindBy === 'number' && Number.isFinite(raw.behindBy) && raw.behindBy > 0
      ? raw.behindBy
      : 0;
  const aheadBy =
    typeof raw.aheadBy === 'number' && Number.isFinite(raw.aheadBy) && raw.aheadBy > 0
      ? raw.aheadBy
      : 0;
  const diffPreview = normalizeDiffPreview(raw.diffPreview);

  return {
    status: raw.status as ForkSyncStatus,
    behindBy,
    aheadBy,
    ...(typeof raw.compareUrl === 'string' ? { compareUrl: raw.compareUrl } : {}),
    ...(typeof raw.parentFullName === 'string' ? { parentFullName: raw.parentFullName } : {}),
    ...(typeof raw.parentHtmlUrl === 'string' ? { parentHtmlUrl: raw.parentHtmlUrl } : {}),
    ...(typeof raw.parentDefaultBranch === 'string'
      ? { parentDefaultBranch: raw.parentDefaultBranch }
      : {}),
    ...(typeof raw.parentArchived === 'boolean' ? { parentArchived: raw.parentArchived } : {}),
    ...(typeof raw.errorReason === 'string' ? { errorReason: raw.errorReason } : {}),
    ...(diffPreview ? { diffPreview } : {}),
    riskSignals: normalizeRiskSignals(raw.riskSignals),
    checkedAt,
    checkedBranch,
  };
};

export const normalizeTrackedBranches = (
  value: unknown,
  defaultBranch = 'main',
): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const normalizedDefault = (defaultBranch || 'main').trim();
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed === normalizedDefault || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_TRACKED_FORK_BRANCHES) break;
  }
  return result.length > 0 ? result : undefined;
};

export const normalizeBranchSnapshots = (
  value: unknown,
  defaultBranch?: string,
): Record<string, ForkSyncSnapshot> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const normalizedDefault = typeof defaultBranch === 'string' ? defaultBranch.trim() : '';
  const raw = value as Record<string, unknown>;
  const normalized: Record<string, ForkSyncSnapshot> = {};
  let count = 0;
  for (const [rawBranch, rawSnapshot] of Object.entries(raw)) {
    const branch = rawBranch.trim();
    if (!branch || (normalizedDefault && branch === normalizedDefault)) continue;
    const snap = normalizeForkSyncSnapshot(rawSnapshot, branch);
    if (!snap) continue;
    normalized[branch] = { ...snap, checkedBranch: branch };
    count += 1;
  }
  return count > 0 ? normalized : undefined;
};

const areForkSnapshotsEqual = (
  left: ForkSyncSnapshot | undefined,
  right: ForkSyncSnapshot | undefined,
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.status === right.status &&
    left.behindBy === right.behindBy &&
    left.aheadBy === right.aheadBy &&
    left.checkedAt === right.checkedAt &&
    left.checkedBranch === right.checkedBranch &&
    left.compareUrl === right.compareUrl &&
    left.parentFullName === right.parentFullName &&
    left.parentHtmlUrl === right.parentHtmlUrl &&
    left.parentDefaultBranch === right.parentDefaultBranch &&
    left.parentArchived === right.parentArchived &&
    left.errorReason === right.errorReason &&
    areRiskSignalsEqual(left.riskSignals, right.riskSignals) &&
    areDiffPreviewsEqual(left.diffPreview, right.diffPreview)
  );
};

const areStringArraysEqual = (left: string[] | undefined, right: string[] | undefined): boolean => {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((item, idx) => item === right[idx]);
};

const areBranchSnapshotsMapsEqual = (
  left: Record<string, ForkSyncSnapshot> | undefined,
  right: Record<string, ForkSyncSnapshot> | undefined,
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => areForkSnapshotsEqual(left[key], right[key]));
};

export const getForkSyncSnapshot = (fork: ForkRepo): ForkSyncSnapshot | undefined =>
  normalizeForkSyncSnapshot(
    (fork as ForkRepoWithSyncSnapshot).syncSnapshot,
    fork.default_branch || 'main',
  );

export const getForkTrackedBranches = (fork: ForkRepo): string[] =>
  normalizeTrackedBranches(
    (fork as ForkRepoWithSyncSnapshot).trackedBranches,
    fork.default_branch || 'main',
  ) ?? [];

export const getForkBranchSnapshots = (fork: ForkRepo): Record<string, ForkSyncSnapshot> =>
  normalizeBranchSnapshots(
    (fork as ForkRepoWithSyncSnapshot).branchSnapshots,
    fork.default_branch || 'main',
  ) ?? {};

export const normalizePersistedForks = (forks: unknown): ForkRepo[] => {
  if (!Array.isArray(forks)) return [];
  let changed = false;
  const next = forks.map((item) => {
    if (!item || typeof item !== 'object') return item as ForkRepo;
    const record = item as ForkRepoWithSyncSnapshot;
    const hasSyncSnapshot = 'syncSnapshot' in record;
    const hasTrackedBranches = 'trackedBranches' in record;
    const hasBranchSnapshots = 'branchSnapshots' in record;
    if (!hasSyncSnapshot && !hasTrackedBranches && !hasBranchSnapshots) return record;

    const defaultBranch = record.default_branch || 'main';
    let itemChanged = false;
    let updated: ForkRepoWithSyncSnapshot = record;

    if (hasSyncSnapshot) {
      const normalized = normalizeForkSyncSnapshot(record.syncSnapshot, defaultBranch);
      if (!normalized) {
        itemChanged = true;
        const rest = { ...updated };
        delete rest.syncSnapshot;
        updated = rest;
      } else if (!areForkSnapshotsEqual(record.syncSnapshot, normalized)) {
        itemChanged = true;
        updated = { ...updated, syncSnapshot: normalized };
      }
    }

    if (hasTrackedBranches) {
      const normalizedTracked = normalizeTrackedBranches(record.trackedBranches, defaultBranch);
      if (!normalizedTracked) {
        itemChanged = true;
        const rest = { ...updated };
        delete rest.trackedBranches;
        updated = rest;
      } else if (!areStringArraysEqual(record.trackedBranches, normalizedTracked)) {
        itemChanged = true;
        updated = { ...updated, trackedBranches: normalizedTracked };
      }
    }

    if (hasBranchSnapshots) {
      const normalizedBranches = normalizeBranchSnapshots(record.branchSnapshots, defaultBranch);
      if (!normalizedBranches) {
        itemChanged = true;
        const rest = { ...updated };
        delete rest.branchSnapshots;
        updated = rest;
      } else if (!areBranchSnapshotsMapsEqual(record.branchSnapshots, normalizedBranches)) {
        itemChanged = true;
        updated = { ...updated, branchSnapshots: normalizedBranches };
      }
    }

    if (itemChanged) {
      changed = true;
      return updated;
    }
    return record;
  });
  return changed ? next : (forks as ForkRepo[]);
};

export const extractForkSyncMap = (forks: ForkRepo[]): Record<number, ForkSyncSnapshot> => {
  const map: Record<number, ForkSyncSnapshot> = {};
  for (const fork of forks) {
    const snapshot = getForkSyncSnapshot(fork);
    if (snapshot) {
      map[fork.id] = snapshot;
    }
  }
  return map;
};

export const extractForkBranchSnapshotsMap = (
  forks: ForkRepo[],
): Record<number, Record<string, ForkSyncSnapshot>> => {
  const map: Record<number, Record<string, ForkSyncSnapshot>> = {};
  for (const fork of forks) {
    const snapshots = getForkBranchSnapshots(fork);
    if (Object.keys(snapshots).length > 0) {
      map[fork.id] = snapshots;
    }
  }
  return map;
};

export const applyForkSyncSnapshots = (
  forks: ForkRepo[],
  updates: Map<number, ForkSyncSnapshot> | Record<number, ForkSyncSnapshot>,
): ForkRepo[] => {
  const lookup =
    updates instanceof Map
      ? updates
      : new Map<number, ForkSyncSnapshot>(
          Object.entries(updates).map(([id, value]) => [Number(id), value]),
        );
  if (lookup.size === 0) return forks;
  let changed = false;
  const next = forks.map((fork) => {
    const snapshot = lookup.get(fork.id);
    if (!snapshot) return fork;
    changed = true;
    return { ...(fork as ForkRepoWithSyncSnapshot), syncSnapshot: snapshot };
  });
  return changed ? next : forks;
};

export const applyForkBranchSyncSnapshots = (
  forks: ForkRepo[],
  updates: ReadonlyArray<ForkBranchSnapshotUpdate>,
): ForkRepo[] => {
  if (updates.length === 0) return forks;
  const updatesByForkId = new Map<number, Map<string, ForkSyncSnapshot>>();
  for (const entry of updates) {
    const branch = entry.branch.trim();
    if (!branch) continue;
    let byBranch = updatesByForkId.get(entry.forkId);
    if (!byBranch) {
      byBranch = new Map<string, ForkSyncSnapshot>();
      updatesByForkId.set(entry.forkId, byBranch);
    }
    byBranch.set(branch, { ...entry.snapshot, checkedBranch: branch });
  }
  if (updatesByForkId.size === 0) return forks;

  let changed = false;
  const next = forks.map((fork) => {
    const byBranch = updatesByForkId.get(fork.id);
    if (!byBranch || byBranch.size === 0) return fork;
    const record = fork as ForkRepoWithSyncSnapshot;
    const defaultBranch = (fork.default_branch || 'main').trim();
    let nextSyncSnapshot = record.syncSnapshot;
    let nextBranchSnapshots = record.branchSnapshots ? { ...record.branchSnapshots } : undefined;
    let forkChanged = false;

    byBranch.forEach((snapshot, branch) => {
      if (branch === defaultBranch) {
        nextSyncSnapshot = snapshot;
        forkChanged = true;
      } else {
        if (!nextBranchSnapshots) nextBranchSnapshots = {};
        nextBranchSnapshots[branch] = snapshot;
        forkChanged = true;
      }
    });

    if (!forkChanged) return fork;
    changed = true;
    return {
      ...record,
      ...(nextSyncSnapshot ? { syncSnapshot: nextSyncSnapshot } : {}),
      ...(nextBranchSnapshots ? { branchSnapshots: nextBranchSnapshots } : {}),
    };
  });
  return changed ? next : forks;
};

export const toggleForkTrackedBranch = (
  forks: ForkRepo[],
  forkId: number,
  branch: string,
): { forks: ForkRepo[]; tracked: boolean; limitReached?: boolean } => {
  const trimmedBranch = branch.trim();
  if (!trimmedBranch) return { forks, tracked: false };

  let tracked = false;
  let limitReached = false;
  let changed = false;

  const next = forks.map((fork) => {
    if (fork.id !== forkId) return fork;
    const defaultBranch = (fork.default_branch || 'main').trim();
    if (trimmedBranch === defaultBranch) return fork;
    const record = fork as ForkRepoWithSyncSnapshot;
    const existing = getForkTrackedBranches(fork);
    if (existing.includes(trimmedBranch)) {
      const remaining = existing.filter((b) => b !== trimmedBranch);
      tracked = false;
      changed = true;
      const updated: ForkRepoWithSyncSnapshot = { ...record };
      if (remaining.length > 0) {
        updated.trackedBranches = remaining;
      } else {
        delete updated.trackedBranches;
      }
      return updated;
    }
    if (existing.length >= MAX_TRACKED_FORK_BRANCHES) {
      tracked = false;
      limitReached = true;
      return fork;
    }
    tracked = true;
    changed = true;
    return {
      ...record,
      trackedBranches: [...existing, trimmedBranch],
    };
  });

  return {
    forks: changed ? next : forks,
    tracked,
    ...(limitReached ? { limitReached: true } : {}),
  };
};

export const removeForkBranchRecord = (
  forks: ForkRepo[],
  forkId: number,
  branch: string,
): ForkRepo[] => {
  const trimmedBranch = branch.trim();
  if (!trimmedBranch) return forks;
  let changed = false;
  const next = forks.map((fork) => {
    if (fork.id !== forkId) return fork;
    const record = fork as ForkRepoWithSyncSnapshot;
    const existingTracked = getForkTrackedBranches(fork);
    const hasTracked = existingTracked.includes(trimmedBranch);
    const hasSnapshot = Boolean(record.branchSnapshots && trimmedBranch in record.branchSnapshots);
    if (!hasTracked && !hasSnapshot) return fork;
    changed = true;
    const updated: ForkRepoWithSyncSnapshot = { ...record };
    if (hasTracked) {
      const remaining = existingTracked.filter((b) => b !== trimmedBranch);
      if (remaining.length > 0) updated.trackedBranches = remaining;
      else delete updated.trackedBranches;
    }
    if (hasSnapshot && updated.branchSnapshots) {
      const nextSnapshots = { ...updated.branchSnapshots };
      delete nextSnapshots[trimmedBranch];
      if (Object.keys(nextSnapshots).length > 0) updated.branchSnapshots = nextSnapshots;
      else delete updated.branchSnapshots;
    }
    return updated;
  });
  return changed ? next : forks;
};

export interface ReleaseReadSnapshotItem {
  id: number;
  wasInReadReleases: boolean;
  is_read: boolean | undefined;
  updated_asset_ids: number[] | undefined;
}

export interface ReleaseReadStateSlice {
  releases: Release[];
  readReleases: Set<number>;
}

/**
 * Captures the exact pre-mutation read state for a specific set of release IDs,
 * including `readReleases` membership, `is_read`, and cloned `updated_asset_ids`.
 */
export const captureReleaseReadSnapshot = (
  state: ReleaseReadStateSlice,
  releaseIds: Iterable<number>,
): ReleaseReadSnapshotItem[] => {
  const idSet = new Set(releaseIds);
  if (idSet.size === 0) return [];

  const releaseById = new Map(state.releases.map((release) => [release.id, release]));
  const snapshot: ReleaseReadSnapshotItem[] = [];

  for (const id of idSet) {
    const release = releaseById.get(id);
    snapshot.push({
      id,
      wasInReadReleases: state.readReleases.has(id),
      is_read: release?.is_read,
      updated_asset_ids: release?.updated_asset_ids ? [...release.updated_asset_ids] : undefined,
    });
  }

  return snapshot;
};

/**
 * Marks only the specified release IDs as read, updating `readReleases`,
 * `is_read: true`, and clearing `updated_asset_ids` on affected releases.
 */
export const applyMarkReleasesAsReadByIds = (
  state: ReleaseReadStateSlice,
  releaseIds: Iterable<number>,
): ReleaseReadStateSlice => {
  const idSet = new Set(releaseIds);
  if (idSet.size === 0) {
    return { readReleases: state.readReleases, releases: state.releases };
  }

  let readReleasesChanged = false;
  const nextReadReleases = new Set(state.readReleases);
  for (const id of idSet) {
    if (!nextReadReleases.has(id)) {
      nextReadReleases.add(id);
      readReleasesChanged = true;
    }
  }

  let releasesChanged = false;
  const nextReleases = state.releases.map((release) => {
    if (!idSet.has(release.id)) return release;
    const hasBadges = !!release.updated_asset_ids && release.updated_asset_ids.length > 0;
    if (release.is_read === true && !hasBadges) return release;
    releasesChanged = true;
    return {
      ...release,
      is_read: true,
      ...(hasBadges ? { updated_asset_ids: [] } : {}),
    };
  });

  return {
    readReleases: readReleasesChanged ? nextReadReleases : state.readReleases,
    releases: releasesChanged ? nextReleases : state.releases,
  };
};

/**
 * Restores `readReleases`, `is_read`, and `updated_asset_ids` for the releases
 * recorded in a pre-mutation snapshot without disturbing unrelated releases.
 */
export const applyRestoreReleasesReadSnapshot = (
  state: ReleaseReadStateSlice,
  snapshot: ReleaseReadSnapshotItem[],
): ReleaseReadStateSlice => {
  if (snapshot.length === 0) {
    return { readReleases: state.readReleases, releases: state.releases };
  }

  const snapshotById = new Map(snapshot.map((item) => [item.id, item]));
  const nextReadReleases = new Set(state.readReleases);
  let readReleasesChanged = false;

  for (const item of snapshot) {
    if (item.wasInReadReleases) {
      if (!nextReadReleases.has(item.id)) {
        nextReadReleases.add(item.id);
        readReleasesChanged = true;
      }
    } else if (nextReadReleases.has(item.id)) {
      nextReadReleases.delete(item.id);
      readReleasesChanged = true;
    }
  }

  let releasesChanged = false;
  const nextReleases = state.releases.map((release) => {
    const item = snapshotById.get(release.id);
    if (!item) return release;
    releasesChanged = true;
    const restored: Release = {
      ...release,
      is_read: item.is_read,
    };
    if (release.updated_asset_ids && release.updated_asset_ids.length > 0) {
      // New asset-update badges arrived after the batch mark-read; keep them.
    } else if (item.updated_asset_ids !== undefined) {
      restored.updated_asset_ids = [...item.updated_asset_ids];
    } else {
      delete restored.updated_asset_ids;
    }
    return restored;
  });

  return {
    readReleases: readReleasesChanged ? nextReadReleases : state.readReleases,
    releases: releasesChanged ? nextReleases : state.releases,
  };
};

const patchRepoSubscriptionInList = (
  list: Repository[],
  repoId: number,
  subscribed: boolean,
): { repositories: Repository[]; changed: boolean } => {
  let next: Repository[] | null = null;
  for (let i = 0; i < list.length; i++) {
    const repo = list[i];
    if (repo.id !== repoId) continue;
    const patched: Repository = subscribed
      ? { ...repo, subscribed_to_releases: true }
      : {
          ...repo,
          subscribed_to_releases: false,
          has_fetched_releases: false,
          last_release_fetch_time: undefined,
        };
    if (!areRepositoryRecordsEqual(repo, patched)) {
      if (!next) next = list.slice();
      next[i] = patched;
    }
  }
  return { repositories: next ?? list, changed: next !== null };
};

export const createTimelineSlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'setReleases'
    | 'addReleases'
    | 'upsertReleases'
    | 'toggleReleaseSubscription'
    | 'batchSubscribeReleases'
    | 'batchUnsubscribeReleases'
    | 'removeReleasesByRepoFullName'
    | 'markReleaseAsRead'
    | 'markAssetAsRead'
    | 'markAllReleasesAsRead'
    | 'setReleaseSourceSettings'
    | 'toggleReleaseSource'
    | 'setReleaseSourceRepositories'
    | 'addReleaseSourceRepository'
    | 'removeReleaseSourceRepository'
    | 'updateReleaseSourceRepository'
    | 'updateReleaseSourceRepositories'
    | 'markForkAsRead'
    | 'setForkSearchQuery'
    | 'setForkIsRefreshing'
  >
> = (set, get) => ({
  // Release actions
  setReleases: (releases, options) =>
    set((state) => {
      if (shouldPreserveExisting(releases, state.releases, options?.allowEmpty)) {
        logger.warn('store.setReleases', 'Refusing empty overwrite of local releases');
        return state;
      }
      return { releases: compactReleasesIfNeeded(releases) };
    }),
  addReleases: (newReleases) =>
    set((state) => {
      const existingIds = new Set(state.releases.map((r) => r.id));
      const uniqueReleases = newReleases
        .filter((r) => !existingIds.has(r.id))
        .map((r) => compactRelease(r));
      return { releases: [...state.releases, ...uniqueReleases] };
    }),
  upsertReleases: (updates) =>
    set((state) => {
      const byId = new Map(updates.map((r) => [r.id, compactRelease(r)]));
      const updatedIds = new Set<number>();
      const merged = state.releases.map((r) => {
        const update = byId.get(r.id);
        if (!update) return r;
        updatedIds.add(r.id);
        // 内容已变化（资产等），重置为未读，让用户注意到本次更新
        return {
          ...update,
          is_read: false,
        };
      });
      const nextReadReleases = new Set(
        Array.from(state.readReleases).filter((releaseId) => !updatedIds.has(releaseId)),
      );
      return { releases: merged, readReleases: nextReadReleases };
    }),
  toggleReleaseSubscription: (repoId) =>
    set((state) => {
      const newSubscriptions = new Set(state.releaseSubscriptions);
      const wasSubscribed = newSubscriptions.has(repoId);
      const nextSubscribed = !wasSubscribed;

      if (wasSubscribed) {
        newSubscriptions.delete(repoId);
      } else {
        newSubscriptions.add(repoId);
      }

      const repositoriesResult = patchRepoSubscriptionInList(
        state.repositories,
        repoId,
        nextSubscribed,
      );
      const searchResultsResult =
        state.searchResults === state.repositories
          ? repositoriesResult
          : patchRepoSubscriptionInList(state.searchResults, repoId, nextSubscribed);
      const similarResultsResult = state.similarView
        ? patchRepoSubscriptionInList(state.similarView.similarResults, repoId, nextSubscribed)
        : null;

      return {
        releaseSubscriptions: newSubscriptions,
        ...(repositoriesResult.changed ? { repositories: repositoriesResult.repositories } : {}),
        ...(searchResultsResult.changed ? { searchResults: searchResultsResult.repositories } : {}),
        ...(similarResultsResult?.changed && state.similarView
          ? {
              similarView: {
                ...state.similarView,
                similarResults: similarResultsResult.repositories,
              },
            }
          : {}),
      };
    }),
  batchSubscribeReleases: (repoIds) =>
    set((state) => {
      if (repoIds.length === 0) return state;
      let changed = false;
      const newSubscriptions = new Set(state.releaseSubscriptions);
      for (const repoId of repoIds) {
        if (!newSubscriptions.has(repoId)) {
          newSubscriptions.add(repoId);
          changed = true;
        }
      }
      if (!changed) return state;
      return { releaseSubscriptions: newSubscriptions };
    }),
  batchUnsubscribeReleases: (repoIds) =>
    set((state) => {
      const newSubscriptions = new Set(state.releaseSubscriptions);
      repoIds.forEach((repoId) => {
        newSubscriptions.delete(repoId);
      });
      return { releaseSubscriptions: newSubscriptions };
    }),
  removeReleasesByRepoFullName: (fullName) =>
    set((state) => {
      const targetKey = normalizeRepoKey(fullName);
      const filteredReleases = state.releases.filter(
        (release) => normalizeRepoKey(release.repository.full_name) !== targetKey,
      );
      const remainingReleaseIds = new Set(filteredReleases.map((r) => r.id));
      const removedRepoIds = new Set(
        state.releases
          .filter((release) => normalizeRepoKey(release.repository.full_name) === targetKey)
          .map((release) => release.repository.id),
      );
      const nextExpandedRepos = new Set(state.releaseExpandedRepositories);
      removedRepoIds.forEach((repoId) => nextExpandedRepos.delete(repoId));
      return {
        releases: filteredReleases,
        readReleases: new Set(
          Array.from(state.readReleases).filter((releaseId) => remainingReleaseIds.has(releaseId)),
        ),
        releaseExpandedRepositories: nextExpandedRepos,
      };
    }),
  setReleaseSourceSettings: (settings) =>
    set({ releaseSourceSettings: normalizeReleaseSourceSettings(settings) }),
  toggleReleaseSource: (sourceId) =>
    set((state) => {
      const settings = normalizeReleaseSourceSettings(state.releaseSourceSettings);
      const enabled = new Set(settings.enabledSourceIds);
      if (enabled.has(sourceId)) {
        if (enabled.size === 1) return state;
        enabled.delete(sourceId);
      } else {
        enabled.add(sourceId);
      }
      return {
        releaseSourceSettings: {
          ...settings,
          enabledSourceIds: Array.from(enabled),
        },
      };
    }),
  setReleaseSourceRepositories: (sourceId, repos) =>
    set((state) => {
      const settings = normalizeReleaseSourceSettings(state.releaseSourceSettings);
      const listKey =
        sourceId === WATCH_CUSTOM_RELEASE_SOURCE_ID
          ? 'watchCustomReleaseRepos'
          : 'customReleaseRepos';
      return {
        releaseSourceSettings: normalizeReleaseSourceSettings({
          ...settings,
          [listKey]: repos,
        }),
      };
    }),
  addReleaseSourceRepository: (sourceId, repo) =>
    set((state) => {
      const settings = normalizeReleaseSourceSettings(state.releaseSourceSettings);
      const listKey =
        sourceId === WATCH_CUSTOM_RELEASE_SOURCE_ID
          ? 'watchCustomReleaseRepos'
          : 'customReleaseRepos';
      const repoKey = normalizeRepoKey(repo.full_name);
      if (settings[listKey].some((item) => normalizeRepoKey(item.full_name) === repoKey)) {
        return state;
      }
      return {
        releaseSourceSettings: {
          ...settings,
          [listKey]: [...settings[listKey], repo],
        },
      };
    }),
  removeReleaseSourceRepository: (sourceId, fullName) =>
    set((state) => {
      const settings = normalizeReleaseSourceSettings(state.releaseSourceSettings);
      const listKey =
        sourceId === WATCH_CUSTOM_RELEASE_SOURCE_ID
          ? 'watchCustomReleaseRepos'
          : 'customReleaseRepos';
      const repoKey = normalizeRepoKey(fullName);
      return {
        releaseSourceSettings: {
          ...settings,
          [listKey]: settings[listKey].filter(
            (repo) => normalizeRepoKey(repo.full_name) !== repoKey,
          ),
        },
      };
    }),
  updateReleaseSourceRepository: (sourceId, fullName, updates) =>
    set((state) => {
      const settings = normalizeReleaseSourceSettings(state.releaseSourceSettings);
      const listKey =
        sourceId === WATCH_CUSTOM_RELEASE_SOURCE_ID
          ? 'watchCustomReleaseRepos'
          : 'customReleaseRepos';
      const repoKey = normalizeRepoKey(fullName);
      return {
        releaseSourceSettings: {
          ...settings,
          [listKey]: settings[listKey].map((repo) =>
            normalizeRepoKey(repo.full_name) === repoKey ? { ...repo, ...updates } : repo,
          ),
        },
      };
    }),
  updateReleaseSourceRepositories: (updates) =>
    set((state) => {
      if (updates.length === 0) return state;
      const settings = normalizeReleaseSourceSettings(state.releaseSourceSettings);
      const watchUpdates = new Map<string, Partial<CustomReleaseRepository>>();
      const customUpdates = new Map<string, Partial<CustomReleaseRepository>>();

      for (const item of updates) {
        let targetMap: Map<string, Partial<CustomReleaseRepository>>;
        if (item.sourceId === WATCH_CUSTOM_RELEASE_SOURCE_ID) {
          targetMap = watchUpdates;
        } else if (item.sourceId === CUSTOM_RELEASE_SOURCE_ID) {
          targetMap = customUpdates;
        } else {
          continue;
        }
        const repoKey = normalizeRepoKey(item.fullName);
        const existing = targetMap.get(repoKey);
        targetMap.set(repoKey, existing ? { ...existing, ...item.updates } : item.updates);
      }

      let watchChanged = false;
      const nextWatchRepos =
        watchUpdates.size > 0
          ? settings.watchCustomReleaseRepos.map((repo) => {
              const patch = watchUpdates.get(normalizeRepoKey(repo.full_name));
              if (!patch) return repo;
              watchChanged = true;
              return { ...repo, ...patch };
            })
          : settings.watchCustomReleaseRepos;

      let customChanged = false;
      const nextCustomRepos =
        customUpdates.size > 0
          ? settings.customReleaseRepos.map((repo) => {
              const patch = customUpdates.get(normalizeRepoKey(repo.full_name));
              if (!patch) return repo;
              customChanged = true;
              return { ...repo, ...patch };
            })
          : settings.customReleaseRepos;

      if (!watchChanged && !customChanged) {
        return state;
      }

      return {
        releaseSourceSettings: {
          ...settings,
          watchCustomReleaseRepos: watchChanged ? nextWatchRepos : settings.watchCustomReleaseRepos,
          customReleaseRepos: customChanged ? nextCustomRepos : settings.customReleaseRepos,
        },
      };
    }),
  markReleaseAsRead: (releaseId) =>
    set((state) => {
      const newReadReleases = new Set(state.readReleases);
      newReadReleases.add(releaseId);

      // 点击 Release 即视为已看过其资产更新：被标记已读的条目同时清除资产级
      // “资产已更新”标识（updated_asset_ids）。仅改动确有标识的记录，避免
      // 每次点击都生成新的 releases 数组触发多余的重渲染与持久化。
      const clearedIds = new Set<number>([releaseId]);

      // In 'latest' mode, marking the latest release as read also marks all other releases of that repo
      if (state.releaseLatestMode === 'latest') {
        const markedRelease = state.releases.find((r) => r.id === releaseId);
        if (markedRelease) {
          const repoId = markedRelease.repository.id;
          const repoReleases = state.releases.filter((r) => r.repository.id === repoId);
          const latestRepoRelease = repoReleases.reduce(
            (latest, r) => (r.published_at > latest.published_at ? r : latest),
            repoReleases[0],
          );
          if (latestRepoRelease && latestRepoRelease.id === releaseId) {
            repoReleases.forEach((r) => {
              newReadReleases.add(r.id);
              clearedIds.add(r.id);
            });
          }
        }
      }

      const releases = state.releases.some(
        (r) => clearedIds.has(r.id) && (r.updated_asset_ids?.length ?? 0) > 0,
      )
        ? state.releases.map((r) =>
            clearedIds.has(r.id) && (r.updated_asset_ids?.length ?? 0) > 0
              ? { ...r, updated_asset_ids: [] }
              : r,
          )
        : state.releases;

      return { readReleases: newReadReleases, releases };
    }),
  // 资产级已读：仅从 release.updated_asset_ids 移除该资产 id，不动 readReleases/is_read。
  // 无命中时直接返回，避免多余的重渲染与 autoSync 推送。
  markAssetAsRead: (assetId) => {
    const state = get();
    const hasAsset = state.releases.some((release) => release.updated_asset_ids?.includes(assetId));
    if (!hasAsset) return;
    set((s) => ({
      releases: s.releases.map((release) =>
        release.updated_asset_ids?.includes(assetId)
          ? {
              ...release,
              updated_asset_ids: release.updated_asset_ids.filter((id) => id !== assetId),
            }
          : release,
      ),
    }));
  },
  markAllReleasesAsRead: () =>
    set((state) =>
      applyMarkReleasesAsReadByIds(
        state,
        state.releases.map((r) => r.id),
      ),
    ),

  // Fork actions
  markForkAsRead: (forkId) =>
    set((state) => {
      const newReadForks = new Set(state.readForks);
      newReadForks.add(forkId);
      return { readForks: newReadForks };
    }),

  // Fork Timeline View actions
  setForkSearchQuery: (forkSearchQuery) => set({ forkSearchQuery }),
  setForkIsRefreshing: (forkIsRefreshing) => set({ forkIsRefreshing }),
});

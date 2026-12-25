import type {
  ForkRepo,
  ForkSyncCheckResult,
  ForkSyncRiskSignals,
  ForkSyncStatus,
  WorkflowDefinition,
} from '../../../types';

export const HIGH_DELETION_MIN_FILES = 10;
export const HIGH_DELETION_RATIO_THRESHOLD = 0.3;
export const WORKFLOW_PATH_PREFIX = '.github/workflows/';
export const DEFAULT_STALE_FORK_DAYS = 180;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type ForkHygieneReason = 'parent_archived' | 'stale_unmodified';

export interface ForkHygieneCandidate {
  fork: ForkRepo;
  syncResult?: ForkSyncCheckResult;
  reasons: ForkHygieneReason[];
  hasActiveWorkflows: boolean;
  daysSinceLastPush: number;
  /** True when the fork has no local commits ahead of upstream and is safe to consider for delete */
  canDelete: boolean;
  /** Default selection state in the hygiene modal (active workflows are unchecked by default) */
  preselected: boolean;
}

export interface ForkHygienePartition {
  candidates: ForkHygieneCandidate[];
  parentArchivedCount: number;
  staleUnmodifiedCount: number;
}

export interface CompareFileSummary {
  filename: string;
  status?: string;
}

export interface CompareApiPayload {
  status?: string;
  behind_by?: number;
  ahead_by?: number;
  html_url?: string;
  files?: CompareFileSummary[];
}

export interface ForkSyncMetadata {
  parentFullName?: string;
  parentHtmlUrl?: string;
  forkArchived?: boolean;
  parentArchived?: boolean;
  workflows?: WorkflowDefinition[];
}

export type ForkSidebarBucket =
  'update' | 'diverged' | 'current' | 'detached' | 'failed' | 'unchecked';

export interface SafeBatchSyncCandidate {
  fork: ForkRepo;
  syncResult: ForkSyncCheckResult;
  preselected: boolean;
}

export interface SafeBatchSyncPartition {
  candidates: SafeBatchSyncCandidate[];
  excludedCount: number;
}

export function createEmptyRiskSignals(
  overrides: Partial<ForkSyncRiskSignals> = {},
): ForkSyncRiskSignals {
  const totalChangedFiles = overrides.totalChangedFiles ?? 0;
  const removedFilesCount = overrides.removedFilesCount ?? 0;
  const removedFilesRatio = overrides.removedFilesRatio ?? 0;
  const highDeletionRisk = overrides.highDeletionRisk ?? false;
  const workflowFilesChanged = overrides.workflowFilesChanged ?? false;
  const changedWorkflowPaths = overrides.changedWorkflowPaths ?? [];
  const hasActiveWorkflows = overrides.hasActiveWorkflows ?? false;
  const forkArchived = overrides.forkArchived ?? false;
  const parentArchived = overrides.parentArchived ?? false;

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
}

export function computeForkRiskSignals(
  files: CompareFileSummary[] | undefined,
  metadata: Pick<ForkSyncMetadata, 'forkArchived' | 'parentArchived' | 'workflows'> = {},
): ForkSyncRiskSignals {
  const safeFiles = Array.isArray(files) ? files : [];
  const totalChangedFiles = safeFiles.length;
  let removedFilesCount = 0;
  const changedWorkflowPaths: string[] = [];

  for (const file of safeFiles) {
    if (file.status === 'removed') {
      removedFilesCount += 1;
    }
    if (typeof file.filename === 'string' && file.filename.startsWith(WORKFLOW_PATH_PREFIX)) {
      changedWorkflowPaths.push(file.filename);
    }
  }

  const removedFilesRatio = totalChangedFiles > 0 ? removedFilesCount / totalChangedFiles : 0;
  const highDeletionRisk =
    removedFilesCount >= HIGH_DELETION_MIN_FILES ||
    (totalChangedFiles > 0 && removedFilesRatio >= HIGH_DELETION_RATIO_THRESHOLD);
  const workflowFilesChanged = changedWorkflowPaths.length > 0;
  const hasActiveWorkflows = Array.isArray(metadata.workflows)
    ? metadata.workflows.some((wf) => wf.state === 'active')
    : false;
  const forkArchived = Boolean(metadata.forkArchived);
  const parentArchived = Boolean(metadata.parentArchived);

  return createEmptyRiskSignals({
    totalChangedFiles,
    removedFilesCount,
    removedFilesRatio,
    highDeletionRisk,
    workflowFilesChanged,
    changedWorkflowPaths,
    hasActiveWorkflows,
    forkArchived,
    parentArchived,
  });
}

export function resolveCompareStatus(
  apiStatus: string | undefined,
  behindBy: number,
  aheadBy: number,
): ForkSyncStatus {
  if (behindBy > 0 && aheadBy > 0) return 'diverged';
  if (apiStatus === 'diverged') return 'diverged';
  if (behindBy > 0) return 'behind';
  if (aheadBy > 0) return 'ahead';
  if (apiStatus === 'behind') return 'behind';
  if (apiStatus === 'ahead') return 'ahead';
  return 'identical';
}

export function classifyCompareResponse(
  compareData: CompareApiPayload,
  metadata: ForkSyncMetadata = {},
): ForkSyncCheckResult {
  const behindBy =
    typeof compareData.behind_by === 'number' && compareData.behind_by > 0
      ? compareData.behind_by
      : 0;
  const aheadBy =
    typeof compareData.ahead_by === 'number' && compareData.ahead_by > 0 ? compareData.ahead_by : 0;
  const status = resolveCompareStatus(compareData.status, behindBy, aheadBy);
  const riskSignals = computeForkRiskSignals(compareData.files, metadata);

  return {
    status,
    behindBy,
    aheadBy,
    compareUrl: compareData.html_url,
    parentFullName: metadata.parentFullName,
    parentHtmlUrl: metadata.parentHtmlUrl,
    parentArchived: metadata.parentArchived,
    riskSignals,
  };
}

export function createDetachedForkResult(
  metadata: Pick<ForkSyncMetadata, 'forkArchived' | 'workflows'> = {},
): ForkSyncCheckResult {
  return {
    status: 'detached',
    behindBy: 0,
    aheadBy: 0,
    riskSignals: computeForkRiskSignals(undefined, {
      forkArchived: metadata.forkArchived,
      parentArchived: false,
      workflows: metadata.workflows,
    }),
  };
}

export function createFailedForkResult(
  errorReason: string,
  metadata: ForkSyncMetadata = {},
): ForkSyncCheckResult {
  return {
    status: 'check_failed',
    behindBy: 0,
    aheadBy: 0,
    parentFullName: metadata.parentFullName,
    parentHtmlUrl: metadata.parentHtmlUrl,
    parentArchived: metadata.parentArchived,
    riskSignals: computeForkRiskSignals(undefined, metadata),
    errorReason,
  };
}

export function createSyncedForkResult(previous?: ForkSyncCheckResult): ForkSyncCheckResult {
  return {
    status: 'identical',
    behindBy: 0,
    aheadBy: 0,
    compareUrl: previous?.compareUrl,
    parentFullName: previous?.parentFullName,
    parentHtmlUrl: previous?.parentHtmlUrl,
    parentArchived: previous?.parentArchived,
    riskSignals: createEmptyRiskSignals({
      hasActiveWorkflows: previous?.riskSignals.hasActiveWorkflows ?? false,
      forkArchived: previous?.riskSignals.forkArchived ?? false,
      parentArchived: previous?.riskSignals.parentArchived ?? false,
    }),
  };
}

export function enrichForkSyncResult(
  result: ForkSyncCheckResult | undefined,
  fork: ForkRepo,
  workflows?: WorkflowDefinition[],
): ForkSyncCheckResult | undefined {
  if (!result) return undefined;

  const hasActiveWorkflows =
    result.riskSignals.hasActiveWorkflows ||
    (Array.isArray(workflows) && workflows.some((wf) => wf.state === 'active'));
  const forkArchived = Boolean(fork.archived || result.riskSignals.forkArchived);
  const parentArchived = Boolean(
    fork.parent?.archived ||
    fork.source?.archived ||
    result.parentArchived ||
    result.riskSignals.parentArchived,
  );

  if (
    hasActiveWorkflows === result.riskSignals.hasActiveWorkflows &&
    forkArchived === result.riskSignals.forkArchived &&
    parentArchived === result.riskSignals.parentArchived &&
    parentArchived === Boolean(result.parentArchived)
  ) {
    return result;
  }

  return {
    ...result,
    parentArchived,
    riskSignals: createEmptyRiskSignals({
      ...result.riskSignals,
      hasActiveWorkflows,
      forkArchived,
      parentArchived,
    }),
  };
}

export function getForkSidebarBucket(result: ForkSyncCheckResult | undefined): ForkSidebarBucket {
  if (!result || result.status === 'unchecked') return 'unchecked';
  switch (result.status) {
    case 'behind':
      return 'update';
    case 'diverged':
      return 'diverged';
    case 'identical':
    case 'ahead':
      return 'current';
    case 'detached':
      return 'detached';
    case 'check_failed':
      return 'failed';
  }
}

export function isSafeBatchSyncCandidate(
  fork: ForkRepo,
  result: ForkSyncCheckResult | undefined,
): boolean {
  if (!result) return false;
  if (result.status !== 'behind') return false;
  if (result.behindBy <= 0 || result.aheadBy !== 0) return false;
  if (fork.archived || result.riskSignals.forkArchived) return false;
  if (
    fork.parent?.archived ||
    fork.source?.archived ||
    result.parentArchived ||
    result.riskSignals.parentArchived
  ) {
    return false;
  }
  const hasIntactParent = Boolean(
    fork.parent?.full_name || fork.source?.full_name || result.parentFullName,
  );
  return hasIntactParent;
}

export function shouldPreselectForBatchSync(result: ForkSyncCheckResult): boolean {
  return !result.riskSignals.hasAnyRisk;
}

export function partitionForksForSafeBatchSync(
  forks: ForkRepo[],
  forkSyncMap: Record<number, ForkSyncCheckResult>,
  workflowsMap: Record<number, WorkflowDefinition[]>,
): SafeBatchSyncPartition {
  const candidates: SafeBatchSyncCandidate[] = [];
  let excludedCount = 0;

  for (const fork of forks) {
    const enriched = enrichForkSyncResult(forkSyncMap[fork.id], fork, workflowsMap[fork.id]);
    if (enriched && isSafeBatchSyncCandidate(fork, enriched)) {
      candidates.push({
        fork,
        syncResult: enriched,
        preselected: shouldPreselectForBatchSync(enriched),
      });
    } else {
      excludedCount += 1;
    }
  }

  return { candidates, excludedCount };
}

export function isParentArchivedFork(fork: ForkRepo, result?: ForkSyncCheckResult): boolean {
  if (fork.archived || result?.riskSignals.forkArchived) return false;
  return Boolean(
    fork.parent?.archived ||
    fork.source?.archived ||
    result?.parentArchived ||
    result?.riskSignals.parentArchived,
  );
}

export function getDaysSinceLastPush(fork: ForkRepo, nowMs: number = Date.now()): number {
  const pushedMs = Date.parse(fork.pushed_at || fork.updated_at || '');
  if (Number.isNaN(pushedMs)) return 0;
  return Math.max(0, Math.floor((nowMs - pushedMs) / MS_PER_DAY));
}

/**
 * Identifies stale unmodified forks:
 * - Not already archived
 * - Strictly no local commits (`aheadBy === 0`, status `identical` or `behind`; NEVER `diverged` or `ahead`)
 * - Last push older than `staleDays` (default 180 days)
 */
export function isStaleUnmodifiedFork(
  fork: ForkRepo,
  result?: ForkSyncCheckResult,
  staleDays: number = DEFAULT_STALE_FORK_DAYS,
  nowMs: number = Date.now(),
): boolean {
  if (fork.archived || result?.riskSignals.forkArchived) return false;
  if (!result) return false;
  if (result.status !== 'identical' && result.status !== 'behind') return false;
  if (result.aheadBy > 0) return false;
  return getDaysSinceLastPush(fork, nowMs) >= staleDays;
}

export function hasLocalCommitsAhead(result?: ForkSyncCheckResult): boolean {
  if (!result) return false;
  return result.aheadBy > 0 || result.status === 'diverged' || result.status === 'ahead';
}

export function partitionForksForHygieneCleanup(
  forks: ForkRepo[],
  forkSyncMap: Record<number, ForkSyncCheckResult>,
  workflowsMap: Record<number, WorkflowDefinition[]>,
  options: { staleDays?: number; nowMs?: number } = {},
): ForkHygienePartition {
  const staleDays = options.staleDays ?? DEFAULT_STALE_FORK_DAYS;
  const nowMs = options.nowMs ?? Date.now();
  const candidates: ForkHygieneCandidate[] = [];
  let parentArchivedCount = 0;
  let staleUnmodifiedCount = 0;

  for (const fork of forks) {
    const enriched = enrichForkSyncResult(forkSyncMap[fork.id], fork, workflowsMap[fork.id]);
    const parentArchived = isParentArchivedFork(fork, enriched);
    const staleUnmodified = isStaleUnmodifiedFork(fork, enriched, staleDays, nowMs);

    if (!parentArchived && !staleUnmodified) continue;

    const reasons: ForkHygieneReason[] = [];
    if (parentArchived) {
      reasons.push('parent_archived');
      parentArchivedCount += 1;
    }
    if (staleUnmodified) {
      reasons.push('stale_unmodified');
      staleUnmodifiedCount += 1;
    }

    const hasActiveWorkflows = Boolean(
      enriched?.riskSignals.hasActiveWorkflows ||
      (Array.isArray(workflowsMap[fork.id]) &&
        workflowsMap[fork.id].some((wf) => wf.state === 'active')),
    );
    const localAhead = hasLocalCommitsAhead(enriched);
    const canDelete = !localAhead && Boolean(enriched && enriched.status !== 'check_failed');

    candidates.push({
      fork,
      syncResult: enriched,
      reasons,
      hasActiveWorkflows,
      daysSinceLastPush: getDaysSinceLastPush(fork, nowMs),
      canDelete,
      preselected: !hasActiveWorkflows,
    });
  }

  return {
    candidates,
    parentArchivedCount,
    staleUnmodifiedCount,
  };
}

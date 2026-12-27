export type WorkflowDisabledReason =
  | 'disabled_fork'
  | 'disabled_manually'
  | 'disabled_inactivity'
  | 'deleted'
  | 'disabled'
  | 'unknown_inactive';

export interface NormalizedWorkflowState {
  rawState: string;
  isActive: boolean;
  canRun: boolean;
  reason?: WorkflowDisabledReason;
}

const DISABLED_REASON_MAP: Readonly<Record<string, WorkflowDisabledReason>> = {
  disabled: 'disabled',
  disabled_fork: 'disabled_fork',
  disabled_manually: 'disabled_manually',
  disabled_inactivity: 'disabled_inactivity',
  deleted: 'deleted',
};

/**
 * Normalizes raw GitHub Actions workflow state strings while preserving the
 * original `rawState`. Only `'active'` workflows are runnable.
 */
export function normalizeWorkflowState(
  rawState: string | undefined | null,
): NormalizedWorkflowState {
  const normalized = typeof rawState === 'string' ? rawState.trim().toLowerCase() : '';
  if (normalized === 'active') {
    return {
      rawState: rawState ?? 'active',
      isActive: true,
      canRun: true,
    };
  }
  const mappedReason = DISABLED_REASON_MAP[normalized];
  if (mappedReason) {
    return {
      rawState: rawState ?? normalized,
      isActive: false,
      canRun: false,
      reason: mappedReason,
    };
  }
  return {
    rawState: rawState ?? '',
    isActive: false,
    canRun: false,
    reason: 'unknown_inactive',
  };
}

export function isWorkflowRunnable(state: string | undefined | null): boolean {
  return normalizeWorkflowState(state).canRun;
}

export function getWorkflowRunKey(forkId: number, workflowPath: string): string {
  return `${forkId}:${workflowPath}`;
}

export type WorkflowTriggerErrorKind = '403' | '404' | '422' | '429' | 'other';

export interface ParsedWorkflowTriggerError {
  kind: WorkflowTriggerErrorKind;
  status?: number;
  githubMessage?: string;
}

const HTTP_STATUS_IN_MESSAGE_RE = /\b(?:github api error:\s*|http\s+)(\d{3})\b/i;

export function parseWorkflowTriggerError(error: unknown): ParsedWorkflowTriggerError {
  let status: number | undefined;
  let githubMessage: string | undefined;
  let message = '';
  let name = '';

  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.status === 'number' && Number.isFinite(record.status)) {
      status = record.status;
    } else if (typeof record.statusCode === 'number' && Number.isFinite(record.statusCode)) {
      status = record.statusCode;
    }
    if (typeof record.githubMessage === 'string' && record.githubMessage.trim()) {
      githubMessage = record.githubMessage.trim();
    }
    if (typeof record.message === 'string') {
      message = record.message;
    }
    if (typeof record.name === 'string') {
      name = record.name;
    }
  } else if (typeof error === 'string') {
    message = error;
  }

  if (status === undefined && message) {
    const match = HTTP_STATUS_IN_MESSAGE_RE.exec(message);
    if (match) {
      status = Number(match[1]);
    }
  }

  const combinedText = `${message} ${githubMessage ?? ''}`.toLowerCase();

  // Rate limit detection takes priority (HTTP 429 or 403 rate-limit exhausted)
  if (
    status === 429 ||
    /rate[\s_-]*limit|secondary rate limit|abuse detection|too many requests/.test(combinedText)
  ) {
    return {
      kind: '429',
      status: status ?? 429,
      githubMessage,
    };
  }

  if (
    status === 403 ||
    name === 'GitHubTokenPermissionError' ||
    name === 'GitHubArchivedRepositoryError' ||
    name === 'GitHubRepositoryPermissionError'
  ) {
    return {
      kind: '403',
      status: 403,
      githubMessage,
    };
  }

  if (status === 404) {
    return {
      kind: '404',
      status: 404,
      githubMessage,
    };
  }

  if (status === 422) {
    return {
      kind: '422',
      status: 422,
      githubMessage,
    };
  }

  return {
    kind: 'other',
    status,
    githubMessage,
  };
}

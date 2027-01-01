import type { ForkRepo, WorkflowDefinition } from '../../../types';
import { normalizeWorkflowState, type NormalizedWorkflowState } from './forkWorkflowStatus';

export const MANAGED_CLOUD_SYNC_WORKFLOW_PATH = '.github/workflows/gsm-sync-upstream.yml';
export const MANAGED_CLOUD_SYNC_WORKFLOW_NAME = 'GSM Sync Upstream';

export type CloudSyncCronPreset = 'every_6h' | 'every_12h' | 'daily' | 'weekly' | 'custom';

export type CloudSyncConflictStrategy = 'skip_on_conflict' | 'create_pr';

export interface CloudSyncCronPresetOption {
  id: Exclude<CloudSyncCronPreset, 'custom'>;
  cron: string;
}

export const CLOUD_SYNC_CRON_PRESETS: readonly CloudSyncCronPresetOption[] = [
  { id: 'daily', cron: '0 0 * * *' },
  { id: 'every_6h', cron: '0 */6 * * *' },
  { id: 'every_12h', cron: '0 */12 * * *' },
  { id: 'weekly', cron: '0 0 * * 1' },
] as const;

export interface CloudSyncWorkflowConfig {
  upstreamRepository: string;
  targetBranch: string;
  cron: string;
  conflictStrategy: CloudSyncConflictStrategy;
}

export interface CronValidationResult {
  valid: boolean;
  reason?: 'empty' | 'field_count' | 'invalid_syntax';
}

export interface CloudSyncDiffLine {
  type: 'added' | 'removed' | 'unchanged';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
}

export interface CloudSyncDiffSummary {
  lines: CloudSyncDiffLine[];
  addedCount: number;
  removedCount: number;
  hasChanges: boolean;
}

export interface ManagedCloudSyncStatus {
  installed: boolean;
  workflow?: WorkflowDefinition;
  normalizedState?: NormalizedWorkflowState;
}

export type CloudSyncSkipReason = 'fork_archived' | 'parent_archived' | 'no_upstream';

export interface CloudSyncSkippedFork {
  fork: ForkRepo;
  reason: CloudSyncSkipReason;
}

export interface CloudSyncForkPartition {
  eligible: ForkRepo[];
  skipped: CloudSyncSkippedFork[];
}

export type CloudSyncErrorKind =
  | 'permission_missing'
  | 'archived'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'rate_limit'
  | 'other';

export interface ClassifiedCloudSyncError {
  kind: CloudSyncErrorKind;
  status?: number;
  message: string;
}

const CRON_FIELD_BOUNDS: readonly [number, number][] = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 7], // day of week (0 and 7 both represent Sunday)
];

const CRON_SEGMENT_RE = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/;

function isValidCronField(field: string, min: number, max: number): boolean {
  if (!field) return false;
  const parts = field.split(',');
  for (const part of parts) {
    const match = CRON_SEGMENT_RE.exec(part);
    if (!match) return false;
    const [, base, stepRaw] = match;
    if (stepRaw !== undefined) {
      const step = Number(stepRaw);
      if (!Number.isInteger(step) || step <= 0 || step > max - min + 1) {
        return false;
      }
    }
    if (base !== '*') {
      const rangeParts = base.split('-');
      if (rangeParts.length === 1) {
        const value = Number(rangeParts[0]);
        if (!Number.isInteger(value) || value < min || value > max) {
          return false;
        }
      } else {
        const start = Number(rangeParts[0]);
        const end = Number(rangeParts[1]);
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < min ||
          end > max ||
          start > end
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Validates a standard 5-field GitHub Actions POSIX cron expression.
 */
export function validateCronExpression(cron: string): CronValidationResult {
  const trimmed = cron.trim();
  if (!trimmed) {
    return { valid: false, reason: 'empty' };
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return { valid: false, reason: 'field_count' };
  }
  for (let i = 0; i < 5; i += 1) {
    const [min, max] = CRON_FIELD_BOUNDS[i];
    if (!isValidCronField(fields[i], min, max)) {
      return { valid: false, reason: 'invalid_syntax' };
    }
  }
  return { valid: true };
}

export function resolveCronExpression(preset: CloudSyncCronPreset, customCron: string): string {
  if (preset === 'custom') {
    return customCron.trim();
  }
  const found = CLOUD_SYNC_CRON_PRESETS.find((option) => option.id === preset);
  return found ? found.cron : '0 0 * * *';
}

export function detectCronPreset(cron: string): CloudSyncCronPreset {
  const normalized = cron.trim().replace(/\s+/g, ' ');
  const found = CLOUD_SYNC_CRON_PRESETS.find((option) => option.cron === normalized);
  return found ? found.id : 'custom';
}

const YAML_PLAIN_SAFE_RE = /^[A-Za-z0-9._/-]+$/;
// Values that YAML 1.1/1.2 parsers resolve to booleans, null, or numbers must be
// quoted so a branch named `true`, `null`, or `123` stays a string env value.
const YAML_IMPLICIT_NON_STRING_RE =
  /^(?:~|null|true|false|yes|no|on|off|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?|\.inf|\.nan)$/i;
// Also quote scalars starting with a digit or sign so forms such as `0x10`,
// `010`, `1_000`, or `2.0` cannot be coerced to YAML numbers.
const YAML_NUMERIC_LIKE_START_RE = /^[0-9+]/;

function formatYamlScalar(value: string): string {
  const sanitized = value.replace(/[\r\n]+/g, ' ').trim();
  if (
    YAML_PLAIN_SAFE_RE.test(sanitized) &&
    !YAML_IMPLICIT_NON_STRING_RE.test(sanitized) &&
    !YAML_NUMERIC_LIKE_START_RE.test(sanitized) &&
    !sanitized.startsWith('-') &&
    !sanitized.startsWith('.')
  ) {
    return sanitized;
  }
  return `'${sanitized.replace(/'/g, "''")}'`;
}

/**
 * Generates deterministic `.github/workflows/gsm-sync-upstream.yml` content
 * with `schedule` and `workflow_dispatch` triggers.
 */
export function generateCloudSyncWorkflowYaml(config: CloudSyncWorkflowConfig): string {
  const cron = config.cron.trim().replace(/\s+/g, ' ') || '0 0 * * *';
  const targetBranch = config.targetBranch.replace(/[\r\n]+/g, ' ').trim() || 'main';
  const upstreamRepository = config.upstreamRepository.replace(/[\r\n]+/g, ' ').trim();
  // Runtime-whitelist the strategy so an unexpected caller value can never inject YAML lines.
  const strategy: CloudSyncConflictStrategy =
    config.conflictStrategy === 'create_pr' ? 'create_pr' : 'skip_on_conflict';

  const lines: string[] = [
    `name: ${MANAGED_CLOUD_SYNC_WORKFLOW_NAME}`,
    'on:',
    '  schedule:',
    `    - cron: '${cron.replace(/'/g, "''")}'`,
    '  workflow_dispatch:',
    '',
    'permissions:',
    '  contents: write',
  ];

  if (strategy === 'create_pr') {
    lines.push('  pull-requests: write');
  }

  lines.push(
    '',
    'jobs:',
    '  sync_upstream:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Sync upstream repository',
    '        env:',
    '          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    `          UPSTREAM_REPO: ${formatYamlScalar(upstreamRepository)}`,
    `          TARGET_BRANCH: ${formatYamlScalar(targetBranch)}`,
    `          CONFLICT_STRATEGY: ${strategy}`,
    '        run: |',
    '          set -euo pipefail',
    '',
    '          set +e',
    '          MERGE_OUT=$(gh api -X POST "repos/$GITHUB_REPOSITORY/merge-upstream" -f branch="$TARGET_BRANCH" 2>&1)',
    '          MERGE_EXIT=$?',
    '          set -e',
    '',
    '          if [ "$MERGE_EXIT" -eq 0 ]; then',
    '            echo "$MERGE_OUT"',
    '            exit 0',
    '          fi',
    '',
    '          if printf \'%s\' "$MERGE_OUT" | grep -q "HTTP 409"; then',
    '            if [ "$CONFLICT_STRATEGY" = "skip_on_conflict" ]; then',
    '              echo "Upstream merge conflict on $TARGET_BRANCH; skipping per conflict strategy."',
    '              exit 0',
    '            fi',
    '',
    '            UPSTREAM_OWNER="${UPSTREAM_REPO%%/*}"',
    '            UPSTREAM_HEAD="${UPSTREAM_OWNER}:${TARGET_BRANCH}"',
    '            set +e',
    '            PR_OUT=$(gh api -X POST "repos/$GITHUB_REPOSITORY/pulls" \\',
    '              -f title="chore: sync upstream ($UPSTREAM_REPO -> $TARGET_BRANCH)" \\',
    '              -f head="$UPSTREAM_HEAD" \\',
    '              -f base="$TARGET_BRANCH" \\',
    '              -f body="Automated upstream sync PR created due to merge conflict with \\`$UPSTREAM_REPO\\`." 2>&1)',
    '            PR_EXIT=$?',
    '            set -e',
    '',
    '            if [ "$PR_EXIT" -eq 0 ]; then',
    '              echo "$PR_OUT"',
    '              exit 0',
    '            fi',
    '',
    '            if printf \'%s\' "$PR_OUT" | grep -q "HTTP 422"; then',
    '              echo "Sync PR already exists or cannot be created (HTTP 422); skipping."',
    '              exit 0',
    '            fi',
    '',
    '            echo "$PR_OUT" >&2',
    '            exit "$PR_EXIT"',
    '          fi',
    '',
    '          echo "$MERGE_OUT" >&2',
    '          exit "$MERGE_EXIT"',
  );

  return `${lines.join('\n')}\n`;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Extracts configuration fields from an existing managed workflow YAML
 * so editing pre-fills the user's current schedule, branch, and conflict strategy.
 */
export function parseCloudSyncWorkflowYaml(yaml: string): Partial<CloudSyncWorkflowConfig> {
  const result: Partial<CloudSyncWorkflowConfig> = {};
  const cronMatch = /^\s*-\s*cron:\s*(.+)$/m.exec(yaml);
  if (cronMatch) {
    result.cron = unquoteYamlValue(cronMatch[1]);
  }
  const branchMatch = /^\s*(?:TARGET_BRANCH|target_sync_branch|ref):\s*(.+)$/m.exec(yaml);
  if (branchMatch) {
    result.targetBranch = unquoteYamlValue(branchMatch[1]);
  }
  const upstreamMatch = /^\s*(?:UPSTREAM_REPO|upstream_repository):\s*(.+)$/m.exec(yaml);
  if (upstreamMatch) {
    result.upstreamRepository = unquoteYamlValue(upstreamMatch[1]);
  }
  const strategyMatch = /^\s*(?:CONFLICT_STRATEGY|conflict_strategy):\s*(.+)$/m.exec(yaml);
  if (strategyMatch) {
    const rawStrategy = unquoteYamlValue(strategyMatch[1]);
    if (rawStrategy === 'skip_on_conflict' || rawStrategy === 'create_pr') {
      result.conflictStrategy = rawStrategy;
    }
  } else if (/pull-requests:\s*write/m.test(yaml)) {
    result.conflictStrategy = 'create_pr';
  } else if (yaml.trim()) {
    result.conflictStrategy = 'skip_on_conflict';
  }
  return result;
}

function splitLinesForDiff(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/**
 * Computes an LCS-based line-level diff between optional remote YAML content
 * and the generated YAML preview.
 */
export function computeLineDiff(
  previousText: string | null | undefined,
  nextText: string,
): CloudSyncDiffSummary {
  const nextLines = splitLinesForDiff(nextText);
  if (previousText == null) {
    const lines: CloudSyncDiffLine[] = nextLines.map((content, index) => ({
      type: 'added',
      oldLineNumber: null,
      newLineNumber: index + 1,
      content,
    }));
    return {
      lines,
      addedCount: lines.length,
      removedCount: 0,
      hasChanges: lines.length > 0,
    };
  }

  const prevLines = splitLinesForDiff(previousText);
  const m = prevLines.length;
  const n = nextLines.length;

  // Build DP table for Longest Common Subsequence
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (prevLines[i] === nextLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: CloudSyncDiffLine[] = [];
  let i = 0;
  let j = 0;
  let oldLine = 1;
  let newLine = 1;
  let addedCount = 0;
  let removedCount = 0;

  while (i < m && j < n) {
    if (prevLines[i] === nextLines[j]) {
      lines.push({
        type: 'unchanged',
        oldLineNumber: oldLine,
        newLineNumber: newLine,
        content: prevLines[i],
      });
      i += 1;
      j += 1;
      oldLine += 1;
      newLine += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({
        type: 'removed',
        oldLineNumber: oldLine,
        newLineNumber: null,
        content: prevLines[i],
      });
      i += 1;
      oldLine += 1;
      removedCount += 1;
    } else {
      lines.push({
        type: 'added',
        oldLineNumber: null,
        newLineNumber: newLine,
        content: nextLines[j],
      });
      j += 1;
      newLine += 1;
      addedCount += 1;
    }
  }

  while (i < m) {
    lines.push({
      type: 'removed',
      oldLineNumber: oldLine,
      newLineNumber: null,
      content: prevLines[i],
    });
    i += 1;
    oldLine += 1;
    removedCount += 1;
  }

  while (j < n) {
    lines.push({
      type: 'added',
      oldLineNumber: null,
      newLineNumber: newLine,
      content: nextLines[j],
    });
    j += 1;
    newLine += 1;
    addedCount += 1;
  }

  return {
    lines,
    addedCount,
    removedCount,
    hasChanges: addedCount > 0 || removedCount > 0,
  };
}

export function isManagedCloudSyncWorkflowPath(workflowPath: string | undefined | null): boolean {
  if (typeof workflowPath !== 'string') return false;
  return workflowPath.trim().toLowerCase() === MANAGED_CLOUD_SYNC_WORKFLOW_PATH;
}

export function findManagedCloudSyncWorkflow(
  workflows: readonly WorkflowDefinition[],
): ManagedCloudSyncStatus {
  const workflow = workflows.find((item) => isManagedCloudSyncWorkflowPath(item.path));
  if (!workflow) {
    return { installed: false };
  }
  return {
    installed: true,
    workflow,
    normalizedState: normalizeWorkflowState(workflow.state),
  };
}

export function getForkUpstreamFullName(fork: ForkRepo): string {
  return (fork.parent?.full_name || fork.source?.full_name || '').trim();
}

export function getForkCloudSyncSkipReason(fork: ForkRepo): CloudSyncSkipReason | null {
  if (fork.archived) return 'fork_archived';
  if (fork.parent?.archived || fork.source?.archived) return 'parent_archived';
  if (!getForkUpstreamFullName(fork)) return 'no_upstream';
  return null;
}

export function partitionForksForCloudSync(forks: readonly ForkRepo[]): CloudSyncForkPartition {
  const eligible: ForkRepo[] = [];
  const skipped: CloudSyncSkippedFork[] = [];
  for (const fork of forks) {
    const reason = getForkCloudSyncSkipReason(fork);
    if (reason) {
      skipped.push({ fork, reason });
    } else {
      eligible.push(fork);
    }
  }
  return { eligible, skipped };
}

export function classifyCloudSyncError(error: unknown): ClassifiedCloudSyncError {
  let status: number | undefined;
  let name = '';
  let message = '';

  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.status === 'number' && Number.isFinite(record.status)) {
      status = record.status;
    } else if (typeof record.statusCode === 'number' && Number.isFinite(record.statusCode)) {
      status = record.statusCode;
    }
    if (typeof record.name === 'string') {
      name = record.name;
    }
    if (typeof record.message === 'string') {
      message = record.message;
    }
  } else if (typeof error === 'string') {
    message = error;
  }

  const lower = message.toLowerCase();

  if (status === 429 || /rate[\s_-]*limit|secondary rate limit|too many requests/.test(lower)) {
    return { kind: 'rate_limit', status: status ?? 429, message };
  }

  if (name === 'GitHubArchivedRepositoryError' || /\barchived\b/i.test(message)) {
    return { kind: 'archived', status: status ?? 403, message };
  }

  if (
    status === 403 ||
    name === 'GitHubTokenPermissionError' ||
    name === 'GitHubRepositoryPermissionError' ||
    /workflow.*scope|refusing to allow.*workflow|resource not accessible/i.test(message)
  ) {
    return { kind: 'permission_missing', status: status ?? 403, message };
  }

  if (status === 409 || /\b409\b|does not match|\bsha\b/i.test(message)) {
    return { kind: 'conflict', status: status ?? 409, message };
  }

  if (status === 404 || /\b404\b/.test(message)) {
    return { kind: 'not_found', status: status ?? 404, message };
  }

  if (status === 422 || /\b422\b/.test(message)) {
    return { kind: 'validation', status: status ?? 422, message };
  }

  return { kind: 'other', status, message };
}

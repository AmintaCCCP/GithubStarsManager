import { config } from '../config.js';
import { getDb } from '../db/connection.js';
import { decrypt, encrypt } from './crypto.js';
import { logger } from './logger.js';
import { proxyRequest } from './proxyService.js';

export interface ServerForkMonitorQuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

export interface ServerForkMonitorTarget {
  id: number;
  full_name: string;
  default_branch?: string;
  tracked_branches?: string[];
  parent_full_name?: string;
  parent_default_branch?: string;
}

export interface ServerForkMonitorConfig {
  enabled: boolean;
  intervalMinutes: number;
  aggregateSummary: boolean;
  quietHours: ServerForkMonitorQuietHours;
  forks: ServerForkMonitorTarget[];
  githubToken?: string;
}

export interface ServerForkSyncStatusEntry {
  status:
    | 'behind'
    | 'diverged'
    | 'ahead'
    | 'identical'
    | 'detached'
    | 'upstream_missing'
    | 'check_failed';
  behindBy: number;
  aheadBy: number;
  compareUrl?: string;
  checkedAt: string;
  errorReason?: string;
}

export interface ServerForkMonitorRunResult {
  checkedCount: number;
  behindCount: number;
  divergedCount: number;
  failedCount: number;
  rateLimited: boolean;
  checkedAt: string;
}

const CONFIG_SETTING_KEY = 'fork_monitor_config';
const STATUS_SETTING_KEY = 'fork_monitor_status';
const BRANCH_STATUS_SETTING_KEY = 'fork_monitor_branch_statuses';
const MAX_TRACKED_BRANCHES = 5;
const GITHUB_POLL_TIMEOUT_MS = 15_000;
const MIN_INTERVAL_MINUTES = 30;
const MAX_INTERVAL_MINUTES = 1440;
const MAX_CONCURRENCY = 3;
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MASKED_SECRET = '***';
const RATE_LIMIT_MESSAGE_RE = /rate[\s_-]*limit|abuse detection|too many requests/i;

const DEFAULT_CONFIG: ServerForkMonitorConfig = {
  enabled: false,
  intervalMinutes: 60,
  aggregateSummary: true,
  quietHours: {
    enabled: false,
    start: '23:00',
    end: '08:00',
  },
  forks: [],
};

function clampIntervalMinutes(value: unknown): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 60;
  return Math.max(MIN_INTERVAL_MINUTES, Math.min(MAX_INTERVAL_MINUTES, num));
}

function sanitizeTime(value: unknown, fallback: string): string {
  return typeof value === 'string' && TIME_HHMM_RE.test(value.trim()) ? value.trim() : fallback;
}

function isValidRepoFullName(fullName: string): boolean {
  const parts = fullName.split('/');
  if (parts.length !== 2) return false;
  return REPO_SEGMENT_PATTERN.test(parts[0]) && REPO_SEGMENT_PATTERN.test(parts[1]);
}

function isRateLimitResponse(response: {
  status: number;
  headers?: Record<string, string>;
  data?: unknown;
}): boolean {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (response.headers?.['x-ratelimit-remaining'] === '0') return true;
  if (response.headers?.['retry-after']) return true;
  const data = response.data as { message?: unknown } | null | undefined;
  return typeof data?.message === 'string' && RATE_LIMIT_MESSAGE_RE.test(data.message);
}

function sanitizeTrackedBranches(raw: unknown, defaultBranch: string): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>([defaultBranch]);
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_TRACKED_BRANCHES) break;
  }
  return result;
}

function sanitizeForkTargets(raw: unknown): ServerForkMonitorTarget[] {
  if (!Array.isArray(raw)) return [];
  const result: ServerForkMonitorTarget[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'number' && Number.isFinite(rec.id) ? rec.id : null;
    const fullName = typeof rec.full_name === 'string' ? rec.full_name.trim() : '';
    if (id === null || !isValidRepoFullName(fullName)) continue;
    const defaultBranch =
      typeof rec.default_branch === 'string' && rec.default_branch.trim()
        ? rec.default_branch.trim()
        : 'main';
    const trackedBranches = sanitizeTrackedBranches(rec.tracked_branches, defaultBranch);
    const parentFullName =
      typeof rec.parent_full_name === 'string' && isValidRepoFullName(rec.parent_full_name.trim())
        ? rec.parent_full_name.trim()
        : undefined;
    const parentDefaultBranch =
      typeof rec.parent_default_branch === 'string' && rec.parent_default_branch.trim()
        ? rec.parent_default_branch.trim()
        : undefined;
    result.push({
      id,
      full_name: fullName,
      default_branch: defaultBranch,
      ...(trackedBranches.length > 0 ? { tracked_branches: trackedBranches } : {}),
      ...(parentFullName ? { parent_full_name: parentFullName } : {}),
      ...(parentDefaultBranch ? { parent_default_branch: parentDefaultBranch } : {}),
    });
  }
  return result;
}

export function loadServerForkMonitorConfig(): ServerForkMonitorConfig {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(CONFIG_SETTING_KEY) as
      { value?: string } | undefined;
    if (!row?.value) {
      return { ...DEFAULT_CONFIG, quietHours: { ...DEFAULT_CONFIG.quietHours }, forks: [] };
    }
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    const quietRaw =
      parsed.quietHours && typeof parsed.quietHours === 'object'
        ? (parsed.quietHours as Record<string, unknown>)
        : {};
    let githubToken: string | undefined;
    if (typeof parsed.githubTokenEncrypted === 'string' && parsed.githubTokenEncrypted) {
      try {
        githubToken = decrypt(parsed.githubTokenEncrypted, config.encryptionKey);
      } catch {
        githubToken = undefined;
      }
    }
    return {
      enabled: Boolean(parsed.enabled),
      intervalMinutes: clampIntervalMinutes(parsed.intervalMinutes),
      aggregateSummary:
        typeof parsed.aggregateSummary === 'boolean' ? parsed.aggregateSummary : true,
      quietHours: {
        enabled: Boolean(quietRaw.enabled),
        start: sanitizeTime(quietRaw.start, '23:00'),
        end: sanitizeTime(quietRaw.end, '08:00'),
      },
      forks: sanitizeForkTargets(parsed.forks),
      ...(githubToken ? { githubToken } : {}),
    };
  } catch {
    return { ...DEFAULT_CONFIG, quietHours: { ...DEFAULT_CONFIG.quietHours }, forks: [] };
  }
}

export function saveServerForkMonitorConfig(
  incoming: Partial<ServerForkMonitorConfig>,
): ServerForkMonitorConfig {
  const existing = loadServerForkMonitorConfig();
  const merged: ServerForkMonitorConfig = {
    enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : existing.enabled,
    intervalMinutes:
      incoming.intervalMinutes !== undefined
        ? clampIntervalMinutes(incoming.intervalMinutes)
        : existing.intervalMinutes,
    aggregateSummary:
      typeof incoming.aggregateSummary === 'boolean'
        ? incoming.aggregateSummary
        : existing.aggregateSummary,
    quietHours: incoming.quietHours
      ? {
          enabled: Boolean(incoming.quietHours.enabled),
          start: sanitizeTime(incoming.quietHours.start, existing.quietHours.start),
          end: sanitizeTime(incoming.quietHours.end, existing.quietHours.end),
        }
      : existing.quietHours,
    forks: incoming.forks !== undefined ? sanitizeForkTargets(incoming.forks) : existing.forks,
    githubToken:
      incoming.githubToken === MASKED_SECRET
        ? existing.githubToken
        : typeof incoming.githubToken === 'string'
          ? incoming.githubToken.trim() || undefined
          : existing.githubToken,
  };

  const toPersist: Record<string, unknown> = {
    enabled: merged.enabled,
    intervalMinutes: merged.intervalMinutes,
    aggregateSummary: merged.aggregateSummary,
    quietHours: merged.quietHours,
    forks: merged.forks,
    ...(merged.githubToken
      ? { githubTokenEncrypted: encrypt(merged.githubToken, config.encryptionKey) }
      : {}),
  };

  const db = getDb();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(CONFIG_SETTING_KEY, JSON.stringify(toPersist));

  return merged;
}

export function redactServerForkMonitorConfig(
  cfg: ServerForkMonitorConfig,
): ServerForkMonitorConfig {
  return {
    ...cfg,
    githubToken: cfg.githubToken ? MASKED_SECRET : undefined,
  };
}

export function loadServerForkMonitorStatuses(): Record<string, ServerForkSyncStatusEntry> {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(STATUS_SETTING_KEY) as
      { value?: string } | undefined;
    if (!row?.value) return {};
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, ServerForkSyncStatusEntry>)
      : {};
  } catch {
    return {};
  }
}

export function saveServerForkMonitorStatuses(
  statuses: Record<string, ServerForkSyncStatusEntry>,
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(STATUS_SETTING_KEY, JSON.stringify(statuses));
}

export function loadServerForkMonitorBranchStatuses(): Record<
  string,
  Record<string, ServerForkSyncStatusEntry>
> {
  try {
    const db = getDb();
    const row = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(BRANCH_STATUS_SETTING_KEY) as { value?: string } | undefined;
    if (!row?.value) return {};
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, Record<string, ServerForkSyncStatusEntry>>)
      : {};
  } catch {
    return {};
  }
}

export function saveServerForkMonitorBranchStatuses(
  branchStatuses: Record<string, Record<string, ServerForkSyncStatusEntry>>,
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(BRANCH_STATUS_SETTING_KEY, JSON.stringify(branchStatuses));
}

function classifyCompareStatus(
  apiStatus: string | undefined,
  behindBy: number,
  aheadBy: number,
): 'behind' | 'diverged' | 'ahead' | 'identical' {
  if (behindBy > 0 && aheadBy > 0) return 'diverged';
  if (apiStatus === 'diverged') return 'diverged';
  if (behindBy > 0) return 'behind';
  if (aheadBy > 0) return 'ahead';
  if (apiStatus === 'behind') return 'behind';
  if (apiStatus === 'ahead') return 'ahead';
  return 'identical';
}

export class ForkMonitorScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private stopped = false;
  private lastRunAt: string | null = null;
  private lastRateLimited = false;

  start(): void {
    this.stop();
    this.stopped = false;
    const cfg = loadServerForkMonitorConfig();
    if (!cfg.enabled) return;
    const intervalMinutes = clampIntervalMinutes(cfg.intervalMinutes);
    const intervalMs = intervalMinutes * 60 * 1000;
    this.timer = setInterval(() => {
      void this.runOnce();
    }, intervalMs);
    this.timer.unref?.();
    logger.info('forkMonitor', `Scheduler started (interval: ${intervalMinutes}m)`);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  restart(): void {
    this.start();
  }

  getStatus() {
    const cfg = loadServerForkMonitorConfig();
    const statuses = loadServerForkMonitorStatuses();
    const branchStatuses = loadServerForkMonitorBranchStatuses();
    return {
      enabled: cfg.enabled,
      intervalMinutes: cfg.intervalMinutes,
      isRunning: this.isRunning,
      lastRunAt: this.lastRunAt,
      lastRateLimited: this.lastRateLimited,
      forkCount: cfg.forks.length,
      statuses,
      branchStatuses,
    };
  }

  /**
   * Executes one strictly read-only Compare check cycle across configured forks.
   * Caps concurrency at 3 and immediately aborts the round on HTTP 403/429 rate-limit.
   */
  async runOnce(): Promise<ServerForkMonitorRunResult> {
    const checkedAt = new Date().toISOString();
    if (this.isRunning) {
      return {
        checkedCount: 0,
        behindCount: 0,
        divergedCount: 0,
        failedCount: 0,
        rateLimited: false,
        checkedAt,
      };
    }

    this.isRunning = true;
    this.stopped = false;
    this.lastRunAt = checkedAt;
    this.lastRateLimited = false;

    let checkedCount = 0;
    let behindCount = 0;
    let divergedCount = 0;
    let failedCount = 0;
    let rateLimited = false;

    try {
      const cfg = loadServerForkMonitorConfig();
      const statuses = loadServerForkMonitorStatuses();
      const branchStatuses = loadServerForkMonitorBranchStatuses();
      const token = cfg.githubToken;

      const headers: Record<string, string> = {
        Accept: 'application/vnd.github.v3+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GitHub-Stars-Manager-Server',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      };

      const checkOne = async (target: ServerForkMonitorTarget): Promise<void> => {
        if (this.stopped || rateLimited) return;
        const [owner, repo] = target.full_name.split('/');
        const defaultBranch = target.default_branch || 'main';
        const trackedBranches = sanitizeTrackedBranches(target.tracked_branches, defaultBranch);
        const branchesToCheck = [defaultBranch, ...trackedBranches];
        const nowIso = new Date().toISOString();

        try {
          let parentFullName = target.parent_full_name;
          let parentOwner = parentFullName?.split('/')[0];
          let parentDefaultBranch = target.parent_default_branch?.trim();
          if (!parentOwner) {
            const repoResp = await proxyRequest({
              url: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
              method: 'GET',
              headers,
              timeout: GITHUB_POLL_TIMEOUT_MS,
            });
            if (isRateLimitResponse(repoResp)) {
              rateLimited = true;
              failedCount += 1;
              return;
            }
            if (repoResp.status < 200 || repoResp.status >= 300) {
              failedCount += 1;
              statuses[target.full_name] = {
                status: 'check_failed',
                behindBy: 0,
                aheadBy: 0,
                checkedAt: nowIso,
                errorReason: `HTTP ${repoResp.status}`,
              };
              return;
            }
            const repoData = repoResp.data as {
              parent?: {
                owner?: { login?: string };
                full_name?: string;
                default_branch?: string;
              };
              source?: { default_branch?: string };
            } | null;
            parentOwner = repoData?.parent?.owner?.login;
            if (!parentOwner) {
              checkedCount += 1;
              statuses[target.full_name] = {
                status: 'detached',
                behindBy: 0,
                aheadBy: 0,
                checkedAt: nowIso,
              };
              return;
            }
            parentFullName = repoData?.parent?.full_name;
            parentDefaultBranch =
              repoData?.parent?.default_branch || repoData?.source?.default_branch || undefined;
          } else if (!parentDefaultBranch && parentFullName) {
            // Legacy configs predate parent_default_branch; resolve it once per poll.
            const [parentRepoOwner, parentRepoName] = parentFullName.split('/');
            const parentResp = await proxyRequest({
              url: `https://api.github.com/repos/${encodeURIComponent(parentRepoOwner)}/${encodeURIComponent(parentRepoName)}`,
              method: 'GET',
              headers,
              timeout: GITHUB_POLL_TIMEOUT_MS,
            });
            if (isRateLimitResponse(parentResp)) {
              rateLimited = true;
              failedCount += 1;
              return;
            }
            if (parentResp.status >= 200 && parentResp.status < 300) {
              const parentData = parentResp.data as { default_branch?: string } | null;
              if (
                typeof parentData?.default_branch === 'string' &&
                parentData.default_branch.trim()
              ) {
                parentDefaultBranch = parentData.default_branch.trim();
              }
            }
          }

          for (const branch of branchesToCheck) {
            if (this.stopped || rateLimited) return;
            const isDefaultBranch = branch === defaultBranch;
            const upstreamBranch = isDefaultBranch ? parentDefaultBranch || defaultBranch : branch;

            try {
              const encodedBranch = branch
                .split('/')
                .map((segment) => encodeURIComponent(segment))
                .join('/');
              const encodedParentBranch = upstreamBranch
                .split('/')
                .map((segment) => encodeURIComponent(segment))
                .join('/');
              const compareResp = await proxyRequest({
                url: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(parentOwner)}:${encodedParentBranch}...${encodeURIComponent(owner)}:${encodedBranch}`,
                method: 'GET',
                headers,
                timeout: GITHUB_POLL_TIMEOUT_MS,
              });

              if (isRateLimitResponse(compareResp)) {
                rateLimited = true;
                failedCount += 1;
                return;
              }

              if (compareResp.status < 200 || compareResp.status >= 300) {
                const isMissingUpstream = !isDefaultBranch && compareResp.status === 404;
                if (isMissingUpstream) {
                  checkedCount += 1;
                } else {
                  failedCount += 1;
                }
                const failedRecord: ServerForkSyncStatusEntry = isMissingUpstream
                  ? {
                      status: 'upstream_missing',
                      behindBy: 0,
                      aheadBy: 0,
                      checkedAt: nowIso,
                    }
                  : {
                      status: 'check_failed',
                      behindBy: 0,
                      aheadBy: 0,
                      checkedAt: nowIso,
                      errorReason: `HTTP ${compareResp.status}`,
                    };
                if (isDefaultBranch) {
                  statuses[target.full_name] = failedRecord;
                } else {
                  branchStatuses[target.full_name] = {
                    ...(branchStatuses[target.full_name] ?? {}),
                    [branch]: failedRecord,
                  };
                }
                continue;
              }

              const data = (compareResp.data ?? {}) as {
                status?: string;
                behind_by?: number;
                ahead_by?: number;
                html_url?: string;
              };
              const behindBy =
                typeof data.behind_by === 'number' && data.behind_by > 0 ? data.behind_by : 0;
              const aheadBy =
                typeof data.ahead_by === 'number' && data.ahead_by > 0 ? data.ahead_by : 0;
              const status = classifyCompareStatus(data.status, behindBy, aheadBy);

              checkedCount += 1;
              if (status === 'behind') behindCount += 1;
              if (status === 'diverged') divergedCount += 1;

              const successRecord: ServerForkSyncStatusEntry = {
                status,
                behindBy,
                aheadBy,
                ...(typeof data.html_url === 'string' ? { compareUrl: data.html_url } : {}),
                checkedAt: nowIso,
              };
              if (isDefaultBranch) {
                statuses[target.full_name] = successRecord;
              } else {
                branchStatuses[target.full_name] = {
                  ...(branchStatuses[target.full_name] ?? {}),
                  [branch]: successRecord,
                };
              }
            } catch (branchError) {
              failedCount += 1;
              const failedRecord: ServerForkSyncStatusEntry = {
                status: 'check_failed',
                behindBy: 0,
                aheadBy: 0,
                checkedAt: nowIso,
                errorReason:
                  branchError instanceof Error ? branchError.message : String(branchError),
              };
              if (isDefaultBranch) {
                statuses[target.full_name] = failedRecord;
              } else {
                branchStatuses[target.full_name] = {
                  ...(branchStatuses[target.full_name] ?? {}),
                  [branch]: failedRecord,
                };
              }
            }
          }
        } catch (error) {
          failedCount += 1;
          statuses[target.full_name] = {
            status: 'check_failed',
            behindBy: 0,
            aheadBy: 0,
            checkedAt: nowIso,
            errorReason: error instanceof Error ? error.message : String(error),
          };
        }
      };

      // Low-concurrency worker pool (max 3 concurrent Compare calls)
      let cursor = 0;
      const workerCount = Math.min(MAX_CONCURRENCY, cfg.forks.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < cfg.forks.length && !this.stopped && !rateLimited) {
          const current = cfg.forks[cursor];
          cursor += 1;
          await checkOne(current);
        }
      });
      await Promise.all(workers);

      this.lastRateLimited = rateLimited;
      saveServerForkMonitorStatuses(statuses);
      saveServerForkMonitorBranchStatuses(branchStatuses);
    } finally {
      this.isRunning = false;
    }

    return {
      checkedCount,
      behindCount,
      divergedCount,
      failedCount,
      rateLimited,
      checkedAt,
    };
  }
}

export const forkMonitorScheduler = new ForkMonitorScheduler();

import type { Repository } from '../../../types';

export type AheadForkExplorerPerspective = 'vs-upstream' | 'siblings';
export type AheadForkSortBy = 'ahead' | 'pushed' | 'stars';
export type AheadForkCompareStatus = 'pending' | 'loading' | 'ready' | 'paused' | 'error';

export interface AheadForkRepoSummary {
  id: number;
  name: string;
  full_name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  forks_count: number;
  forks: number;
  language: string | null;
  created_at: string;
  updated_at: string;
  pushed_at: string;
  default_branch: string;
  archived: boolean;
  fork: boolean;
  owner: {
    login: string;
    avatar_url: string;
  };
  topics: string[];
  license?: string | null;
  open_issues_count?: number;
}

export interface AheadForkUpstreamContext {
  currentRepo: AheadForkRepoSummary;
  parent: AheadForkRepoSummary | null;
  source: AheadForkRepoSummary | null;
}

export interface AheadForkCommitItem {
  sha: string;
  shortSha: string;
  message: string;
  firstLine: string;
  authorName: string;
  date: string;
  htmlUrl: string;
}

export interface AheadForkBaselineInfo {
  sha: string;
  shortSha: string;
  date: string | null;
  behindBy: number;
  tagName: string | null;
}

export interface AheadForkAISummary {
  oneLiner: string;
  coreFeatures: string[];
  bugFixesAndCompatibility: string[];
  dependencyAndArchitecture: string[];
  generatedAt: string;
}

export type CommunityRelayReason =
  | 'base-archived'
  | 'base-stale'
  | 'fork-recently-active'
  | 'fork-meaningful-ahead'
  | 'fork-community-stars';

export interface CommunityRelayAssessment {
  isRelay: boolean;
  reasons: CommunityRelayReason[];
}

export interface AheadForkItem {
  id: number;
  repo: AheadForkRepoSummary;
  compareStatus: AheadForkCompareStatus;
  compareError?: string;
  aheadBy: number;
  behindBy: number;
  totalCommits: number;
  headSha: string;
  baseSha: string;
  compareHtmlUrl: string;
  baseline: AheadForkBaselineInfo | null;
  commits: AheadForkCommitItem[];
  relay: CommunityRelayAssessment;
}

export interface AheadForkRateLimitInfo {
  remaining: number | null;
  limit: number | null;
  resetAt: number | null;
}

const STALE_MONTHS_THRESHOLD = 12;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const STALE_DAYS_THRESHOLD = 365;
const RECENT_ACTIVITY_DAYS_THRESHOLD = 365;

export function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function getMonthsSincePush(
  pushedAt: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  const pushedMs = parseTimestampMs(pushedAt);
  if (pushedMs === null) return null;
  const diffDays = Math.max(0, (nowMs - pushedMs) / MS_PER_DAY);
  return Math.floor(diffDays / 30);
}

export function isRepositoryStaleOrArchived(
  repo: { archived?: boolean; pushed_at?: string | null },
  nowMs: number = Date.now(),
): {
  isArchived: boolean;
  isStale: boolean;
  monthsSincePush: number | null;
} {
  const isArchived = Boolean(repo.archived);
  const pushedMs = parseTimestampMs(repo.pushed_at);
  const monthsSincePush = getMonthsSincePush(repo.pushed_at, nowMs);
  const isStale = pushedMs !== null && nowMs - pushedMs >= STALE_DAYS_THRESHOLD * MS_PER_DAY;
  return { isArchived, isStale, monthsSincePush };
}

export function isStaleMonths(monthsSincePush: number | null): boolean {
  return monthsSincePush !== null && monthsSincePush >= STALE_MONTHS_THRESHOLD;
}

/**
 * Local pre-filter: remove zero-commit empty shell forks where `pushed_at <= created_at`.
 */
export function filterEmptyShellForks<
  T extends { created_at?: string | null; pushed_at?: string | null },
>(forks: readonly T[]): { candidates: T[]; filteredEmptyCount: number } {
  const candidates: T[] = [];
  let filteredEmptyCount = 0;

  for (const fork of forks) {
    const createdMs = parseTimestampMs(fork.created_at);
    const pushedMs = parseTimestampMs(fork.pushed_at);
    if (createdMs !== null && pushedMs !== null && pushedMs <= createdMs) {
      filteredEmptyCount += 1;
      continue;
    }
    candidates.push(fork);
  }

  return { candidates, filteredEmptyCount };
}

/**
 * Build tag-independent baseline info (fork date + short SHA + behind count, with optional Tag).
 */
export function buildBaselineInfo(
  mergeBase: {
    sha?: string | null;
    date?: string | null;
  } | null,
  behindBy: number,
  tagsBySha?: ReadonlyMap<string, string>,
): AheadForkBaselineInfo | null {
  const sha = mergeBase?.sha?.trim();
  if (!sha) return null;
  const shortSha = sha.slice(0, 7);
  const tagName = tagsBySha?.get(sha) ?? null;
  return {
    sha,
    shortSha,
    date: mergeBase?.date ?? null,
    behindBy: Math.max(0, behindBy),
    tagName,
  };
}

/**
 * Identify suspected community relay forks when the base repository is archived or stale
 * (>= 12 months without push) and a fork is recently active with meaningful ahead commits or stars.
 */
export function assessCommunityRelay(
  baseRepo: { archived?: boolean; pushed_at?: string | null },
  fork: {
    archived?: boolean;
    pushed_at?: string | null;
    stargazers_count?: number;
    aheadBy: number;
  },
  nowMs: number = Date.now(),
): CommunityRelayAssessment {
  if (fork.archived || fork.aheadBy <= 0) {
    return { isRelay: false, reasons: [] };
  }

  const baseStatus = isRepositoryStaleOrArchived(baseRepo, nowMs);
  if (!baseStatus.isArchived && !baseStatus.isStale) {
    return { isRelay: false, reasons: [] };
  }

  const forkPushedMs = parseTimestampMs(fork.pushed_at);
  const basePushedMs = parseTimestampMs(baseRepo.pushed_at);
  const isForkRecent =
    forkPushedMs !== null &&
    nowMs - forkPushedMs <= RECENT_ACTIVITY_DAYS_THRESHOLD * MS_PER_DAY &&
    (basePushedMs === null || forkPushedMs > basePushedMs);

  if (!isForkRecent) {
    return { isRelay: false, reasons: [] };
  }

  const hasMeaningfulAhead = fork.aheadBy >= 5;
  const hasCommunityStars = (fork.stargazers_count ?? 0) >= 10;

  if (!hasMeaningfulAhead && !hasCommunityStars) {
    return { isRelay: false, reasons: [] };
  }

  const reasons: CommunityRelayReason[] = [];
  if (baseStatus.isArchived) reasons.push('base-archived');
  else if (baseStatus.isStale) reasons.push('base-stale');
  reasons.push('fork-recently-active');
  if (hasMeaningfulAhead) reasons.push('fork-meaningful-ahead');
  if (hasCommunityStars) reasons.push('fork-community-stars');

  return { isRelay: true, reasons };
}

export function filterAndSortAheadForks(
  items: readonly AheadForkItem[],
  options: { onlyAhead: boolean; sortBy: AheadForkSortBy },
): AheadForkItem[] {
  const filtered = options.onlyAhead
    ? items.filter((item) => item.compareStatus !== 'ready' || item.aheadBy > 0)
    : [...items];

  const getStatusGroupRank = (status: AheadForkCompareStatus): number => {
    switch (status) {
      case 'ready':
        return 0;
      case 'loading':
        return 1;
      case 'pending':
        return 2;
      case 'paused':
        return 3;
      case 'error':
        return 4;
    }
  };

  const getTailRank = (status: AheadForkCompareStatus): number => {
    if (status === 'paused') return 1;
    if (status === 'error') return 2;
    return 0;
  };

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    // When onlyAhead is active, always keep paused/error items stably at the end
    // so ready ahead forks remain easy to browse at the top.
    if (options.onlyAhead) {
      const tailDiff = getTailRank(a.compareStatus) - getTailRank(b.compareStatus);
      if (tailDiff !== 0) return tailDiff;
    }

    // Keep ready items ahead of loading/pending/paused/error when sorting by ahead count
    if (options.sortBy === 'ahead') {
      const statusDiff = getStatusGroupRank(a.compareStatus) - getStatusGroupRank(b.compareStatus);
      if (statusDiff !== 0) return statusDiff;
      if (b.aheadBy !== a.aheadBy) return b.aheadBy - a.aheadBy;
      if (b.repo.stargazers_count !== a.repo.stargazers_count) {
        return b.repo.stargazers_count - a.repo.stargazers_count;
      }
      return (parseTimestampMs(b.repo.pushed_at) ?? 0) - (parseTimestampMs(a.repo.pushed_at) ?? 0);
    }

    if (options.sortBy === 'pushed') {
      const diff =
        (parseTimestampMs(b.repo.pushed_at) ?? 0) - (parseTimestampMs(a.repo.pushed_at) ?? 0);
      if (diff !== 0) return diff;
      return b.aheadBy - a.aheadBy;
    }

    // sortBy === 'stars'
    if (b.repo.stargazers_count !== a.repo.stargazers_count) {
      return b.repo.stargazers_count - a.repo.stargazers_count;
    }
    if (b.aheadBy !== a.aheadBy) return b.aheadBy - a.aheadBy;
    return (parseTimestampMs(b.repo.pushed_at) ?? 0) - (parseTimestampMs(a.repo.pushed_at) ?? 0);
  });

  return sorted;
}

function encodeBranchRef(branch: string): string {
  return branch
    .trim()
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Build a properly encoded GitHub Compare Diff URL across repositories/branches.
 */
export function buildGitHubCompareUrl(
  baseOwner: string,
  baseRepo: string,
  baseBranch: string,
  headOwner: string,
  headBranch: string,
): string {
  const safeBaseOwner = encodeURIComponent(baseOwner.trim());
  const safeBaseRepo = encodeURIComponent(baseRepo.trim());
  const safeBaseBranch = encodeBranchRef(baseBranch || 'main');
  const safeHeadOwner = encodeURIComponent(headOwner.trim());
  const safeHeadBranch = encodeBranchRef(headBranch || 'main');
  return `https://github.com/${safeBaseOwner}/${safeBaseRepo}/compare/${safeBaseBranch}...${safeHeadOwner}:${safeHeadBranch}`;
}

/**
 * Build a safe `git remote add` command for a fork repository.
 */
export function buildGitRemoteAddCommand(forkOwner: string, forkHtmlUrl: string): string {
  const sanitizedOwner = forkOwner
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/^-+|-+$/g, '');
  const remoteName = `fork-${sanitizedOwner || 'upstream'}`;
  const cleanUrl = forkHtmlUrl.trim().replace(/\/+$/, '');
  const gitUrl = cleanUrl.endsWith('.git') ? cleanUrl : `${cleanUrl}.git`;
  return `git remote add ${remoteName} ${gitUrl}`;
}

/**
 * Resolve the cache version identifier for a fork's head state.
 * GitHub Compare API returns at most 250 commits; when `aheadBy > commitsCount`
 * without an explicit `head_commit.sha`, `headSha` is only the 250th commit and
 * would not change on subsequent pushes. Include a truncation marker + `aheadBy`
 * + `pushedAt` so cached AI summaries invalidate after new pushes.
 */
export function resolveAheadForkCacheHeadKey(params: {
  headSha: string;
  aheadBy: number;
  commitsCount: number;
  pushedAt?: string | null;
  commitsTruncated?: boolean;
}): string {
  const baseHead = params.headSha.trim();
  const isTruncated =
    params.commitsTruncated ?? (params.aheadBy > params.commitsCount && params.commitsCount >= 0);
  if (!isTruncated) {
    return baseHead;
  }
  const pushedToken = params.pushedAt?.trim() || 'unknown-push';
  return `${baseHead || 'truncated'}:truncated:${params.aheadBy}:${pushedToken}`;
}

export function buildAheadForkSummaryCacheKey(
  forkHeadSha: string,
  baseSha: string,
  language: string,
): string {
  return `${forkHeadSha.trim()}::${baseSha.trim()}::${language.trim().toLowerCase()}`;
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, 8);
}

/**
 * Parse structured JSON returned by AIService for an ahead fork summary.
 */
export function parseAheadForkAISummary(
  rawText: string,
  nowIso: string = new Date().toISOString(),
): AheadForkAISummary | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }

  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<
      string,
      unknown
    >;
    const oneLiner = typeof parsed.oneLiner === 'string' ? parsed.oneLiner.trim() : '';
    const coreFeatures = toStringList(parsed.coreFeatures);
    const bugFixesAndCompatibility = toStringList(parsed.bugFixesAndCompatibility);
    const dependencyAndArchitecture = toStringList(parsed.dependencyAndArchitecture);

    if (
      !oneLiner &&
      coreFeatures.length === 0 &&
      bugFixesAndCompatibility.length === 0 &&
      dependencyAndArchitecture.length === 0
    ) {
      return null;
    }

    return {
      oneLiner:
        oneLiner ||
        coreFeatures[0] ||
        bugFixesAndCompatibility[0] ||
        dependencyAndArchitecture[0] ||
        '',
      coreFeatures,
      bugFixesAndCompatibility,
      dependencyAndArchitecture,
      generatedAt: nowIso,
    };
  } catch {
    return null;
  }
}

export function toAheadForkRepoSummary(repo: Repository): AheadForkRepoSummary {
  return {
    id: repo.id,
    name: repo.name,
    full_name: repo.full_name,
    description: repo.description,
    html_url: repo.html_url,
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count ?? repo.forks ?? 0,
    forks: repo.forks ?? repo.forks_count ?? 0,
    language: repo.language,
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    default_branch: repo.default_branch?.trim() || 'main',
    archived: Boolean(repo.archived),
    fork: Boolean(repo.fork),
    owner: {
      login: repo.owner.login,
      avatar_url: repo.owner.avatar_url,
    },
    topics: Array.isArray(repo.topics) ? repo.topics : [],
    license: repo.license ?? null,
    open_issues_count: repo.open_issues_count,
  };
}

export function toLocalStarredRepository(
  summary: AheadForkRepoSummary,
  starredAt: string = new Date().toISOString(),
): Repository {
  return {
    id: summary.id,
    name: summary.name,
    full_name: summary.full_name,
    description: summary.description,
    html_url: summary.html_url,
    stargazers_count: summary.stargazers_count,
    forks_count: summary.forks_count,
    forks: summary.forks,
    language: summary.language,
    created_at: summary.created_at,
    updated_at: summary.updated_at,
    pushed_at: summary.pushed_at,
    starred_at: starredAt,
    owner: {
      login: summary.owner.login,
      avatar_url: summary.owner.avatar_url,
    },
    topics: summary.topics,
    archived: summary.archived,
    fork: summary.fork,
    default_branch: summary.default_branch,
    license: summary.license ?? null,
    open_issues_count: summary.open_issues_count,
    star_status: 'active',
  };
}

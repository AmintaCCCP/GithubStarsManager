import {
  Repository,
  Gist,
  GistFile,
  Release,
  GitHubUser,
  DiscoveryPlatform,
  ProgrammingLanguage,
  SortBy,
  SortOrder,
  PaginatedDiscoveryRepositories,
  DiscoveryRepo,
  DiscoveryChannelId,
  TopicCategory,
  TrendingTimeRange,
  GitHubOrganization,
  ForkRepo,
  ForkSyncCheckResult,
  WorkflowDefinition,
  GitHubNotificationThread,
  GitHubFollowingUser,
  GitHubStarredWithTimestamp,
  UpstreamContributionPr,
  UpstreamContributionPrCiStatus,
  UpstreamContributionPrMap,
  UpstreamContributionPrReviewDecision,
  UpstreamContributionPrState,
} from '../types';
import {
  classifyCompareResponse,
  createDetachedForkResult,
  createFailedForkResult,
  createUpstreamMissingForkResult,
  type CompareApiPayload,
} from '../features/forks/application/forkSyncClassification';
import { compactReleaseAsset, truncateReleaseBody } from '../utils/releaseCompaction';
import type {
  AheadForkCommitItem,
  AheadForkRateLimitInfo,
  AheadForkRepoSummary,
  AheadForkUpstreamContext,
} from '../features/repositories/application/aheadForkExplorer';
export {
  normalizeWorkflowState,
  isWorkflowRunnable,
  parseWorkflowTriggerError,
  type NormalizedWorkflowState,
  type WorkflowDisabledReason,
  type ParsedWorkflowTriggerError,
  type WorkflowTriggerErrorKind,
} from '../features/forks/application/forkWorkflowStatus';
import { logger } from './logger';
import { getProfileHeader } from './profileStorage';
import { redactInline } from '../utils/logSanitizer';
import { isReadmeCandidateItem, type GitHubReadmeCandidateItem } from '../utils/readmeVariants';
import { createCombinedAbortController, isAbortError } from '../utils/abortUtils';
import { translateBackendError } from '../utils/backendErrors';
import { githubStatusStore, type GitHubSyncSource } from '../hooks/githubStatusStore';
import type { GistRevisionSnapshot, GistRevisionSummary } from '../types/gistExtensions';
import type {
  CommitActivity52wStatus,
  RepositoryHealthEnrichment,
  RepositorySecurityAdvisory,
  SecurityAdvisorySeverity,
} from '../types/health';
import type { RepoMonitorHealth, RepoReleaseRule } from '../types/releaseMonitor';
import { shouldIncludeRelease } from '../features/releases/application/releaseRuleEngine';

export interface GitHubSyncPullRequestSummary {
  number: number;
  title: string;
  html_url: string;
  state: string;
  head?: { label?: string; ref?: string };
  base?: { label?: string; ref?: string };
}

export class GitHubRepositoryPermissionError extends Error {
  readonly requiredScope: 'repo' | 'delete_repo';
  readonly statusCode: number;

  constructor(requiredScope: 'repo' | 'delete_repo', message?: string, statusCode = 403) {
    super(
      message ||
        (requiredScope === 'delete_repo'
          ? 'GitHub API 403: missing delete_repo scope'
          : 'GitHub API 403: missing repo scope'),
    );
    this.name = 'GitHubRepositoryPermissionError';
    this.requiredScope = requiredScope;
    this.statusCode = statusCode;
  }
}

function inferGitHubSyncSource(endpoint: string, operationTag?: string): GitHubSyncSource {
  if (operationTag === 'fork' || endpoint.includes('type=forks')) return 'forks';
  if (operationTag === 'release' || endpoint.includes('/releases')) return 'releases';
  if (endpoint.startsWith('/gists')) return 'gists';
  if (endpoint.startsWith('/user/starred')) return 'stars';
  return 'general';
}

// 单次 fetch 尝试的超时：断网/睡眠时挂起的连接不会自行 reject，
// 没有超时会让上层同步流程永远等待，刷新按钮一直处于禁用状态。
const REQUEST_TIMEOUT_MS = 30_000;
const TIMEOUT_ERROR_MESSAGE = `GitHub API request timed out after ${REQUEST_TIMEOUT_MS}ms`;
const SAFE_METHODS = new Set(['GET', 'HEAD']);
const GITHUB_SEARCH_INTERVAL_MS = 2100;
// 发布刷新批次的总等待上限：单请求最坏约 127s（4 次 ×30s + 退避），
// 没有批次上限时持续断网会让刷新一直占住。超预算后跳过剩余仓库，
// 已完成的仓库结果照常返回，跳过的仓库不推进 watermark、下次刷新重试。
const REFRESH_BATCH_BUDGET_MS = 10 * 60_000;
const RELEASE_GRAPHQL_BATCH_SIZE = 40;
const MAX_PRERELEASE_SCAN_PAGES = 5;
const DEFAULT_PAGINATION_CONCURRENCY = 4;
const GIST_PAGINATION_CONCURRENCY = 3;
const ADAPTIVE_RATE_LIMIT_THRESHOLD = 200;
const MAX_ADAPTIVE_RETRY_AFTER_MS = 5000;

export interface GitHubResponseHeaders {
  link: string | null;
  rateLimitRemaining: number | null;
  retryAfterSeconds: number | null;
  etag?: string | null;
  lastModified?: string | null;
  pollIntervalSeconds?: number | null;
  oauthScopes?: string[] | null;
  status?: number;
  notModified?: boolean;
}

export interface GitHubNotificationsPageResult {
  notifications: GitHubNotificationThread[];
  notModified: boolean;
  lastModified: string | null;
  pollIntervalSeconds: number;
  oauthScopes: string[] | null;
  hasNotificationsScope: boolean | null;
  rateLimitRemaining: number | null;
}

export const MIN_NOTIFICATION_POLL_INTERVAL_SECONDS = 60;

export function parseOAuthScopes(raw: string | null | undefined): string[] | null {
  if (raw == null) return null;
  return raw
    .split(',')
    .map((scope) => scope.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * 判断 `X-OAuth-Scopes` 是否具备通知接口所需权限（`notifications` 或 `repo`）。
 * 响应头缺失（如 Fine-grained PAT 或被代理剥离）时返回 `null` 表示无法仅凭响应头判定。
 */
export function hasNotificationsScope(scopes: string[] | null | undefined): boolean | null {
  if (scopes == null) return null;
  return scopes.includes('notifications') || scopes.includes('repo');
}

/**
 * 判断 `X-OAuth-Scopes` 是否具备修改 `.github/workflows/*.yml` 所需的 `workflow` 权限。
 * 响应头缺失（如 Fine-grained PAT 或被代理剥离）时返回 `null` 表示无法仅凭响应头判定。
 */
export function hasWorkflowScope(scopes: string[] | null | undefined): boolean | null {
  if (scopes == null) return null;
  return scopes.includes('workflow');
}

/**
 * 判断 `X-OAuth-Scopes` 是否具备创建/读写 Secret Gist 所需的 `gist` 权限。
 * 响应头缺失（如 Fine-grained PAT 或被代理剥离）时返回 `null` 表示无法仅凭响应头判定。
 */
export function hasGistScope(scopes: string[] | null | undefined): boolean | null {
  if (scopes == null) return null;
  return scopes.includes('gist');
}

export interface WorkflowScopeCheckResult {
  status: 'granted' | 'missing' | 'unknown';
  scopes: string[] | null;
}

export interface GistScopeCheckResult {
  status: 'granted' | 'missing' | 'unknown';
  scopes: string[] | null;
}

export interface GitHubWorkflowFileSnapshot {
  exists: boolean;
  path: string;
  sha: string | null;
  content: string | null;
  htmlUrl: string | null;
}

export interface GitHubWorkflowWriteResult {
  path: string;
  sha: string;
  htmlUrl: string | null;
  commitSha: string | null;
}

const MANAGED_FORK_SYNC_WORKFLOW_PATH = '.github/workflows/gsm-sync-upstream.yml';

export function resolveNotificationPollIntervalSeconds(
  pollIntervalHeaderSeconds: number | null | undefined,
  minSeconds = MIN_NOTIFICATION_POLL_INTERVAL_SECONDS,
): number {
  const floor = Math.max(MIN_NOTIFICATION_POLL_INTERVAL_SECONDS, Math.trunc(minSeconds));
  if (
    typeof pollIntervalHeaderSeconds === 'number' &&
    Number.isFinite(pollIntervalHeaderSeconds) &&
    pollIntervalHeaderSeconds > 0
  ) {
    return Math.max(floor, Math.trunc(pollIntervalHeaderSeconds));
  }
  return floor;
}

/**
 * 将 GitHub Notification API 返回的 `subject.url` 转换为网页可打开的 GitHub 链接。
 */
export function toNotificationHtmlUrl(thread: GitHubNotificationThread): string {
  const repoHtmlUrl = thread.repository?.html_url || 'https://github.com/notifications';
  const apiUrl = thread.subject?.url;
  if (!apiUrl) return repoHtmlUrl;
  try {
    const parsed = new URL(apiUrl);
    if (parsed.hostname !== 'api.github.com') return repoHtmlUrl;
    const segments = parsed.pathname.split('/').filter(Boolean);
    // /repos/{owner}/{repo}/{resource}/{id}
    if (segments[0] === 'repos' && segments.length >= 5) {
      const owner = segments[1];
      const repo = segments[2];
      const resource = segments[3];
      const id = segments[4];
      if (resource === 'pulls') return `https://github.com/${owner}/${repo}/pull/${id}`;
      if (resource === 'issues') return `https://github.com/${owner}/${repo}/issues/${id}`;
      if (resource === 'commits') return `https://github.com/${owner}/${repo}/commit/${id}`;
      if (resource === 'discussions') {
        return `https://github.com/${owner}/${repo}/discussions/${id}`;
      }
      if (resource === 'releases') return `https://github.com/${owner}/${repo}/releases`;
    }
  } catch {
    // Fall back to repository URL
  }
  return repoHtmlUrl;
}

function parseOptionalInt(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseRetryAfterSeconds(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return null;
}

/**
 * 解析 GitHub 分页响应头 `Link` 中的 `rel="last"` 页码。
 * 例如 `<https://api.github.com/user/starred?page=30&per_page=100>; rel="last"` → `30`。
 * 缺少 `Link` 头、不含 `rel="last"` 或页码非法时返回 `null`。
 */
export function parseLastPageFromLinkHeader(linkHeader: string | null): number | null {
  if (!linkHeader) return null;
  const segmentPattern = /<([^>]+)>\s*;([^,]*)/g;
  let match: RegExpExecArray | null;
  while ((match = segmentPattern.exec(linkHeader)) !== null) {
    const [, urlPart, paramsPart] = match;
    if (!/\brel\s*=\s*"?last"?/i.test(paramsPart)) continue;
    try {
      const parsedUrl = new URL(urlPart, 'https://api.github.com');
      const pageRaw = parsedUrl.searchParams.get('page');
      if (!pageRaw || !/^\d+$/.test(pageRaw)) return null;
      const page = Number.parseInt(pageRaw, 10);
      return Number.isSafeInteger(page) && page >= 1 ? page : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** 超时中止与用户主动取消都表现为 AbortError；父信号未中止时才算超时。 */
function isTimeoutAbort(error: unknown, parentSignal: AbortSignal | undefined): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError' && !parentSignal?.aborted;
}

/** 判断错误是否为请求中止（AbortError 或手动抛出的 Aborted）。 */
export function isGitHubAbortError(error: unknown): boolean {
  if (
    typeof DOMException !== 'undefined' &&
    error instanceof DOMException &&
    error.name === 'AbortError'
  ) {
    return true;
  }
  if (error instanceof Error) {
    return error.name === 'AbortError' || error.message === 'Aborted';
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/** 判断错误是否为 GitHub 配额限流（429 或主/次级限流提示）。 */
export function isGitHubRateLimitError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ((error as { status?: unknown }).status === 429) return true;
  return (
    /rate limit exceeded/i.test(error.message) ||
    /GitHub API error:\s*429\b/.test(error.message) ||
    /too many requests/i.test(error.message)
  );
}

/** 退避等待，可被父信号中止。 */
function createAbortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function delayWithAbort(delayMs: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onAbort);
      reject(createAbortError());
    };
    const timeoutId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort);
    if (signal?.aborted) onAbort();
  });
}

const GRAPHQL_FULL_NAME_PATTERN = /^[^/\s]+\/[^/\s]+$/;

function escapeGraphQlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// Search has a separate, per-token quota bucket. Keep every /search/* caller
// on one timeline so discovery recall cannot race issue search or other tools.
let githubSearchPacingIntervalMs = GITHUB_SEARCH_INTERVAL_MS;
const nextGithubSearchAtByToken = new Map<string, number>();

/** Test hook: disable pacing for ordinary unit tests, or install a test interval. */
export function __setGithubSearchPacingForTest(intervalMs: number): void {
  githubSearchPacingIntervalMs = Math.max(0, intervalMs);
  nextGithubSearchAtByToken.clear();
}

async function waitForGithubSearchSlot(token: string, signal?: AbortSignal): Promise<void> {
  if (githubSearchPacingIntervalMs <= 0) return;
  const now = Date.now();
  const scheduledAt = Math.max(now, nextGithubSearchAtByToken.get(token) ?? 0);
  const reservedUntil = scheduledAt + githubSearchPacingIntervalMs;
  nextGithubSearchAtByToken.set(token, reservedUntil);
  if (scheduledAt <= now) return;
  try {
    await delayWithAbort(scheduledAt - now, signal);
  } catch (error) {
    // Release the unused slot if no later request has claimed it.
    if (nextGithubSearchAtByToken.get(token) === reservedUntil) {
      nextGithubSearchAtByToken.set(token, scheduledAt);
    }
    throw error;
  }
}

interface GitHubContentResponse {
  content?: string;
  encoding?: string;
  path?: string;
  sha?: string;
  size?: number;
  type?: string;
  html_url?: string;
}

export interface GitHubRepositoryTreeEntry {
  path: string;
  type?: string;
  sha?: string;
  size?: number;
}

interface GitHubTreeResponse {
  sha?: string;
  tree?: GitHubRepositoryTreeEntry[];
  truncated?: boolean;
}

export interface RepositoryMetaRead {
  defaultBranch: string;
}

export interface RepositoryTreeRead {
  ref: string;
  sha?: string;
  truncated: boolean;
  entries: GitHubRepositoryTreeEntry[];
}

export interface RepositoryFileRead {
  path: string;
  ref: string;
  sha?: string;
  size: number;
  content: string;
}

/** 仓库问答 search_issues 工具使用的 Issue 搜索结果（正文已截断以限制体积）。 */
export interface RepositoryIssueSearchRead {
  number: number;
  title: string;
  state: 'open' | 'closed';
  html_url: string;
  body: string;
  comments: number;
  updated_at: string;
  labels: string[];
}

/** Issue 评论（供疑难排查场景补充解决方案摘录）。 */
export interface RepositoryIssueCommentRead {
  user: string;
  createdAt: string;
  body: string;
}

/** 仓库 issue 列表端点的原始条目（PR 条目带 isPullRequest 标记，调用方自行过滤）。 */
export interface GitHubIssueListRead {
  number: number;
  title: string;
  state: 'open' | 'closed';
  html_url: string;
  body: string | null;
  created_at: string;
  updated_at: string;
  labels: string[];
  isPullRequest: boolean;
}

/** 周刊频道补全用的仓库详情最小字段集（兼容 Repository 的子集形状）。 */
export interface GitHubRepoDetailRead {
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
  topics: string[];
  owner: { login: string; avatar_url: string };
  license: string | null;
  /** GitHub 原生状态字段：Repository Health 的客观事实来源（详情路径免费携带）。 */
  archived?: boolean;
  disabled?: boolean;
  fork?: boolean;
  is_template?: boolean;
  open_issues_count?: number;
  default_branch?: string;
  /** 当前认证用户是否已 Star 该仓库（仅在 GraphQL 开启 includeViewerHasStarred 时返回）。 */
  viewer_has_starred?: boolean;
}

interface GitHubStarredItem {
  starred_at?: string;
  repo?: Repository;
  [key: string]: unknown;
}

/**
 * 把 GitHub 返回的 license 值统一为 SPDX id 字符串或 null。
 * 接受 GitHub 原始对象 `{ key, spdx_id, name, url }`、已规范化的字符串、null。
 * 优先取 spdx_id（如 "MIT"），无则回退 key（如 "Other"）。
 */
function toLicenseSpdxId(license: unknown): string | null {
  if (license == null) return null;
  if (typeof license === 'string') return license.trim() || null;
  if (typeof license === 'object') {
    // 运行时校验：malformed 备份/第三方源可能把 spdx_id/key 写成非字符串
    const l = license as { spdx_id?: unknown; key?: unknown };
    const spdx = typeof l.spdx_id === 'string' ? l.spdx_id.trim() : '';
    const key = typeof l.key === 'string' ? l.key.trim() : '';
    return spdx || key || null;
  }
  return null;
}

/**
 * 把(通常是 RSS `content:encoded` 里的 README 渲染 HTML)文本解码为纯文本。
 *
 * 必须用 DOMParser 而不是给 detached 节点赋 `innerHTML`:后者在解析时浏览器
 * 仍会立即发起 `<img>`/`<picture><source>` 的资源请求——GitHub Trending RSS
 * 的 description 正是趋势仓库 README 的渲染 HTML,其中的相对路径图片在桌面端
 * 会按 `file://…/dist/` 文档根解析,每次刷新趋势都产生一波必然
 * `ERR_FILE_NOT_FOUND` 的请求。
 *
 * DOMParser 生成的文档没有 browsing context(base URL 是 `about:blank`),
 * 相对资源 URL 无法解析成可请求地址;已在 Electron 44/Chromium 152 实测,
 * 解析阶段对绝对 URL 的 img/source/iframe 同样零请求。移除资源承载元素后
 * 再取文本作为跨引擎兜底,不依赖各引擎对惰性文档的取图时机。
 */
function decodeRssHtmlToText(html: string): string {
  if (!html) return '';
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc
      .querySelectorAll(
        'img, source, iframe, frame, video, audio, embed, object, link, script, style',
      )
      .forEach((el) => el.remove());
    return doc.body.textContent || '';
  } catch {
    return '';
  }
}

/** 把 REST issue 条目归一化为 GitHubIssueListRead（labels 对象数组展开为 name）。 */
function mapRestIssueListItem(item: Record<string, unknown>): GitHubIssueListRead {
  const labels = Array.isArray(item.labels)
    ? item.labels
        .map((label) => {
          if (
            label &&
            typeof label === 'object' &&
            typeof (label as { name?: unknown }).name === 'string'
          )
            return (label as { name: string }).name;
          return '';
        })
        .filter(Boolean)
    : [];
  return {
    number: typeof item.number === 'number' ? item.number : 0,
    title: typeof item.title === 'string' ? item.title : '',
    state: item.state === 'closed' ? 'closed' : 'open',
    html_url: typeof item.html_url === 'string' ? item.html_url : '',
    body: typeof item.body === 'string' ? item.body : null,
    created_at: typeof item.created_at === 'string' ? item.created_at : '',
    updated_at: typeof item.updated_at === 'string' ? item.updated_at : '',
    labels,
    isPullRequest: item.pull_request != null,
  };
}

/** 把 REST /repos/{owner}/{repo} 响应归一化为 GitHubRepoDetailRead。 */
function mapRestRepoDetail(data: Record<string, unknown>): GitHubRepoDetailRead {
  const owner = (data.owner as { login?: unknown; avatar_url?: unknown } | undefined) ?? {};
  return {
    id: typeof data.id === 'number' ? data.id : 0,
    name: typeof data.name === 'string' ? data.name : '',
    full_name: typeof data.full_name === 'string' ? data.full_name : '',
    description: typeof data.description === 'string' ? data.description : null,
    html_url: typeof data.html_url === 'string' ? data.html_url : '',
    stargazers_count: typeof data.stargazers_count === 'number' ? data.stargazers_count : 0,
    forks_count: typeof data.forks_count === 'number' ? data.forks_count : 0,
    forks: typeof data.forks === 'number' ? data.forks : 0,
    language: typeof data.language === 'string' ? data.language : null,
    created_at: typeof data.created_at === 'string' ? data.created_at : '',
    updated_at: typeof data.updated_at === 'string' ? data.updated_at : '',
    pushed_at: typeof data.pushed_at === 'string' ? data.pushed_at : '',
    topics: Array.isArray(data.topics)
      ? data.topics.filter((t): t is string => typeof t === 'string')
      : [],
    owner: {
      login: typeof owner.login === 'string' ? owner.login : '',
      avatar_url: typeof owner.avatar_url === 'string' ? owner.avatar_url : '',
    },
    license: toLicenseSpdxId(data.license),
    archived: data.archived === true,
    disabled: data.disabled === true,
    fork: data.fork === true,
    is_template: data.is_template === true,
    open_issues_count: typeof data.open_issues_count === 'number' ? data.open_issues_count : 0,
    default_branch: typeof data.default_branch === 'string' ? data.default_branch : '',
  };
}

/** 把 GraphQL Repository 节点归一化为 GitHubRepoDetailRead。 */
function mapGraphqlRepoDetail(node: Record<string, unknown>): GitHubRepoDetailRead {
  const owner = (node.owner as { login?: unknown; avatarUrl?: unknown } | undefined) ?? {};
  const primaryLanguage = node.primaryLanguage as { name?: unknown } | null | undefined;
  const licenseInfo = node.licenseInfo as { spdxId?: unknown } | null | undefined;
  const topics: string[] = [];
  const topicNodes = (
    node.repositoryTopics as { nodes?: Array<{ topic?: { name?: unknown } }> } | null | undefined
  )?.nodes;
  if (Array.isArray(topicNodes)) {
    for (const topicNode of topicNodes) {
      const name = topicNode?.topic?.name;
      if (typeof name === 'string' && name) topics.push(name);
    }
  }
  return {
    id: typeof node.databaseId === 'number' ? node.databaseId : 0,
    name: typeof node.name === 'string' ? node.name : '',
    full_name: typeof node.nameWithOwner === 'string' ? node.nameWithOwner : '',
    description: typeof node.description === 'string' ? node.description : null,
    html_url: typeof node.url === 'string' ? node.url : '',
    stargazers_count: typeof node.stargazerCount === 'number' ? node.stargazerCount : 0,
    forks_count: typeof node.forkCount === 'number' ? node.forkCount : 0,
    forks: typeof node.forkCount === 'number' ? node.forkCount : 0,
    language:
      primaryLanguage && typeof primaryLanguage.name === 'string' ? primaryLanguage.name : null,
    created_at: typeof node.createdAt === 'string' ? node.createdAt : '',
    updated_at: typeof node.updatedAt === 'string' ? node.updatedAt : '',
    pushed_at: typeof node.pushedAt === 'string' ? node.pushedAt : '',
    topics,
    owner: {
      login: typeof owner.login === 'string' ? owner.login : '',
      avatar_url: typeof owner.avatarUrl === 'string' ? owner.avatarUrl : '',
    },
    license: licenseInfo && typeof licenseInfo.spdxId === 'string' ? licenseInfo.spdxId : null,
    archived: node.isArchived === true,
    disabled: node.isDisabled === true,
    fork: node.isFork === true,
    is_template: node.isTemplate === true,
    // GraphQL schema 已移除 openIssues 字段，fragment 改请求 issues(states: OPEN) { totalCount }，
    // 语义等价（均只统计 open issue）；字段缺省时兜底为 0，与 REST 路径 mapRestRepoDetail 一致
    open_issues_count:
      typeof (node.issues as { totalCount?: unknown } | undefined)?.totalCount === 'number'
        ? (node.issues as { totalCount: number }).totalCount
        : 0,
    default_branch:
      typeof (node.defaultBranchRef as { name?: unknown } | null | undefined)?.name === 'string'
        ? (node.defaultBranchRef as { name: string }).name
        : '',
    ...(typeof node.viewerHasStarred === 'boolean'
      ? { viewer_has_starred: node.viewerHasStarred }
      : {}),
  };
}

const GITHUB_API_BASE = 'https://api.github.com';
// 会话级 403 去重：README/Release/Gist 等生产路径按操作新建 service 实例，
// 实例级状态会让同一 403 在同一会话内重复 warn。按「凭据 + 后端上下文」的
// 非敏感指纹分桶（指纹仅用于判断凭据是否变化，绝不写入日志），凭据切换后
// 自然换桶重新 warn。
const warned403RequestsByContext = new Map<string, Set<string>>();
const credentialContextFingerprint = (value: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

/** 仅供测试重置会话级 403 去重状态，避免模块级状态跨用例泄漏。 */
export function __reset403WarnStateForTest(): void {
  warned403RequestsByContext.clear();
}
// Sentinel message for the 401 thrown above; callers match on it to tell a
// confirmed auth failure apart from network/rate-limit/5xx errors.
export const GITHUB_TOKEN_INVALID_ERROR = 'GitHub token expired or invalid';

/** GitHub accepted the token, but it lacks permission for this request. */
export class GitHubTokenPermissionError extends Error {
  constructor() {
    super('Resource not accessible by personal access token');
    this.name = 'GitHubTokenPermissionError';
  }
}

/** GitHub rejected a star/unstar mutation because the repository is archived and read-only. */
export class GitHubArchivedRepositoryError extends Error {
  constructor(message = 'Repository was archived so is read-only.') {
    super(message);
    this.name = 'GitHubArchivedRepositoryError';
  }
}

/** Type guard for GitHubArchivedRepositoryError (handles cross-realm instances by name). */
export function isGitHubArchivedRepositoryError(
  error: unknown,
): error is GitHubArchivedRepositoryError {
  return (
    error instanceof GitHubArchivedRepositoryError ||
    (error instanceof Error && error.name === 'GitHubArchivedRepositoryError')
  );
}
// Sentinel for 401s produced by the backend proxy's own auth middleware (its
// body carries code: 'UNAUTHORIZED'). Kept distinct from the GitHub sentinel
// so callers can tell a stale backend API key from a dead GitHub token.
export const BACKEND_PROXY_UNAUTHORIZED_ERROR =
  'Backend API key was rejected. Please check your backend settings';
const REPOSITORY_CHAT_MAX_FILE_BYTES = 96 * 1024;
// Larger Markdown files are common repository documentation. This bounded exception is
// deliberately narrower than the normal chat-file reader: only non-sensitive Markdown
// can use it, it remains pinned to the caller's SHA, and repository chat exposes only
// line-ranged excerpts to the model.
const REPOSITORY_CHAT_MAX_MARKDOWN_EVIDENCE_BYTES = 512 * 1024;
const REPOSITORY_CHAT_MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx', '.markdown', '.txt']);
const REPOSITORY_CHAT_ALLOWED_EXTENSIONS = new Set([
  '.md',
  '.mdx',
  '.markdown',
  '.txt',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.cs',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.vue',
  '.svelte',
  '.html',
  '.css',
  '.scss',
  '.sql',
  '.graphql',
  '.gql',
  '.sh',
  '.bash',
  '.zsh',
  '.xml',
  '.ini',
  '.properties',
]);
const REPOSITORY_CHAT_SENSITIVE_PATH =
  /(^|\/)(?:\.env(?:\.[^/]*)?|[^/]*(?:secret|credential|private[_-]?key|id_rsa)[^/]*|[^/]*\.(?:pem|p12|pfx|key))(?:$|\/)/i;
const REPOSITORY_CHAT_LOCK_FILE =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|cargo\.lock|poetry\.lock)$/i;
const REPOSITORY_CHAT_MINIFIED_FILE = /\.min\.(?:js|css)$/i;

const isRepositoryChatSensitivePath = (path: string): boolean => {
  const pathSegments = path.split('/');
  const fileName = pathSegments[pathSegments.length - 1] || path;
  const fileNameSegments = fileName.split('.');
  const extension = fileName.includes('.')
    ? `.${fileNameSegments[fileNameSegments.length - 1]}`.toLowerCase()
    : '';
  return (
    REPOSITORY_CHAT_SENSITIVE_PATH.test(path) ||
    REPOSITORY_CHAT_LOCK_FILE.test(path) ||
    REPOSITORY_CHAT_MINIFIED_FILE.test(path) ||
    !REPOSITORY_CHAT_ALLOWED_EXTENSIONS.has(extension)
  );
};

interface GitHubSearchRepoResponse {
  items: (Repository & { forks_count?: number })[];
  total_count: number;
}

export interface GistFileInput {
  filename: string;
  content: string;
}

export interface GistCreateInput {
  description: string;
  public: boolean;
  files: GistFileInput[];
}

export interface GistUpdateInput {
  description?: string;
  files?: Array<
    GistFileInput & {
      previousFilename?: string;
      deleted?: boolean;
      unchanged?: boolean;
      locked?: boolean;
    }
  >;
}

export interface LocalReleaseAssetSnapshot {
  name: string;
  size: number;
  updated_at: string;
}

export interface LocalReleaseSnapshot {
  id: number;
  tag_name: string;
  name: string | null;
  body: string | null;
  published_at: string;
  prerelease?: boolean;
  assets: LocalReleaseAssetSnapshot[];
}

export interface GraphQLReleaseAssetSnapshot {
  name: string;
  size: number;
  updatedAt: string;
}

export interface GraphQLReleaseNodeSnapshot {
  databaseId: number | null;
  tagName: string;
  name: string | null;
  description: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
  isDraft: boolean;
  isPrerelease: boolean;
  assets: GraphQLReleaseAssetSnapshot[];
  hasMoreAssets?: boolean;
}

export interface GraphQLRepositoryReleaseSnapshot {
  releases: GraphQLReleaseNodeSnapshot[];
  latestRelease: GraphQLReleaseNodeSnapshot | null;
}

export type ReleaseRefreshStage = 'preflight' | 'hydrating' | 'finalizing';

export interface ReleaseRefreshProgress {
  stage: ReleaseRefreshStage;
  completed: number;
  total: number;
  currentRepo?: string;
  foundCount: number;
  failedCount: number;
}

export interface ReleaseFetchOptions {
  includePreRelease?: boolean;
  /**
   * 开启后，对已同步仓库额外检测“每仓最新一条 Release”的资产指纹是否变化，
   * 并把“资产已变化但 id 已存在”的条目放入 updatedReleases，供调用方按 id 合并更新。
   * 不产生额外网络请求：最新一条 Release 由增量分支第一页（per_page=10）即可获得。
   */
  refreshExistingAssets?: boolean;
  /**
   * 可选：各仓库本地已知的最新一条符合过滤条件的 Release 快照（键为 full_name 小写）。
   * 传入后，GraphQL 批量预检可与本地最新 Release 比对正文、标题、标签与资产元信息，
   * 无变化时跳过该仓库的 REST 水合请求；不传时保持向后兼容。
   */
  localLatestReleasesByRepo?: ReadonlyMap<string, LocalReleaseSnapshot>;
  /**
   * 可选：各仓库本地已存在且符合当前过滤条件的 Release ID 集合（键为 full_name 小写）。
   * 传入后，若远端存在尚未入库的符合条件 Release（例如开启 includePreRelease 后历史预发布
   * 曾被旧水印跳过，或本地记录缺失），触发有界首页回填而非仅按 published_at > sinceTime 过滤。
   */
  localReleaseIdsByRepo?: ReadonlyMap<string, ReadonlySet<number>>;
  /** 可选：各仓库上次缓存的 ETag（键为 full_name 小写），用于 If-None-Match 304 节流 */
  repoEtags?: Record<string, string | undefined>;
  /** 可选：单仓版本规则映射（键为 full_name 小写） */
  repoRules?: Record<string, RepoReleaseRule | undefined>;
  /** Optional AbortSignal to cancel the release refresh mid-flight. */
  signal?: AbortSignal;
  /** Optional progress callback reporting stage, completed/total repos, and discovered releases. */
  onProgress?: (progress: ReleaseRefreshProgress) => void;
}

function normalizeReleaseTimestamp(value: string | null | undefined): string {
  if (!value) return '';
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : String(parsed);
}

function mapGraphqlReleaseNode(raw: unknown): GraphQLReleaseNodeSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const node = raw as Record<string, unknown>;
  if (typeof node.tagName !== 'string') return null;

  const assetsConn = node.releaseAssets as
    { totalCount?: unknown; nodes?: unknown } | null | undefined;
  const rawAssetNodes = Array.isArray(assetsConn?.nodes) ? assetsConn.nodes : [];
  const assets: GraphQLReleaseAssetSnapshot[] = [];
  for (const item of rawAssetNodes) {
    if (!item || typeof item !== 'object') continue;
    const asset = item as Record<string, unknown>;
    if (typeof asset.name !== 'string') continue;
    assets.push({
      name: asset.name,
      size: typeof asset.size === 'number' ? asset.size : 0,
      updatedAt: typeof asset.updatedAt === 'string' ? asset.updatedAt : '',
    });
  }
  const totalCount = typeof assetsConn?.totalCount === 'number' ? assetsConn.totalCount : undefined;
  const hasMoreAssets = totalCount !== undefined && totalCount > assets.length;

  return {
    databaseId: typeof node.databaseId === 'number' ? node.databaseId : null,
    tagName: node.tagName,
    name: typeof node.name === 'string' ? node.name : null,
    description: typeof node.description === 'string' ? node.description : null,
    publishedAt: typeof node.publishedAt === 'string' ? node.publishedAt : null,
    updatedAt: typeof node.updatedAt === 'string' ? node.updatedAt : null,
    isDraft: node.isDraft === true,
    isPrerelease: node.isPrerelease === true,
    assets,
    hasMoreAssets,
  };
}

function mapGraphqlReleaseSnapshot(
  node: Record<string, unknown>,
): GraphQLRepositoryReleaseSnapshot {
  const releasesConn = node.releases as { nodes?: unknown } | null | undefined;
  const rawNodes = Array.isArray(releasesConn?.nodes) ? releasesConn.nodes : [];
  const releases = rawNodes
    .map(mapGraphqlReleaseNode)
    .filter((item): item is GraphQLReleaseNodeSnapshot => item !== null);
  const latestRelease = mapGraphqlReleaseNode(node.latestRelease);
  return { releases, latestRelease };
}

function doesGraphqlReleaseMatchLocal(
  remote: GraphQLReleaseNodeSnapshot,
  local: LocalReleaseSnapshot,
): boolean {
  if (remote.databaseId !== null && remote.databaseId !== local.id) return false;
  if (remote.tagName !== local.tag_name) return false;

  const remoteDisplayName = remote.name || remote.tagName;
  const localDisplayName = local.name || local.tag_name;
  if (remoteDisplayName !== localDisplayName) return false;

  if ((remote.description ?? '') !== (local.body ?? '')) return false;

  if (remote.hasMoreAssets) return false;
  const localAssets = Array.isArray(local.assets) ? local.assets : [];
  if (remote.assets.length !== localAssets.length) return false;

  if (remote.assets.length === 0) return true;

  const serializeAsset = (name: string, size: number, updatedAt: string) =>
    `${name}\u0000${size}\u0000${normalizeReleaseTimestamp(updatedAt)}`;

  const remoteFingerprints = remote.assets
    .map((asset) => serializeAsset(asset.name, asset.size, asset.updatedAt))
    .sort();
  const localFingerprints = localAssets
    .map((asset) => serializeAsset(asset.name, asset.size, asset.updated_at))
    .sort();

  for (let i = 0; i < remoteFingerprints.length; i++) {
    if (remoteFingerprints[i] !== localFingerprints[i]) return false;
  }
  return true;
}

function getQualifyingGraphqlReleases(
  snapshot: GraphQLRepositoryReleaseSnapshot,
  includePreRelease: boolean,
): {
  publishedReleases: GraphQLReleaseNodeSnapshot[];
  qualifyingReleases: GraphQLReleaseNodeSnapshot[];
  latestStable: GraphQLReleaseNodeSnapshot | null;
  remoteLatest: GraphQLReleaseNodeSnapshot | null;
} {
  const publishedReleases = snapshot.releases.filter(
    (release) =>
      !release.isDraft && typeof release.publishedAt === 'string' && release.publishedAt.length > 0,
  );
  const latestStable =
    snapshot.latestRelease &&
    !snapshot.latestRelease.isDraft &&
    !snapshot.latestRelease.isPrerelease &&
    typeof snapshot.latestRelease.publishedAt === 'string' &&
    snapshot.latestRelease.publishedAt.length > 0
      ? snapshot.latestRelease
      : null;
  const qualifyingReleases = includePreRelease
    ? publishedReleases
    : publishedReleases.filter((release) => !release.isPrerelease);
  const remoteLatest = includePreRelease
    ? (publishedReleases[0] ?? latestStable)
    : (qualifyingReleases[0] ?? latestStable);

  return { publishedReleases, qualifyingReleases, latestStable, remoteLatest };
}

function hasMissingQualifyingGraphqlRelease(
  snapshot: GraphQLRepositoryReleaseSnapshot,
  includePreRelease: boolean,
  localReleaseIds: ReadonlySet<number> | undefined,
): boolean {
  if (!localReleaseIds) return false;
  const { qualifyingReleases, latestStable } = getQualifyingGraphqlReleases(
    snapshot,
    includePreRelease,
  );
  if (
    qualifyingReleases.some(
      (release) => release.databaseId !== null && !localReleaseIds.has(release.databaseId),
    )
  ) {
    return true;
  }
  if (
    latestStable &&
    latestStable.databaseId !== null &&
    !localReleaseIds.has(latestStable.databaseId)
  ) {
    return true;
  }
  return false;
}

function shouldHydrateRepositoryReleases(
  repo: Repository,
  snapshot: GraphQLRepositoryReleaseSnapshot | null | undefined,
  options: {
    includePreRelease: boolean;
    refreshExistingAssets: boolean;
    localLatest?: LocalReleaseSnapshot;
    localLatestKnown?: boolean;
    localReleaseIds?: ReadonlySet<number>;
  },
): boolean {
  // Unresolved repository (GraphQL skipped, failed, or returned null): hydrate via REST.
  if (!snapshot) return true;

  const { publishedReleases, qualifyingReleases, latestStable, remoteLatest } =
    getQualifyingGraphqlReleases(snapshot, options.includePreRelease);

  // Newly subscribed repository: skip REST when GraphQL shows zero published releases.
  if (!repo.has_fetched_releases) {
    if (publishedReleases.length === 0 && !latestStable) {
      // If GraphQL returned 10 draft releases, we cannot prove there are no older published releases.
      return snapshot.releases.length >= 10;
    }
    return true;
  }

  // Already-synced repository
  const sinceTime = repo.last_release_fetch_time ? new Date(repo.last_release_fetch_time) : null;
  const hasValidSinceTime = sinceTime !== null && !Number.isNaN(sinceTime.getTime());

  if (!hasValidSinceTime) {
    if (publishedReleases.length === 0 && !latestStable) {
      return snapshot.releases.length >= 10;
    }
    return true;
  }

  const sinceMs = sinceTime.getTime();
  const hasNewQualifyingRelease =
    qualifyingReleases.some((release) => Date.parse(release.publishedAt!) > sinceMs) ||
    (latestStable !== null && Date.parse(latestStable.publishedAt!) > sinceMs);

  if (hasNewQualifyingRelease) return true;

  // Self-healing: repo is marked fetched, but has 0 qualifying local releases while
  // GraphQL confirms qualifying releases exist (or top-10 was full of non-qualifying items).
  if (options.localLatestKnown && !options.localLatest) {
    if (remoteLatest) return true;
    return snapshot.releases.length >= 10;
  }

  // Self-healing / includePreRelease backfill: GraphQL top-10 contains a qualifying release
  // not yet present locally (e.g. pre-existing prereleases skipped before enabling includePreRelease).
  if (
    hasMissingQualifyingGraphqlRelease(snapshot, options.includePreRelease, options.localReleaseIds)
  ) {
    return true;
  }

  // If includePreRelease is false and the first 10 releases are all prereleases/drafts
  // newer than sinceTime, a new stable release could sit beyond the first 10.
  if (
    !options.includePreRelease &&
    snapshot.releases.length >= 10 &&
    publishedReleases.length > 0 &&
    publishedReleases.every((release) => release.isPrerelease)
  ) {
    const oldestPublishedMs = Date.parse(
      publishedReleases[publishedReleases.length - 1].publishedAt!,
    );
    if (!Number.isNaN(oldestPublishedMs) && oldestPublishedMs > sinceMs) {
      return true;
    }
  }

  if (!options.refreshExistingAssets) {
    return false;
  }

  if (!remoteLatest) {
    // No qualifying release in top 10 and no latestRelease: only scan REST if top 10 was full.
    return snapshot.releases.length >= 10;
  }

  // Without a local snapshot to compare against, hydrate via REST to preserve latestReleases semantics.
  if (!options.localLatest) {
    return true;
  }

  return !doesGraphqlReleaseMatchLocal(remoteLatest, options.localLatest);
}

export interface MultipleReleasesResult {
  /** 新增（本地不存在的 id）的 Release */
  releases: Release[];
  /**
   * 已同步仓库“最新一条”Release（仅当 refreshExistingAssets 开启时收集）。
   * 用于调用方与本地存储做资产指纹比对，指纹变化则合并更新资产并重置为未读。
   */
  latestReleases?: Release[];
  failedRepos: { repoId: number; full_name: string; error: string }[];
  /** 单仓健康态与 ETag 更新（键为 full_name 小写） */
  repoHealthUpdates?: Record<string, RepoMonitorHealth>;
}

/** GitHub 搜索的裸布尔操作符：不可信关键词中一律丢弃，防止改变查询语义。 */
const SEARCH_BOOLEAN_OPERATORS = new Set(['or', 'and', 'not']);

export class GitHubApiService {
  private token: string;
  private rateLimitRemaining: number | null = null;
  private rateLimitReset: number | null = null;
  private backendUrl: string | null = null;
  private backendAuthToken: string | null = null;
  private reportAuthStatus = true;

  constructor(token: string) {
    this.token = token;
  }

  /** Controls whether HTTP 401 responses update the global githubStatusStore token-expired state. */
  setReportAuthStatus(enabled: boolean): void {
    this.reportAuthStatus = enabled;
  }

  /**
   * 设置后端代理地址。设置后所有请求（makeRequest / getGistFileRaw）将
   * 通过服务器的 /api/proxy/github/* 路由转发，从而走用户配置的代理。
   * 传 null 恢复直连模式。
   */
  setBackendUrl(url: string | null): void {
    this.backendUrl = url;
  }

  setBackendAuthToken(token: string | null): void {
    this.backendAuthToken = token;
  }

  /** GitHub GraphQL 端点要求鉴权；无 token 且未启用后端代理时跳过 GraphQL 直走 REST 回退。 */
  canUseGraphQL(): boolean {
    return Boolean(this.token.trim() || this.backendUrl);
  }

  /** 是否已进入 makeRequest 的低配额预检区间：此时补全类请求会阻塞到 X-RateLimit-Reset（最长 1 小时）。 */
  isRateLimitLow(): boolean {
    return (
      this.rateLimitRemaining !== null &&
      this.rateLimitRemaining < 100 &&
      this.rateLimitReset !== null
    );
  }

  private getBackendHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...getProfileHeader(),
    };
    if (this.backendAuthToken) {
      headers.Authorization = `Bearer ${this.backendAuthToken}`;
    }
    return headers;
  }

  // 403 多来自无 token/低速率限制的周期性探测，属于持续噪音：同一（凭据上下文,
  // 后端路由, method, endpoint, 失败原因）只 warn 一次，重复失败降级为 debug。
  // 键含失败原因，新出现的不同 403 成因仍可 warn。仅影响日志，不改变抛错行为。
  private log403Failure(
    message: string,
    meta: { method: string; endpoint: string; status: number; durationMs: number },
  ): void {
    // message 可能来自代理/后端响应体，写入日志与去重键前先做内联脱敏。
    const safeMessage = redactInline(message);
    const contextKey = credentialContextFingerprint(
      `${this.token}\u0000${this.backendAuthToken ?? ''}\u0000${this.backendUrl ?? ''}`,
    );
    let warned403Requests = warned403RequestsByContext.get(contextKey);
    if (!warned403Requests) {
      warned403Requests = new Set();
      warned403RequestsByContext.set(contextKey, warned403Requests);
    }
    const warnKey = `${this.backendUrl ?? 'direct'} ${meta.method} ${meta.endpoint} ${safeMessage}`;
    if (warned403Requests.has(warnKey)) {
      logger.debug('githubApi', `${safeMessage} (deduplicated)`, meta);
    } else {
      warned403Requests.add(warnKey);
      logger.warn('githubApi', safeMessage, meta);
    }
  }

  private async makeRequest<T>(
    endpoint: string,
    options: RequestInit & {
      operationTag?: string;
      maxRetries?: number;
      expectedStatuses?: readonly number[];
    } = {},
    signal?: AbortSignal,
  ): Promise<T> {
    const { data } = await this.makeRequestWithHeaders<T>(endpoint, options, signal);
    return data;
  }

  private async makeRequestWithHeaders<T>(
    endpoint: string,
    options: RequestInit & {
      operationTag?: string;
      maxRetries?: number;
      expectedStatuses?: readonly number[];
    } = {},
    signal?: AbortSignal,
  ): Promise<{ data: T; headers: GitHubResponseHeaders }> {
    if (signal?.aborted) {
      throw new Error('Aborted');
    }
    const startTime = Date.now();
    const method = (options.method || 'GET') as string;
    const {
      operationTag,
      maxRetries: customMaxRetries,
      expectedStatuses,
      ...fetchOptions
    } = options;
    // Search API 有独立配额桶（认证态 30/min），核心桶的剩余量/重置时间对它不适用：
    // 共用状态会让多查询召回每条都等满一个重置窗口，也会让 search 的剩余量污染核心桶。
    const isSearchEndpoint = endpoint.startsWith('/search/');
    if (isSearchEndpoint) {
      await waitForGithubSearchSlot(this.token, signal);
    }

    // Check rate limit before making request
    if (
      !isSearchEndpoint &&
      this.rateLimitRemaining !== null &&
      this.rateLimitRemaining < 100 &&
      this.rateLimitReset !== null
    ) {
      const waitMs = this.rateLimitReset * 1000 - Date.now();
      if (waitMs > 0) {
        logger.warn('githubApi', 'Rate limit low, waiting for reset', {
          remaining: this.rateLimitRemaining,
          resetTime: this.rateLimitReset,
        });
        const waitAbortController = new AbortController();
        const waitId = githubStatusStore.beginRateLimitWait({
          remaining: this.rateLimitRemaining,
          resetAt: this.rateLimitReset * 1000,
          source: inferGitHubSyncSource(endpoint, operationTag),
          onCancel: () => waitAbortController.abort(),
        });
        // Honor both caller abort signal and banner cancel button during rate limit wait
        try {
          await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              signal?.removeEventListener('abort', abortHandler);
              waitAbortController.signal.removeEventListener('abort', abortHandler);
            };
            const timeoutId = setTimeout(() => {
              cleanup();
              resolve();
            }, waitMs + 1000);
            const abortHandler = () => {
              clearTimeout(timeoutId);
              cleanup();
              reject(createAbortError());
            };
            signal?.addEventListener('abort', abortHandler);
            waitAbortController.signal.addEventListener('abort', abortHandler);
            // Also check if already aborted
            if (signal?.aborted || waitAbortController.signal.aborted) {
              abortHandler();
            }
          });
        } finally {
          githubStatusStore.endRateLimitWait(waitId);
        }
      }
    }

    // GitHub 的 gist 等端点偶发 502/503/504（网关瞬时故障），这里对 5xx 做指数退避重试，
    // 退避策略与 backendAdapter.fetchWithRetry 保持一致（1s/2s/4s，最多重试 3 次）。
    const maxRetries =
      typeof customMaxRetries === 'number' && Number.isFinite(customMaxRetries)
        ? Math.max(0, Math.floor(customMaxRetries))
        : 3;
    const isSafeMethod = SAFE_METHODS.has(method.toUpperCase());
    let response: Response | undefined;
    let data: T | null | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const viaProxy = this.backendUrl != null;
      // 每次尝试独立超时：超时上限不被重试+退避消耗（与 githubListsApi 一致）
      const timeoutController = createCombinedAbortController(signal, REQUEST_TIMEOUT_MS);
      try {
        if (this.backendUrl) {
          // 通过后端代理路由：POST {backendUrl}/proxy/github/{endpoint}?query
          // 服务端负责加鉴权头 + 读取代理配置 + 转发，所以客户端不再传 Authorization。
          const proxyUrl = `${this.backendUrl}/proxy/github${endpoint}`;
          const proxyBody: Record<string, unknown> = { method };
          const requestHeaders = fetchOptions.headers as Record<string, string> | undefined;
          // 转发必要头（如 starred repos 需要 star+json，POST/PATCH 需要 JSON Content-Type）
          const acceptHeader = requestHeaders?.Accept || requestHeaders?.accept;
          const contentTypeHeader =
            requestHeaders?.['Content-Type'] || requestHeaders?.['content-type'];
          const ifNoneMatchHeader =
            requestHeaders?.['If-None-Match'] || requestHeaders?.['if-none-match'];
          const ifModifiedSinceHeader =
            requestHeaders?.['If-Modified-Since'] || requestHeaders?.['if-modified-since'];
          const proxyHeaders: Record<string, string> = {};
          if (acceptHeader) proxyHeaders.Accept = acceptHeader;
          if (contentTypeHeader) proxyHeaders['Content-Type'] = contentTypeHeader;
          if (ifNoneMatchHeader) proxyHeaders['If-None-Match'] = ifNoneMatchHeader;
          if (ifModifiedSinceHeader) proxyHeaders['If-Modified-Since'] = ifModifiedSinceHeader;
          if (Object.keys(proxyHeaders).length > 0) proxyBody.headers = proxyHeaders;
          if (fetchOptions.body) proxyBody.body = fetchOptions.body;

          response = await fetch(proxyUrl, {
            method: 'POST',
            signal: timeoutController.signal,
            headers: this.getBackendHeaders(),
            body: JSON.stringify(proxyBody),
          });
        } else {
          response = await fetch(`${GITHUB_API_BASE}${endpoint}`, {
            ...fetchOptions,
            signal: timeoutController.signal,
            headers: {
              Authorization: `Bearer ${this.token}`,
              Accept: 'application/vnd.github.v3+json',
              'X-GitHub-Api-Version': '2022-11-28',
              ...fetchOptions.headers,
            },
          });
        }
      } catch (caughtError) {
        const timedOut = isTimeoutAbort(caughtError, signal);
        const fetchError = timedOut ? new Error(TIMEOUT_ERROR_MESSAGE) : caughtError;
        const durationMs = Date.now() - startTime;
        // 非幂等请求超时可能已在服务端生效，重试会造成重复副作用
        // （如重复创建 gist / 重复触发 workflow），直接抛出。
        if (timedOut && !isSafeMethod) {
          logger.error('githubApi', 'API request timed out, not retrying non-idempotent method', {
            method,
            endpoint,
            durationMs,
            attempt: attempt + 1,
          });
          throw fetchError;
        }
        // 网络错误（连接断开、DNS 超时、socket hang-up 等）视为可重试的瞬时故障，
        // 仅在最后一次尝试时抛出；之前的尝试会继续走指数退避重试。
        if (signal?.aborted) {
          throw new Error('Aborted');
        }
        if (attempt === maxRetries) {
          logger.error('githubApi', 'API request network error', {
            method,
            endpoint,
            durationMs,
            attempt: attempt + 1,
            maxRetries: maxRetries + 1,
            error: fetchError instanceof Error ? fetchError.message : String(fetchError),
          });
          throw fetchError;
        }
        logger.warn('githubApi', 'API request network error, retrying', {
          method,
          endpoint,
          attempt: attempt + 1,
          maxRetries: maxRetries + 1,
          durationMs,
          error: fetchError instanceof Error ? fetchError.message : String(fetchError),
        });
        const delayMs = Math.min(1000 * Math.pow(2, attempt), 4000);
        await delayWithAbort(delayMs, signal);
        continue;
      }

      // Parse rate limit headers
      const remaining = response.headers.get('X-RateLimit-Remaining');
      const reset = response.headers.get('X-RateLimit-Reset');
      if (!isSearchEndpoint && remaining !== null) {
        this.rateLimitRemaining = parseInt(remaining, 10);
      }
      if (!isSearchEndpoint && reset !== null) {
        this.rateLimitReset = parseInt(reset, 10);
      }

      if (response.status === 304) {
        data = null;
        break;
      }

      if (response.ok) {
        try {
          if (response.status === 204 || response.status === 205) {
            data = null;
          } else if (response.status === 202) {
            const rawText = await response.text();
            data = rawText.trim() ? (JSON.parse(rawText) as T) : null;
          } else {
            data = (await response.json()) as T;
          }
          break;
        } catch (bodyError) {
          const timedOut = isTimeoutAbort(bodyError, signal);
          // 响应体停滞同样只对幂等读请求重试；写请求可能已成功，不能重放。
          if (!timedOut || !isSafeMethod || attempt === maxRetries || signal?.aborted) {
            throw timedOut ? new Error(TIMEOUT_ERROR_MESSAGE) : bodyError;
          }
          logger.warn('githubApi', 'API response body timed out, retrying', {
            method,
            endpoint,
            attempt: attempt + 1,
            maxRetries: maxRetries + 1,
          });
          await delayWithAbort(Math.min(1000 * Math.pow(2, attempt), 4000), signal);
          continue;
        }
      }

      const durationMs = Date.now() - startTime;
      if (response.status === 401) {
        logger.warn('githubApi', 'API request failed: unauthorized', {
          method,
          endpoint,
          status: response.status,
          durationMs,
        });
        if (viaProxy) {
          // The proxy forwards upstream GitHub bodies verbatim, while the
          // backend's own auth middleware marks its 401s with a code:
          // 'UNAUTHORIZED' (a rejected operator-set API_SECRET) or
          // 'AUTH_NOT_CONFIGURED' (server-generated secret the client has not
          // entered yet). Only those two are backend API key problems —
          // anything else is a dead GitHub token forwarded from upstream.
          let body: { code?: string } | null = null;
          try {
            body = (await response.json()) as { code?: string } | null;
          } catch (bodyError) {
            // 响应体读取超时不能吞成 "token 无效"，如实抛超时错误。
            if (isTimeoutAbort(bodyError, signal)) throw new Error(TIMEOUT_ERROR_MESSAGE);
          }
          if (body?.code === 'UNAUTHORIZED') {
            throw new Error(BACKEND_PROXY_UNAUTHORIZED_ERROR);
          }
          // AUTH_NOT_CONFIGURED 指向"填写后端 API Secret"而非"重置 GitHub
          // Token"：零配置升级用户首次遇到该错误时，GitHub Token 本身是好的。
          // 优先走双语错误码注册表（src/utils/backendErrors.ts）取当前语言的
          // 可操作文案。
          if (body?.code === 'AUTH_NOT_CONFIGURED') {
            throw new Error(translateBackendError(body.code, BACKEND_PROXY_UNAUTHORIZED_ERROR));
          }
        }
        if (this.reportAuthStatus) {
          githubStatusStore.reportTokenExpired();
        }
        throw new Error(GITHUB_TOKEN_INVALID_ERROR);
      }
      if (response.status === 403 && remaining === '0') {
        // Search has its own quota bucket: read the reset from the current
        // response, since this.rateLimitReset only tracks the core bucket.
        const resetEpoch = isSearchEndpoint ? parseInt(reset ?? '', 10) : this.rateLimitReset;
        const resetDate = resetEpoch ? new Date(resetEpoch * 1000).toLocaleString() : 'unknown';
        this.log403Failure('API request failed: rate limit exceeded', {
          method,
          endpoint,
          status: response.status,
          durationMs,
        });
        throw new Error(`GitHub API rate limit exceeded. Resets at ${resetDate}`);
      }
      let body403: { message?: string } | null = null;
      if (response.status === 403) {
        body403 = (await response
          .clone()
          .json()
          .catch(() => null)) as { message?: string } | null;
        const oauthScopes403 = parseOAuthScopes(
          response.headers.get('X-OAuth-Scopes') ?? response.headers.get('x-oauth-scopes'),
        );
        const isNotificationScopeMissing =
          endpoint.startsWith('/notifications') &&
          (hasNotificationsScope(oauthScopes403) === false ||
            (typeof body403?.message === 'string' &&
              /notifications|personal access token|scope|permission|forbidden/i.test(
                body403.message,
              )));
        if (
          body403?.message === 'Resource not accessible by personal access token' ||
          isNotificationScopeMissing
        ) {
          this.log403Failure('API request failed: token permission', {
            method,
            endpoint,
            status: response.status,
            durationMs,
          });
          throw new GitHubTokenPermissionError();
        }
        if (typeof body403?.message === 'string' && /\barchived\b/i.test(body403.message)) {
          this.log403Failure(body403.message, {
            method,
            endpoint,
            status: response.status,
            durationMs,
          });
          throw new GitHubArchivedRepositoryError(body403.message);
        }
      }

      // 5xx 视为可重试的瞬时故障；其余 4xx 直接抛出（重试无意义）。
      const isRetryable = response.status >= 500 && response.status <= 599;
      if (!isRetryable || attempt === maxRetries) {
        let errorBody: { message?: string } | null = body403;
        if (!errorBody && response.status >= 400 && response.status < 500) {
          errorBody = (await response
            .clone()
            .json()
            .catch(() => null)) as { message?: string } | null;
        }
        const githubMessage =
          typeof errorBody?.message === 'string' && errorBody.message.trim()
            ? errorBody.message.trim()
            : undefined;
        const failureMeta = { method, endpoint, status: response.status, durationMs };
        if (response.status === 403) {
          // 与 log403Failure 的键约定一致：失败原因取响应体 message，不同成因各自 warn 一次。
          const failureMessage = githubMessage || 'API request failed';
          this.log403Failure(failureMessage, failureMeta);
        } else if (expectedStatuses?.includes(response.status)) {
          logger.debug('githubApi', 'API request returned expected status', failureMeta);
        } else {
          logger.warn('githubApi', 'API request failed', failureMeta);
        }
        const apiError = new Error(
          `GitHub API error: ${response.status} ${response.statusText}`,
        ) as Error & {
          status?: number;
          githubMessage?: string;
          oauthScopes?: string[] | null;
          acceptedOAuthScopes?: string[] | null;
          endpoint?: string;
          method?: string;
        };
        apiError.status = response.status;
        if (githubMessage) {
          apiError.githubMessage = githubMessage;
        }
        const errorOAuthScopes = parseOAuthScopes(
          response.headers.get('X-OAuth-Scopes') ?? response.headers.get('x-oauth-scopes'),
        );
        const errorAcceptedOAuthScopes = parseOAuthScopes(
          response.headers.get('X-Accepted-OAuth-Scopes') ??
            response.headers.get('x-accepted-oauth-scopes'),
        );
        if (errorOAuthScopes !== null) {
          apiError.oauthScopes = errorOAuthScopes;
        }
        if (errorAcceptedOAuthScopes !== null) {
          apiError.acceptedOAuthScopes = errorAcceptedOAuthScopes;
        }
        apiError.endpoint = endpoint;
        apiError.method = method;
        throw apiError;
      }

      // 重试前若请求已被取消，则不再等待，直接以当前失败状态抛出。
      if (signal?.aborted) {
        logger.warn('githubApi', 'API request aborted before retry', {
          method,
          endpoint,
          status: response.status,
        });
        throw new Error('Aborted');
      }
      const delayMs = Math.min(1000 * Math.pow(2, attempt), 4000);
      logger.warn('githubApi', 'API request failed, retrying', {
        method,
        endpoint,
        status: response.status,
        attempt: attempt + 1,
        maxRetries: maxRetries + 1,
        delayMs,
        durationMs,
      });
      await delayWithAbort(delayMs, signal);
    }

    // 循环正常退出时 response 一定已赋值（最后一次成功 break 或在循环内抛出）。
    const finalResponse = response!;

    if (logger.isDebugMode()) {
      // Capture request headers (mask auth)
      const requestHeaders: Record<string, string> = {
        Authorization: 'Bearer ***',
        Accept: 'application/vnd.github.v3+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...((options.headers as Record<string, string>) || {}),
      };
      // Capture response headers
      const responseHeaders: Record<string, string> = {};
      finalResponse.headers.forEach((v, k) => {
        responseHeaders[k] = v;
      });
      // Capture response body preview (clone to avoid consuming)
      let responseBody: string | undefined;
      try {
        const cloned = finalResponse.clone();
        const text = await cloned.text();
        if (text.length > 0) {
          responseBody = text.length > 4000 ? text.slice(0, 4000) + '...[truncated]' : text;
        }
      } catch {
        /* body not readable */
      }
      logger.debug('githubApi', 'API request', {
        method,
        endpoint,
        status: finalResponse.status,
        durationMs: Date.now() - startTime,
        rateLimitRemaining: finalResponse.headers.get('x-ratelimit-remaining'),
        requestHeaders,
        responseHeaders,
        responseBody,
        ...(operationTag ? { operationTag } : {}),
      });
    }

    const responseHeadersInfo: GitHubResponseHeaders = {
      link: finalResponse.headers.get('Link'),
      rateLimitRemaining: parseOptionalInt(finalResponse.headers.get('X-RateLimit-Remaining')),
      retryAfterSeconds: parseRetryAfterSeconds(finalResponse.headers.get('Retry-After')),
      etag: finalResponse.headers.get('ETag') || finalResponse.headers.get('etag'),
      lastModified:
        finalResponse.headers.get('Last-Modified') || finalResponse.headers.get('last-modified'),
      pollIntervalSeconds: parseOptionalInt(
        finalResponse.headers.get('X-Poll-Interval') ||
          finalResponse.headers.get('x-poll-interval'),
      ),
      oauthScopes: parseOAuthScopes(
        finalResponse.headers.get('X-OAuth-Scopes') ?? finalResponse.headers.get('x-oauth-scopes'),
      ),
      status: finalResponse.status,
      notModified: finalResponse.status === 304,
    };

    // 如果是starred repositories的响应，需要处理特殊格式
    if (endpoint.includes('/user/starred') && Array.isArray(data)) {
      const normalized = (data as GitHubStarredItem[]).map((item) => {
        // 如果使用了star+json格式，数据结构会不同
        if (item.starred_at && item.repo) {
          return {
            ...item.repo,
            // 归一化 GitHub 的 license 值（对象/字符串/null）为 SPDX id 字符串或 null
            license: toLicenseSpdxId(item.repo.license),
            starred_at: item.starred_at,
          };
        }
        return {
          ...item,
          license: toLicenseSpdxId(item.license),
        };
      }) as T;
      return { data: normalized, headers: responseHeadersInfo };
    }

    return { data: data as T, headers: responseHeadersInfo };
  }

  /**
   * 通用分页拉取引擎：
   * 1. 先请求第 1 页；若返回为空、不足一页或 `Link: rel="last"` 为 1，直接保序去重返回。
   * 2. 若响应头包含 `Link: rel="last"` 且 `lastPage > 1`，使用有界并发池拉取第 `2..lastPage` 页，
   *    写入按页码索引的槽位并在结束后一次性顺序拼接 + 主键去重（消除二次方数组拷贝）。
   * 3. 若缺少 `Link` 头（如被代理剥离），自动无缝降级为顺序分页，不再执行固定 100ms 休眠。
   * 4. 当 `X-RateLimit-Remaining` 低于保守阈值时自动将并发度降为 1 并按需退避；
   *    任一页失败（401 / 429 / 限流 / AbortError 等）立即中止子 AbortController 取消同批在途请求。
   */
  private async fetchAllPages<T>(options: {
    fetchPage: (
      page: number,
      perPage: number,
      signal: AbortSignal,
    ) => Promise<{ data: T[]; headers: GitHubResponseHeaders }>;
    perPage?: number;
    concurrency?: number;
    signal?: AbortSignal;
    getKey: (item: T) => string | number;
    onPageFetched?: (progress: { page: number; fetchedCount: number }) => void;
  }): Promise<T[]> {
    const {
      fetchPage,
      perPage = 100,
      concurrency = DEFAULT_PAGINATION_CONCURRENCY,
      signal,
      getKey,
      onPageFetched,
    } = options;

    if (signal?.aborted) {
      throw createAbortError();
    }

    const childController = new AbortController();
    const onExternalAbort = () => {
      childController.abort();
    };
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    const deduplicateOrdered = (pages: Array<T[] | undefined>): T[] => {
      const merged: T[] = [];
      const seen = new Set<string | number>();
      for (const items of pages) {
        if (!items) continue;
        for (const item of items) {
          const key = getKey(item);
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
      }
      return merged;
    };

    const isLowQuota = (headers: GitHubResponseHeaders): boolean =>
      (headers.rateLimitRemaining !== null &&
        headers.rateLimitRemaining < ADAPTIVE_RATE_LIMIT_THRESHOLD) ||
      (this.rateLimitRemaining !== null && this.rateLimitRemaining < ADAPTIVE_RATE_LIMIT_THRESHOLD);

    const applyAdaptiveBackoff = async (headers: GitHubResponseHeaders): Promise<void> => {
      if (headers.retryAfterSeconds !== null && headers.retryAfterSeconds > 0) {
        const waitMs = Math.min(headers.retryAfterSeconds * 1000, MAX_ADAPTIVE_RETRY_AFTER_MS);
        await delayWithAbort(waitMs, childController.signal);
      }
    };

    // 并发抓页时各页完成顺序不确定（第 4 页可能先于第 2 页返回），而调用方把
    // page/fetchedCount 直接渲染到同步进度条。这里统一收口，只上报单调不减的
    // 快照，避免进度条页码回跳。
    let reportedPage = 0;
    let reportedFetchedCount = 0;
    const reportProgress = (page: number, fetchedCount: number): void => {
      const nextPage = Math.max(reportedPage, page);
      const nextCount = Math.max(reportedFetchedCount, fetchedCount);
      if (nextPage === reportedPage && nextCount === reportedFetchedCount) return;
      reportedPage = nextPage;
      reportedFetchedCount = nextCount;
      onPageFetched?.({ page: nextPage, fetchedCount: nextCount });
    };

    try {
      const firstResponse = await fetchPage(1, perPage, childController.signal);
      if (signal?.aborted) {
        throw createAbortError();
      }
      const firstItems = Array.isArray(firstResponse.data) ? firstResponse.data : [];
      if (firstItems.length === 0) {
        return [];
      }

      let fetchedCount = firstItems.length;
      reportProgress(1, fetchedCount);
      if (signal?.aborted) {
        throw createAbortError();
      }

      const lastPage = parseLastPageFromLinkHeader(firstResponse.headers.link);
      if (firstItems.length < perPage || (lastPage !== null && lastPage <= 1)) {
        return deduplicateOrdered([firstItems]);
      }

      let throttled = isLowQuota(firstResponse.headers);
      let pendingRetryAfterSeconds = firstResponse.headers.retryAfterSeconds;

      // 路径 A：有 Link: rel="last"，按有界并发拉取第 2..lastPage 页
      if (lastPage !== null && lastPage > 1) {
        const pageSlots: Array<T[] | undefined> = new Array(lastPage);
        pageSlots[0] = firstItems;

        let nextPage = 2;
        let fatalError: unknown = null;
        const maxWorkers = Math.min(Math.max(1, concurrency), lastPage - 1);
        const initialWorkers = throttled ? 1 : maxWorkers;

        const worker = async (workerIndex: number): Promise<void> => {
          while (true) {
            if (fatalError !== null || childController.signal.aborted) {
              return;
            }
            if (throttled && workerIndex > 0) {
              return;
            }
            const page = nextPage++;
            if (page > lastPage) {
              return;
            }
            try {
              if (throttled && pendingRetryAfterSeconds !== null && pendingRetryAfterSeconds > 0) {
                const retrySeconds = pendingRetryAfterSeconds;
                pendingRetryAfterSeconds = null;
                await delayWithAbort(
                  Math.min(retrySeconds * 1000, MAX_ADAPTIVE_RETRY_AFTER_MS),
                  childController.signal,
                );
              }
              const res = await fetchPage(page, perPage, childController.signal);
              if (signal?.aborted) {
                if (fatalError === null) fatalError = createAbortError();
                childController.abort();
                return;
              }
              if (isLowQuota(res.headers)) {
                throttled = true;
              }
              if (res.headers.retryAfterSeconds !== null && res.headers.retryAfterSeconds > 0) {
                throttled = true;
                pendingRetryAfterSeconds = res.headers.retryAfterSeconds;
              }
              const items = Array.isArray(res.data) ? res.data : [];
              pageSlots[page - 1] = items;
              fetchedCount += items.length;
              reportProgress(page, fetchedCount);
              if (signal?.aborted) {
                if (fatalError === null) fatalError = createAbortError();
                childController.abort();
                return;
              }
            } catch (err) {
              if (fatalError === null) {
                fatalError = signal?.aborted || isGitHubAbortError(err) ? createAbortError() : err;
              }
              childController.abort();
              return;
            }
          }
        };

        await Promise.all(Array.from({ length: initialWorkers }, (_, idx) => worker(idx)));

        if (fatalError !== null) {
          throw fatalError;
        }
        if (signal?.aborted) {
          throw createAbortError();
        }
        return deduplicateOrdered(pageSlots);
      }

      // 路径 B：缺少 Link 头，无固定 100ms 休眠顺序分页降级
      const merged: T[] = [];
      const seen = new Set<string | number>();
      const appendUnique = (items: T[]) => {
        for (const item of items) {
          const key = getKey(item);
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
      };
      appendUnique(firstItems);

      await applyAdaptiveBackoff(firstResponse.headers);

      let page = 2;
      while (true) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        const res = await fetchPage(page, perPage, childController.signal);
        if (signal?.aborted) {
          throw createAbortError();
        }
        const items = Array.isArray(res.data) ? res.data : [];
        if (items.length === 0) break;

        const prevSize = merged.length;
        appendUnique(items);
        if (merged.length === prevSize) break;
        fetchedCount += items.length;
        reportProgress(page, fetchedCount);
        if (signal?.aborted) {
          throw createAbortError();
        }
        if (items.length < perPage) break;

        await applyAdaptiveBackoff(res.headers);
        page++;
      }

      return merged;
    } catch (err) {
      childController.abort();
      if (signal?.aborted || isGitHubAbortError(err)) {
        throw createAbortError();
      }
      throw err;
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async getCurrentUser(signal?: AbortSignal): Promise<GitHubUser> {
    return this.makeRequest<GitHubUser>('/user', {}, signal);
  }

  async getAllStarredRepositories(
    signal?: AbortSignal,
    onProgress?: (progress: { page: number; fetchedCount: number }) => void,
  ): Promise<Repository[]> {
    return this.fetchAllPages<Repository>({
      fetchPage: (page, perPage, pageSignal) =>
        this.makeRequestWithHeaders<Repository[]>(
          `/user/starred?page=${page}&per_page=${perPage}&sort=updated`,
          {
            headers: {
              Accept: 'application/vnd.github.star+json',
            },
          },
          pageSignal,
        ),
      perPage: 100,
      concurrency: DEFAULT_PAGINATION_CONCURRENCY,
      signal,
      getKey: (repo) => repo.id,
      onPageFetched: onProgress,
    });
  }

  private mergeGistMetadata(existing: Gist | undefined, incoming: Gist, starred?: boolean): Gist {
    // 列表 API 不返回文件内容，深度合并文件以保留已加载过的 content；
    // 若远端 updated_at 或文件 raw_url 已变化，则使缓存的 content 失效，避免返回过期内容。
    // starred 仅信任显式传入或接口新值，不再回退到缓存，避免取消收藏后状态陈旧。
    const gistUpdatedChanged = Boolean(
      existing?.updated_at && incoming.updated_at && existing.updated_at !== incoming.updated_at,
    );
    const mergedFiles: Record<string, GistFile> = { ...incoming.files };
    if (existing?.files && !gistUpdatedChanged) {
      for (const [filename, file] of Object.entries(mergedFiles)) {
        const existingFile = existing.files[filename];
        if (existingFile) {
          const rawUrlChanged = Boolean(
            existingFile.raw_url && file.raw_url && existingFile.raw_url !== file.raw_url,
          );
          if (rawUrlChanged) continue;
          // 优先保留已加载过的完整内容：
          // - incoming.content 不存在（列表 API 不返回 content）
          // - incoming 标记为截断，而 existing 已有完整内容
          const incomingIncomplete =
            file.content === undefined ||
            (file.truncated && existingFile.content !== undefined && !existingFile.truncated);
          if (incomingIncomplete && existingFile.content !== undefined) {
            mergedFiles[filename] = { ...file, content: existingFile.content, truncated: false };
          }
        }
      }
    }

    return {
      ...incoming,
      files: mergedFiles,
      starred: starred ?? incoming.starred,
      ai_summary: existing?.ai_summary,
      analyzed_at: existing?.analyzed_at,
      analysis_failed: existing?.analysis_failed,
      analysis_error: existing?.analysis_error,
      last_edited: existing?.last_edited,
    };
  }

  async getAllGists(existingGists: Gist[] = [], signal?: AbortSignal): Promise<Gist[]> {
    const existingById = new Map(existingGists.map((gist) => [gist.id, gist]));
    const rawGists = await this.fetchAllPages<Gist>({
      fetchPage: (page, perPage, pageSignal) =>
        this.makeRequestWithHeaders<Gist[]>(
          `/gists?page=${page}&per_page=${perPage}`,
          {},
          pageSignal,
        ),
      perPage: 100,
      concurrency: GIST_PAGINATION_CONCURRENCY,
      signal,
      getKey: (gist) => gist.id,
    });

    return rawGists.map((gist) => this.mergeGistMetadata(existingById.get(gist.id), gist));
  }

  async getAllStarredGists(existingGists: Gist[] = [], signal?: AbortSignal): Promise<Gist[]> {
    const existingById = new Map(existingGists.map((gist) => [gist.id, gist]));
    const rawGists = await this.fetchAllPages<Gist>({
      fetchPage: (page, perPage, pageSignal) =>
        this.makeRequestWithHeaders<Gist[]>(
          `/gists/starred?page=${page}&per_page=${perPage}`,
          {},
          pageSignal,
        ),
      perPage: 100,
      concurrency: GIST_PAGINATION_CONCURRENCY,
      signal,
      getKey: (gist) => gist.id,
    });

    return rawGists.map((gist) => this.mergeGistMetadata(existingById.get(gist.id), gist, true));
  }

  async getGist(gistId: string, existing?: Gist, signal?: AbortSignal): Promise<Gist> {
    const gist = await this.makeRequest<Gist>(`/gists/${encodeURIComponent(gistId)}`, {}, signal);
    return this.mergeGistMetadata(existing, gist, existing?.starred);
  }

  /**
   * 获取 gist 用于 AI 分析。正常走详情 API；若详情 API 返回 5xx（如某些 gist 稳定 502），
   * 则降级用缓存元数据 + raw_url 拉取文件内容，确保分析不中断。
   */
  async getGistForAnalysis(gistId: string, existing?: Gist, signal?: AbortSignal): Promise<Gist> {
    try {
      return await this.getGist(gistId, existing, signal);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isServerFailure = /5\d{2}/.test(msg);
      if (!isServerFailure || !existing) throw err;

      // 降级：用 existing 的元数据，从 raw_url 逐个拉取文件内容
      const files = { ...existing.files };
      const entries = Object.entries(files);
      await Promise.all(
        entries.map(async ([filename, file]) => {
          if (file.content || !file.raw_url) return;
          try {
            const content = await this.getGistFileRaw(file.raw_url, signal);
            files[filename] = { ...file, content, truncated: false };
          } catch {
            /* 单文件失败不影响其他文件 */
          }
        }),
      );
      return { ...existing, files };
    }
  }

  /**
   * 拉取 gist 单个文件的原始内容。
   * 用于 GitHub gist 详情 API 返回 truncated:true（文件 >1MB，content 被省略）时的回退取数。
   * raw_url 指向 gist.githubusercontent.com，不能复用 makeRequest（它会在前面拼 GITHUB_API_BASE）。
   * 当 backendUrl 已设置时通过服务端代理路由（走用户配置的代理），否则直连。
   */
  async getGistFileRaw(rawUrl: string, signal?: AbortSignal): Promise<string> {
    if (this.backendUrl) {
      const proxyUrl = `${this.backendUrl}/proxy/github-raw`;
      const response = await fetch(proxyUrl, {
        method: 'POST',
        signal,
        headers: this.getBackendHeaders(),
        body: JSON.stringify({ url: rawUrl }),
      });
      if (!response.ok) {
        // 尝试从 JSON 错误体提取消息
        let detail = response.statusText;
        try {
          const data = await response.json();
          detail = (data as { error?: string }).error || detail;
        } catch {
          /* ignore */
        }
        throw new Error(`GitHub raw proxy error: ${response.status} ${detail}`);
      }
      return response.text();
    }

    // gist.githubusercontent.com rejects CORS preflight requests triggered by
    // Authorization / X-GitHub-Api-Version headers in browser contexts. Its
    // raw URLs already embed the unguessable gist hash/revision and support
    // simple CORS GET requests without custom headers.
    const response = await fetch(rawUrl, { signal });
    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status} ${response.statusText}`);
    }
    return response.text();
  }

  async createGist(input: GistCreateInput): Promise<Gist> {
    const files = input.files.reduce<Record<string, { content: string }>>((acc, file) => {
      acc[file.filename] = { content: file.content };
      return acc;
    }, {});

    return this.makeRequest<Gist>('/gists', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: input.description,
        public: input.public,
        files,
      }),
    });
  }

  async updateGist(gistId: string, input: GistUpdateInput, existing?: Gist): Promise<Gist> {
    const files = (input.files || []).reduce<
      Record<string, { content?: string; filename?: string } | null>
    >((acc, file) => {
      if (file.locked || file.unchanged) {
        return acc;
      }

      const key = file.previousFilename || file.filename;
      if (file.deleted) {
        acc[key] = null;
        return acc;
      }

      const isRenamed = Boolean(file.previousFilename && file.previousFilename !== file.filename);
      const existingFile = file.previousFilename
        ? existing?.files?.[file.previousFilename]
        : undefined;

      if (existingFile) {
        // Never overwrite a truncated file that was not hydrated in full.
        if (existingFile.truncated && existingFile.content === undefined) {
          return acc;
        }
        const hasKnownOriginalContent =
          existingFile.content !== undefined && !existingFile.truncated;
        const isContentUnchanged = hasKnownOriginalContent && file.content === existingFile.content;
        if (!isRenamed && isContentUnchanged) {
          return acc;
        }
        if (isRenamed && isContentUnchanged) {
          acc[key] = { filename: file.filename };
          return acc;
        }
      }

      acc[key] = {
        content: file.content,
        ...(isRenamed ? { filename: file.filename } : {}),
      };
      return acc;
    }, {});

    const payload: Record<string, unknown> = {};
    if (input.description !== undefined) payload.description = input.description;
    if (Object.keys(files).length > 0) payload.files = files;

    const gist = await this.makeRequest<Gist>(`/gists/${encodeURIComponent(gistId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    return this.mergeGistMetadata(existing, gist, existing?.starred);
  }

  async deleteGist(gistId: string, signal?: AbortSignal): Promise<void> {
    await this.makeRequest<void>(
      `/gists/${encodeURIComponent(gistId)}`,
      {
        method: 'DELETE',
      },
      signal,
    );
  }

  async unstarGist(gistId: string, signal?: AbortSignal): Promise<void> {
    await this.makeRequest<void>(
      `/gists/${encodeURIComponent(gistId)}/star`,
      {
        method: 'DELETE',
      },
      signal,
    );
  }

  async getGistCommitsPage(
    gistId: string,
    page = 1,
    perPage = 30,
    signal?: AbortSignal,
  ): Promise<{ commits: GistRevisionSummary[]; hasMore: boolean }> {
    const { data, headers } = await this.makeRequestWithHeaders<GistRevisionSummary[] | null>(
      `/gists/${encodeURIComponent(gistId)}/commits?page=${page}&per_page=${perPage}`,
      {},
      signal,
    );
    const commits = Array.isArray(data) ? data : [];
    const linkHeader = headers?.link ?? null;
    const hasMore =
      typeof linkHeader === 'string' && linkHeader.trim().length > 0
        ? /<[^>]+>\s*;\s*rel="next"/i.test(linkHeader)
        : commits.length === perPage;
    return { commits, hasMore };
  }

  async getGistCommits(
    gistId: string,
    page = 1,
    perPage = 30,
    signal?: AbortSignal,
  ): Promise<GistRevisionSummary[]> {
    const { commits } = await this.getGistCommitsPage(gistId, page, perPage, signal);
    return commits;
  }

  async getGistRevision(
    gistId: string,
    sha: string,
    signal?: AbortSignal,
  ): Promise<GistRevisionSnapshot> {
    const raw = await this.makeRequest<{
      id: string;
      description: string | null;
      updated_at: string;
      files?: Record<string, GistFile>;
    }>(`/gists/${encodeURIComponent(gistId)}/${encodeURIComponent(sha)}`, {}, signal);
    return {
      id: raw.id || gistId,
      version: sha,
      description: raw.description ?? null,
      updated_at: raw.updated_at || '',
      files: raw.files || {},
    };
  }

  getGistContentPreview(gist: Gist, maxChars = 6000): string {
    return Object.values(gist.files || {})
      .map((file: GistFile) => {
        const content = file.content || '';
        return `### ${file.filename}\n${content.slice(0, maxChars)}`;
      })
      .join('\n\n')
      .slice(0, maxChars);
  }

  async getAllWatchedRepositories(signal?: AbortSignal): Promise<Repository[]> {
    return this.fetchAllPages<Repository>({
      fetchPage: async (page, perPage, pageSignal) => {
        const { data, headers } = await this.makeRequestWithHeaders<Repository[] | null>(
          `/user/subscriptions?page=${page}&per_page=${perPage}`,
          {},
          pageSignal,
        );
        return {
          data: (data ?? []).map((repo) => ({ ...repo, license: toLicenseSpdxId(repo.license) })),
          headers,
        };
      },
      perPage: 100,
      concurrency: DEFAULT_PAGINATION_CONCURRENCY,
      signal,
      getKey: (repo) => repo.id,
    });
  }

  /**
   * 拉取 GitHub 通知收件箱（支持 If-Modified-Since 条件请求与 X-Poll-Interval 节流）。
   * 304 Not Modified 时返回 `notModified: true` 与空列表，调用方应保留本地列表且不触发重绘。
   */
  async getNotifications(
    options: {
      all?: boolean;
      participating?: boolean;
      perPage?: number;
      page?: number;
      ifModifiedSince?: string | null;
      maxRetries?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<GitHubNotificationsPageResult> {
    const params = new URLSearchParams();
    params.set('all', options.all ? 'true' : 'false');
    if (options.participating) {
      params.set('participating', 'true');
    }
    params.set('per_page', String(Math.min(Math.max(options.perPage ?? 50, 1), 100)));
    if (options.page && options.page > 1) {
      params.set('page', String(options.page));
    }

    const requestHeaders: Record<string, string> = {};
    if (options.ifModifiedSince && options.ifModifiedSince.trim()) {
      requestHeaders['If-Modified-Since'] = options.ifModifiedSince.trim();
    }

    const { data, headers } = await this.makeRequestWithHeaders<GitHubNotificationThread[] | null>(
      `/notifications?${params.toString()}`,
      {
        method: 'GET',
        headers: requestHeaders,
        operationTag: 'notifications',
        maxRetries: options.maxRetries,
      },
      options.signal,
    );

    const scopes = headers.oauthScopes ?? null;
    return {
      notifications: headers.notModified ? [] : Array.isArray(data) ? data : [],
      notModified: Boolean(headers.notModified),
      lastModified: headers.lastModified ?? options.ifModifiedSince ?? null,
      pollIntervalSeconds: resolveNotificationPollIntervalSeconds(headers.pollIntervalSeconds),
      oauthScopes: scopes,
      hasNotificationsScope: hasNotificationsScope(scopes),
      rateLimitRemaining: headers.rateLimitRemaining,
    };
  }

  async markNotificationThreadRead(threadId: string, signal?: AbortSignal): Promise<void> {
    await this.makeRequestWithHeaders<null>(
      `/notifications/threads/${encodeURIComponent(threadId)}`,
      {
        method: 'PATCH',
        operationTag: 'notifications',
      },
      signal,
    );
  }

  async markNotificationThreadDone(threadId: string, signal?: AbortSignal): Promise<void> {
    await this.makeRequestWithHeaders<null>(
      `/notifications/threads/${encodeURIComponent(threadId)}`,
      {
        method: 'DELETE',
        operationTag: 'notifications',
      },
      signal,
    );
  }

  async markAllNotificationsRead(lastReadAt?: string, signal?: AbortSignal): Promise<void> {
    const payload = {
      last_read_at: lastReadAt || new Date().toISOString(),
      read: true,
    };
    await this.makeRequestWithHeaders<null>(
      '/notifications',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        operationTag: 'notifications',
      },
      signal,
    );
  }

  /**
   * 获取当前登录用户关注的开发者列表（带最大页数保护，默认最多 5 页 = 500 人）。
   */
  async getUserFollowing(
    options: {
      perPage?: number;
      maxPages?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<GitHubFollowingUser[]> {
    const perPage = Math.min(Math.max(options.perPage ?? 100, 1), 100);
    const maxPages = Math.min(Math.max(options.maxPages ?? 5, 1), 10);
    const seen = new Set<string>();
    const results: GitHubFollowingUser[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const { data } = await this.makeRequestWithHeaders<GitHubFollowingUser[] | null>(
        `/user/following?per_page=${perPage}&page=${page}`,
        {
          method: 'GET',
          operationTag: 'following-radar',
        },
        options.signal,
      );
      const list = Array.isArray(data) ? data : [];
      for (const user of list) {
        if (!user?.login) continue;
        const key = user.login.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          id: user.id,
          login: user.login,
          avatar_url: user.avatar_url || '',
          html_url: user.html_url || `https://github.com/${encodeURIComponent(user.login)}`,
        });
      }
      if (list.length < perPage) break;
    }

    return results;
  }

  /**
   * 获取指定关注开发者最近 Star 的仓库（携带 `Accept: application/vnd.github.star+json` 以返回 `starred_at`）。
   */
  async getUserStarredWithTimestamps(
    username: string,
    options: {
      page?: number;
      perPage?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ items: GitHubStarredWithTimestamp[]; headers: GitHubResponseHeaders }> {
    const page = Math.max(1, options.page ?? 1);
    const perPage = Math.min(Math.max(options.perPage ?? 30, 1), 100);
    const { data, headers } = await this.makeRequestWithHeaders<GitHubStarredItem[] | null>(
      `/users/${encodeURIComponent(username)}/starred?sort=created&direction=desc&per_page=${perPage}&page=${page}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github.star+json',
        },
        operationTag: 'following-radar',
      },
      options.signal,
    );

    const rawList = Array.isArray(data) ? data : [];
    const items: GitHubStarredWithTimestamp[] = [];
    for (const entry of rawList) {
      if (entry && entry.repo && typeof entry.starred_at === 'string') {
        items.push({
          starred_at: entry.starred_at,
          repo: {
            ...entry.repo,
            license: toLicenseSpdxId(entry.repo.license),
            starred_at: entry.starred_at,
          },
        });
      }
    }
    return { items, headers };
  }

  private decodeContentResponse(response: GitHubContentResponse): string {
    if (response.encoding === 'base64' && response.content) {
      // 使用 TextDecoder 正确处理 UTF-8 编码，避免中文乱码
      const binaryString = atob(response.content.replace(/\s/g, ''));
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return new TextDecoder('utf-8').decode(bytes);
    }
    return response.content || '';
  }

  private encodeContentToBase64(content: string): string {
    const bytes = new TextEncoder().encode(content);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  private encodeContentPath(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
  }

  async getRepositoryMeta(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<RepositoryMetaRead> {
    const response = await this.makeRequest<{ default_branch?: unknown }>(
      `/repos/${owner}/${repo}`,
      { operationTag: 'repository-chat:meta' },
      signal,
    );
    if (typeof response.default_branch !== 'string' || !response.default_branch.trim()) {
      throw new Error('GitHub did not return a default branch for this repository');
    }
    return { defaultBranch: response.default_branch };
  }

  async getRepositoryHeadSha(
    owner: string,
    repo: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await this.makeRequest<{ sha?: unknown }>(
      `/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`,
      { operationTag: 'repository-chat:head-sha' },
      signal,
    );
    if (typeof response.sha !== 'string' || !response.sha.trim()) {
      throw new Error('GitHub did not return a commit SHA for the default branch');
    }
    return response.sha;
  }

  async getRepositoryTree(
    owner: string,
    repo: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<RepositoryTreeRead> {
    const response = await this.makeRequest<GitHubTreeResponse>(
      `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
      { operationTag: 'repository-chat:tree' },
      signal,
    );
    return {
      ref,
      sha: response.sha,
      truncated: response.truncated === true,
      entries: Array.isArray(response.tree)
        ? response.tree.filter((entry) => typeof entry.path === 'string')
        : [],
    };
  }

  async getRepositoryFile(
    owner: string,
    repo: string,
    path: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<RepositoryFileRead> {
    const normalizedPath = path.replace(/^\/+/, '');
    if (!normalizedPath || normalizedPath.includes('..') || normalizedPath.includes('\\')) {
      throw new Error('Invalid repository file path');
    }
    if (isRepositoryChatSensitivePath(normalizedPath)) {
      throw new Error('This file is excluded from repository chat for safety');
    }

    const response = await this.makeRequest<GitHubContentResponse>(
      `/repos/${owner}/${repo}/contents/${this.encodeContentPath(normalizedPath)}?ref=${encodeURIComponent(ref)}`,
      { operationTag: 'repository-chat:file' },
      signal,
    );
    if (response.type && response.type !== 'file') {
      throw new Error('The requested repository path is not a text file');
    }
    if (typeof response.size === 'number' && response.size > REPOSITORY_CHAT_MAX_FILE_BYTES) {
      throw new Error('The requested file exceeds the 96 KB repository chat limit');
    }

    const content = this.decodeContentResponse(response);
    const contentSize = new TextEncoder().encode(content).byteLength;
    if (contentSize > REPOSITORY_CHAT_MAX_FILE_BYTES) {
      throw new Error('The requested file exceeds the 96 KB repository chat limit');
    }
    return {
      path: response.path || normalizedPath,
      ref,
      sha: response.sha,
      size: typeof response.size === 'number' ? response.size : contentSize,
      content,
    };
  }

  async getRepositoryMarkdownEvidenceFile(
    owner: string,
    repo: string,
    path: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<RepositoryFileRead> {
    const normalizedPath = path.replace(/^\/+/, '');
    if (!normalizedPath || normalizedPath.includes('..') || normalizedPath.includes('\\')) {
      throw new Error('Invalid repository file path');
    }
    if (isRepositoryChatSensitivePath(normalizedPath)) {
      throw new Error('This file is excluded from repository chat for safety');
    }
    const fileName = normalizedPath.split('/').pop() || normalizedPath;
    const extension = fileName.includes('.') ? `.${fileName.split('.').pop()}`.toLowerCase() : '';
    if (!REPOSITORY_CHAT_MARKDOWN_EXTENSIONS.has(extension)) {
      throw new Error('The requested repository evidence path is not Markdown text');
    }

    const response = await this.makeRequest<GitHubContentResponse>(
      `/repos/${owner}/${repo}/contents/${this.encodeContentPath(normalizedPath)}?ref=${encodeURIComponent(ref)}`,
      { operationTag: 'repository-chat:markdown-evidence' },
      signal,
    );
    if (response.type && response.type !== 'file') {
      throw new Error('The requested repository path is not a text file');
    }
    if (
      typeof response.size === 'number' &&
      response.size > REPOSITORY_CHAT_MAX_MARKDOWN_EVIDENCE_BYTES
    ) {
      throw new Error(
        'The requested Markdown file exceeds the 512 KB repository chat evidence limit',
      );
    }

    const content = this.decodeContentResponse(response);
    const contentSize = new TextEncoder().encode(content).byteLength;
    if (contentSize > REPOSITORY_CHAT_MAX_MARKDOWN_EVIDENCE_BYTES) {
      throw new Error(
        'The requested Markdown file exceeds the 512 KB repository chat evidence limit',
      );
    }
    return {
      path: response.path || normalizedPath,
      ref,
      sha: response.sha,
      size: typeof response.size === 'number' ? response.size : contentSize,
      content,
    };
  }

  async getRepositoryReadme(owner: string, repo: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
      throw new Error('Aborted');
    }
    try {
      const response = await this.makeRequest<GitHubContentResponse>(
        `/repos/${owner}/${repo}/readme`,
        undefined,
        signal,
      );

      return this.decodeContentResponse(response);
    } catch (error) {
      if (signal?.aborted || isGitHubAbortError(error)) {
        throw new Error('Aborted');
      }
      logger.warn('githubApi', `Failed to fetch README for ${owner}/${repo}`, error);
      return '';
    }
  }

  async listRepositoryReadmeCandidates(
    owner: string,
    repo: string,
    defaultBranch?: string,
    signal?: AbortSignal,
  ): Promise<GitHubReadmeCandidateItem[]> {
    const fetchRootContents = async (): Promise<GitHubReadmeCandidateItem[]> => {
      const rootItems = await this.makeRequest<GitHubReadmeCandidateItem[]>(
        `/repos/${owner}/${repo}/contents`,
        undefined,
        signal,
      );
      return rootItems.filter(isReadmeCandidateItem);
    };

    let branch = defaultBranch;
    if (!branch) {
      try {
        const repoDetails = await this.makeRequest<{ default_branch?: string }>(
          `/repos/${owner}/${repo}`,
          undefined,
          signal,
        );
        branch = repoDetails.default_branch;
      } catch (error) {
        logger.warn('githubApi', `Failed to fetch default branch for ${owner}/${repo}`, error);
      }
    }

    if (!branch) {
      try {
        return await fetchRootContents();
      } catch (error) {
        logger.warn('githubApi', `Failed to list README candidates for ${owner}/${repo}`, error);
        return [];
      }
    }

    try {
      const tree = await this.makeRequest<GitHubTreeResponse>(
        `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
        undefined,
        signal,
      );
      const candidates = (tree.tree || []).filter(isReadmeCandidateItem);
      if (tree.truncated) {
        logger.warn('githubApi', `README candidate tree was truncated for ${owner}/${repo}`);
        if (candidates.length === 0) return await fetchRootContents();
      }
      return candidates;
    } catch (error) {
      logger.warn(
        'githubApi',
        `Failed to list README candidates from tree for ${owner}/${repo}`,
        error,
      );
      try {
        return await fetchRootContents();
      } catch (contentsError) {
        logger.warn(
          'githubApi',
          `Failed to list README candidates from root contents for ${owner}/${repo}`,
          contentsError,
        );
        return [];
      }
    }
  }

  async getRepositoryReadmeByPath(
    owner: string,
    repo: string,
    path: string,
    signal?: AbortSignal,
    ref?: string,
    options?: { throwOnError?: boolean },
  ): Promise<string> {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const refQuery = ref ? `?ref=${encodeURIComponent(ref)}` : '';
      const response = await this.makeRequest<GitHubContentResponse>(
        `/repos/${owner}/${repo}/contents/${this.encodeContentPath(path)}${refQuery}`,
        { expectedStatuses: [404] },
        signal,
      );

      return this.decodeContentResponse(response);
    } catch (error) {
      if (signal?.aborted || isGitHubAbortError(error)) {
        throw error;
      }
      const status = (error as { status?: unknown } | null)?.status;
      if (status === 404) {
        return '';
      }
      logger.warn('githubApi', `Failed to fetch README ${path} for ${owner}/${repo}`, error);
      if (options?.throwOnError) {
        throw error;
      }
      return '';
    }
  }

  private normalizeRepositoryReleases(
    owner: string,
    repo: string,
    rawReleases: Array<Release & { draft?: boolean; published_at: string | null }> | null,
  ): { releases: Release[]; rawCount: number } {
    const list = Array.isArray(rawReleases) ? rawReleases : [];
    return {
      rawCount: list.length,
      releases: list
        .filter((release) => release.draft !== true && typeof release.published_at === 'string')
        .map((release) => {
          return {
            id: release.id,
            tag_name: release.tag_name,
            name: release.name || release.tag_name,
            body: truncateReleaseBody(release.body || ''),
            published_at: release.published_at as string,
            html_url: release.html_url,
            assets: Array.isArray(release.assets)
              ? release.assets.map((asset) => compactReleaseAsset(asset))
              : [],
            zipball_url: release.zipball_url,
            tarball_url: release.tarball_url,
            prerelease: release.prerelease ?? false,
            repository: {
              id: 0,
              full_name: `${owner}/${repo}`,
              name: repo,
            },
          };
        }),
    };
  }

  async getRepositoryReleasesPage(
    owner: string,
    repo: string,
    page = 1,
    perPage = 30,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<{ releases: Release[]; hasMore: boolean; etag?: string; notModified?: boolean }> {
    try {
      const headers: Record<string, string> = {};
      if (etag?.trim()) {
        headers['If-None-Match'] = etag.trim();
      }
      const { data: rawReleases, headers: responseHeaders } =
        await this.makeRequestWithHeaders<Array<
          Release & { draft?: boolean; published_at: string | null }
        > | null>(
          `/repos/${owner}/${repo}/releases?page=${page}&per_page=${perPage}`,
          {
            operationTag: 'release',
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
          },
          signal,
        );

      if (responseHeaders.notModified || responseHeaders.status === 304) {
        return {
          releases: [],
          hasMore: false,
          etag: responseHeaders.etag || etag,
          notModified: true,
        };
      }

      const { releases, rawCount } = this.normalizeRepositoryReleases(owner, repo, rawReleases);
      return {
        releases,
        hasMore: rawCount === perPage,
        etag: responseHeaders.etag || undefined,
        notModified: false,
      };
    } catch (error) {
      logger.warn('githubApi', `Failed to fetch releases for ${owner}/${repo}`, error);
      throw error;
    }
  }

  async getRepositoryReleases(
    owner: string,
    repo: string,
    page = 1,
    perPage = 30,
    signal?: AbortSignal,
  ): Promise<Release[]> {
    try {
      const rawReleases = await this.makeRequest<
        Array<Release & { draft?: boolean; published_at: string | null }>
      >(
        `/repos/${owner}/${repo}/releases?page=${page}&per_page=${perPage}`,
        { operationTag: 'release' },
        signal,
      );
      return this.normalizeRepositoryReleases(owner, repo, rawReleases).releases;
    } catch (error) {
      logger.warn('githubApi', `Failed to fetch releases for ${owner}/${repo}`, error);
      throw error;
    }
  }

  /**
   * 按关键词搜索仓库 Issue（open + closed，best-match 排序）。
   * 供仓库问答的 search_issues 工具使用：search API 有独立限速（认证后
   * 30 次/分钟），调用方每轮最多发起一次。
   */
  async searchRepositoryIssues(
    owner: string,
    repo: string,
    keywords: string[],
    options: { perPage?: number; signal?: AbortSignal } = {},
  ): Promise<RepositoryIssueSearchRead[]> {
    const perPage = Math.min(20, Math.max(1, options.perPage ?? 8));
    // 关键词来自模型与用户问题（不可信输入）：按空白分词后只保留"纯文本"词元。
    // 丢弃含冒号（任何位置的 key:value 限定符）、括号（分组限定符）与 -/+ 前缀
    // （一元操作符）的词元，以及裸布尔操作符，防止 `repo:other/repo`、`is:pr`、
    // `OR (repo:x/y)`、`-repo:owner/repo` 之类改变固定的仓库范围或混入 PR。
    const sanitizedKeywords = keywords
      .flatMap((keyword) => keyword.split(/\s+/))
      .filter((token) => {
        if (!token || token.includes(':') || token.includes('(') || token.includes(')'))
          return false;
        if (/^[-+]/.test(token)) return false;
        return !SEARCH_BOOLEAN_OPERATORS.has(token.toLowerCase());
      });
    // 无纯文本关键词时不发起搜索：仅含 repo/is:issue 的裸查询会命中仓库内
    // 任意 Issue，返回与问题无关的证据。
    if (sanitizedKeywords.length === 0) return [];
    const query = [`repo:${owner}/${repo}`, 'is:issue', ...sanitizedKeywords]
      .filter(Boolean)
      .join(' ');
    const endpoint = `/search/issues?q=${encodeURIComponent(query)}&per_page=${perPage}`;
    const response = await this.makeRequest<{
      total_count?: number;
      items?: Array<Record<string, unknown>>;
    }>(endpoint, { operationTag: 'issue-search' }, options.signal);
    const items = Array.isArray(response.items) ? response.items : [];
    return items
      .map((item) => {
        const state: 'open' | 'closed' = item.state === 'closed' ? 'closed' : 'open';
        const labels = Array.isArray(item.labels)
          ? item.labels
              .map((label) => {
                if (
                  label &&
                  typeof label === 'object' &&
                  typeof (label as { name?: unknown }).name === 'string'
                )
                  return (label as { name: string }).name;
                return '';
              })
              .filter(Boolean)
              .slice(0, 6)
          : [];
        return {
          number: typeof item.number === 'number' ? item.number : 0,
          title: typeof item.title === 'string' ? item.title : '',
          state,
          html_url: typeof item.html_url === 'string' ? item.html_url : '',
          // 搜索结果正文在这里截断，保证响应体积可控；摘要层还有更细的上限。
          body: typeof item.body === 'string' ? item.body.slice(0, 8_000) : '',
          comments: typeof item.comments === 'number' ? item.comments : 0,
          updated_at: typeof item.updated_at === 'string' ? item.updated_at : '',
          labels,
        };
      })
      .filter((issue) => issue.number > 0);
  }

  /** 抓取单条 Issue 的评论（时间正序），供疑难排查场景补充解决方案。 */
  async getRepositoryIssueComments(
    owner: string,
    repo: string,
    issueNumber: number,
    options: { perPage?: number; signal?: AbortSignal } = {},
  ): Promise<RepositoryIssueCommentRead[]> {
    const perPage = Math.min(30, Math.max(1, options.perPage ?? 10));
    const response = await this.makeRequest<Array<Record<string, unknown>>>(
      `/repos/${owner}/${repo}/issues/${issueNumber}/comments?per_page=${perPage}`,
      { operationTag: 'issue-comments' },
      options.signal,
    );
    return (Array.isArray(response) ? response : []).map((comment) => ({
      user: (comment.user as { login?: unknown } | undefined)?.login
        ? String((comment.user as { login: unknown }).login)
        : 'unknown',
      createdAt: typeof comment.created_at === 'string' ? comment.created_at : '',
      body: typeof comment.body === 'string' ? comment.body.slice(0, 4_000) : '',
    }));
  }

  /**
   * 分页列出仓库 issues（state=all 含已关闭，按 updated 排序可配合 since 做
   * 增量同步；PR 条目以 isPullRequest 标记，由调用方过滤）。
   */
  async listRepositoryIssues(
    owner: string,
    repo: string,
    options: {
      state?: 'open' | 'closed' | 'all';
      sort?: 'created' | 'updated' | 'comments';
      direction?: 'asc' | 'desc';
      since?: string;
      perPage?: number;
      page?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<GitHubIssueListRead[]> {
    const params = new URLSearchParams({
      state: options.state ?? 'all',
      sort: options.sort ?? 'created',
      direction: options.direction ?? 'desc',
      per_page: String(Math.min(100, Math.max(1, options.perPage ?? 100))),
      page: String(Math.max(1, options.page ?? 1)),
    });
    if (options.since) params.set('since', options.since);
    const response = await this.makeRequest<Array<Record<string, unknown>>>(
      `/repos/${owner}/${repo}/issues?${params.toString()}`,
      { operationTag: 'issue-list' },
      options.signal,
    );
    return (Array.isArray(response) ? response : [])
      .map(mapRestIssueListItem)
      .filter((issue) => issue.number > 0);
  }

  /** 抓取单条 issue 完整正文（周刊"查看原贴"缓存缺失时的兜底路径）。 */
  async getRepositoryIssue(
    owner: string,
    repo: string,
    issueNumber: number,
    signal?: AbortSignal,
  ): Promise<GitHubIssueListRead> {
    const item = await this.makeRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}/issues/${issueNumber}`,
      { operationTag: 'issue-list' },
      signal,
    );
    return mapRestIssueListItem(item);
  }

  /** 抓取仓库详情（周刊频道 REST 逐仓补全路径）。 */
  async getRepositoryDetails(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<GitHubRepoDetailRead> {
    const data = await this.makeRequest<Record<string, unknown>>(
      `/repos/${owner}/${repo}`,
      { operationTag: 'repo-detail' },
      signal,
    );
    return mapRestRepoDetail(data);
  }

  /**
   * Shared GraphQL alias-batch runner for repository-level queries.
   * Handles full_name validation, optional lowercase deduplication, chunking,
   * deadline/AbortSignal checks, 150ms inter-batch throttling, and response validation.
   */
  private async executeGraphQLRepoBatch(options: {
    fullNames: string[];
    batchSize: number;
    queryName: string;
    fragmentName: string;
    fragmentBody: string;
    operationTag: string;
    errorPrefix: string;
    signal?: AbortSignal;
    batchDeadline?: number;
    dedupeByLowercaseKey?: boolean;
    onBatchDone?: (doneBatches: number, totalBatches: number) => void;
    onInvalidFullName?: (fullName: string) => void;
    onBatchData: (
      batch: string[],
      data: Record<string, unknown>,
      errors: Array<{ message?: string; type?: string; path?: Array<string | number> }> | undefined,
    ) => void;
    onBatchError?: (batch: string[], error: unknown) => void;
  }): Promise<void> {
    const {
      fullNames,
      batchSize,
      queryName,
      fragmentName,
      fragmentBody,
      operationTag,
      errorPrefix,
      signal,
      batchDeadline,
      dedupeByLowercaseKey = false,
      onBatchDone,
      onInvalidFullName,
      onBatchData,
      onBatchError,
    } = options;

    const validFullNames: string[] = [];
    const seenKeys = dedupeByLowercaseKey ? new Set<string>() : null;
    for (const fullName of fullNames) {
      if (!GRAPHQL_FULL_NAME_PATTERN.test(fullName)) {
        onInvalidFullName?.(fullName);
        continue;
      }
      if (seenKeys) {
        const key = fullName.toLowerCase();
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
      }
      validFullNames.push(fullName);
    }

    const batches: string[][] = [];
    for (let i = 0; i < validFullNames.length; i += batchSize) {
      batches.push(validFullNames.slice(i, i + batchSize));
    }

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      if (signal?.aborted) {
        throw new Error('Aborted');
      }
      if (batchDeadline !== undefined && performance.now() >= batchDeadline) {
        break;
      }
      const batch = batches[batchIndex];
      const aliases = batch.map((fullName, idx) => {
        const [owner, name] = fullName.split('/');
        return `a${idx}: repository(owner: "${escapeGraphQlString(owner)}", name: "${escapeGraphQlString(name)}") { ...${fragmentName} }`;
      });
      const query = `query ${queryName} {\n${aliases.join('\n')}\n}\n${fragmentBody}`;

      try {
        const response = await this.makeRequest<{
          data?: Record<string, unknown> | null;
          errors?: Array<{ message?: string; type?: string; path?: Array<string | number> }>;
        }>(
          '/graphql',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query }),
            operationTag,
          },
          signal,
        );
        if (!response.data || typeof response.data !== 'object') {
          const message = response.errors
            ?.map((e) => e.message ?? '')
            .filter(Boolean)
            .join('; ');
          throw new Error(message ? `${errorPrefix}: ${message}` : `${errorPrefix}: empty data`);
        }
        onBatchData(batch, response.data, response.errors);
        onBatchDone?.(batchIndex + 1, batches.length);
      } catch (err) {
        if (onBatchError) {
          if (signal?.aborted || isGitHubAbortError(err)) {
            throw new Error('Aborted');
          }
          onBatchError(batch, err);
        } else {
          throw err;
        }
      }

      if (batchIndex < batches.length - 1) {
        if (batchDeadline !== undefined && performance.now() >= batchDeadline) {
          break;
        }
        await delayWithAbort(150, signal);
      }
    }
  }

  /**
   * 批量抓取仓库详情（GraphQL alias 批处理，默认 100 个/请求，每批间隔 150ms）。
   * 返回 Map 以调用方传入的 full_name 小写为键；仓库不存在/不可访问时值为 null。
   * 整批请求失败（网络/代理不支持/鉴权）时抛错，由调用方决定是否回退 REST 逐仓补全。
   */
  async graphqlFetchRepositories(
    fullNames: string[],
    options: {
      signal?: AbortSignal;
      batchSize?: number;
      onBatchDone?: (doneBatches: number, totalBatches: number) => void;
      includeViewerHasStarred?: boolean;
    } = {},
  ): Promise<Map<string, GitHubRepoDetailRead | null>> {
    const result = new Map<string, GitHubRepoDetailRead | null>();
    const batchSize = Math.min(100, Math.max(1, options.batchSize ?? 100));
    const viewerHasStarredField = options.includeViewerHasStarred ? '\n  viewerHasStarred' : '';
    // 注意：GitHub schema 已移除 openIssues 字段（实测报 undefinedField），改用语义等价的
    // issues(states: OPEN) { totalCount }，mapGraphqlRepoDetail 消费端同步改为读 node.issues
    const fragmentBody = `fragment WeeklyRepoDetailFragment on Repository {\n  databaseId\n  name\n  nameWithOwner\n  description\n  url\n  stargazerCount\n  forkCount\n  primaryLanguage { name }\n  createdAt\n  updatedAt\n  pushedAt\n  repositoryTopics(first: 20) { nodes { topic { name } } }\n  owner { login avatarUrl }\n  licenseInfo { spdxId }\n  isArchived\n  isDisabled\n  isFork\n  isTemplate\n  issues(states: OPEN) { totalCount }\n  defaultBranchRef { name }${viewerHasStarredField}\n}`;

    await this.executeGraphQLRepoBatch({
      fullNames,
      batchSize,
      queryName: 'WeeklyRepoBatch',
      fragmentName: 'WeeklyRepoDetailFragment',
      fragmentBody,
      operationTag: 'graphql-repo-batch',
      errorPrefix: 'GraphQL batch failed',
      signal: options.signal,
      onBatchDone: options.onBatchDone,
      onInvalidFullName: (fullName) => result.set(fullName.toLowerCase(), null),
      onBatchData: (batch, data) => {
        batch.forEach((fullName, idx) => {
          const node = data[`a${idx}`];
          result.set(
            fullName.toLowerCase(),
            node && typeof node === 'object'
              ? mapGraphqlRepoDetail(node as Record<string, unknown>)
              : null,
          );
        });
      },
    });
    return result;
  }

  /**
   * 批量抓取仓库根目录 README（GraphQL alias 批处理，每请求最多 32 个仓库，批间 150ms 节流）。
   * 查询常见根目录 README blob（README.md / readme.md / README.MD / README.rst / README）
   * 以及根目录树项；若存在非常规 README 文件名、未鉴权或 GraphQL 批失败，则通过上限 5 并发的
   * REST `getRepositoryReadme` 池回退。若 GraphQL 确认无 README，不触发额外 REST 请求。
   */
  async graphqlFetchRepositoryReadmes(
    fullNames: string[],
    options: { signal?: AbortSignal; batchSize?: number } = {},
  ): Promise<Map<string, string>> {
    const { signal } = options;
    if (signal?.aborted) {
      throw new Error('Aborted');
    }

    const result = new Map<string, string>();
    const validFullNames: string[] = [];
    for (const fullName of fullNames) {
      if (GRAPHQL_FULL_NAME_PATTERN.test(fullName)) {
        validFullNames.push(fullName);
      } else {
        result.set(fullName, '');
      }
    }

    if (validFullNames.length === 0) {
      return result;
    }

    const restFallbackFullNames: string[] = [];
    const restFallbackSet = new Set<string>();
    const queueRestFallback = (fullName: string) => {
      if (!restFallbackSet.has(fullName)) {
        restFallbackSet.add(fullName);
        restFallbackFullNames.push(fullName);
      }
    };

    if (this.canUseGraphQL()) {
      const chunkSize = Math.min(32, Math.max(1, options.batchSize ?? 32));
      const standardBlobFields = [
        'readmeMd',
        'readmeLowerMd',
        'readmeUpperMd',
        'readmeRst',
        'readmePlain',
      ] as const;
      const readmeEntryPattern = /^readme(?:[._-].*)?$/i;
      const fragmentBody = `fragment VectorRepoReadmeFragment on Repository {\n  readmeMd: object(expression: "HEAD:README.md") { ... on Blob { text } }\n  readmeLowerMd: object(expression: "HEAD:readme.md") { ... on Blob { text } }\n  readmeUpperMd: object(expression: "HEAD:README.MD") { ... on Blob { text } }\n  readmeRst: object(expression: "HEAD:README.rst") { ... on Blob { text } }\n  readmePlain: object(expression: "HEAD:README") { ... on Blob { text } }\n  rootTree: object(expression: "HEAD:") { ... on Tree { entries { name type } } }\n}`;

      await this.executeGraphQLRepoBatch({
        fullNames: validFullNames,
        batchSize: chunkSize,
        queryName: 'VectorRepoReadmeBatch',
        fragmentName: 'VectorRepoReadmeFragment',
        fragmentBody,
        operationTag: 'graphql-readme-batch',
        errorPrefix: 'GraphQL README batch failed',
        signal,
        onBatchData: (chunk, data, errors) => {
          const failedAliases = new Set<string>();
          if (Array.isArray(errors)) {
            for (const err of errors) {
              if (
                err &&
                err.type !== 'NOT_FOUND' &&
                Array.isArray(err.path) &&
                typeof err.path[0] === 'string'
              ) {
                failedAliases.add(err.path[0]);
              }
            }
          }

          chunk.forEach((fullName, idx) => {
            const alias = `a${idx}`;
            const node = data[alias];
            if (!node || typeof node !== 'object') {
              if (failedAliases.has(alias)) {
                queueRestFallback(fullName);
              } else {
                result.set(fullName, '');
              }
              return;
            }
            const repoNode = node as Record<string, unknown>;
            for (const field of standardBlobFields) {
              const blob = repoNode[field] as { text?: unknown } | null | undefined;
              if (blob && typeof blob.text === 'string') {
                result.set(fullName, blob.text);
                return;
              }
            }
            const rootTree = repoNode.rootTree as
              { entries?: Array<{ name?: unknown; type?: unknown }> | null } | null | undefined;
            const hasNonStandardReadme =
              Array.isArray(rootTree?.entries) &&
              rootTree.entries.some(
                (entry) =>
                  entry &&
                  entry.type !== 'tree' &&
                  typeof entry.name === 'string' &&
                  readmeEntryPattern.test(entry.name),
              );
            if (hasNonStandardReadme || failedAliases.has(alias)) {
              queueRestFallback(fullName);
            } else {
              result.set(fullName, '');
            }
          });
        },
        onBatchError: (chunk, err) => {
          logger.warn('githubApi', 'GraphQL README batch failed, falling back to REST', {
            chunkSize: chunk.length,
            error: err instanceof Error ? err.message : String(err),
          });
          for (const fullName of chunk) {
            queueRestFallback(fullName);
          }
        },
      });
    } else {
      for (const fullName of validFullNames) {
        queueRestFallback(fullName);
      }
    }

    if (restFallbackFullNames.length > 0) {
      const REST_FALLBACK_CONCURRENCY = 5;
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(REST_FALLBACK_CONCURRENCY, restFallbackFullNames.length) },
        async () => {
          while (cursor < restFallbackFullNames.length) {
            if (signal?.aborted) {
              throw new Error('Aborted');
            }
            const fullName = restFallbackFullNames[cursor++];
            const [owner, name] = fullName.split('/');
            const readme = await this.getRepositoryReadme(owner, name, signal);
            if (signal?.aborted) {
              throw new Error('Aborted');
            }
            result.set(fullName, readme);
          }
        },
      );
      await Promise.all(workers);
    }

    return result;
  }

  /**
   * 批量抓取仓库轻量级 Release 快照（GraphQL alias 批处理，默认 40 个/请求，每批间隔 150ms）。
   * 返回 Map 以 full_name 小写为键；仓库不存在/不可访问时值为 null。
   * 整批请求失败（网络/代理不支持/鉴权）时抛错，由调用方回退到有界 REST 同步。
   */
  async graphqlFetchReleaseSnapshots(
    fullNames: string[],
    options: {
      signal?: AbortSignal;
      batchSize?: number;
      batchDeadline?: number;
      onBatchDone?: (doneBatches: number, totalBatches: number) => void;
    } = {},
  ): Promise<Map<string, GraphQLRepositoryReleaseSnapshot | null>> {
    if (options.signal?.aborted) {
      throw new Error('Aborted');
    }
    const result = new Map<string, GraphQLRepositoryReleaseSnapshot | null>();
    const batchSize = Math.min(50, Math.max(1, options.batchSize ?? RELEASE_GRAPHQL_BATCH_SIZE));
    const fragmentBody = `fragment ReleaseSnapshotFields on Release {\n  databaseId\n  tagName\n  name\n  description\n  publishedAt\n  updatedAt\n  isDraft\n  isPrerelease\n  releaseAssets(first: 50) {\n    totalCount\n    nodes {\n      name\n      size\n      updatedAt\n    }\n  }\n}\nfragment ReleaseSnapshotRepoFragment on Repository {\n  latestRelease {\n    ...ReleaseSnapshotFields\n  }\n  releases(first: 10, orderBy: { field: CREATED_AT, direction: DESC }) {\n    nodes {\n      ...ReleaseSnapshotFields\n    }\n  }\n}`;

    await this.executeGraphQLRepoBatch({
      fullNames,
      batchSize,
      queryName: 'ReleaseSnapshotBatch',
      fragmentName: 'ReleaseSnapshotRepoFragment',
      fragmentBody,
      operationTag: 'graphql-release-batch',
      errorPrefix: 'GraphQL release batch failed',
      signal: options.signal,
      batchDeadline: options.batchDeadline,
      dedupeByLowercaseKey: true,
      onBatchDone: options.onBatchDone,
      onInvalidFullName: (fullName) => result.set(fullName.toLowerCase(), null),
      onBatchData: (batch, data) => {
        batch.forEach((fullName, idx) => {
          const node = data[`a${idx}`];
          result.set(
            fullName.toLowerCase(),
            node && typeof node === 'object'
              ? mapGraphqlReleaseSnapshot(node as Record<string, unknown>)
              : null,
          );
        });
      },
    });
    return result;
  }

  async getMultipleRepositoryReleases(
    repositories: Repository[],
    options: ReleaseFetchOptions = {},
  ): Promise<MultipleReleasesResult> {
    const startTime = Date.now();
    // 用单调时钟，避免系统时钟回拨导致批次预算失效；startTime 仅用于日志。
    const batchDeadline = performance.now() + REFRESH_BATCH_BUDGET_MS;
    const {
      includePreRelease = true,
      refreshExistingAssets = false,
      localLatestReleasesByRepo,
      localReleaseIdsByRepo,
      repoEtags,
      repoRules,
      signal,
      onProgress,
    } = options;
    if (signal?.aborted) {
      throw new Error('Aborted');
    }
    const totalRepos = repositories.length;
    const reportProgress = (progress: ReleaseRefreshProgress) => {
      if (typeof onProgress !== 'function' || signal?.aborted) return;
      try {
        onProgress(progress);
      } catch {
        // Never let UI progress listener errors interrupt release fetching
      }
    };
    const localLatestKnown = localLatestReleasesByRepo !== undefined;
    const allReleases: Release[] = [];
    const latestReleases: Release[] = [];
    const failedRepos: { repoId: number; full_name: string; error: string }[] = [];
    const repoHealthUpdates: Record<string, RepoMonitorHealth> = {};
    const checkedAtIso = new Date().toISOString();

    let graphqlSnapshots: Map<string, GraphQLRepositoryReleaseSnapshot | null> | null = null;
    if (repositories.length > 0 && this.canUseGraphQL()) {
      reportProgress({
        stage: 'preflight',
        completed: 0,
        total: totalRepos,
        foundCount: 0,
        failedCount: 0,
      });
      try {
        graphqlSnapshots = await this.graphqlFetchReleaseSnapshots(
          repositories.map((repo) => repo.full_name),
          { batchDeadline, signal },
        );
      } catch (error) {
        if (isGitHubAbortError(error) || signal?.aborted) {
          throw error;
        }
        if (error instanceof Error && error.message === GITHUB_TOKEN_INVALID_ERROR) {
          throw error;
        }
        logger.warn('githubApi', 'GraphQL release pre-filter failed, falling back to REST', error);
      }
    }

    const reposToHydrate = graphqlSnapshots
      ? repositories.filter((repo) => {
          const repoKey = repo.full_name.toLowerCase();
          return shouldHydrateRepositoryReleases(repo, graphqlSnapshots!.get(repoKey), {
            includePreRelease,
            refreshExistingAssets,
            localLatest: localLatestReleasesByRepo?.get(repoKey),
            localLatestKnown,
            localReleaseIds: localReleaseIdsByRepo?.get(repoKey),
          });
        })
      : repositories;

    let completedRepos = Math.max(0, totalRepos - reposToHydrate.length);
    if (totalRepos > 0) {
      reportProgress({
        stage: reposToHydrate.length > 0 ? 'hydrating' : 'finalizing',
        completed: completedRepos,
        total: totalRepos,
        currentRepo: reposToHydrate[0]?.full_name,
        foundCount: 0,
        failedCount: 0,
      });
    }

    // Controlled concurrency: process 3 repos at a time
    const concurrency = 3;
    let index = 0;
    let fatalError: unknown = null;

    const workers = Array.from(
      { length: Math.min(concurrency, reposToHydrate.length) },
      async () => {
        while (true) {
          if (fatalError || signal?.aborted) break;
          const currentIndex = index++;
          if (currentIndex >= reposToHydrate.length) break;

          const repo = reposToHydrate[currentIndex];
          reportProgress({
            stage: 'hydrating',
            completed: completedRepos,
            total: totalRepos,
            currentRepo: repo.full_name,
            foundCount: allReleases.length,
            failedCount: failedRepos.length,
          });
          if (performance.now() >= batchDeadline) {
            failedRepos.push({
              repoId: repo.id,
              full_name: repo.full_name,
              error: `刷新批次超过 ${REFRESH_BATCH_BUDGET_MS / 60_000} 分钟上限，已跳过以保留已完成结果`,
            });
            completedRepos += 1;
            reportProgress({
              stage: 'hydrating',
              completed: completedRepos,
              total: totalRepos,
              currentRepo: repo.full_name,
              foundCount: allReleases.length,
              failedCount: failedRepos.length,
            });
            continue;
          }
          const [owner, name] = repo.full_name.split('/');
          const repoKey = repo.full_name.toLowerCase();
          const localLatest = localLatestReleasesByRepo?.get(repoKey);
          const localReleaseIds = localReleaseIdsByRepo?.get(repoKey);
          const graphqlSnapshot = graphqlSnapshots?.get(repoKey) ?? null;

          let needsBackfill = false;
          if (repo.has_fetched_releases) {
            if (graphqlSnapshot) {
              const { remoteLatest } = getQualifyingGraphqlReleases(
                graphqlSnapshot,
                includePreRelease,
              );
              if (localLatestKnown && !localLatest && remoteLatest !== null) {
                needsBackfill = true;
              } else if (
                hasMissingQualifyingGraphqlRelease(
                  graphqlSnapshot,
                  includePreRelease,
                  localReleaseIds,
                )
              ) {
                needsBackfill = true;
              }
            } else if (localLatestKnown && !localLatest && includePreRelease) {
              needsBackfill = true;
            }
          }

          const repoRule = repoRules?.[repoKey];
          const savedEtag = repoEtags?.[repoKey];

          try {
            let releases: Release[];
            let latestEtag: string | undefined = savedEtag;
            let gotNotModified = false;

            if (!repo.has_fetched_releases || needsBackfill) {
              // New subscription or self-healing backfill: bounded page-1 fetch (up to 30 releases)
              const firstPage = await this.getRepositoryReleasesPage(
                owner,
                name,
                1,
                30,
                signal,
                undefined,
              );
              latestEtag = firstPage.etag ?? latestEtag;
              releases = firstPage.releases;
              if (needsBackfill && refreshExistingAssets && releases.length > 0) {
                const latest = releases.find((r) =>
                  shouldIncludeRelease(r, includePreRelease, repoRule),
                );
                if (latest) {
                  latest.repository.id = repo.id;
                  latestReleases.push(latest);
                }
              }
            } else {
              // Already synced: incremental sync with pagination until we cross the watermark
              const sinceTime = repo.last_release_fetch_time
                ? new Date(repo.last_release_fetch_time)
                : null;

              let page = 1;
              releases = [];
              // 资产刷新：收集“每仓最新一条、且符合预发布过滤的 Release”。
              // 当 includePreRelease=false 且前几页全是预发布时，需继续翻页找最新正式版，
              // 但受 MAX_PRERELEASE_SCAN_PAGES 与 batchDeadline 约束。
              let collectedLatest = false;
              let hitBudgetDuringPagination = false;
              while (true) {
                if (performance.now() >= batchDeadline) {
                  hitBudgetDuringPagination = true;
                  break;
                }
                const {
                  releases: batch,
                  hasMore,
                  etag: pageEtag,
                  notModified,
                } = await this.getRepositoryReleasesPage(
                  owner,
                  name,
                  page,
                  10,
                  signal,
                  page === 1 ? savedEtag : undefined,
                );

                if (page === 1 && pageEtag) {
                  latestEtag = pageEtag;
                }
                if (page === 1 && notModified) {
                  gotNotModified = true;
                  break;
                }

                if (batch.length === 0 && !hasMore) break;

                if (refreshExistingAssets && !collectedLatest && batch.length > 0) {
                  const latest = batch.find((r) =>
                    shouldIncludeRelease(r, includePreRelease, repoRule),
                  );
                  if (latest) {
                    latest.repository.id = repo.id;
                    latestReleases.push(latest);
                    collectedLatest = true;
                  }
                }

                const fresh = sinceTime
                  ? batch.filter((r) => {
                      if (new Date(r.published_at) > sinceTime) return true;
                      // REST fallback self-healing: when local state is known and a qualifying
                      // release is missing locally (e.g. 0 local releases or pre-existing prerelease
                      // after enabling includePreRelease), include it instead of dropping by watermark.
                      if (!shouldIncludeRelease(r, includePreRelease, repoRule)) return false;
                      if (localLatestKnown && !localLatest) return true;
                      if (localReleaseIds && !localReleaseIds.has(r.id)) return true;
                      return false;
                    })
                  : batch;

                releases.push(...fresh);

                const crossedWatermark = Boolean(
                  sinceTime && batch.some((r) => new Date(r.published_at) <= sinceTime),
                );

                // 未收集到符合过滤条件的最新 Release 时，即使已触达水印也继续翻页，
                // 直到找到候选、耗尽分页或达到 MAX_PRERELEASE_SCAN_PAGES 上限。
                const needMoreForLatest =
                  refreshExistingAssets &&
                  !collectedLatest &&
                  hasMore &&
                  page < MAX_PRERELEASE_SCAN_PAGES;
                if (needMoreForLatest) {
                  page++;
                  continue;
                }

                // Stop if we hit the watermark or ran out of data
                if (!hasMore || crossedWatermark) {
                  break;
                }

                page++;
              }

              if (hitBudgetDuringPagination) {
                failedRepos.push({
                  repoId: repo.id,
                  full_name: repo.full_name,
                  error: `刷新批次超过 ${REFRESH_BATCH_BUDGET_MS / 60_000} 分钟上限，已跳过以保留已完成结果`,
                });
                repoHealthUpdates[repoKey] = {
                  monitor_status: 'error',
                  last_etag: latestEtag,
                  last_checked_at: checkedAtIso,
                  last_error_message: `刷新批次超过 ${REFRESH_BATCH_BUDGET_MS / 60_000} 分钟上限`,
                };
                completedRepos += 1;
                reportProgress({
                  stage: 'hydrating',
                  completed: completedRepos,
                  total: totalRepos,
                  currentRepo: repo.full_name,
                  foundCount: allReleases.length,
                  failedCount: failedRepos.length,
                });
                continue;
              }
            }

            // Add repository info to releases
            releases.forEach((release) => {
              release.repository.id = repo.id;
            });

            // Filter by per-repo rule or global pre-release setting
            releases = releases.filter((r) => shouldIncludeRelease(r, includePreRelease, repoRule));

            const hasAnyKnownRelease =
              gotNotModified ||
              releases.length > 0 ||
              Boolean(localLatest) ||
              (localReleaseIds ? localReleaseIds.size > 0 : false);
            repoHealthUpdates[repoKey] = {
              monitor_status: hasAnyKnownRelease ? 'ok' : 'no_releases',
              last_etag: latestEtag,
              last_checked_at: checkedAtIso,
              last_error_message: undefined,
            };

            allReleases.push(...releases);
          } catch (error) {
            if (isGitHubAbortError(error) || signal?.aborted) {
              fatalError = error;
              break;
            }
            if (error instanceof Error && error.message === GITHUB_TOKEN_INVALID_ERROR) {
              fatalError = error;
              break;
            }
            const errMsg = error instanceof Error ? error.message : String(error);
            failedRepos.push({
              repoId: repo.id,
              full_name: repo.full_name,
              error: errMsg,
            });
            repoHealthUpdates[repoKey] = {
              monitor_status: 'error',
              last_etag: savedEtag,
              last_checked_at: checkedAtIso,
              last_error_message: errMsg,
            };
          }

          completedRepos += 1;
          reportProgress({
            stage: 'hydrating',
            completed: completedRepos,
            total: totalRepos,
            currentRepo: repo.full_name,
            foundCount: allReleases.length,
            failedCount: failedRepos.length,
          });

          // Rate limiting protection between repos
          try {
            await delayWithAbort(150, signal);
          } catch (delayError) {
            fatalError = delayError;
            break;
          }
        }
      },
    );

    await Promise.all(workers);
    if (!fatalError && !signal?.aborted && totalRepos > 0) {
      reportProgress({
        stage: 'finalizing',
        completed: totalRepos,
        total: totalRepos,
        foundCount: allReleases.length,
        failedCount: failedRepos.length,
      });
    }

    if (fatalError) {
      throw fatalError;
    }
    if (signal?.aborted) {
      throw new Error('Aborted');
    }

    // Sort by published date (newest first)
    const sortedReleases = allReleases.sort(
      (a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime(),
    );

    logger.info('githubApi', 'Update releases completed', {
      repoCount: repositories.length,
      hydratedRepoCount: reposToHydrate.length,
      releaseCount: sortedReleases.length,
      latestReleaseCount: latestReleases.length,
      durationMs: Date.now() - startTime,
    });

    // Also record healthy status for repos skipped by GraphQL pre-filter (unchanged)
    if (graphqlSnapshots) {
      for (const repo of repositories) {
        const repoKey = repo.full_name.toLowerCase();
        if (repoHealthUpdates[repoKey]) continue;
        const snapshot = graphqlSnapshots.get(repoKey);
        const hasReleases = Boolean(
          snapshot && (snapshot.latestRelease || snapshot.releases.length > 0),
        );
        repoHealthUpdates[repoKey] = {
          monitor_status: hasReleases ? 'ok' : 'no_releases',
          last_etag: repoEtags?.[repoKey],
          last_checked_at: checkedAtIso,
          last_error_message: undefined,
        };
      }
    }

    if (refreshExistingAssets) {
      return {
        releases: sortedReleases,
        latestReleases,
        failedRepos,
        repoHealthUpdates,
      };
    }
    return { releases: sortedReleases, failedRepos, repoHealthUpdates };
  }

  private async mutateStarredRepository(
    owner: string,
    repo: string,
    method: 'PUT' | 'DELETE',
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) {
      throw createAbortError();
    }
    try {
      await this.makeRequest<void>(`/user/starred/${owner}/${repo}`, { method }, signal);
    } catch (error) {
      if (isAbortError(error, signal)) {
        throw error;
      }
      if (isGitHubArchivedRepositoryError(error)) {
        throw error;
      }
      if (error instanceof Error && error.message.startsWith('GitHub API error: 403 ')) {
        // Skip the diagnostic probe when remaining quota is below the low-quota wait threshold (< 100),
        // otherwise makeRequest() would block until X-RateLimit-Reset instead of returning the 403 immediately.
        if (this.rateLimitRemaining !== null && this.rateLimitRemaining < 100) {
          throw error;
        }
        let repoDetail: { archived?: boolean } | null = null;
        try {
          repoDetail = await this.makeRequest<{ archived?: boolean }>(
            `/repos/${owner}/${repo}`,
            {},
            signal,
          );
        } catch (probeError) {
          if (isAbortError(probeError, signal)) {
            throw probeError;
          }
          // Best-effort probe failed; rethrow the original 403 error below.
        }
        if (repoDetail?.archived === true) {
          throw new GitHubArchivedRepositoryError();
        }
      }
      throw error;
    }
  }

  async unstarRepository(owner: string, repo: string, signal?: AbortSignal): Promise<void> {
    await this.mutateStarredRepository(owner, repo, 'DELETE', signal);
  }

  async starRepository(owner: string, repo: string, signal?: AbortSignal): Promise<void> {
    await this.mutateStarredRepository(owner, repo, 'PUT', signal);
  }

  /** GitHub returns 204 for a starred repository and 404 when it is not starred. */
  async isRepositoryStarred(owner: string, repo: string): Promise<boolean> {
    try {
      await this.makeRequest<void>(`/user/starred/${owner}/${repo}`);
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('GitHub API error: 404 ')) {
        return false;
      }
      throw error;
    }
  }

  private buildPlatformQuery(platform: DiscoveryPlatform): string {
    switch (platform) {
      case 'Android':
        return 'android';
      case 'Macos':
        return 'macos OR mac OR osx';
      case 'Windows':
        return 'windows';
      case 'Linux':
        return 'linux';
      case 'All':
      default:
        return '';
    }
  }

  private buildLanguageQuery(language: ProgrammingLanguage): string {
    if (language === 'All') return '';
    const languageMap: Record<ProgrammingLanguage, string> = {
      All: '',
      Kotlin: 'Kotlin',
      Java: 'Java',
      JavaScript: 'JavaScript',
      TypeScript: 'TypeScript',
      Python: 'Python',
      Swift: 'Swift',
      Rust: 'Rust',
      Go: 'Go',
      CSharp: 'C#',
      CPlusPlus: 'C++',
      C: 'C',
      Dart: 'Dart',
      Ruby: 'Ruby',
      PHP: 'PHP',
    };
    return `language:${languageMap[language]}`;
  }

  private buildSortParams(sortBy: SortBy, sortOrder: SortOrder): { sort: string; order: string } {
    const sortMap: Record<SortBy, string> = {
      BestMatch: 'best-match',
      MostStars: 'stars',
      MostForks: 'forks',
    };
    const orderMap: Record<SortOrder, string> = {
      Descending: 'desc',
      Ascending: 'asc',
    };
    return {
      sort: sortMap[sortBy],
      order: orderMap[sortOrder],
    };
  }

  async getTrendingRepositories(
    platform: DiscoveryPlatform,
    page: number = 1,
    perPage: number = 20,
    timeRange: TrendingTimeRange = 'weekly',
    signal?: AbortSignal,
  ): Promise<PaginatedDiscoveryRepositories> {
    const startTime = Date.now();
    const rssUrlMap: Record<TrendingTimeRange, string> = {
      daily: 'https://mshibanami.github.io/GitHubTrendingRSS/daily/all.xml',
      weekly: 'https://mshibanami.github.io/GitHubTrendingRSS/weekly/all.xml',
      monthly: 'https://mshibanami.github.io/GitHubTrendingRSS/monthly/all.xml',
    };
    const rssUrl = rssUrlMap[timeRange];

    const applyTrendingDetail = (
      repo: DiscoveryRepo,
      detail: Pick<
        GitHubRepoDetailRead,
        | 'id'
        | 'stargazers_count'
        | 'forks_count'
        | 'forks'
        | 'language'
        | 'topics'
        | 'created_at'
        | 'updated_at'
        | 'pushed_at'
        | 'description'
      >,
    ) => {
      repo.id = detail.id;
      repo.stargazers_count = detail.stargazers_count ?? repo.stargazers_count;
      repo.forks_count = detail.forks_count ?? repo.forks_count;
      repo.forks = detail.forks ?? repo.forks;
      repo.language = detail.language ?? repo.language;
      repo.topics = detail.topics ?? repo.topics;
      repo.created_at = detail.created_at || repo.created_at;
      repo.updated_at = detail.updated_at || repo.updated_at;
      repo.pushed_at = detail.pushed_at || repo.pushed_at;
      // 仓库描述一律以 GitHub API 为准；null（仓库未填写描述）保持 null，
      // 由 UI 显示「暂无描述」，不允许回退到 RSS 携带的 README 内容
      repo.description = detail.description;
      repo.metadataHydrated = true;
    };

    try {
      const response = await fetch(rssUrl, {
        headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) {
        throw new Error(`RSS fetch failed: ${response.status}`);
      }
      const text = await response.text();
      const parser = new DOMParser();
      const xml = parser.parseFromString(text, 'text/xml');
      const items = xml.querySelectorAll('item');

      const repos: DiscoveryRepo[] = [];
      const startIndex = (page - 1) * perPage;
      const endIndex = Math.min(startIndex + perPage, items.length);

      for (let i = startIndex; i < endIndex; i++) {
        const item = items[i];
        const title = item.querySelector('title')?.textContent || '';
        const link = item.querySelector('link')?.textContent || '';

        // RSS 的 description 元素是 README 渲染内容，不是仓库描述；
        // 仅用于下方提取 stars/forks 标记，绝不写入 repo.description
        const descriptionEl = item.querySelector('description');
        let readmeText = descriptionEl?.textContent || '';
        // Decode HTML entities and strip HTML tags (DOMParser, see decodeRssHtmlToText)
        readmeText = decodeRssHtmlToText(readmeText);
        // Clean up extra whitespace
        readmeText = readmeText.replace(/\s+/g, ' ').trim();

        // Parse link to get owner/repo
        const match = link.match(/github\.com\/([^/]+)\/([^/?#]+)/);
        const owner = match?.[1] || '';
        const repoName = match?.[2] || title;

        // Extract stars and forks from description (format like "⭐ 1,234 | 🍴 456")
        const starsMatch = readmeText.match(/⭐\s*([\d,]+)/);
        const forksMatch = readmeText.match(/🍴\s*([\d,]+)/);
        const stars = starsMatch ? parseInt(starsMatch[1].replace(/,/g, '')) : 0;
        const forks = forksMatch ? parseInt(forksMatch[1].replace(/,/g, '')) : 0;

        repos.push({
          id: 0, // will be filled by GitHub API
          name: repoName,
          full_name: `${owner}/${repoName}`,
          description: null,
          html_url: link,
          stargazers_count: stars,
          forks_count: forks,
          forks: forks,
          language: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          pushed_at: new Date().toISOString(),
          owner: {
            login: owner,
            avatar_url: `https://github.com/${owner}.png`,
          },
          topics: [],
          rank: i + 1,
          channel: 'trending' as DiscoveryChannelId,
          platform,
          metadataHydrated: false,
        });
      }

      // Supplement missing fields via GitHub GraphQL batch (falling back to bounded REST)
      const reposNeedUpdate = repos.filter(
        (r) => r.id === 0 || r.stargazers_count === 0 || r.forks_count === 0 || !r.language,
      );
      let skippedRestForRateLimit = false;
      if (reposNeedUpdate.length > 0) {
        let needsRestFallback = !this.canUseGraphQL();
        if (!needsRestFallback) {
          try {
            const details = await this.graphqlFetchRepositories(
              reposNeedUpdate.map((r) => r.full_name),
              { signal },
            );
            for (const r of reposNeedUpdate) {
              const detail = details.get(r.full_name.toLowerCase());
              if (detail) {
                applyTrendingDetail(r, detail);
              }
            }
          } catch (error) {
            if (signal?.aborted || isGitHubAbortError(error) || isGitHubRateLimitError(error)) {
              throw error;
            }
            logger.warn(
              'githubApi',
              'GraphQL trending batch enrichment failed, falling back to REST',
              error,
            );
            needsRestFallback = true;
          }
        }

        // 配额进入低配额预检区间时跳过 REST 兜底：makeRequest 会一直等到
        // X-RateLimit-Reset（最长 1 小时），发现页会卡在加载中。保留 RSS 数据、
        // 结束本次补全比挂起更可用。
        if (needsRestFallback) {
          if (this.isRateLimitLow()) {
            skippedRestForRateLimit = true;
          } else {
            const concurrency = Math.min(5, reposNeedUpdate.length);
            let nextIndex = 0;
            let stopped = false;
            const workers = Array.from({ length: concurrency }, async () => {
              while (!stopped) {
                if (signal?.aborted) {
                  stopped = true;
                  throw new DOMException('Aborted', 'AbortError');
                }
                const currentIndex = nextIndex++;
                if (currentIndex >= reposNeedUpdate.length) break;
                const r = reposNeedUpdate[currentIndex];
                const [owner, repo] = r.full_name.split('/');
                if (!owner || !repo) continue;
                try {
                  const data = await this.makeRequest<{
                    id: number;
                    stargazers_count: number;
                    forks_count: number;
                    forks: number;
                    language: string | null;
                    description: string | null;
                    topics: string[];
                    created_at: string;
                    updated_at: string;
                    pushed_at: string;
                  }>(`/repos/${owner}/${repo}`, { operationTag: 'trending' }, signal);
                  applyTrendingDetail(r, data);
                } catch (error) {
                  if (
                    signal?.aborted ||
                    isGitHubAbortError(error) ||
                    isGitHubRateLimitError(error)
                  ) {
                    stopped = true;
                    throw error;
                  }
                  logger.warn(
                    'githubApi',
                    `Failed to fetch repo details for ${r.full_name}`,
                    error,
                  );
                }
              }
            });
            await Promise.all(workers);
          }
        }
      }

      // Assign rank based on position
      repos.forEach((r, idx) => {
        r.rank = startIndex + idx + 1;
      });

      const hydratedCount = repos.filter((r) => r.metadataHydrated === true).length;
      const hydrationStatus =
        repos.length === 0 || hydratedCount === repos.length
          ? ('full' as const)
          : hydratedCount === 0
            ? ('degraded' as const)
            : ('partial' as const);
      const hydrationReason =
        hydrationStatus === 'full'
          ? undefined
          : skippedRestForRateLimit
            ? ('rate-limit' as const)
            : hydrationStatus === 'degraded'
              ? ('api-error' as const)
              : ('partial-error' as const);

      logger.info('githubApi', 'Refresh trending completed', {
        repoCount: repos.length,
        hydratedCount,
        hydrationStatus,
        hydrationReason,
        durationMs: Date.now() - startTime,
      });

      return {
        repos,
        hasMore: endIndex < items.length,
        nextPageIndex: page + 1,
        totalCount: items.length,
        hydrationStatus,
        hydrationReason,
      };
    } catch (error) {
      if (signal?.aborted || isGitHubAbortError(error) || isGitHubRateLimitError(error)) {
        throw error;
      }
      logger.error('githubApi', 'Failed to fetch trending from RSS', error);
      return { repos: [], hasMore: false, nextPageIndex: 1, totalCount: 0 };
    }
  }

  private async searchDiscoveryRepositories(params: {
    baseQuery: string;
    platform: DiscoveryPlatform;
    channel: DiscoveryChannelId;
    page: number;
    perPage: number;
    sort?: string;
    order?: string;
    languageQuery?: string;
    signal?: AbortSignal;
  }): Promise<PaginatedDiscoveryRepositories> {
    const { baseQuery, platform, channel, page, perPage, sort, order, languageQuery, signal } =
      params;
    const platformQuery = this.buildPlatformQuery(platform);

    let query = baseQuery;
    if (platformQuery) {
      query += ` ${platformQuery}`;
    }
    if (languageQuery) {
      query += ` ${languageQuery}`;
    }

    let url = `/search/repositories?q=${encodeURIComponent(query)}&per_page=${perPage}&page=${page}`;
    if (sort) {
      url += `&sort=${sort}&order=${order}`;
    }

    const data =
      signal !== undefined
        ? await this.makeRequest<GitHubSearchRepoResponse>(url, {}, signal)
        : await this.makeRequest<GitHubSearchRepoResponse>(url);

    const repos = (data.items || []).map((repo, index) => ({
      ...repo,
      rank: (page - 1) * perPage + index + 1,
      channel,
      platform,
    }));

    return {
      repos,
      hasMore: repos.length === perPage,
      nextPageIndex: page + 1,
      totalCount: data.total_count,
    };
  }

  async getHotReleaseRepositories(
    platform: DiscoveryPlatform,
    page: number = 1,
    perPage: number = 20,
  ): Promise<PaginatedDiscoveryRepositories> {
    const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];

    return this.searchDiscoveryRepositories({
      baseQuery: `stars:>10 archived:false pushed:>=${fourteenDaysAgo}`,
      platform,
      channel: 'hot-release',
      page,
      perPage,
      sort: 'updated',
      order: 'desc',
    });
  }

  async getMostPopular(
    platform: DiscoveryPlatform,
    page: number = 1,
    perPage: number = 20,
  ): Promise<PaginatedDiscoveryRepositories> {
    const sixMonthsAgo = new Date(Date.now() - 6 * 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    return this.searchDiscoveryRepositories({
      baseQuery: `stars:>1000 archived:false created:<${sixMonthsAgo} pushed:>=${oneYearAgo}`,
      platform,
      channel: 'most-popular',
      page,
      perPage,
      sort: 'stars',
      order: 'desc',
    });
  }

  async searchByTopic(
    searchKeywords: string,
    platform: DiscoveryPlatform,
    page: number = 1,
    perPage: number = 20,
  ): Promise<PaginatedDiscoveryRepositories> {
    return this.searchDiscoveryRepositories({
      baseQuery: `${searchKeywords} in:name,description,topics stars:>10 archived:false`,
      platform,
      channel: 'topic',
      page,
      perPage,
      sort: 'stars',
      order: 'desc',
    });
  }

  async getTopicRepositories(
    topic: TopicCategory,
    platform: DiscoveryPlatform,
    page: number = 1,
    perPage: number = 20,
  ): Promise<PaginatedDiscoveryRepositories> {
    const topicKeywords: Record<TopicCategory, string> = {
      ai: 'artificial-intelligence machine-learning ai',
      ml: 'machine-learning deep-learning neural-network',
      database: 'database sql nosql mongodb postgresql mysql',
      web: 'web frontend backend react vue angular',
      mobile: 'mobile android ios flutter react-native',
      devtools: 'devtools ide editor tools',
      security: 'security cybersecurity encryption',
      game: 'game game-engine unity unreal',
    };

    return this.searchByTopic(topicKeywords[topic], platform, page, perPage);
  }

  /**
   * 单次原始仓库搜索：q 由调用方完整构造（可携带 in: 限定符），
   * 复用 makeRequest 的鉴权、超时与限流语义。
   */
  async searchRepositoriesRaw(
    query: string,
    perPage = 25,
    signal?: AbortSignal,
  ): Promise<Repository[]> {
    const data = await this.makeRequest<GitHubSearchRepoResponse>(
      `/search/repositories?q=${encodeURIComponent(query)}&per_page=${perPage}`,
      { operationTag: 'repo-search-recall' },
      signal,
    );
    return Array.isArray(data.items) ? data.items : [];
  }

  async searchRepositories(
    query: string,
    platform: DiscoveryPlatform,
    language: ProgrammingLanguage,
    sortBy: SortBy,
    sortOrder: SortOrder,
    page: number = 1,
    perPage: number = 20,
    signal?: AbortSignal,
  ): Promise<PaginatedDiscoveryRepositories> {
    const languageQuery = this.buildLanguageQuery(language);
    const { sort, order } = this.buildSortParams(sortBy, sortOrder);

    return this.searchDiscoveryRepositories({
      baseQuery: `${query} archived:false`,
      platform,
      channel: 'search',
      page,
      perPage,
      sort,
      order,
      languageQuery,
      signal,
    });
  }

  async getUserOrganizations(): Promise<GitHubOrganization[]> {
    try {
      return await this.getPaginatedFromEndpoint<GitHubOrganization>('/user/orgs', 'fork');
    } catch (error) {
      logger.warn('githubApi', 'Failed to fetch user organizations', error);
      throw error;
    }
  }

  private async getPaginatedFromEndpoint<T extends { id: string | number }>(
    endpoint: string,
    operationTag: string,
    signal?: AbortSignal,
  ): Promise<T[]> {
    const separator = endpoint.includes('?') ? '&' : '?';
    return this.fetchAllPages<T>({
      fetchPage: (page, perPage, pageSignal) =>
        this.makeRequestWithHeaders<T[]>(
          `${endpoint}${separator}per_page=${perPage}&page=${page}`,
          { operationTag },
          pageSignal,
        ),
      perPage: 100,
      concurrency: DEFAULT_PAGINATION_CONCURRENCY,
      signal,
      getKey: (item) => item.id,
    });
  }

  private async getForksFromEndpoint(endpoint: string, signal?: AbortSignal): Promise<ForkRepo[]> {
    return this.getPaginatedFromEndpoint<ForkRepo>(endpoint, 'fork', signal);
  }

  async getUserForks(signal?: AbortSignal): Promise<ForkRepo[]> {
    try {
      // Use /user/repos?type=forks to get only repositories the user has forked
      return await this.getForksFromEndpoint('/user/repos?type=forks&sort=updated', signal);
    } catch (error) {
      logger.warn('githubApi', 'Failed to fetch user forks', error);
      throw error;
    }
  }

  async getOrganizationForks(orgLogin: string, signal?: AbortSignal): Promise<ForkRepo[]> {
    try {
      return await this.getForksFromEndpoint(
        `/orgs/${encodeURIComponent(orgLogin)}/repos?type=forks&sort=updated`,
        signal,
      );
    } catch (error) {
      logger.warn('githubApi', 'Failed to fetch organization forks', { orgLogin, error });
      throw error;
    }
  }

  async syncFork(
    owner: string,
    repo: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<{ hasUpdates: boolean; sourceUpdatedAt: string | null; mergeType?: string }> {
    if (signal?.aborted) {
      throw createAbortError();
    }
    // Use GitHub's merge upstream API to sync the fork with its upstream
    try {
      const result = await this.makeRequest<{ merge_type: string; message?: string }>(
        `/repos/${owner}/${repo}/merge-upstream`,
        {
          method: 'POST',
          body: JSON.stringify({ branch }),
          operationTag: 'fork',
        },
        signal,
      );
      return {
        hasUpdates: result.merge_type !== 'none',
        sourceUpdatedAt: new Date().toISOString(),
        mergeType: result.merge_type,
      };
    } catch (error) {
      if (isAbortError(error, signal)) {
        throw error;
      }
      if (error instanceof Error) {
        const msg = error.message;
        if (msg.includes('404')) throw new Error('NOT_A_FORK');
        if (msg.includes('409')) throw new Error('MERGE_CONFLICT');
        if (msg.includes('422')) {
          return { hasUpdates: false, sourceUpdatedAt: null, mergeType: 'none' };
        }
      }
      throw error;
    }
  }

  // Check a fork's sync status against its upstream parent using GitHub Compare API
  async checkForkSyncNeeded(
    owner: string,
    repo: string,
    branch: string,
    parentFullName?: string,
    signal?: AbortSignal,
    options?: {
      forkArchived?: boolean;
      parentArchived?: boolean;
      parentHtmlUrl?: string;
      parentDefaultBranch?: string;
      upstreamBranch?: string;
      isNonDefaultBranch?: boolean;
    },
  ): Promise<ForkSyncCheckResult> {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    let parentOwner = '';
    let resultParentFullName = parentFullName;
    let resultParentHtmlUrl: string | undefined = options?.parentHtmlUrl;
    let resultParentDefaultBranch: string | undefined = options?.parentDefaultBranch?.trim();
    let forkArchived = Boolean(options?.forkArchived);
    let parentArchived: boolean | undefined = options?.parentArchived;
    let compareParentBranch = options?.upstreamBranch?.trim() || branch;
    let compareAttempted = false;

    try {
      if (parentFullName) {
        parentOwner = parentFullName.split('/')[0];
      } else {
        const repoData = await this.makeRequest<{
          archived?: boolean;
          default_branch?: string;
          parent?: {
            owner: { login: string };
            full_name: string;
            html_url: string;
            default_branch?: string;
            archived?: boolean;
          };
        }>(`/repos/${owner}/${repo}`, { operationTag: 'fork' }, signal);

        if (signal?.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        forkArchived = Boolean(repoData.archived ?? forkArchived);
        if (!repoData.parent) {
          return createDetachedForkResult({ forkArchived });
        }
        parentOwner = repoData.parent.owner.login;
        resultParentFullName = repoData.parent.full_name;
        resultParentHtmlUrl = repoData.parent.html_url;
        resultParentDefaultBranch = repoData.parent.default_branch?.trim();
        parentArchived = Boolean(repoData.parent.archived);
        if (
          !options?.upstreamBranch &&
          resultParentDefaultBranch &&
          branch === (repoData.default_branch?.trim() || branch)
        ) {
          compareParentBranch = resultParentDefaultBranch;
        }
      }

      const encodedBranch = branch
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
      const encodedParentBranch = compareParentBranch
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
      compareAttempted = true;
      const compareData = await this.makeRequest<CompareApiPayload>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(parentOwner)}:${encodedParentBranch}...${encodeURIComponent(owner)}:${encodedBranch}`,
        { operationTag: 'fork', expectedStatuses: [404] },
        signal,
      );

      return classifyCompareResponse(compareData, {
        parentFullName: resultParentFullName,
        parentHtmlUrl: resultParentHtmlUrl,
        parentDefaultBranch: resultParentDefaultBranch,
        forkArchived,
        parentArchived,
      });
    } catch (error) {
      if (
        signal?.aborted ||
        (error instanceof Error && (error.name === 'AbortError' || error.message === 'Aborted'))
      ) {
        throw error;
      }
      const errorStatus = (error as { status?: number } | null)?.status;
      if (compareAttempted && errorStatus === 404 && options?.isNonDefaultBranch) {
        return createUpstreamMissingForkResult({
          parentFullName: resultParentFullName,
          parentHtmlUrl: resultParentHtmlUrl,
          parentDefaultBranch: resultParentDefaultBranch,
          forkArchived,
          parentArchived,
        });
      }
      logger.warn('githubApi', `Failed to check sync status for ${owner}/${repo}`, error);
      const errorReason = error instanceof Error ? error.message : String(error);
      return createFailedForkResult(errorReason, {
        parentFullName: resultParentFullName,
        parentHtmlUrl: resultParentHtmlUrl,
        parentDefaultBranch: resultParentDefaultBranch,
        forkArchived,
        parentArchived,
      });
    }
  }

  async getBranches(owner: string, repo: string): Promise<string[]> {
    try {
      const branches = await this.makeRequest<{ name: string }[]>(
        `/repos/${owner}/${repo}/branches?per_page=100`,
      );
      return branches.map((b) => b.name);
    } catch (error) {
      logger.warn('githubApi', `Failed to fetch branches for ${owner}/${repo}`, error);
      return [];
    }
  }

  async getRepositoryWorkflows(owner: string, repo: string): Promise<WorkflowDefinition[]> {
    try {
      // GET /repos/{owner}/{repo}/actions/workflows lists workflow files (definitions), not runs
      const data = await this.makeRequest<{ workflows: WorkflowDefinition[] }>(
        `/repos/${owner}/${repo}/actions/workflows?per_page=100`,
        { operationTag: 'workflow' },
      );
      return data.workflows || [];
    } catch (error) {
      logger.warn('githubApi', `Failed to fetch workflows for ${owner}/${repo}`, error);
      throw error;
    }
  }

  async triggerWorkflowRun(
    owner: string,
    repo: string,
    workflowPath: string,
    branch: string,
  ): Promise<void> {
    // workflowPath is the file path (e.g. ".github/workflows/ci.yml") — URL-encode it
    const encodedPath = encodeURIComponent(workflowPath);
    await this.makeRequest<void>(
      `/repos/${owner}/${repo}/actions/workflows/${encodedPath}/dispatches`,
      {
        method: 'POST',
        body: JSON.stringify({ ref: branch }),
        operationTag: 'workflow',
      },
    );
  }

  /**
   * Checks whether the active PAT includes the `gist` OAuth scope required
   * to create, read, and update Secret Gists.
   * Fine-grained PATs omit `X-OAuth-Scopes`, returning `status: 'unknown'`.
   */
  async checkGistScope(signal?: AbortSignal): Promise<GistScopeCheckResult> {
    const { headers } = await this.makeRequestWithHeaders<unknown>(
      '/user',
      {
        method: 'GET',
        operationTag: 'gists',
        maxRetries: 0,
      },
      signal,
    );
    const scopes = headers.oauthScopes ?? null;
    const granted = hasGistScope(scopes);
    if (granted === true) {
      return { status: 'granted', scopes };
    }
    if (granted === false) {
      return { status: 'missing', scopes };
    }
    return { status: 'unknown', scopes: null };
  }

  /**
   * Checks whether the active PAT includes the `workflow` OAuth scope required
   * to create, update, or delete files under `.github/workflows/`.
   * Fine-grained PATs omit `X-OAuth-Scopes`, returning `status: 'unknown'`.
   */
  async checkWorkflowScope(signal?: AbortSignal): Promise<WorkflowScopeCheckResult> {
    const { headers } = await this.makeRequestWithHeaders<unknown>(
      '/user',
      {
        method: 'GET',
        operationTag: 'workflow',
        maxRetries: 0,
      },
      signal,
    );
    const scopes = headers.oauthScopes ?? null;
    const granted = hasWorkflowScope(scopes);
    if (granted === true) {
      return { status: 'granted', scopes };
    }
    if (granted === false) {
      return { status: 'missing', scopes };
    }
    return { status: 'unknown', scopes: null };
  }

  /**
   * Reads a workflow file from a repository via GitHub Contents API.
   * Returns `{ exists: false }` on HTTP 404 instead of throwing.
   */
  async getWorkflowFileContent(
    owner: string,
    repo: string,
    path: string = MANAGED_FORK_SYNC_WORKFLOW_PATH,
    ref?: string,
    signal?: AbortSignal,
  ): Promise<GitHubWorkflowFileSnapshot> {
    const normalizedPath = path.trim();
    const query = ref && ref.trim() ? `?ref=${encodeURIComponent(ref.trim())}` : '';
    try {
      const response = await this.makeRequest<GitHubContentResponse>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${this.encodeContentPath(normalizedPath)}${query}`,
        {
          operationTag: 'workflow',
          expectedStatuses: [404],
          maxRetries: 0,
        },
        signal,
      );
      return {
        exists: true,
        path: response.path || normalizedPath,
        sha: typeof response.sha === 'string' && response.sha ? response.sha : null,
        content: this.decodeContentResponse(response),
        htmlUrl: typeof response.html_url === 'string' ? response.html_url : null,
      };
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'status' in error
          ? (error as { status?: number }).status
          : undefined;
      if (status === 404) {
        return {
          exists: false,
          path: normalizedPath,
          sha: null,
          content: null,
          htmlUrl: null,
        };
      }
      throw error;
    }
  }

  /**
   * Creates or updates the managed cloud sync workflow file via GitHub Contents API (PUT).
   * Strictly restricted to `.github/workflows/gsm-sync-upstream.yml`.
   */
  async upsertWorkflowFile(
    owner: string,
    repo: string,
    path: string,
    params: {
      content: string;
      message: string;
      branch?: string;
      sha?: string;
    },
    signal?: AbortSignal,
  ): Promise<GitHubWorkflowWriteResult> {
    const normalizedPath = path.trim();
    if (normalizedPath !== MANAGED_FORK_SYNC_WORKFLOW_PATH) {
      throw new Error(
        `Refusing to write non-managed workflow path: ${normalizedPath}. Only ${MANAGED_FORK_SYNC_WORKFLOW_PATH} is permitted.`,
      );
    }
    const payload: Record<string, string> = {
      message: params.message,
      content: this.encodeContentToBase64(params.content),
    };
    if (params.branch && params.branch.trim()) {
      payload.branch = params.branch.trim();
    }
    if (params.sha && params.sha.trim()) {
      payload.sha = params.sha.trim();
    }

    const response = await this.makeRequest<{
      content?: { path?: string; sha?: string; html_url?: string };
      commit?: { sha?: string };
    }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${this.encodeContentPath(normalizedPath)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
        operationTag: 'workflow',
        maxRetries: 0,
      },
      signal,
    );

    return {
      path: response.content?.path || normalizedPath,
      sha: response.content?.sha || params.sha || '',
      htmlUrl: response.content?.html_url || null,
      commitSha: response.commit?.sha || null,
    };
  }

  /**
   * Deletes the managed cloud sync workflow file via GitHub Contents API (DELETE).
   * Strictly restricted to `.github/workflows/gsm-sync-upstream.yml`.
   */
  async deleteWorkflowFile(
    owner: string,
    repo: string,
    path: string,
    params: {
      sha: string;
      message: string;
      branch?: string;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    const normalizedPath = path.trim();
    if (normalizedPath !== MANAGED_FORK_SYNC_WORKFLOW_PATH) {
      throw new Error(
        `Refusing to delete non-managed workflow path: ${normalizedPath}. Only ${MANAGED_FORK_SYNC_WORKFLOW_PATH} is permitted.`,
      );
    }
    const payload: Record<string, string> = {
      message: params.message,
      sha: params.sha,
    };
    if (params.branch && params.branch.trim()) {
      payload.branch = params.branch.trim();
    }

    await this.makeRequest<unknown>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${this.encodeContentPath(normalizedPath)}`,
      {
        method: 'DELETE',
        body: JSON.stringify(payload),
        operationTag: 'workflow',
        maxRetries: 0,
      },
      signal,
    );
  }

  /**
   * Finds an existing open cross-repository sync PR from upstream parent into the fork.
   */
  async findOpenSyncPullRequest(
    owner: string,
    repo: string,
    parentOwner: string,
    parentBranch: string,
    forkBranch: string,
    signal?: AbortSignal,
  ): Promise<GitHubSyncPullRequestSummary | null> {
    const head = encodeURIComponent(`${parentOwner}:${parentBranch}`);
    const base = encodeURIComponent(forkBranch);
    const pulls = await this.makeRequest<GitHubSyncPullRequestSummary[] | null>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&head=${head}&base=${base}`,
      { operationTag: 'fork' },
      signal,
    );
    if (!Array.isArray(pulls) || pulls.length === 0) return null;
    return pulls[0];
  }

  /**
   * Creates a cross-repository sync PR from upstream parent branch into the fork branch.
   * Handles 422 (already exists / no diff) and 403 (missing `repo` scope).
   */
  async createSyncPullRequest(
    owner: string,
    repo: string,
    params: {
      title: string;
      body?: string;
      head: string;
      base: string;
    },
    signal?: AbortSignal,
  ): Promise<GitHubSyncPullRequestSummary> {
    try {
      return await this.makeRequest<GitHubSyncPullRequestSummary>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: params.title,
            body: params.body || '',
            head: params.head,
            base: params.base,
          }),
          operationTag: 'fork',
        },
        signal,
      );
    } catch (error) {
      if (error instanceof GitHubTokenPermissionError) {
        throw new GitHubRepositoryPermissionError('repo', error.message, 403);
      }
      if (error instanceof Error) {
        if (error.message.includes('403')) {
          throw new GitHubRepositoryPermissionError('repo', error.message, 403);
        }
        if (error.message.includes('422')) {
          throw new Error('SYNC_PR_UNPROCESSABLE');
        }
      }
      throw error;
    }
  }

  /**
   * Queries recent pull requests authored by the authenticated viewer via GraphQL
   * (`viewer.pullRequests`) and filters client-side for upstream contribution PRs
   * originating from `ownerForks` into their corresponding upstream parent/source repo.
   * Deliberately uses `/graphql` rather than `/search/issues` to avoid Search API rate limits.
   */
  async graphqlFetchViewerUpstreamPullRequests(
    ownerForks: ForkRepo[],
    options: {
      signal?: AbortSignal;
      first?: number;
      maxPages?: number;
    } = {},
  ): Promise<UpstreamContributionPrMap> {
    if (!Array.isArray(ownerForks) || ownerForks.length === 0) {
      return {};
    }

    const forkLookup = new Map<string, { fork: ForkRepo; upstreamNames: Set<string> }>();
    for (const fork of ownerForks) {
      if (!fork.fork || !fork.full_name) continue;
      const upstreamNames = new Set<string>();
      if (fork.parent?.full_name) upstreamNames.add(fork.parent.full_name.toLowerCase());
      if (fork.source?.full_name) upstreamNames.add(fork.source.full_name.toLowerCase());
      if (upstreamNames.size === 0) continue;
      forkLookup.set(fork.full_name.toLowerCase(), { fork, upstreamNames });
    }
    if (forkLookup.size === 0) {
      return {};
    }

    const first = Math.min(100, Math.max(1, options.first ?? 50));
    const maxPages = Math.min(5, Math.max(1, options.maxPages ?? 3));
    const query = `query ViewerUpstreamPullRequests($first: Int!, $after: String) {
  viewer {
    pullRequests(first: $first, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        number
        title
        url
        state
        isDraft
        reviewDecision
        headRefName
        baseRefName
        mergedAt
        updatedAt
        headRef {
          name
        }
        headRepository {
          nameWithOwner
        }
        baseRepository {
          nameWithOwner
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                state
              }
            }
          }
        }
      }
    }
  }
}`;

    const VALID_STATES = new Set<UpstreamContributionPrState>(['OPEN', 'MERGED', 'CLOSED']);
    const VALID_REVIEWS = new Set<Exclude<UpstreamContributionPrReviewDecision, null>>([
      'APPROVED',
      'CHANGES_REQUESTED',
      'REVIEW_REQUIRED',
    ]);
    const VALID_CI = new Set<Exclude<UpstreamContributionPrCiStatus, null>>([
      'SUCCESS',
      'FAILURE',
      'PENDING',
      'ERROR',
      'EXPECTED',
    ]);

    const grouped: UpstreamContributionPrMap = {};
    const seenPrKeys = new Set<string>();
    let afterCursor: string | null = null;

    for (let page = 0; page < maxPages; page += 1) {
      if (options.signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }

      const variables: { first: number; after?: string } = { first };
      if (afterCursor) {
        variables.after = afterCursor;
      }

      const response = await this.makeRequest<{
        data?: {
          viewer?: {
            pullRequests?: {
              pageInfo?: {
                hasNextPage?: boolean;
                endCursor?: string | null;
              } | null;
              nodes?: Array<Record<string, unknown> | null>;
            } | null;
          } | null;
        } | null;
        errors?: Array<{ message?: string }>;
      }>(
        '/graphql',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, variables }),
          operationTag: 'fork-upstream-pr-graphql',
        },
        options.signal,
      );

      const pullRequestsConnection = response?.data?.viewer?.pullRequests;
      const nodes = pullRequestsConnection?.nodes;
      if (!Array.isArray(nodes)) {
        if (page === 0) {
          if (Array.isArray(response?.errors) && response.errors.length > 0) {
            const message = response.errors
              .map((e) => e.message ?? '')
              .filter(Boolean)
              .join('; ');
            throw new Error(message || 'GraphQL viewer.pullRequests returned empty data');
          }
          return {};
        }
        break;
      }

      for (const rawNode of nodes) {
        if (!rawNode || typeof rawNode !== 'object') continue;
        const headRepo = rawNode.headRepository as { nameWithOwner?: unknown } | null | undefined;
        const baseRepo = rawNode.baseRepository as { nameWithOwner?: unknown } | null | undefined;
        const headRepoFullName =
          typeof headRepo?.nameWithOwner === 'string' ? headRepo.nameWithOwner.trim() : '';
        const baseRepoFullName =
          typeof baseRepo?.nameWithOwner === 'string' ? baseRepo.nameWithOwner.trim() : '';
        if (!headRepoFullName || !baseRepoFullName) continue;

        const headKey = headRepoFullName.toLowerCase();
        const baseKey = baseRepoFullName.toLowerCase();
        if (headKey === baseKey) continue;

        const matched = forkLookup.get(headKey);
        if (!matched || !matched.upstreamNames.has(baseKey)) continue;

        const rawState = typeof rawNode.state === 'string' ? rawNode.state.toUpperCase() : '';
        if (!VALID_STATES.has(rawState as UpstreamContributionPrState)) continue;

        const number =
          typeof rawNode.number === 'number' && Number.isFinite(rawNode.number)
            ? rawNode.number
            : 0;
        const title = typeof rawNode.title === 'string' ? rawNode.title : '';
        const url = typeof rawNode.url === 'string' ? rawNode.url : '';
        const headRefName = typeof rawNode.headRefName === 'string' ? rawNode.headRefName : '';
        const baseRefName = typeof rawNode.baseRefName === 'string' ? rawNode.baseRefName : '';
        if (!number || !url || !headRefName) continue;

        const dedupeKey = `${baseKey}#${number}`;
        if (seenPrKeys.has(dedupeKey)) continue;
        seenPrKeys.add(dedupeKey);

        const rawReview =
          typeof rawNode.reviewDecision === 'string' ? rawNode.reviewDecision.toUpperCase() : '';
        const reviewDecision: UpstreamContributionPrReviewDecision = VALID_REVIEWS.has(
          rawReview as Exclude<UpstreamContributionPrReviewDecision, null>,
        )
          ? (rawReview as UpstreamContributionPrReviewDecision)
          : null;

        const commitsObj = rawNode.commits as
          | {
              nodes?: Array<{
                commit?: { statusCheckRollup?: { state?: unknown } | null } | null;
              } | null>;
            }
          | null
          | undefined;
        const rawCi = commitsObj?.nodes?.[0]?.commit?.statusCheckRollup?.state;
        const upperCi = typeof rawCi === 'string' ? rawCi.toUpperCase() : '';
        const ciStatus: UpstreamContributionPrCiStatus = VALID_CI.has(
          upperCi as Exclude<UpstreamContributionPrCiStatus, null>,
        )
          ? (upperCi as UpstreamContributionPrCiStatus)
          : null;

        const headRef = rawNode.headRef as { name?: unknown } | null | undefined;
        const headBranchExists =
          typeof headRef?.name === 'string' && headRef.name.trim().length > 0;

        const pr: UpstreamContributionPr = {
          number,
          title,
          url,
          state: rawState as UpstreamContributionPrState,
          isDraft: Boolean(rawNode.isDraft),
          reviewDecision,
          ciStatus,
          headRefName,
          baseRefName,
          headRepoFullName,
          baseRepoFullName,
          mergedAt: typeof rawNode.mergedAt === 'string' ? rawNode.mergedAt : null,
          updatedAt: typeof rawNode.updatedAt === 'string' ? rawNode.updatedAt : '',
          headBranchExists,
        };

        const forkId = matched.fork.id;
        if (!grouped[forkId]) grouped[forkId] = [];
        grouped[forkId].push(pr);
      }

      const pageInfo = pullRequestsConnection?.pageInfo;
      const nextCursor =
        typeof pageInfo?.endCursor === 'string' && pageInfo.endCursor.trim().length > 0
          ? pageInfo.endCursor.trim()
          : null;
      if (!pageInfo?.hasNextPage || !nextCursor) {
        break;
      }
      afterCursor = nextCursor;
    }

    return grouped;
  }

  /**
   * Deletes a non-default branch ref (`DELETE /repos/{owner}/{repo}/git/refs/heads/{branch}`).
   * Refuses to delete the repository's default branch. Treats 404/422 as idempotent success.
   */
  async deleteBranchRef(
    owner: string,
    repo: string,
    branch: string,
    options: {
      defaultBranch: string;
      signal?: AbortSignal;
    },
  ): Promise<{ deleted: boolean; alreadyDeleted?: boolean }> {
    const trimmedBranch = (branch || '').trim();
    const trimmedDefault = (options.defaultBranch || '').trim();
    // Fail closed: without a known default branch we cannot prove this is not it.
    if (!trimmedBranch || !trimmedDefault || trimmedBranch === trimmedDefault) {
      throw new Error('CANNOT_DELETE_DEFAULT_BRANCH');
    }

    const encodedRefPath = trimmedBranch
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');

    try {
      await this.makeRequest<void>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodedRefPath}`,
        {
          method: 'DELETE',
          operationTag: 'fork',
        },
        options.signal,
      );
      return { deleted: true };
    } catch (error) {
      if (error instanceof GitHubTokenPermissionError) {
        throw new GitHubRepositoryPermissionError('repo', error.message, 403);
      }
      if (error instanceof Error) {
        const msg = error.message;
        if (/\b404\b|\b422\b|Reference does not exist|Not Found/i.test(msg)) {
          return { deleted: true, alreadyDeleted: true };
        }
        if (/\b403\b/.test(msg)) {
          throw new GitHubRepositoryPermissionError('repo', msg, 403);
        }
      }
      throw error;
    }
  }

  /**
   * Archives a repository (`PATCH /repos/{owner}/{repo}` with `{ archived: true }`).
   */
  async archiveRepository(owner: string, repo: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.makeRequest<unknown>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archived: true }),
          operationTag: 'fork',
        },
        signal,
      );
    } catch (error) {
      if (error instanceof GitHubTokenPermissionError) {
        throw new GitHubRepositoryPermissionError('repo', error.message, 403);
      }
      if (error instanceof Error && error.message.includes('403')) {
        throw new GitHubRepositoryPermissionError('repo', error.message, 403);
      }
      throw error;
    }
  }

  /**
   * Deletes a repository (`DELETE /repos/{owner}/{repo}`).
   * Throws a structured `GitHubRepositoryPermissionError('delete_repo')` on 403.
   */
  async deleteRepository(owner: string, repo: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.makeRequest<void>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        {
          method: 'DELETE',
          operationTag: 'fork',
        },
        signal,
      );
    } catch (error) {
      if (error instanceof GitHubTokenPermissionError) {
        throw new GitHubRepositoryPermissionError('delete_repo', error.message, 403);
      }
      if (error instanceof Error && error.message.includes('403')) {
        throw new GitHubRepositoryPermissionError('delete_repo', error.message, 403);
      }
      throw error;
    }
  }

  /**
   * Fetches repository community profile (`GET /repos/{owner}/{repo}/community/profile`).
   * Returns objective presence flags for README, Security Policy, and Docs/Contributing.
   */
  async getRepositoryCommunityProfile(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<{ hasReadme?: boolean; hasSecurityPolicy?: boolean; hasDocs?: boolean }> {
    const data = await this.makeRequest<{
      documentation?: string | null;
      files?: {
        readme?: unknown;
        contributing?: unknown;
        code_of_conduct?: unknown;
        security?: unknown;
      };
    }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/community/profile`,
      { method: 'GET' },
      signal,
    );
    const files = data?.files ?? {};
    return {
      hasReadme: Boolean(files.readme),
      hasSecurityPolicy: Boolean(files.security),
      hasDocs: Boolean(data?.documentation) || Boolean(files.contributing),
    };
  }

  /**
   * Fetches published public security advisories (`GET /repos/{owner}/{repo}/security-advisories`).
   * Returns `null` when unavailable (e.g. 404/403), unless `options.throwOnError` is true.
   */
  async getRepositorySecurityAdvisories(
    owner: string,
    repo: string,
    signal?: AbortSignal,
    options?: { throwOnError?: boolean },
  ): Promise<RepositorySecurityAdvisory[] | null> {
    try {
      const data = await this.makeRequest<
        Array<{
          ghsa_id?: string;
          cve_id?: string | null;
          severity?: string;
          summary?: string;
          published_at?: string | null;
          html_url?: string;
        }>
      >(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/security-advisories?per_page=20`,
        { method: 'GET' },
        signal,
      );
      if (!Array.isArray(data)) return null;
      const normalizeSeverity = (raw?: string): SecurityAdvisorySeverity => {
        const lower = (raw ?? '').toLowerCase();
        if (lower === 'critical' || lower === 'high' || lower === 'medium' || lower === 'low') {
          return lower;
        }
        return 'unknown';
      };
      return data
        .filter((item) => typeof item?.ghsa_id === 'string' && item.ghsa_id.trim() !== '')
        .map((item) => ({
          ghsaId: item.ghsa_id!.trim(),
          cveId: typeof item.cve_id === 'string' && item.cve_id.trim() ? item.cve_id.trim() : null,
          severity: normalizeSeverity(item.severity),
          summary: typeof item.summary === 'string' ? item.summary.trim() : '',
          publishedAt: typeof item.published_at === 'string' ? item.published_at : null,
          htmlUrl:
            typeof item.html_url === 'string' && item.html_url
              ? item.html_url
              : `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/security/advisories/${encodeURIComponent(item.ghsa_id!)}`,
        }));
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (options?.throwOnError && !this.isSecurityAdvisoryUnavailableError(error)) {
        throw error;
      }
      return null;
    }
  }

  private isSecurityAdvisoryUnavailableError(error: unknown): boolean {
    if (isAbortError(error) || isGitHubRateLimitError(error)) return false;
    if (
      error instanceof GitHubTokenPermissionError ||
      error instanceof GitHubArchivedRepositoryError
    ) {
      return true;
    }
    const status =
      typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status?: unknown }).status)
        : undefined;
    const msg = error instanceof Error ? error.message : String(error ?? '');
    const githubMessage =
      typeof error === 'object' && error !== null && 'githubMessage' in error
        ? String((error as { githubMessage?: unknown }).githubMessage ?? '')
        : '';
    const combined = githubMessage ? `${msg} ${githubMessage}` : msg;
    if (msg === GITHUB_TOKEN_INVALID_ERROR || msg === BACKEND_PROXY_UNAUTHORIZED_ERROR) {
      return false;
    }
    if (status === 404) return true;
    if (
      status === 403 &&
      !/rate limit|abuse|bad credentials|token.*(invalid|expired)|unauthorized|无效或已过期/i.test(
        combined,
      )
    ) {
      return true;
    }
    return false;
  }

  /**
   * Fetches 52-week weekly commit counts (`GET /repos/{owner}/{repo}/stats/commit_activity`).
   * Retries once after a short delay when GitHub returns HTTP 202 (statistics computing).
   */
  async getRepositoryCommitActivity(
    owner: string,
    repo: string,
    signal?: AbortSignal,
    retryDelayMs = 1500,
    options?: { throwOnError?: boolean },
  ): Promise<{ weeks: number[] | null; status: CommitActivity52wStatus }> {
    const endpoint = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/stats/commit_activity`;
    const attempt = async (): Promise<{
      weeks: number[] | null;
      status: CommitActivity52wStatus;
    }> => {
      const { data, headers } = await this.makeRequestWithHeaders<Array<{ total?: number }> | null>(
        endpoint,
        { method: 'GET' },
        signal,
      );
      if (headers.status === 202 || !Array.isArray(data)) {
        return { weeks: null, status: 'computing' };
      }
      const weeks = data.map((bucket) =>
        typeof bucket?.total === 'number' && Number.isFinite(bucket.total) && bucket.total >= 0
          ? Math.floor(bucket.total)
          : 0,
      );
      return { weeks, status: 'ready' };
    };

    try {
      const first = await attempt();
      if (first.status !== 'computing') return first;

      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(createAbortError());
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, retryDelayMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(createAbortError());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });

      return await attempt();
    } catch (error) {
      if (isAbortError(error) || options?.throwOnError) throw error;
      return { weeks: null, status: 'unavailable' };
    }
  }

  /**
   * On-demand enrichment orchestrator for RepositoryHealthPanel.
   * All sub-requests are best-effort and isolated via Promise.allSettled so partial failures
   * leave only those specific facts undefined ("Unknown").
   * Throws when all attempted sub-requests fail or a global auth/rate-limit failure occurs
   * with no valid data retrieved, avoiding fabricated `fetchedAt` timestamps.
   */
  async getRepositoryHealthEnrichment(
    owner: string,
    repo: string,
    options?: {
      defaultBranch?: string;
      signal?: AbortSignal;
      includeBase?: boolean;
      includeAdvisories?: boolean;
      commitActivityRetryDelayMs?: number;
    },
  ): Promise<RepositoryHealthEnrichment> {
    const signal = options?.signal;
    const includeBase = options?.includeBase ?? true;
    const includeAdvisories = options?.includeAdvisories ?? true;
    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);

    const parseLastPageCount = (linkHeader: string | null, itemCount: number): number => {
      if (linkHeader) {
        const match = linkHeader.match(/[?&]page=(\d+)>;\s*rel="last"/);
        if (match) {
          const parsed = Number.parseInt(match[1], 10);
          if (Number.isFinite(parsed) && parsed >= 0) return parsed;
        }
      }
      return itemCount;
    };

    const isFatalGlobalError = (error: unknown): boolean => {
      if (isGitHubRateLimitError(error)) return true;
      const status =
        typeof error === 'object' && error !== null && 'status' in error
          ? Number((error as { status?: unknown }).status)
          : undefined;
      if (status === 401 || status === 429) return true;
      const msg = error instanceof Error ? error.message : String(error ?? '');
      const githubMessage =
        typeof error === 'object' && error !== null && 'githubMessage' in error
          ? String((error as { githubMessage?: unknown }).githubMessage ?? '')
          : '';
      const combined = githubMessage ? `${msg} ${githubMessage}` : msg;
      if (msg === GITHUB_TOKEN_INVALID_ERROR || msg === BACKEND_PROXY_UNAUTHORIZED_ERROR) {
        return true;
      }
      if (status === 403 && /rate limit|abuse|bad credentials/i.test(combined)) return true;
      return /\b(401|429)\b|bad credentials|rate limit exceeded|secondary rate limit|token.*(invalid|expired)|unauthorized|无效或已过期/i.test(
        combined,
      );
    };

    const result: RepositoryHealthEnrichment = {};

    let attemptedCount = 0;
    let succeededCount = 0;
    let hasMeaningfulData = false;
    let firstError: unknown = null;
    let fatalError: unknown = null;

    const recordError = (error: unknown) => {
      if (isAbortError(error)) return;
      if (firstError === null) firstError = error;
      if (fatalError === null && isFatalGlobalError(error)) {
        fatalError = error;
      }
    };

    const tasks: Promise<void>[] = [];

    if (includeBase) {
      attemptedCount += 1;
      tasks.push(
        this.getRepositoryCommunityProfile(owner, repo, signal)
          .then((profile) => {
            succeededCount += 1;
            hasMeaningfulData = true;
            if (profile.hasReadme !== undefined) result.hasReadme = profile.hasReadme;
            if (profile.hasSecurityPolicy !== undefined) {
              result.hasSecurityPolicy = profile.hasSecurityPolicy;
            }
            if (profile.hasDocs !== undefined) result.hasDocs = profile.hasDocs;
          })
          .catch((error) => {
            recordError(error);
          }),
      );

      attemptedCount += 1;
      tasks.push(
        this.getRepositoryCommitActivity(owner, repo, signal, options?.commitActivityRetryDelayMs, {
          throwOnError: true,
        })
          .then(({ weeks, status }) => {
            result.commitActivity52w = weeks;
            result.commitActivityStatus = status;
            if (status === 'ready') {
              succeededCount += 1;
              hasMeaningfulData = true;
            }
            if (Array.isArray(weeks) && weeks.length > 0) {
              const last4 = weeks.slice(-4);
              result.recentCommitCount = last4.reduce((sum, n) => sum + n, 0);
            }
          })
          .catch((error) => {
            recordError(error);
            result.commitActivity52w = null;
            result.commitActivityStatus = 'unavailable';
          }),
      );

      const branchQuery = options?.defaultBranch
        ? `&sha=${encodeURIComponent(options.defaultBranch)}`
        : '';
      attemptedCount += 1;
      tasks.push(
        this.makeRequest<
          Array<{ commit?: { committer?: { date?: string }; author?: { date?: string } } }>
        >(
          `/repos/${encodedOwner}/${encodedRepo}/commits?per_page=1${branchQuery}`,
          { method: 'GET' },
          signal,
        )
          .then((commits) => {
            succeededCount += 1;
            hasMeaningfulData = true;
            if (Array.isArray(commits) && commits.length > 0) {
              const latest = commits[0];
              result.latestCommitAt =
                latest?.commit?.committer?.date ?? latest?.commit?.author?.date ?? null;
            } else if (Array.isArray(commits)) {
              result.latestCommitAt = null;
            }
          })
          .catch((error) => {
            recordError(error);
          }),
      );

      attemptedCount += 1;
      tasks.push(
        this.makeRequestWithHeaders<unknown[]>(
          `/repos/${encodedOwner}/${encodedRepo}/contributors?per_page=1&anon=1`,
          { method: 'GET' },
          signal,
        )
          .then(({ data, headers }) => {
            succeededCount += 1;
            hasMeaningfulData = true;
            const count = Array.isArray(data) ? data.length : 0;
            result.contributors = parseLastPageCount(headers.link, count);
          })
          .catch((error) => {
            recordError(error);
          }),
      );

      attemptedCount += 1;
      tasks.push(
        this.makeRequest<{ total_count?: number }>(
          `/repos/${encodedOwner}/${encodedRepo}/actions/workflows?per_page=1`,
          { method: 'GET' },
          signal,
        )
          .then((workflows) => {
            succeededCount += 1;
            hasMeaningfulData = true;
            if (typeof workflows?.total_count === 'number') {
              result.hasCI = workflows.total_count > 0;
            }
          })
          .catch((error) => {
            recordError(error);
          }),
      );

      attemptedCount += 1;
      tasks.push(
        this.makeRequest<{ total_count?: number }>(
          `/search/issues?q=${encodeURIComponent(`repo:${owner}/${repo} is:issue is:closed`)}&per_page=1`,
          { method: 'GET' },
          signal,
        )
          .then((searchData) => {
            succeededCount += 1;
            hasMeaningfulData = true;
            if (typeof searchData?.total_count === 'number') {
              result.closedIssues = searchData.total_count;
            }
          })
          .catch((error) => {
            recordError(error);
          }),
      );
    }

    if (includeAdvisories) {
      attemptedCount += 1;
      tasks.push(
        this.getRepositorySecurityAdvisories(owner, repo, signal, { throwOnError: true })
          .then((advisories) => {
            if (advisories !== null || !includeBase) {
              succeededCount += 1;
            }
            if (advisories !== null) {
              hasMeaningfulData = true;
            }
            result.securityAdvisories = advisories;
          })
          .catch((error) => {
            recordError(error);
          }),
      );
    }

    await Promise.allSettled(tasks);

    if (signal?.aborted) {
      throw createAbortError();
    }

    if (
      attemptedCount > 0 &&
      (succeededCount === 0 || (fatalError !== null && !hasMeaningfulData))
    ) {
      throw fatalError ?? firstError ?? new Error('Failed to fetch repository health enrichment');
    }

    result.fetchedAt = new Date().toISOString();
    return result;
  }

  getRateLimitSnapshot(): AheadForkRateLimitInfo {
    return {
      remaining: this.rateLimitRemaining,
      limit: null,
      resetAt: this.rateLimitReset !== null ? this.rateLimitReset * 1000 : null,
    };
  }

  private mapRawAheadForkRepo(raw: Record<string, unknown>): AheadForkRepoSummary {
    const ownerRaw = (raw.owner ?? {}) as Record<string, unknown>;
    const licenseRaw = raw.license as { spdx_id?: string | null; key?: string | null } | null;
    const rawSpdx = licenseRaw?.spdx_id;
    const license =
      typeof rawSpdx === 'string' && rawSpdx && rawSpdx !== 'NOASSERTION' ? rawSpdx : null;
    const forksCount =
      typeof raw.forks_count === 'number'
        ? raw.forks_count
        : typeof raw.forks === 'number'
          ? raw.forks
          : 0;
    return {
      id: Number(raw.id ?? 0),
      name: String(raw.name ?? ''),
      full_name: String(raw.full_name ?? ''),
      description: typeof raw.description === 'string' ? raw.description : null,
      html_url: String(raw.html_url ?? ''),
      stargazers_count: Number(raw.stargazers_count ?? 0),
      forks_count: forksCount,
      forks: forksCount,
      language: typeof raw.language === 'string' ? raw.language : null,
      created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
      pushed_at: typeof raw.pushed_at === 'string' ? raw.pushed_at : '',
      default_branch:
        typeof raw.default_branch === 'string' && raw.default_branch.trim()
          ? raw.default_branch.trim()
          : 'main',
      archived: Boolean(raw.archived),
      fork: Boolean(raw.fork),
      owner: {
        login: String(ownerRaw.login ?? ''),
        avatar_url: String(ownerRaw.avatar_url ?? ''),
      },
      topics: Array.isArray(raw.topics)
        ? raw.topics.filter((topic): topic is string => typeof topic === 'string')
        : [],
      license,
      open_issues_count:
        typeof raw.open_issues_count === 'number' ? raw.open_issues_count : undefined,
    };
  }

  async getRepositoryWithUpstream(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<{ context: AheadForkUpstreamContext; rateLimit: AheadForkRateLimitInfo }> {
    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);
    const { data, headers } = await this.makeRequestWithHeaders<Record<string, unknown>>(
      `/repos/${encodedOwner}/${encodedRepo}`,
      { operationTag: 'ahead-fork-explorer' },
      signal,
    );
    const currentRepo = this.mapRawAheadForkRepo(data);
    const parent =
      data.parent && typeof data.parent === 'object'
        ? this.mapRawAheadForkRepo(data.parent as Record<string, unknown>)
        : null;
    const source =
      data.source && typeof data.source === 'object'
        ? this.mapRawAheadForkRepo(data.source as Record<string, unknown>)
        : null;
    return {
      context: { currentRepo, parent, source },
      rateLimit: {
        remaining: headers.rateLimitRemaining ?? this.rateLimitRemaining,
        limit: null,
        resetAt: this.rateLimitReset !== null ? this.rateLimitReset * 1000 : null,
      },
    };
  }

  async getRepositoryForksPage(
    owner: string,
    repo: string,
    options: { sort?: 'stargazers' | 'newest'; perPage?: number; page?: number } = {},
    signal?: AbortSignal,
  ): Promise<{ forks: AheadForkRepoSummary[]; rateLimit: AheadForkRateLimitInfo }> {
    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);
    const sort = options.sort ?? 'stargazers';
    const perPage = Math.max(1, Math.min(100, options.perPage ?? 50));
    const page = Math.max(1, options.page ?? 1);
    const { data, headers } = await this.makeRequestWithHeaders<Array<Record<string, unknown>>>(
      `/repos/${encodedOwner}/${encodedRepo}/forks?sort=${encodeURIComponent(sort)}&per_page=${perPage}&page=${page}`,
      { operationTag: 'ahead-fork-explorer' },
      signal,
    );
    const forks = Array.isArray(data) ? data.map((item) => this.mapRawAheadForkRepo(item)) : [];
    return {
      forks,
      rateLimit: {
        remaining: headers.rateLimitRemaining ?? this.rateLimitRemaining,
        limit: null,
        resetAt: this.rateLimitReset !== null ? this.rateLimitReset * 1000 : null,
      },
    };
  }

  async compareRepositoryRefs(
    owner: string,
    repo: string,
    baseRef: string,
    headRef: string,
    signal?: AbortSignal,
  ): Promise<{
    status: string;
    aheadBy: number;
    behindBy: number;
    totalCommits: number;
    htmlUrl: string;
    headSha: string;
    baseSha: string;
    commitsTruncated: boolean;
    mergeBaseCommit: { sha: string; date: string | null } | null;
    commits: AheadForkCommitItem[];
    rateLimit: AheadForkRateLimitInfo;
  }> {
    const encodeRef = (ref: string): string => {
      const colonIndex = ref.indexOf(':');
      if (colonIndex >= 0) {
        const refOwner = ref.slice(0, colonIndex);
        const refBranch = ref.slice(colonIndex + 1);
        const encodedBranch = refBranch
          .split('/')
          .map((segment) => encodeURIComponent(segment))
          .join('/');
        return `${encodeURIComponent(refOwner)}:${encodedBranch}`;
      }
      return ref
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
    };

    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);
    const { data, headers } = await this.makeRequestWithHeaders<{
      status?: string;
      ahead_by?: number;
      behind_by?: number;
      total_commits?: number;
      html_url?: string;
      head_commit?: {
        sha?: string;
      };
      base_commit?: {
        sha?: string;
        commit?: { author?: { date?: string }; committer?: { date?: string } };
      };
      merge_base_commit?: {
        sha?: string;
        commit?: { author?: { date?: string }; committer?: { date?: string } };
      };
      commits?: Array<{
        sha?: string;
        html_url?: string;
        commit?: {
          message?: string;
          author?: { name?: string; date?: string };
          committer?: { name?: string; date?: string };
        };
      }>;
    }>(
      `/repos/${encodedOwner}/${encodedRepo}/compare/${encodeRef(baseRef)}...${encodeRef(headRef)}`,
      { operationTag: 'ahead-fork-explorer', expectedStatuses: [404] },
      signal,
    );

    const rawCommits = Array.isArray(data.commits) ? data.commits : [];
    const commits: AheadForkCommitItem[] = rawCommits
      .filter((c): c is NonNullable<typeof c> => Boolean(c && typeof c.sha === 'string'))
      .map((c) => {
        const message = c.commit?.message ?? '';
        const firstLine = message.split('\n')[0]?.trim() || '';
        return {
          sha: c.sha ?? '',
          shortSha: (c.sha ?? '').slice(0, 7),
          message,
          firstLine,
          authorName: c.commit?.author?.name ?? c.commit?.committer?.name ?? '',
          date: c.commit?.author?.date ?? c.commit?.committer?.date ?? '',
          htmlUrl: c.html_url ?? '',
        };
      });

    const aheadBy = typeof data.ahead_by === 'number' ? data.ahead_by : 0;
    const mergeBaseSha = data.merge_base_commit?.sha ?? data.base_commit?.sha ?? '';
    const mergeBaseDate =
      data.merge_base_commit?.commit?.committer?.date ??
      data.merge_base_commit?.commit?.author?.date ??
      data.base_commit?.commit?.committer?.date ??
      data.base_commit?.commit?.author?.date ??
      null;
    const explicitHeadSha =
      typeof data.head_commit?.sha === 'string' ? data.head_commit.sha.trim() : '';
    const commitsTruncated = !explicitHeadSha && aheadBy > commits.length;
    const headSha =
      explicitHeadSha || (commits.length > 0 ? commits[commits.length - 1].sha : mergeBaseSha);
    const baseSha = data.base_commit?.sha ?? mergeBaseSha;

    return {
      status: typeof data.status === 'string' ? data.status : 'unknown',
      aheadBy,
      behindBy: typeof data.behind_by === 'number' ? data.behind_by : 0,
      totalCommits: typeof data.total_commits === 'number' ? data.total_commits : commits.length,
      htmlUrl: typeof data.html_url === 'string' ? data.html_url : '',
      headSha,
      baseSha,
      commitsTruncated,
      mergeBaseCommit: mergeBaseSha ? { sha: mergeBaseSha, date: mergeBaseDate } : null,
      commits,
      rateLimit: {
        remaining: headers.rateLimitRemaining ?? this.rateLimitRemaining,
        limit: null,
        resetAt: this.rateLimitReset !== null ? this.rateLimitReset * 1000 : null,
      },
    };
  }

  async getRepositoryTags(
    owner: string,
    repo: string,
    perPage: number = 30,
    signal?: AbortSignal,
  ): Promise<Map<string, string>> {
    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);
    const safePerPage = Math.max(1, Math.min(100, perPage));
    const data = await this.makeRequest<Array<{ name?: string; commit?: { sha?: string } }>>(
      `/repos/${encodedOwner}/${encodedRepo}/tags?per_page=${safePerPage}`,
      { operationTag: 'ahead-fork-explorer' },
      signal,
    );
    const map = new Map<string, string>();
    if (Array.isArray(data)) {
      for (const tag of data) {
        const sha = tag?.commit?.sha?.trim();
        const name = tag?.name?.trim();
        if (sha && name && !map.has(sha)) {
          map.set(sha, name);
        }
      }
    }
    return map;
  }
}

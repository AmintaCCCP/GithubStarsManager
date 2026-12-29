/**
 * 发现频道共享同步原语（供 telegramService、xTweetService、weeklyIssuesService 复用）。
 *
 * 集中维护三路发现频道共用的：
 * - 节流与缓存周期常量（REST 退避、30 天详情 TTL、7 天不可用重试、60 秒刷新水位）
 * - 通用错误分类与持久化/游标停滞标记
 * - 仓库详情补全（GraphQL 100 仓批量优先，失败或缺失项回退 REST 逐仓）
 * - 槽位制互斥同步执行器（每频道独立实例，重叠请求有序中止并交接）
 * - 水位窗口与关注列表签名判定
 */

import type { WeeklySyncStatus } from '../types';
import { isAbortError } from '../utils/abortUtils';
import { backend, getBackendAuthHeaders } from './backendAdapter';
import { logger } from './logger';
import type { GitHubApiService, GitHubRepoDetailRead } from './githubApi';

/** REST 详情补全有界并发度（与 githubApi 趋势页 REST 兜底保持一致） */
export const REST_ENRICH_CONCURRENCY = 5;
/** 仓库详情的刷新周期：30 天内的快照视为新鲜 */
export const REPO_DETAIL_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** 不可用仓库（404/私有）的重试周期 */
export const UNAVAILABLE_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
/** 60 秒内同步过则跳过刷新遍历（重复触发走缓存） */
export const RECENT_SYNC_SKIP_MS = 60 * 1000;

export type DiscoverySyncStatusCallback = ((status: WeeklySyncStatus | null) => void) | undefined;

export type DiscoveryLoggerCategory = 'telegram' | 'xTweet' | 'weeklyIssues';

export interface DiscoveryStoredRepoBase {
  fullName: string;
  detail: GitHubRepoDetailRead | null;
  lastFetchedAt: string;
}

export interface EnrichReposViaRestOptions {
  loggerCategory: DiscoveryLoggerCategory;
  changedRepoKeys?: Set<string>;
  signal?: AbortSignal;
}

export interface EnrichReposOptions extends EnrichReposViaRestOptions {
  /**
   * 为 true 时，GraphQL 返回 null 不覆盖仓库已有的 detail 快照
   * （weeklyIssuesService 语义）；默认 false 时写入 `detail ?? null`。
   */
  preserveDetailOnNull?: boolean;
}

export interface ExclusiveSyncRunner {
  run: (
    body: (signal: AbortSignal) => Promise<void>,
    onStatus?: DiscoverySyncStatusCallback,
  ) => Promise<void>;
  abort: () => Promise<void>;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export { isAbortError };

export const isRateLimitError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  if ((error as { status?: unknown }).status === 429) return true;
  const githubMessage = (error as { githubMessage?: unknown }).githubMessage;
  const message =
    typeof githubMessage === 'string' && githubMessage.trim()
      ? `${error.message} ${githubMessage}`
      : error.message;
  return (
    /GitHub API error:\s*429\b/i.test(message) ||
    /rate[\s_-]*limit exceeded|secondary rate limit|abuse detection|too many requests/i.test(
      message,
    )
  );
};

export const isTokenInvalidError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes('token expired or invalid');

/** 持久化失败标记：saveSyncBatch 拒绝必须中止整轮，不能按来源抓取失败跳过。 */
export const markPersistenceError = (error: unknown): unknown => {
  if (error instanceof Error) {
    (error as Error & { isPersistenceError?: boolean }).isPersistenceError = true;
  }
  return error;
};

export const isPersistenceError = (error: unknown): boolean =>
  error instanceof Error &&
  (error as Error & { isPersistenceError?: boolean }).isPersistenceError === true;

/** 分页游标未前进：不能当普通抓取失败跳过，否则 hasMore 会永远为 true。 */
export const markStalledCursorError = (error: unknown): unknown => {
  if (error instanceof Error) {
    (error as Error & { isStalledCursorError?: boolean }).isStalledCursorError = true;
  }
  return error;
};

export const isStalledCursorError = (error: unknown): boolean =>
  error instanceof Error &&
  (error as Error & { isStalledCursorError?: boolean }).isStalledCursorError === true;

/** 需要补全/维护详情的仓库：新触达（从未拉过）、过期快照、到期重试的不可用仓库。 */
export function reposNeedingDetail<T extends DiscoveryStoredRepoBase>(
  repos: Map<string, T>,
  touchedKeys: Set<string>,
  nowMs: number,
): T[] {
  const targets: T[] = [];
  for (const key of touchedKeys) {
    const repo = repos.get(key);
    if (!repo) continue;
    if (!repo.lastFetchedAt) {
      targets.push(repo);
    } else if (repo.detail) {
      if (nowMs - Date.parse(repo.lastFetchedAt) > REPO_DETAIL_TTL_MS) targets.push(repo);
    } else if (nowMs - Date.parse(repo.lastFetchedAt) > UNAVAILABLE_RETRY_MS) {
      targets.push(repo);
    }
  }
  return targets;
}

export interface RunWithConcurrencyOptions<T> {
  concurrency: number;
  signal?: AbortSignal;
  /** 返回 true 时视为致命错误：停止所有 worker 领取新任务，等待在途任务结束后上抛首错。默认所有未捕获异常均为致命错误。 */
  isFatalError?: (error: unknown) => boolean;
  /** 每完成一个非致命任务后单调递增触发（completed 从 1 到 total）。 */
  onItemSettled?: (completed: number, total: number, item: T) => void;
}

/**
 * 通用有界并发执行器：
 * - 严格将并发 worker 数限制在 [1, min(concurrency, items.length)]；
 * - 监听取消信号与致命错误，一旦触发立即停止领取新任务并等待在途 worker 收敛后上抛首错；
 * - 按输入下标顺序返回结果数组，确保调用方可按确定顺序合并落盘。
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  options: RunWithConcurrencyOptions<T>,
): Promise<R[]> {
  const { concurrency, signal, isFatalError, onItemSettled } = options;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (items.length === 0) return [];

  const limit = Math.min(Math.max(1, Math.floor(concurrency)), items.length);
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let completed = 0;
  let stopped = false;
  let hasFatalError = false;
  let fatalError: unknown = null;

  const stopWithError = (error: unknown): void => {
    if (!hasFatalError) {
      hasFatalError = true;
      fatalError = error;
    }
    stopped = true;
  };

  const runWorker = async (): Promise<void> => {
    while (!stopped) {
      if (signal?.aborted) {
        stopWithError(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const index = nextIndex++;
      if (index >= items.length) return;
      const item = items[index];
      try {
        results[index] = await worker(item, index);
      } catch (error) {
        if (signal?.aborted || isAbortError(error) || (isFatalError?.(error) ?? true)) {
          stopWithError(
            signal?.aborted && !isAbortError(error)
              ? new DOMException('Aborted', 'AbortError')
              : error,
          );
          return;
        }
      }
      completed += 1;
      onItemSettled?.(completed, items.length, item);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (hasFatalError) throw fatalError;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return results;
}

/** 上游源限流信号（HTTP 429 / rate limit 文案），用于仅在受限时退避。 */
export const isUpstreamRateLimitError = (error: unknown): boolean => {
  if (
    error !== null &&
    typeof error === 'object' &&
    (error as { status?: unknown }).status === 429
  ) {
    return true;
  }
  return /\b429\b|rate[- ]?limit|too many requests/i.test(
    error instanceof Error ? error.message : String(error),
  );
};

/** REST 有界并发补全回退路径（GraphQL 不可用或部分缺失时），限流/鉴权/取消错误立即短路并上抛中止本轮。 */
export async function enrichReposViaRest<T extends DiscoveryStoredRepoBase>(
  api: GitHubApiService,
  targets: T[],
  onStatus: DiscoverySyncStatusCallback,
  options: EnrichReposViaRestOptions,
): Promise<void> {
  const { loggerCategory, changedRepoKeys, signal } = options;
  const isFatal = (error: unknown): boolean =>
    isAbortError(error) || isRateLimitError(error) || isTokenInvalidError(error);

  await runWithConcurrency(
    targets,
    async (repo) => {
      const key = repo.fullName.toLowerCase();
      const [owner, name] = key.split('/');
      try {
        repo.detail = await api.getRepositoryDetails(owner, name, signal);
        repo.lastFetchedAt = new Date().toISOString();
      } catch (error) {
        if (isFatal(error)) throw error;
        // 404/410/其他 4xx：标记不可用，到期重试（makeRequest 已做过网络/5xx 重试）
        logger.warn(loggerCategory, `Repo details unavailable: ${repo.fullName}`, error);
        repo.lastFetchedAt = new Date().toISOString();
      }
      changedRepoKeys?.add(key);
    },
    {
      concurrency: REST_ENRICH_CONCURRENCY,
      signal,
      isFatalError: isFatal,
      onItemSettled: (completed, total) => {
        onStatus?.({ phase: 'enriching', current: completed, total });
      },
    },
  );
}

/** GraphQL 批量补全；部分批次失败时仅对未成功的仓库回退 REST。 */
export async function enrichRepos<T extends DiscoveryStoredRepoBase>(
  api: GitHubApiService,
  targets: T[],
  onStatus: DiscoverySyncStatusCallback,
  options: EnrichReposOptions,
): Promise<void> {
  if (targets.length === 0) return;
  const { loggerCategory, changedRepoKeys, preserveDetailOnNull = false, signal } = options;
  const total = targets.length;
  onStatus?.({ phase: 'enriching', current: 0, total });
  const fullNames = targets.map((repo) => repo.fullName);
  const batchSize = 100;
  const appliedKeys = new Set<string>();
  const targetByKey = new Map<string, T>();
  for (const repo of targets) {
    targetByKey.set(repo.fullName.toLowerCase(), repo);
  }
  try {
    const details = await api.graphqlFetchRepositories(fullNames, {
      signal,
      batchSize,
      onBatchDone: (doneBatches) => {
        const done = Math.min(total, doneBatches * batchSize);
        onStatus?.({ phase: 'enriching', current: done, total });
      },
    });
    const fetchedAtIso = new Date().toISOString();
    for (const [key, detail] of details) {
      const repo = targetByKey.get(key);
      if (!repo) continue;
      if (detail !== undefined) appliedKeys.add(key);
      repo.lastFetchedAt = fetchedAtIso;
      if (preserveDetailOnNull) {
        if (detail) repo.detail = detail;
      } else {
        repo.detail = detail ?? null;
      }
      changedRepoKeys?.add(key);
    }
  } catch (error) {
    if (isAbortError(error) || isRateLimitError(error) || isTokenInvalidError(error)) throw error;
    logger.warn(loggerCategory, 'GraphQL batch enrichment failed, falling back to REST', error);
  }
  const restTargets = targets.filter((repo) => !appliedKeys.has(repo.fullName.toLowerCase()));
  if (restTargets.length > 0) {
    await enrichReposViaRest(api, restTargets, onStatus, {
      loggerCategory,
      changedRepoKeys,
      signal,
    });
  }
}

/**
 * 创建槽位制互斥同步执行器：先登记新一轮再等待旧轮落盘结算，
 * 避免重叠请求并发执行 body 或旧快照覆盖新一轮结果。
 * 每个发现频道应持有独立实例，确保频道之间互不阻塞。
 */
export function createExclusiveSyncRunner(): ExclusiveSyncRunner {
  let syncAbortController: AbortController | null = null;
  let syncInFlight: Promise<void> | null = null;

  const abort = async (): Promise<void> => {
    syncAbortController?.abort();
    if (syncInFlight) {
      await syncInFlight.catch(() => {});
    }
  };

  const run = async (
    body: (signal: AbortSignal) => Promise<void>,
    onStatus?: DiscoverySyncStatusCallback,
  ): Promise<void> => {
    const controller = new AbortController();
    const prev = syncInFlight;
    const prevController = syncAbortController;
    let resolveSlot: () => void = () => {};
    const slot = new Promise<void>((resolve) => {
      resolveSlot = resolve;
    });
    // 先登记：后续请求等待的是本轮 slot，不会与本轮同时进入 body
    syncAbortController = controller;
    syncInFlight = slot;
    prevController?.abort();
    // 等待被中止轮次完成落盘，避免旧快照覆盖新一轮刚写入的结果
    if (prev) await prev.catch(() => {});
    // 等待期间可能已被更新的请求取代：直接退出，不执行 body
    if (syncAbortController !== controller) {
      resolveSlot();
      return;
    }
    const runPromise = body(controller.signal);
    try {
      await runPromise;
    } finally {
      resolveSlot();
      // 仅在仍持有同步权时清空状态，避免被中止的旧轮次清掉新一轮的进度显示
      if (syncAbortController === controller) {
        syncAbortController = null;
        syncInFlight = null;
        onStatus?.(null);
      }
    }
  };

  return { run, abort };
}

/** 仅检查时间戳是否落在指定同步水位窗口内（默认 60 秒）。 */
export const isTimestampWithinWindow = (
  lastSyncedAt: string | null,
  windowMs: number = RECENT_SYNC_SKIP_MS,
  nowMs: number = Date.now(),
): boolean =>
  lastSyncedAt !== null &&
  Number.isFinite(Date.parse(lastSyncedAt)) &&
  nowMs - Date.parse(lastSyncedAt) < windowMs;

/**
 * 60 秒水位需同时满足：时间在窗口内 + 关注列表签名一致。
 * 只看时间戳会让"同步后 60 秒内新添加的关注"被跳过、直到窗口结束才被抓取。
 */
export const isRecentlySynced = (
  meta: { lastSyncedAt: string | null; followsSignature: string },
  signature: string,
  windowMs: number = RECENT_SYNC_SKIP_MS,
  nowMs: number = Date.now(),
): boolean =>
  meta.followsSignature === signature &&
  isTimestampWithinWindow(meta.lastSyncedAt, windowMs, nowMs);

export interface FetchHtmlViaDesktopOrBackendOptions {
  canUseDesktop: () => boolean;
  fetchViaDesktop: () => Promise<string | null>;
  backendPath: string;
  backendFailedMessage: (status: number) => string;
  unsupportedModeMessage: string;
}

/**
 * 桌面 IPC 优先、服务端回退的 HTML 抓取原语（供 Telegram / X 推文频道传输层共用）。
 * 保持 30 秒超时、鉴权头附带、响应体校验以及错误抛出顺序。
 */
export async function fetchHtmlViaDesktopOrBackend(
  options: FetchHtmlViaDesktopOrBackendOptions,
): Promise<string> {
  let desktopError: unknown = null;
  if (options.canUseDesktop()) {
    try {
      const html = await options.fetchViaDesktop();
      if (html !== null) return html;
    } catch (error) {
      desktopError = error;
    }
  }
  const backendUrl = backend.backendUrl;
  if (backendUrl) {
    const response = await fetch(`${backendUrl}${options.backendPath}`, {
      headers: getBackendAuthHeaders(),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const baseMessage = options.backendFailedMessage(response.status);
      let detail = '';
      try {
        const payload = (await response.clone().json()) as { error?: unknown } | null;
        if (typeof payload?.error === 'string') detail = payload.error.trim();
      } catch {
        // 非 JSON 错误体：只报告外层状态
      }
      throw new Error(detail ? `${baseMessage}: ${detail}` : baseMessage);
    }
    const data = await response.json();
    if (typeof data?.html === 'string') return data.html;
    throw new Error('服务端返回数据无效');
  }
  if (desktopError) throw desktopError;
  throw new Error(options.unsupportedModeMessage);
}

/** 关注列表签名：规范化名称排序拼接（大小写不敏感去重后的集合身份）。 */
export const followsSignatureOf = (items: string[]): string =>
  [...new Set(items.map((item) => item.toLowerCase()))].sort().join(',');

import { isAbortError, isGitHubRateLimitError } from './userFacingError';

export const DEFAULT_BULK_CONCURRENCY = 3;
export const DEFAULT_PROGRESS_THROTTLE_MS = 80;
const MIN_RATE_LIMIT_BACKOFF_MS = 200;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 1000;
const MAX_RATE_LIMIT_BACKOFF_MS = 10_000;

export interface ConcurrencySemaphore {
  run: <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
}

function createAbortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractRetryAfterMs(error: unknown, fallbackMs: number): number {
  if (error && typeof error === 'object') {
    const record = error as {
      retryAfterMs?: unknown;
      retryAfter?: unknown;
      headers?: { get?: (name: string) => string | null } | Record<string, unknown>;
    };
    if (typeof record.retryAfterMs === 'number' && Number.isFinite(record.retryAfterMs)) {
      return Math.min(
        MAX_RATE_LIMIT_BACKOFF_MS,
        Math.max(MIN_RATE_LIMIT_BACKOFF_MS, record.retryAfterMs),
      );
    }
    if (typeof record.retryAfter === 'number' && Number.isFinite(record.retryAfter)) {
      return Math.min(
        MAX_RATE_LIMIT_BACKOFF_MS,
        Math.max(MIN_RATE_LIMIT_BACKOFF_MS, record.retryAfter * 1000),
      );
    }
    const headerVal =
      record.headers && typeof record.headers === 'object'
        ? typeof (record.headers as { get?: (name: string) => string | null }).get === 'function'
          ? (record.headers as { get: (name: string) => string | null }).get('retry-after')
          : ((record.headers as Record<string, unknown>)['retry-after'] as string | undefined)
        : undefined;
    if (typeof headerVal === 'string') {
      const parsedSeconds = Number(headerVal);
      if (Number.isFinite(parsedSeconds) && parsedSeconds >= 0) {
        return Math.min(
          MAX_RATE_LIMIT_BACKOFF_MS,
          Math.max(MIN_RATE_LIMIT_BACKOFF_MS, parsedSeconds * 1000),
        );
      }
    }
  }
  return Math.min(MAX_RATE_LIMIT_BACKOFF_MS, Math.max(0, fallbackMs));
}

function isRateLimitFailure(error: unknown): boolean {
  if (isGitHubRateLimitError(error)) return true;
  if (error && typeof error === 'object') {
    const status = (error as { status?: unknown }).status;
    if (status === 429) return true;
  }
  return false;
}

/**
 * Creates a bounded concurrency semaphore for nested async sub-tasks (for example,
 * fetching multiple raw files inside a single Gist hydration worker) so aggregate
 * in-flight requests stay within a strict upper bound.
 */
export function createConcurrencySemaphore(limit: number): ConcurrencySemaphore {
  const maxPermits = Math.max(1, Math.floor(limit));
  let active = 0;
  const waiters: Array<{
    resolve: () => void;
    reject: (err: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];

  const acquire = (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }
    if (active < maxPermits) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: {
        resolve: () => void;
        reject: (err: unknown) => void;
        signal?: AbortSignal;
        onAbort?: () => void;
      } = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const idx = waiters.indexOf(waiter);
          if (idx !== -1) {
            waiters.splice(idx, 1);
            reject(createAbortError());
          }
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      waiters.push(waiter);
    });
  };

  const release = () => {
    active = Math.max(0, active - 1);
    while (waiters.length > 0 && active < maxPermits) {
      const next = waiters.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(createAbortError());
        continue;
      }
      active += 1;
      next.resolve();
    }
  };

  return {
    async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      await acquire(signal);
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}

export interface RunBulkPoolOptions<TItem, TResult> {
  concurrency?: number;
  signal?: AbortSignal;
  isActive?: () => boolean;
  progressThrottleMs?: number;
  rateLimitBackoffMs?: number;
  onProgress?: () => void;
  onItemStart?: (item: TItem, index: number) => void;
  onItemSuccess?: (item: TItem, index: number, value: TResult) => void;
  onItemError?: (item: TItem, index: number, error: unknown) => void;
  onItemCancelled?: (item: TItem, index: number) => void;
}

export interface RunBulkPoolSummary {
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  aborted: boolean;
  rateLimited: boolean;
}

/**
 * Shared bounded-concurrency bulk executor with AbortSignal cancellation,
 * account/session guards, error isolation, throttled progress flushing,
 * and automatic 429 / Retry-After backoff with concurrency downgrade to 1.
 */
export async function runBulkPool<TItem, TResult = void>(
  items: readonly TItem[],
  worker: (item: TItem, index: number, signal?: AbortSignal) => Promise<TResult>,
  options: RunBulkPoolOptions<TItem, TResult> = {},
): Promise<RunBulkPoolSummary> {
  const total = items.length;
  if (total === 0) {
    return {
      completed: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      aborted: Boolean(options.signal?.aborted),
      rateLimited: false,
    };
  }

  const initialConcurrency = Math.min(
    total,
    Math.max(1, Math.floor(options.concurrency ?? DEFAULT_BULK_CONCURRENCY)),
  );
  const {
    signal,
    isActive = () => true,
    progressThrottleMs = DEFAULT_PROGRESS_THROTTLE_MS,
    rateLimitBackoffMs = DEFAULT_RATE_LIMIT_BACKOFF_MS,
    onProgress,
    onItemStart,
    onItemSuccess,
    onItemError,
    onItemCancelled,
  } = options;

  let nextIndex = 0;
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let rateLimited = false;
  let effectiveConcurrency = initialConcurrency;
  let backoffUntil = 0;

  let lastProgressFlush = 0;
  let pendingProgressTimer: ReturnType<typeof setTimeout> | null = null;
  let progressDirty = false;

  const flushProgressNow = () => {
    if (pendingProgressTimer !== null) {
      clearTimeout(pendingProgressTimer);
      pendingProgressTimer = null;
    }
    progressDirty = false;
    lastProgressFlush = Date.now();
    if (isActive()) {
      onProgress?.();
    }
  };

  const scheduleProgress = (immediate = false) => {
    if (!onProgress || !isActive()) return;
    if (immediate || progressThrottleMs <= 0) {
      flushProgressNow();
      return;
    }
    const elapsed = Date.now() - lastProgressFlush;
    if (elapsed >= progressThrottleMs) {
      flushProgressNow();
      return;
    }
    progressDirty = true;
    if (pendingProgressTimer === null) {
      pendingProgressTimer = setTimeout(() => {
        pendingProgressTimer = null;
        if (progressDirty) {
          flushProgressNow();
        }
      }, progressThrottleMs - elapsed);
    }
  };

  const shouldStop = () => Boolean(signal?.aborted) || !isActive();

  const waitForBackoffIfNeeded = async (): Promise<boolean> => {
    const remaining = backoffUntil - Date.now();
    if (remaining <= 0) return true;
    try {
      await sleepWithAbort(remaining, signal);
      return !shouldStop();
    } catch {
      return false;
    }
  };

  const runWorker = async (workerSlot: number) => {
    while (true) {
      if (shouldStop()) break;
      if (workerSlot >= effectiveConcurrency) break;

      if (!(await waitForBackoffIfNeeded())) break;
      if (shouldStop() || workerSlot >= effectiveConcurrency) break;

      if (nextIndex >= total) break;
      const index = nextIndex;
      nextIndex += 1;
      const item = items[index];

      onItemStart?.(item, index);
      scheduleProgress(index === 0);

      try {
        const value = await worker(item, index, signal);
        if (!isActive()) break;
        if (signal?.aborted) {
          cancelled += 1;
          onItemCancelled?.(item, index);
          scheduleProgress(true);
          break;
        }
        succeeded += 1;
        completed += 1;
        onItemSuccess?.(item, index, value);
        scheduleProgress();
      } catch (error) {
        if (!isActive()) break;
        if (isAbortError(error) || signal?.aborted) {
          cancelled += 1;
          onItemCancelled?.(item, index);
          scheduleProgress(true);
          break;
        }
        failed += 1;
        completed += 1;
        onItemError?.(item, index, error);
        if (isRateLimitFailure(error)) {
          rateLimited = true;
          effectiveConcurrency = 1;
          const waitMs = extractRetryAfterMs(error, rateLimitBackoffMs);
          if (waitMs > 0) {
            backoffUntil = Math.max(backoffUntil, Date.now() + waitMs);
          }
        }
        scheduleProgress();
      }
    }
  };

  try {
    const workers = Array.from({ length: initialConcurrency }, (_, slot) => runWorker(slot));
    await Promise.all(workers);

    // Mark any remaining unstarted items as cancelled when aborted or deactivated
    if (nextIndex < total && shouldStop()) {
      for (let i = nextIndex; i < total; i += 1) {
        cancelled += 1;
        onItemCancelled?.(items[i], i);
      }
    }
  } finally {
    if (pendingProgressTimer !== null) {
      clearTimeout(pendingProgressTimer);
      pendingProgressTimer = null;
    }
    if (isActive()) {
      onProgress?.();
    }
  }

  return {
    completed,
    succeeded,
    failed,
    cancelled,
    aborted: Boolean(signal?.aborted),
    rateLimited,
  };
}

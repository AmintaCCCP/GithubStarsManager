/**
 * Unified Embedding Scheduler with foreground preemption, shared 429 cooldown,
 * and AbortSignal queue eviction.
 *
 * Ensures background batch indexing yields cleanly between batches whenever
 * foreground semantic search, global chat, or connection tests arrive.
 */

export type EmbeddingTaskPriority = 'high' | 'background';

export interface EmbeddingSchedulerOptions {
  /** Maximum concurrent tasks per config key (default: 4). */
  maxConcurrency?: number;
  /** Cooldown polling interval in ms (default: 250). */
  cooldownPollMs?: number;
}

interface QueuedTask<T = unknown> {
  priority: EmbeddingTaskPriority;
  signal?: AbortSignal;
  onAbort?: () => void;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

interface PreemptionWaiter {
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: () => void;
  reject: (reason: unknown) => void;
}

interface KeyBucket {
  active: number;
  activeHigh: number;
  cooldownUntil: number;
  highQueue: QueuedTask[];
  backgroundQueue: QueuedTask[];
  preemptionWaiters: PreemptionWaiter[];
}

function createAbortErr(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortErr());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortErr());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class EmbeddingScheduler {
  private readonly maxConcurrency: number;
  private readonly cooldownPollMs: number;
  private readonly buckets = new Map<string, KeyBucket>();

  constructor(options: EmbeddingSchedulerOptions = {}) {
    this.maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 4));
    this.cooldownPollMs = Math.max(10, Math.floor(options.cooldownPollMs ?? 250));
  }

  private getBucket(key: string): KeyBucket {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        active: 0,
        activeHigh: 0,
        cooldownUntil: 0,
        highQueue: [],
        backgroundQueue: [],
        preemptionWaiters: [],
      };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  /** True when any high-priority task is queued or currently executing for this key. */
  isPreempted(key: string): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket) return false;
    return bucket.activeHigh > 0 || bucket.highQueue.length > 0;
  }

  /** Record a shared 429 cooldown deadline for all callers sharing this config key. */
  reportRateLimitCooldown(key: string, delayMs: number): void {
    if (!Number.isFinite(delayMs) || delayMs <= 0) return;
    const bucket = this.getBucket(key);
    bucket.cooldownUntil = Math.max(bucket.cooldownUntil, Date.now() + delayMs);
  }

  /** Read the current shared cooldown deadline (epoch ms) for this config key. */
  getCooldownUntil(key: string): number {
    return this.buckets.get(key)?.cooldownUntil ?? 0;
  }

  /** Wait until the shared 429 cooldown window for this key has elapsed. */
  async waitForCooldown(key: string, signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) throw createAbortErr();
      const remaining = this.getCooldownUntil(key) - Date.now();
      if (remaining <= 0) return;
      await sleep(Math.min(remaining, this.cooldownPollMs), signal);
    }
  }

  /**
   * Called at the top of each background indexing batch loop.
   * Blocks while any high-priority query is pending or in flight, notifying the
   * UI via `onPreemptedChange(true)` / `onPreemptedChange(false)`.
   */
  async waitIfPreempted(
    key: string,
    signal?: AbortSignal,
    onPreemptedChange?: (preempted: boolean) => void,
  ): Promise<void> {
    if (signal?.aborted) throw createAbortErr();
    if (!this.isPreempted(key)) return;

    onPreemptedChange?.(true);
    try {
      while (this.isPreempted(key)) {
        if (signal?.aborted) throw createAbortErr();
        const bucket = this.getBucket(key);
        await new Promise<void>((resolve, reject) => {
          const waiter: PreemptionWaiter = { resolve, reject, signal };
          if (signal) {
            const onAbort = () => {
              const idx = bucket.preemptionWaiters.indexOf(waiter);
              if (idx >= 0) bucket.preemptionWaiters.splice(idx, 1);
              reject(createAbortErr());
            };
            waiter.onAbort = onAbort;
            signal.addEventListener('abort', onAbort, { once: true });
          }
          bucket.preemptionWaiters.push(waiter);
        });
      }
    } finally {
      onPreemptedChange?.(false);
    }
  }

  /**
   * Schedule an embedding task under the given config key and priority.
   * High-priority tasks immediately activate the preemption gate so no new
   * background tasks start until all high-priority tasks finish.
   */
  schedule<T>(
    key: string,
    priority: EmbeddingTaskPriority,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(createAbortErr());
    }
    const bucket = this.getBucket(key);

    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask<T> = {
        priority,
        signal,
        run: fn,
        resolve,
        reject,
      };
      const queue = priority === 'high' ? bucket.highQueue : bucket.backgroundQueue;
      if (signal) {
        const onAbort = () => {
          const idx = queue.indexOf(task as QueuedTask);
          if (idx >= 0) {
            queue.splice(idx, 1);
            reject(createAbortErr());
            this.flushPreemptionWaitersIfIdle(bucket);
            this.pump(bucket);
          }
        };
        task.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      queue.push(task as QueuedTask);
      this.pump(bucket);
    });
  }

  private flushPreemptionWaitersIfIdle(bucket: KeyBucket): void {
    if (bucket.activeHigh > 0 || bucket.highQueue.length > 0) return;
    while (bucket.preemptionWaiters.length > 0) {
      const waiter = bucket.preemptionWaiters.shift()!;
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort);
      }
      if (waiter.signal?.aborted) {
        waiter.reject(createAbortErr());
      } else {
        waiter.resolve();
      }
    }
  }

  private pump(bucket: KeyBucket): void {
    while (bucket.active < this.maxConcurrency) {
      let next: QueuedTask | undefined;
      if (bucket.highQueue.length > 0) {
        next = bucket.highQueue.shift();
      } else if (bucket.activeHigh === 0 && bucket.backgroundQueue.length > 0) {
        next = bucket.backgroundQueue.shift();
      } else {
        break;
      }

      if (!next) break;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(createAbortErr());
        continue;
      }

      bucket.active += 1;
      if (next.priority === 'high') {
        bucket.activeHigh += 1;
      }

      const task = next;
      Promise.resolve()
        .then(() => task.run())
        .then(
          (result) => task.resolve(result),
          (error) => task.reject(error),
        )
        .finally(() => {
          bucket.active = Math.max(0, bucket.active - 1);
          if (task.priority === 'high') {
            bucket.activeHigh = Math.max(0, bucket.activeHigh - 1);
          }
          this.flushPreemptionWaitersIfIdle(bucket);
          this.pump(bucket);
        });
    }
  }

  /** Reset all buckets (for unit tests). */
  reset(): void {
    this.buckets.clear();
  }
}

export function buildEmbeddingSchedulerKey(config: {
  provider: 'builtin-onnx' | 'external-api';
  builtinModelId?: string;
  apiType?: string;
  baseUrl?: string;
  model?: string;
}): string {
  if (config.provider === 'builtin-onnx') {
    return `builtin-onnx:${(config.builtinModelId || '').trim()}`;
  }
  const apiType = (config.apiType || 'openai').trim().toLowerCase();
  const baseUrl = (config.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase();
  const model = (config.model || '').trim().toLowerCase();
  return `external:${apiType}:${baseUrl}:${model}`;
}

export const sharedEmbeddingScheduler = new EmbeddingScheduler({ maxConcurrency: 4 });

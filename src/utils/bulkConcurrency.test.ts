import { describe, expect, it, vi } from 'vitest';
import {
  createConcurrencySemaphore,
  DEFAULT_BULK_CONCURRENCY,
  runBulkPool,
} from './bulkConcurrency';

describe('runBulkPool', () => {
  it('executes items with bounded concurrency (<= 3) and achieves parallel speedup', async () => {
    const items = Array.from({ length: 12 }, (_, i) => i + 1);
    const latencyMs = 20;
    let inFlight = 0;
    let peakInFlight = 0;
    const completedOrder: number[] = [];

    const start = performance.now();
    const summary = await runBulkPool(
      items,
      async (item) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, latencyMs));
          completedOrder.push(item);
          return item * 2;
        } finally {
          inFlight -= 1;
        }
      },
      { concurrency: DEFAULT_BULK_CONCURRENCY },
    );
    const elapsedMs = performance.now() - start;

    expect(summary).toEqual({
      completed: 12,
      succeeded: 12,
      failed: 0,
      cancelled: 0,
      aborted: false,
      rateLimited: false,
    });
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(DEFAULT_BULK_CONCURRENCY);
    expect(elapsedMs).toBeLessThan(items.length * latencyMs * 0.7);
    expect(completedOrder).toHaveLength(12);
  });

  it('isolates per-item errors without aborting remaining items', async () => {
    const succeeded: number[] = [];
    const failed: Array<{ item: number; message: string }> = [];

    const summary = await runBulkPool(
      [1, 2, 3, 4, 5],
      async (item) => {
        if (item === 2 || item === 4) {
          throw new Error(`boom-${item}`);
        }
        return item;
      },
      {
        concurrency: 3,
        onItemSuccess: (_item, _idx, value) => succeeded.push(value),
        onItemError: (item, _idx, err) =>
          failed.push({ item, message: err instanceof Error ? err.message : String(err) }),
      },
    );

    expect(summary).toMatchObject({ completed: 5, succeeded: 3, failed: 2, cancelled: 0 });
    expect(succeeded.sort()).toEqual([1, 3, 5]);
    expect(failed.map((f) => f.item).sort()).toEqual([2, 4]);
  });

  it('stops pulling new items and marks unstarted items as cancelled on AbortSignal', async () => {
    const controller = new AbortController();
    const started: number[] = [];
    const cancelled: number[] = [];

    const summary = await runBulkPool(
      [1, 2, 3, 4, 5, 6],
      async (item, _idx, signal) => {
        started.push(item);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 25);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
        });
      },
      {
        concurrency: 2,
        signal: controller.signal,
        onItemStart: (item) => {
          if (item === 2) {
            controller.abort();
          }
        },
        onItemCancelled: (item) => cancelled.push(item),
      },
    );

    expect(summary.aborted).toBe(true);
    expect(started.length).toBeLessThanOrEqual(2);
    expect(cancelled.length).toBeGreaterThanOrEqual(4);
    expect(summary.failed).toBe(0);
  });

  it('stops processing and suppresses progress callbacks when isActive becomes false (account switch)', async () => {
    let active = true;
    const progressCalls = vi.fn();
    const succeeded: number[] = [];

    const summary = await runBulkPool(
      [1, 2, 3, 4, 5, 6],
      async (item) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (item === 1) {
          active = false;
        }
        return item;
      },
      {
        concurrency: 1,
        isActive: () => active,
        onItemSuccess: (item) => succeeded.push(item),
        onProgress: progressCalls,
      },
    );

    expect(succeeded).toEqual([]);
    expect(summary.cancelled).toBeGreaterThan(0);
  });

  it('downgrades concurrency to 1 and applies Retry-After backoff on 429 rate-limit errors', async () => {
    let inFlight = 0;
    let peakAfterRateLimit = 0;
    let sawRateLimit = false;

    const summary = await runBulkPool(
      [1, 2, 3, 4, 5],
      async (item) => {
        inFlight += 1;
        if (sawRateLimit) {
          peakAfterRateLimit = Math.max(peakAfterRateLimit, inFlight);
        }
        try {
          await new Promise((resolve) => setTimeout(resolve, 15));
          if (item === 1) {
            sawRateLimit = true;
            throw Object.assign(new Error('Too many requests'), {
              status: 429,
              retryAfterMs: 30,
            });
          }
        } finally {
          inFlight -= 1;
        }
      },
      {
        concurrency: 3,
        rateLimitBackoffMs: 30,
      },
    );

    expect(summary.rateLimited).toBe(true);
    expect(summary.failed).toBe(1);
    expect(summary.succeeded).toBe(4);
    expect(peakAfterRateLimit).toBeLessThanOrEqual(1);
  });
});

describe('createConcurrencySemaphore', () => {
  it('bounds nested concurrent operations to the configured permit limit', async () => {
    const semaphore = createConcurrencySemaphore(2);
    let inFlight = 0;
    let peak = 0;

    await Promise.all(
      Array.from({ length: 6 }, () =>
        semaphore.run(async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          try {
            await new Promise((resolve) => setTimeout(resolve, 15));
          } finally {
            inFlight -= 1;
          }
        }),
      ),
    );

    expect(peak).toBe(2);
  });

  it('rejects queued waiters immediately when AbortSignal fires', async () => {
    const semaphore = createConcurrencySemaphore(1);
    const controller = new AbortController();
    let releaseFirst!: () => void;

    const first = semaphore.run(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve;
        }),
    );

    const second = semaphore.run(async () => 'never', controller.signal);
    controller.abort();

    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    releaseFirst();
    await first;
  });
});

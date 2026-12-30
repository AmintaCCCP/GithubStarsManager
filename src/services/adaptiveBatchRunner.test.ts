import { describe, it, expect, vi, afterEach } from 'vitest';
import { AdaptiveBatchRunner } from './adaptiveBatchRunner';
import { AIRequestError } from './aiService';

describe('AdaptiveBatchRunner', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('retries on 429 rate-limit errors with limiter coordination and resets consecutive count on success', async () => {
    const runner = new AdaptiveBatchRunner({
      maxRetries: 2,
      retryDelayBaseMs: 1,
      rateLimiter: {
        maxConcurrency: 0,
        requestsPerMinute: 0,
        cooldownThreshold: 3,
        backoffBaseMs: 10,
        backoffCapMs: 100,
        maxRetryAfterMs: 40,
      },
    });

    const execute = vi
      .fn()
      .mockRejectedValueOnce(new AIRequestError('rate limited', 429, 100000))
      .mockResolvedValueOnce('ok');

    const outcome = await runner.executeWithRetry(execute);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value).toBe('ok');
    }
    expect(execute).toHaveBeenCalledTimes(2);
    expect(runner.limiter.getStatus().consecutiveRateLimits).toBe(0);
  });

  it('aborts immediately when blocked in pause polling or retry backoff', async () => {
    vi.useFakeTimers();
    const runner = new AdaptiveBatchRunner({
      maxRetries: 3,
      retryDelayBaseMs: 10000,
      pausePollIntervalMs: 200,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    runner.pause();
    expect(runner.isPaused()).toBe(true);

    const start = Date.now();
    const pending = runner.executeWithRetry(async () => 'never');
    setTimeout(() => runner.abort(), 30);

    await vi.advanceTimersByTimeAsync(30);
    const outcome = await pending;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.aborted).toBe(true);
    }
    expect(runner.isAborted()).toBe(true);
    // Resolves immediately upon abort without waiting for the 200ms pause poll or 10000ms backoff
    expect(Date.now() - start).toBe(30);
  });

  it('pauses new work pickup and resumes remaining items after resume()', async () => {
    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 1,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      pausePollIntervalMs: 20,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const processed: number[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const poolPromise = runner.runPool([1, 2, 3], async (item) => {
      processed.push(item);
      if (item === 1) {
        runner.pause();
        await firstGate;
      }
      return item * 10;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(processed).toEqual([1]);
    releaseFirst();

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(processed).toEqual([1]);

    runner.resume();
    const results = await poolPromise;
    expect(processed).toEqual([1, 2, 3]);
    expect(results).toEqual([10, 20, 30]);
  });

  it('always invokes onItemFinish in finally on success, failure, and abort while honoring shouldSkipResult', async () => {
    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 1,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      pausePollIntervalMs: 20,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const started: string[] = [];
    const finished: string[] = [];
    const recorded: Array<{ id: string; aborted?: boolean }> = [];

    const results = await runner.runPool<string, { id: string; aborted?: boolean }>(
      ['a', 'b', 'c'],
      async (item) => {
        if (item === 'b') {
          runner.abort();
          return { id: item, aborted: true };
        }
        return { id: item };
      },
      {
        shouldSkipResult: (res) => Boolean(res.aborted) || runner.isAborted(),
        onItemStart: (item) => started.push(item),
        onItemFinish: (item) => finished.push(item),
        onResult: (res) => recorded.push(res),
      },
    );

    expect(started).toEqual(['a', 'b']);
    expect(finished).toEqual(['a', 'b']);
    expect(recorded).toEqual([{ id: 'a' }]);
    expect(results).toEqual([{ id: 'a' }]);
  });

  it('swallows item callback errors and still invokes onItemFinish when swallowItemErrors is true', async () => {
    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 1,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const finished: number[] = [];
    const progressCalls: Array<[number, number]> = [];

    const results = await runner.runPool([1, 2], async (item) => item, {
      swallowItemErrors: true,
      onItemFinish: (item) => finished.push(item),
      onResult: (result) => {
        if (result === 1) {
          throw new Error('callback boom');
        }
      },
      onProgress: (completed, total) => progressCalls.push([completed, total]),
    });

    expect(results).toEqual([1, 2]);
    expect(finished).toEqual([1, 2]);
    expect(progressCalls.length).toBe(1);
    expect(progressCalls[0][1]).toBe(2);
  });

  it('scales concurrency up on fast responses and down on slow responses', async () => {
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 2,
      minConcurrency: 1,
      maxConcurrency: 4,
      targetResponseTime: 100,
      maxRetries: 0,
      enableAdaptiveConcurrency: true,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    // 5 fast responses (< 70ms) -> concurrency increases from 2 to 3
    for (let i = 0; i < 5; i++) {
      await runner.executeWithRetry(async () => {
        now += 10;
        return i;
      });
    }
    expect(runner.currentConcurrency).toBe(3);
    expect(runner.getStats().totalRequests).toBe(5);

    // 5 slow responses (> 150ms): sliding window crosses threshold on responses 3 (3->2) and 4 (2->1)
    for (let i = 0; i < 5; i++) {
      await runner.executeWithRetry(async () => {
        now += 300;
        return i;
      });
    }
    expect(runner.currentConcurrency).toBe(1);
    expect(runner.getStats().currentConcurrency).toBe(1);
  });

  it('processes every item exactly once even when items are falsy', async () => {
    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 2,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const seenNumbers: number[] = [];
    await runner.runPool(
      [0, 1, 2, 3],
      async (item) => {
        await new Promise((r) => setTimeout(r, 5));
        seenNumbers.push(item);
        return item;
      },
      {},
    );

    // `0` / '' / false 都是合法条目：旧实现用 `if (!item) break` 会把它们静默丢弃。
    expect(seenNumbers.sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);

    const seenStrings: string[] = [];
    await runner.runPool(
      ['', 'a'],
      async (item) => {
        await new Promise((r) => setTimeout(r, 5));
        seenStrings.push(item);
        return item;
      },
      {},
    );
    expect(seenStrings.sort()).toEqual(['', 'a']);
  });

  it('keeps peak in-flight concurrency within [1, maxConcurrency] and grows past initial under fast responses', async () => {
    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 2,
      minConcurrency: 1,
      maxConcurrency: 8,
      targetResponseTime: 500,
      maxRetries: 0,
      enableAdaptiveConcurrency: true,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const deltas = new Map<number, number>();
    let inFlight = 0;
    let peak = 0;
    const total = 150;

    const results = await runner.runPool(
      Array.from({ length: total }, (_, i) => i),
      async (item) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        deltas.set(item, inFlight);
        // 快响应：应触发自适应扩容
        const outcome = await runner.executeWithRetry(async () => {
          await new Promise((r) => setTimeout(r, 20));
          return item;
        });
        inFlight -= 1;
        return outcome.ok ? outcome.value : -1;
      },
      {},
    );

    // 全部条目都要被处理，且高并发必须真的发生（旧实现并发永不超过初始值）
    expect(results).toHaveLength(total);
    expect(new Set(results).size).toBe(total);
    expect(peak).toBeGreaterThan(2);
    // 并发绝不越过 maxConcurrency
    expect(peak).toBeLessThanOrEqual(8);
    expect(runner.currentConcurrency).toBeGreaterThan(2);
    expect(runner.currentConcurrency).toBeLessThanOrEqual(8);
  });

  it('collects every result exactly once regardless of completion order', async () => {
    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 4,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    // 后发先至：索引越小延迟越长。结果按完成顺序收集（与原实现一致），
    // 但每个条目必须且只能出现一次，不能因乱序而丢失或重复。
    const input = [0, 1, 2, 3, 4, 5];
    const results = await runner.runPool(
      input,
      async (item) => {
        await new Promise((r) => setTimeout(r, (6 - item) * 10));
        return item;
      },
      {},
    );

    expect(results).toHaveLength(input.length);
    expect([...results].sort((a, b) => a - b)).toEqual(input);
  });

  it('stops scheduling new items immediately after abort and resolves promptly', async () => {
    vi.useFakeTimers();
    const runner = new AdaptiveBatchRunner({
      initialConcurrency: 2,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const started: number[] = [];
    const pendingResults = runner.runPool(
      Array.from({ length: 40 }, (_, i) => i),
      async (item) => {
        started.push(item);
        if (started.length === 3) runner.abort();
        await new Promise((r) => setTimeout(r, 10));
        return item;
      },
      {},
    );

    await vi.runAllTimersAsync();
    const results = await pendingResults;

    // abort 之后不得再取新条目
    expect(started.length).toBeLessThan(40);
    expect(started.length).toBeLessThanOrEqual(4);
    expect(results.length).toBeLessThan(40);
  });
});

import { describe, expect, it } from 'vitest';
import { EmbeddingScheduler, buildEmbeddingSchedulerKey } from './embeddingScheduler';

describe('EmbeddingScheduler', () => {
  it('preempts background tasks when a high-priority query arrives and resumes afterwards', async () => {
    const scheduler = new EmbeddingScheduler({ maxConcurrency: 1 });
    const key = buildEmbeddingSchedulerKey({
      provider: 'external-api',
      apiType: 'ollama',
      baseUrl: 'http://localhost:11434',
      model: 'nomic-embed-text',
    });
    const order: string[] = [];

    let releaseFirstBg!: () => void;
    let firstBgStarted!: () => void;
    const firstBgStartedPromise = new Promise<void>((resolve) => {
      firstBgStarted = resolve;
    });
    const firstBg = scheduler.schedule(key, 'background', async () => {
      order.push('bg-1-start');
      firstBgStarted();
      await new Promise<void>((resolve) => {
        releaseFirstBg = resolve;
      });
      order.push('bg-1-end');
      return 'bg-1';
    });

    await firstBgStartedPromise;

    const secondBg = scheduler.schedule(key, 'background', async () => {
      order.push('bg-2');
      return 'bg-2';
    });

    const highTask = scheduler.schedule(key, 'high', async () => {
      order.push('high-query');
      return 'high';
    });

    expect(scheduler.isPreempted(key)).toBe(true);

    const preemptEvents: boolean[] = [];
    const batchWait = scheduler.waitIfPreempted(key, undefined, (paused) => {
      preemptEvents.push(paused);
    });

    releaseFirstBg();

    const [r1, rHigh, r2] = await Promise.all([firstBg, highTask, secondBg]);
    await batchWait;

    expect(r1).toBe('bg-1');
    expect(rHigh).toBe('high');
    expect(r2).toBe('bg-2');
    expect(order).toEqual(['bg-1-start', 'bg-1-end', 'high-query', 'bg-2']);
    expect(preemptEvents).toEqual([true, false]);
    expect(scheduler.isPreempted(key)).toBe(false);
  });

  it('evicts aborted queued queries immediately and resumes background work', async () => {
    const scheduler = new EmbeddingScheduler({ maxConcurrency: 1 });
    const key = 'builtin-onnx:bge-small-zh-v1.5';

    let releaseBlocker!: () => void;
    const blocker = scheduler.schedule(key, 'background', () => {
      return new Promise<void>((resolve) => {
        releaseBlocker = resolve;
      });
    });

    const controller = new AbortController();
    const staleQuery = scheduler.schedule(
      key,
      'high',
      async () => 'should-not-run',
      controller.signal,
    );

    expect(scheduler.isPreempted(key)).toBe(true);
    controller.abort();

    await expect(staleQuery).rejects.toThrow(/Aborted/);
    expect(scheduler.isPreempted(key)).toBe(false);

    releaseBlocker();
    await blocker;
  });

  it('shares 429 cooldown across callers with the same config key', async () => {
    const scheduler = new EmbeddingScheduler({ maxConcurrency: 2, cooldownPollMs: 10 });
    const key = buildEmbeddingSchedulerKey({
      provider: 'external-api',
      apiType: 'openai',
      baseUrl: 'https://api.openai.com',
      model: 'text-embedding-3-small',
    });

    scheduler.reportRateLimitCooldown(key, 60);
    expect(scheduler.getCooldownUntil(key)).toBeGreaterThan(Date.now());

    const start = Date.now();
    await scheduler.waitForCooldown(key);
    expect(Date.now() - start).toBeGreaterThanOrEqual(40);
  });
});

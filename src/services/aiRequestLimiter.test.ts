import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AIRateLimiter } from './aiRequestLimiter';

describe('AIRateLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('acquire/release 并发槽', () => {
    it('允许多个并发请求，release 后归还信号', async () => {
      const limiter = new AIRateLimiter({ maxConcurrency: 3 });
      const r1 = await limiter.acquire();
      const r2 = await limiter.acquire();
      expect(limiter.activeRequests).toBe(2);
      r1();
      expect(limiter.activeRequests).toBe(1);
      r2();
      expect(limiter.activeRequests).toBe(0);
    });

    it('超过 maxConcurrency 时阻塞直到信号量释放', async () => {
      const limiter = new AIRateLimiter({ maxConcurrency: 1 });
      const release = await limiter.acquire();
      let acquired = false;
      const pending = limiter.acquire().then((releaseNext) => {
        acquired = true;
        releaseNext();
      });

      await vi.advanceTimersByTimeAsync(250);
      expect(acquired).toBe(false);

      release();
      await vi.advanceTimersByTimeAsync(100);
      await pending;
      expect(acquired).toBe(true);
    });
  });

  describe('RPM 滑动窗口', () => {
    it('超过每分钟限额时等待到下个窗口', async () => {
      const limiter = new AIRateLimiter({ requestsPerMinute: 2, rpmWindowMs: 300 });
      const r1 = await limiter.acquire();
      const r2 = await limiter.acquire();
      r1();
      r2();

      const startedAt = Date.now();
      let acquired = false;
      const pending = limiter.acquire().then((release) => {
        acquired = true;
        release();
      });

      await vi.advanceTimersByTimeAsync(299);
      expect(acquired).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(acquired).toBe(true);
      expect(Date.now() - startedAt).toBe(300);
    });
  });

  describe('并发准入原子性（Promise.all）', () => {
    it('maxConcurrency 下并发 acquire 不超发', async () => {
      const limiter = new AIRateLimiter({ maxConcurrency: 2 });
      let peak = 0;
      let completed = 0;
      const tasks = Array.from({ length: 6 }, async () => {
        const release = await limiter.acquire();
        peak = Math.max(peak, limiter.activeRequests);
        // 立即归还槽位，让后续等待者继续；峰值由 active 记录
        release();
        completed++;
      });

      const allDone = Promise.all(tasks);
      await vi.runAllTimersAsync();
      await allDone;
      expect(completed).toBe(6);
      // 任意时刻同时占用的槽位不得超过 maxConcurrency
      expect(peak).toBeLessThanOrEqual(2);
      expect(limiter.activeRequests).toBe(0);
    });

    it('requestsPerMinute 下并发 acquire 不超发', async () => {
      const limiter = new AIRateLimiter({ requestsPerMinute: 2, rpmWindowMs: 2000 });
      let acquired = 0;
      const pending = Array.from({ length: 4 }, async () => {
        const release = await limiter.acquire();
        acquired++;
        release();
      });

      // 前两个请求已占满 RPM 窗口，在窗口到期前其余请求必须阻塞，而非并发穿透
      await vi.advanceTimersByTimeAsync(1999);
      expect(acquired).toBe(2);

      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(pending);
      expect(acquired).toBe(4);
    });
  });

  describe('429 冷却与熔断', () => {
    it('连续 429 达到阈值后打开熔断', () => {
      const limiter = new AIRateLimiter({ cooldownThreshold: 3, backoffBaseMs: 1000 });
      limiter.notifyRateLimit();
      expect(limiter.getStatus().circuitOpen).toBe(false);
      limiter.notifyRateLimit();
      expect(limiter.getStatus().circuitOpen).toBe(false);
      limiter.notifyRateLimit();
      const status = limiter.getStatus();
      expect(status.circuitOpen).toBe(true);
      expect(status.consecutiveRateLimits).toBe(3);
      expect(status.cooldownRemainingMs).toBeGreaterThan(0);
    });

    it('notifySuccess 清零连续 429 计数', () => {
      const limiter = new AIRateLimiter({ cooldownThreshold: 2 });
      limiter.notifyRateLimit();
      limiter.notifySuccess();
      expect(limiter.getStatus().consecutiveRateLimits).toBe(0);
    });

    it('尊重 Retry-After：服务端时长作为最短等待，抖动不缩短', () => {
      const limiter = new AIRateLimiter({ maxRetryAfterMs: 60000 });
      limiter.notifyRateLimit(5000);
      // 等待必须以完整 Retry-After（5000ms）为底，绝不低于它
      expect(limiter.getStatus().cooldownRemainingMs).toBeGreaterThanOrEqual(5000);
      // 且受 backoffCap 约束
      limiter.notifyRateLimit(999999);
      expect(limiter.getStatus().cooldownRemainingMs).toBeLessThanOrEqual(60000);
    });

    it('冷却期间 acquire 阻塞，冷却过后放行', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const limiter = new AIRateLimiter({
        backoffBaseMs: 100,
        backoffCapMs: 1000,
        cooldownThreshold: 1,
      });
      limiter.notifyRateLimit();
      const before = Date.now();
      let acquired = false;
      const pending = limiter.acquire().then((release) => {
        acquired = true;
        release();
      });

      // Math.random() = 0 => 退避精确为 Math.round(100 * 0.75) = 75ms
      await vi.advanceTimersByTimeAsync(74);
      expect(acquired).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(acquired).toBe(true);
      expect(Date.now() - before).toBe(75);
    });
  });

  describe('中止', () => {
    it('acquire 响应已中止的 signal 抛 AbortError', async () => {
      const limiter = new AIRateLimiter({ requestsPerMinute: 1, rpmWindowMs: 100000 });
      const release = await limiter.acquire();
      release();

      const controller = new AbortController();
      controller.abort();
      await expect(limiter.acquire(controller.signal)).rejects.toThrow('Aborted');
    });
  });

  describe('RPM 与冷却叠加', () => {
    it('取二者中更长的等待', async () => {
      // 先占用一次 RPM 槽位以填满 500ms 滑动窗口；固定随机抖动为下界 300ms
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const limiter = new AIRateLimiter({
        requestsPerMinute: 1,
        rpmWindowMs: 500,
        backoffBaseMs: 400,
        cooldownThreshold: 1,
      });
      const initialRelease = await limiter.acquire();
      initialRelease();

      limiter.notifyRateLimit();
      const start = Date.now();
      let acquired = false;
      const pending = limiter.acquire().then((release) => {
        acquired = true;
        release();
      });

      // 冷却 300ms 结束时仍应被 500ms 的 RPM 滑动窗口阻塞
      await vi.advanceTimersByTimeAsync(300);
      expect(limiter.getStatus().cooldownRemainingMs).toBe(0);
      expect(acquired).toBe(false);

      await vi.advanceTimersByTimeAsync(199);
      expect(acquired).toBe(false);

      // 500ms 时 RPM 窗口释放，精确放行
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(acquired).toBe(true);
      expect(Date.now() - start).toBe(500);
    });
  });

  it('getStatus 暴露配置值', () => {
    const limiter = new AIRateLimiter({
      maxConcurrency: 5,
      requestsPerMinute: 60,
      cooldownThreshold: 4,
    });
    const s = limiter.getStatus();
    expect(s.maxConcurrency).toBe(5);
    expect(s.requestsPerMinute).toBe(60);
    expect(s.circuitOpen).toBe(false);
    expect(s.cooldownRemainingMs).toBe(0);
  });
});

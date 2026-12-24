import { AIRateLimiter, type AIRateLimitConfig } from './aiRequestLimiter';
import { getRetryAfterMsFromError, isRateLimitedError } from './aiService';

export interface AdaptiveBatchRunnerConfig {
  initialConcurrency: number;
  maxConcurrency: number;
  minConcurrency: number;
  targetResponseTime: number;
  maxRetries: number;
  retryDelayBaseMs: number;
  enableAdaptiveConcurrency: boolean;
  /** 暂停状态轮询间隔（毫秒），默认 500ms */
  pausePollIntervalMs: number;
  /** 并发补位轮询间隔（毫秒），默认 100ms：扩容后需尽快补 worker 才能真正提升并行度 */
  concurrencyAdjustIntervalMs: number;
  /** 共享 AI 请求限流配置；不传则使用默认（熔断开启，RPM/并发不限制） */
  rateLimiter?: AIRateLimitConfig;
}

export type RetryExecutionOutcome<TResult> =
  | {
      ok: true;
      value: TResult;
      duration: number;
    }
  | {
      ok: false;
      aborted: boolean;
      error?: Error;
      duration: number;
    };

export interface BatchPoolItemContext<TItem> {
  pendingItems: readonly TItem[];
}

export interface BatchPoolOptions<TItem, TResult> {
  onItemStart?: (item: TItem) => void;
  onItemFinish?: (item: TItem) => void;
  onResult?: (result: TResult) => void;
  onProgress?: (completed: number, total: number, currentConcurrency: number) => void;
  /** 返回 true 时跳出当前 worker 循环，不记录结果也不触发 onResult/onProgress */
  shouldSkipResult?: (result: TResult) => boolean;
  /** 为 true 时捕获单条处理或回调抛出的异常并推进计数，不中断整个工作池 */
  swallowItemErrors?: boolean;
}

const DEFAULT_RUNNER_CONFIG: AdaptiveBatchRunnerConfig = {
  initialConcurrency: 3,
  maxConcurrency: 10,
  minConcurrency: 1,
  targetResponseTime: 5000,
  maxRetries: 3,
  retryDelayBaseMs: 1000,
  enableAdaptiveConcurrency: true,
  pausePollIntervalMs: 500,
  concurrencyAdjustIntervalMs: 100,
  rateLimiter: {
    maxConcurrency: 0,
    requestsPerMinute: 0,
    cooldownThreshold: 3,
    backoffBaseMs: 1000,
    backoffCapMs: 60000,
    maxRetryAfterMs: 60000,
  },
};

export class AdaptiveBatchRunner {
  private readonly config: AdaptiveBatchRunnerConfig;
  private _currentConcurrency: number;
  private responseTimes: number[] = [];
  private aborted = false;
  private paused = false;
  private activeWorkers = 0;
  // 批次级中止信号：所有 worker 的限流等待、AI 请求与重试延迟共用同一信号，
  // 保证 abort() 能立即停下所有仍在阻塞的 worker（而非只停最近一次请求）。
  private readonly batchAbortController = new AbortController();
  private readonly sharedLimiter: AIRateLimiter;

  constructor(config: Partial<AdaptiveBatchRunnerConfig> = {}) {
    this.config = { ...DEFAULT_RUNNER_CONFIG, ...config };
    this._currentConcurrency = this.config.initialConcurrency;
    this.sharedLimiter = new AIRateLimiter(this.config.rateLimiter);
  }

  /** 限流器实例：供外部（请求层 / 测试）复用同一份冷却与统计。 */
  get limiter(): AIRateLimiter {
    return this.sharedLimiter;
  }

  /** 批次级中止信号：供上层预取或业务请求透传。 */
  get signal(): AbortSignal {
    return this.batchAbortController.signal;
  }

  /** 当前自适应并发目标值。 */
  get currentConcurrency(): number {
    return this._currentConcurrency;
  }

  /** 中止整个批次：所有在飞请求、限流等待与重试延迟立即停止。 */
  abort(): void {
    this.aborted = true;
    this.batchAbortController.abort();
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  isAborted(): boolean {
    return this.aborted;
  }

  isPaused(): boolean {
    return this.paused;
  }

  private recordResponseTime(duration: number): void {
    this.responseTimes.push(duration);
    if (this.responseTimes.length > 20) {
      this.responseTimes.shift();
    }

    if (this.config.enableAdaptiveConcurrency && this.responseTimes.length >= 5) {
      this.adjustConcurrency();
    }
  }

  private adjustConcurrency(): void {
    const recentTimes = this.responseTimes.slice(-5);
    const recentAvg = recentTimes.reduce((a, b) => a + b, 0) / recentTimes.length;

    if (recentAvg > this.config.targetResponseTime * 1.5) {
      this._currentConcurrency = Math.max(
        this.config.minConcurrency,
        Math.floor(this._currentConcurrency * 0.8),
      );
    } else if (
      recentAvg < this.config.targetResponseTime * 0.7 &&
      this._currentConcurrency < this.config.maxConcurrency
    ) {
      this._currentConcurrency = Math.min(this.config.maxConcurrency, this._currentConcurrency + 1);
    }
    // 并发收缩后由每个 worker 在循环顶部按活跃数自行退出，
    // 无需额外的粘滞标志（粘滞标志会永久阻断后续扩容）。
  }

  /** 可中止的延迟：abort() 后立即放行，调用方依靠 aborted 标记结束批次。 */
  abortableDelay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const signal = this.batchAbortController.signal;
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort);
    });
  }

  async waitWhilePaused(): Promise<void> {
    while (this.paused && !this.aborted) {
      await this.abortableDelay(this.config.pausePollIntervalMs);
    }
  }

  private calculateRetryDelay(retryCount: number): number {
    const jitter = Math.random() * 500;
    return this.config.retryDelayBaseMs * Math.pow(2, retryCount) + jitter;
  }

  /**
   * 带共享限流器协同、暂停等待与指数退避抖动重试的单条执行器。
   */
  async executeWithRetry<TResult>(
    execute: (signal: AbortSignal) => Promise<TResult>,
  ): Promise<RetryExecutionOutcome<TResult>> {
    const startTime = Date.now();
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      if (this.aborted) {
        return {
          ok: false,
          aborted: true,
          error: new Error('Analysis aborted'),
          duration: Date.now() - startTime,
        };
      }

      await this.waitWhilePaused();

      if (this.aborted) {
        return {
          ok: false,
          aborted: true,
          error: new Error('Analysis aborted'),
          duration: Date.now() - startTime,
        };
      }

      try {
        // 通过共享限流器占用一个请求槽：冷却 / RPM 窗口内会自动等待
        const release = await this.sharedLimiter.acquire(this.batchAbortController.signal);
        try {
          // 起算点放在 acquire 之后：限流排队时间不应计入 provider 响应时长，
          // 否则 429 冷却会把「并发调节」误判为 provider 变慢而持续降并发
          const attemptStart = Date.now();
          const value = await execute(this.batchAbortController.signal);
          if (this.aborted || this.batchAbortController.signal.aborted) {
            return {
              ok: false,
              aborted: true,
              error: new Error('Analysis aborted'),
              duration: Date.now() - startTime,
            };
          }
          const attemptDuration = Date.now() - attemptStart;
          this.sharedLimiter.notifySuccess();
          this.recordResponseTime(attemptDuration);
          return {
            ok: true,
            value,
            duration: Date.now() - startTime,
          };
        } finally {
          release();
        }
      } catch (error) {
        if (this.aborted || this.batchAbortController.signal.aborted) {
          return {
            ok: false,
            aborted: true,
            error: new Error('Analysis aborted'),
            duration: Date.now() - startTime,
          };
        }

        lastError = error instanceof Error ? error : new Error(String(error));

        // 429 / 限流：记入共享限流器，触发全局冷却并采纳服务端 Retry-After
        if (isRateLimitedError(error)) {
          this.sharedLimiter.notifyRateLimit(getRetryAfterMsFromError(error));
        }

        if (attempt < this.config.maxRetries) {
          // 限流场景下，最短等待到全局冷却结束（含 Retry-After），避免与冷却窗口竞争
          const cooldownWait = this.sharedLimiter.getStatus().cooldownRemainingMs;
          const delayMs = Math.max(this.calculateRetryDelay(attempt), cooldownWait);
          // 可中止的等待：abort() 后立即结束等待，由下一轮循环的 aborted 检查兜底返回
          await this.abortableDelay(delayMs);
        }
      }
    }

    return {
      ok: false,
      aborted: false,
      error: lastError,
      duration: Date.now() - startTime,
    };
  }

  /**
   * 动态并发工作池：内置 1000ms 周期的 concurrencyMonitor 扩容与缩容退出。
   */
  async runPool<TItem, TResult>(
    items: TItem[],
    processor: (item: TItem, context: BatchPoolItemContext<TItem>) => Promise<TResult>,
    options: BatchPoolOptions<TItem, TResult> = {},
  ): Promise<TResult[]> {
    const {
      onItemStart,
      onItemFinish,
      onResult,
      onProgress,
      shouldSkipResult,
      swallowItemErrors = false,
    } = options;
    const results: TResult[] = [];
    const pending = [...items];
    const total = items.length;
    let completed = 0;
    // 在途任务数（worker + 监控协程）：作为「批次是否收敛」的唯一权威计数。
    // 不能用 `await Promise.all(workerPromises)` 判收敛——它只捕获调用瞬间的
    // 数组快照，监控协程之后补进来的 worker 不在快照内，会让 runPool 提前返回，
    // 丢掉尾部条目对应的结果。
    let inFlight = 0;
    // drain 唤醒器：在途任务归零时 resolve，避免轮询（abort 后 abortableDelay
    // 会立即 resolve，轮询会退化成忙等甚至挂起）。
    let drainResolve: (() => void) | null = null;

    const onSettled = (): void => {
      inFlight -= 1;
      if (inFlight <= 0 && drainResolve) {
        const resolve = drainResolve;
        drainResolve = null;
        resolve();
      }
    };

    const spawnWorker = (): void => {
      inFlight += 1;
      void worker().then(onSettled, onSettled);
    };

    const worker = async (): Promise<void> => {
      this.activeWorkers++;
      try {
        while (pending.length > 0) {
          if (this.aborted) break;
          // 并发收缩：活跃 worker 数超出新的并发上限时，多出来的 worker 主动退出。
          // 这里用活跃数而不是启动序号判断，避免收缩后序号永久失效导致无法再扩容。
          if (this.activeWorkers > this._currentConcurrency) break;

          await this.waitWhilePaused();
          if (this.aborted) break;
          if (this.activeWorkers > this._currentConcurrency) break;

          // 必须用 length 判空：条目本身可能是 0 / '' / false 等 falsy 值，
          // 用 `if (!item) break` 会把这类合法条目静默丢弃并提前结束 worker。
          if (pending.length === 0) break;
          const item = pending.shift() as TItem;
          onItemStart?.(item);

          try {
            const result = await processor(item, { pendingItems: pending });
            if (shouldSkipResult?.(result)) break;

            completed += 1;
            results.push(result);
            onResult?.(result);
            onProgress?.(completed, total, this.activeWorkers);
          } catch (error) {
            if (swallowItemErrors) {
              completed += 1;
            } else {
              throw error;
            }
          } finally {
            onItemFinish?.(item);
          }
        }
      } finally {
        this.activeWorkers--;
      }
    };

    const initialWorkers = Math.min(this._currentConcurrency, items.length);
    for (let i = 0; i < initialWorkers; i++) {
      spawnWorker();
    }

    const concurrencyMonitor = async (): Promise<void> => {
      while (pending.length > 0 && !this.aborted) {
        // 轮询间隔需要足够短：扩容时必须在待处理条目耗尽前补上 worker，
        // 否则自适应提升只是数字变化，不会带来实际并行度。
        await this.abortableDelay(this.config.concurrencyAdjustIntervalMs);
        if (this.aborted) break;

        // 一次补齐缺口，避免每秒只补一个 worker 造成的扩容滞后。
        // 缺口以当前并发上限为准，收缩后缺口为负、自然不补。
        const deficit = this._currentConcurrency - this.activeWorkers;
        for (let i = 0; i < deficit && pending.length > 0 && !this.aborted; i++) {
          spawnWorker();
        }
      }
    };

    inFlight += 1;
    void concurrencyMonitor().then(onSettled, onSettled);

    // 收敛：等待「在途任务清零」。若已经归零（空批次或极短批次）则直接返回。
    if (inFlight > 0) {
      await new Promise<void>((resolve) => {
        drainResolve = resolve;
      });
    }

    return results;
  }

  getStats(): {
    averageResponseTime: number;
    currentConcurrency: number;
    totalRequests: number;
  } {
    const avgTime =
      this.responseTimes.length > 0
        ? this.responseTimes.reduce((a, b) => a + b, 0) / this.responseTimes.length
        : 0;

    return {
      averageResponseTime: Math.round(avgTime),
      currentConcurrency: this._currentConcurrency,
      totalRequests: this.responseTimes.length,
    };
  }
}

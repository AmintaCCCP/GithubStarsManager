import { describe, it, expect, vi, afterEach } from 'vitest';
import { AIAnalysisOptimizer, AnalysisResult, AnalysisTask } from './aiAnalysisOptimizer';
import type { AIService } from './aiService';
import type { GitHubApiService } from './githubApi';
import { AIRequestError } from './aiService';
import type { Repository } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: { getState: () => ({ routeMode: 'auto' }) },
}));

function makeRepo(id: number): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `acme/repo-${id}`,
    description: null,
    html_url: `https://github.com/acme/repo-${id}`,
    stargazers_count: 0,
    forks_count: 0,
    forks: 0,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-06-01T00:00:00Z',
    pushed_at: '2024-06-01T00:00:00Z',
    owner: { login: 'owner', avatar_url: '' },
    topics: [],
  };
}

function makeTask(id: number): AnalysisTask {
  return { repo: makeRepo(id), readmeContent: '# readme', retries: 0 };
}

describe('AIAnalysisOptimizer 与共享限流器集成', () => {
  it('遭遇 429 时记录到限流器、等待后重试成功，并清零计数', async () => {
    const optimizer = new AIAnalysisOptimizer({
      maxRetries: 2,
      retryDelayBaseMs: 1,
      rateLimiter: {
        maxConcurrency: 0,
        requestsPerMinute: 0,
        cooldownThreshold: 3,
        backoffBaseMs: 10,
        backoffCapMs: 120,
        maxRetryAfterMs: 50,
      },
    });

    const analyze = vi
      .fn()
      .mockRejectedValueOnce(new AIRequestError('rate limited', 429, 200000))
      .mockResolvedValueOnce({ summary: 'ok', tags: [], platforms: [] });
    const fakeAi = { analyzeRepository: analyze } as unknown as AIService;

    const result = await optimizer.analyzeWithRetry(makeTask(1), fakeAi, []);

    expect(result.success).toBe(true);
    expect(analyze).toHaveBeenCalledTimes(2);
    // 成功后将连续 429 计数复位
    expect(optimizer.limiter.getStatus().consecutiveRateLimits).toBe(0);
  });

  it('连续 429 超过阈值触发熔断，重试耗尽后返回失败', async () => {
    const optimizer = new AIAnalysisOptimizer({
      maxRetries: 2,
      retryDelayBaseMs: 1,
      rateLimiter: {
        maxConcurrency: 0,
        requestsPerMinute: 0,
        cooldownThreshold: 2,
        backoffBaseMs: 5,
        backoffCapMs: 50,
        maxRetryAfterMs: 30,
      },
    });

    const analyze = vi.fn().mockRejectedValue(new AIRequestError('too many requests', 429));
    const fakeAi = { analyzeRepository: analyze } as unknown as AIService;

    const result = await optimizer.analyzeWithRetry(makeTask(2), fakeAi, []);

    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(AIRequestError);
    // 3 次调用 >= 阈值 2 => 熔断打开
    expect(optimizer.limiter.getStatus().circuitOpen).toBe(true);
    expect(optimizer.limiter.getStatus().consecutiveRateLimits).toBe(3);
  });

  it('非限流错误不受 RateLimiter 冷却影响', async () => {
    const optimizer = new AIAnalysisOptimizer({
      maxRetries: 1,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0, cooldownThreshold: 2 },
    });

    const analyze = vi
      .fn()
      .mockRejectedValueOnce(new Error('some server error'))
      .mockResolvedValueOnce({ summary: 'ok', tags: [], platforms: [] });
    const fakeAi = { analyzeRepository: analyze } as unknown as AIService;

    const result = await optimizer.analyzeWithRetry(makeTask(3), fakeAi, []);

    expect(result.success).toBe(true);
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(optimizer.limiter.getStatus().consecutiveRateLimits).toBe(0);
  });

  it('abort() 立即停止阻塞在限流等待与重试延迟中的 worker', async () => {
    const optimizer = new AIAnalysisOptimizer({
      maxRetries: 3,
      retryDelayBaseMs: 10000,
      rateLimiter: {
        maxConcurrency: 0,
        requestsPerMinute: 0,
        cooldownThreshold: 1,
        backoffBaseMs: 10000,
        backoffCapMs: 10000,
        maxRetryAfterMs: 10000,
      },
    });

    vi.useFakeTimers();
    try {
      const analyze = vi.fn().mockRejectedValue(new AIRequestError('too many requests', 429));
      const fakeAi = { analyzeRepository: analyze } as unknown as AIService;

      // 第一个任务触发 429 后陷入长重试延迟；第二个任务阻塞在限流器 acquire
      const first = optimizer.analyzeWithRetry(makeTask(4), fakeAi, []);
      const second = optimizer.analyzeWithRetry(makeTask(5), fakeAi, []);

      // 推进少量虚拟时间让两个任务进入阻塞状态，随后中止整个批次
      await vi.advanceTimersByTimeAsync(100);
      const start = Date.now();
      optimizer.abort();

      // 无需推进 10s 冷却/重试定时器即可立即结算
      const [r1, r2] = await Promise.all([first, second]);

      expect(Date.now() - start).toBe(0);
      expect(r1.success).toBe(false);
      expect(r1.error?.message).toBe('Analysis aborted');
      expect(r2.success).toBe(false);
      expect(r2.error?.message).toBe('Analysis aborted');
    } finally {
      vi.useRealTimers();
    }
  });

  it('abort() 立即结束流水线，即使 README 请求仍在飞行', async () => {
    const optimizer = new AIAnalysisOptimizer({
      maxRetries: 0,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const analyze = vi.fn().mockResolvedValue({ summary: 'ok', tags: [], platforms: [] });
    const fakeAi = { analyzeRepository: analyze } as unknown as AIService;

    // README 拉取在收到 batch 信号中止前一直挂起：验证信号确实被传到了请求 API
    let resolveReadmeStarted = () => {};
    const readmeStarted = new Promise<void>((resolve) => {
      resolveReadmeStarted = resolve;
    });
    const readmeAborted = vi.fn();
    const githubApi = {
      getRepositoryReadme: vi.fn((_owner: string, _repo: string, signal?: AbortSignal) => {
        resolveReadmeStarted();
        return new Promise<string>((_resolve, reject) => {
          const onAbort = () => {
            readmeAborted();
            reject(new Error('Aborted'));
          };
          if (!signal) {
            reject(new Error('Missing AbortSignal'));
          } else if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener('abort', onAbort, { once: true });
          }
        });
      }),
    } as unknown as GitHubApiService;

    const pending = optimizer.analyzeRepositoriesPipelined(
      [makeRepo(6), makeRepo(7)],
      githubApi,
      fakeAi,
      [],
    );

    // 等 README 请求真正启动后再中止整个批次，避免固定延时与请求启动竞速
    await readmeStarted;
    optimizer.abort();
    await pending;

    expect(githubApi.getRepositoryReadme).toHaveBeenCalled();
    // 断言 README 请求确实收到了中止信号，而非流水线提前返回放任其挂起
    expect(readmeAborted).toHaveBeenCalled();
  });
});

describe('AIAnalysisOptimizer worker pool (analyzeRepositories & analyzeRepositoriesPipelined)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  type PoolMode = 'batch' | 'pipelined';

  const runPool = (
    mode: PoolMode,
    optimizer: AIAnalysisOptimizer,
    repos: Repository[],
    aiService: AIService,
    options?: {
      readmeCache?: Map<number, string>;
      githubApi?: GitHubApiService;
      onProgress?: (completed: number, total: number, currentConcurrency: number) => void;
      onResult?: (result: AnalysisResult) => void;
    },
  ) => {
    if (mode === 'batch') {
      const cache = options?.readmeCache ?? new Map(repos.map((r) => [r.id, `# readme ${r.id}`]));
      return optimizer.analyzeRepositories(
        repos,
        cache,
        aiService,
        ['Dev Tools'],
        'hints',
        options?.onProgress,
        options?.onResult,
      );
    }

    const githubApi =
      options?.githubApi ??
      ({
        getRepositoryReadme: vi.fn(async (_owner: string, name: string) => `# readme ${name}`),
      } as unknown as GitHubApiService);

    return optimizer.analyzeRepositoriesPipelined(
      repos,
      githubApi,
      aiService,
      ['Dev Tools'],
      'hints',
      options?.onProgress,
      options?.onResult,
    );
  };

  describe.each<PoolMode>(['batch', 'pipelined'])('%s mode', (mode) => {
    it('halts new work pickup on pause() and continues after resume()', async () => {
      vi.useFakeTimers();
      const optimizer = new AIAnalysisOptimizer({
        initialConcurrency: 1,
        maxRetries: 0,
        enableAdaptiveConcurrency: false,
        rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
      });

      const startedRepoIds: number[] = [];
      let releaseFirst = () => {};
      const firstStarted = new Promise<void>((resolve) => {
        let called = false;
        releaseFirst = () => {
          if (!called) {
            called = true;
            resolve();
          }
        };
      });
      let finishFirst = () => {};
      const firstTaskDone = new Promise<void>((resolve) => {
        finishFirst = resolve;
      });

      const analyzeRepository = vi.fn(async (repo: Repository) => {
        startedRepoIds.push(repo.id);
        if (repo.id === 1) {
          releaseFirst();
          await firstTaskDone;
        }
        return { summary: `summary-${repo.id}`, tags: ['ts'], platforms: ['web'] };
      });
      const fakeAi = { analyzeRepository } as unknown as AIService;

      const repos = [makeRepo(1), makeRepo(2), makeRepo(3)];
      const runPromise = runPool(mode, optimizer, repos, fakeAi);

      await firstStarted;
      optimizer.pause();
      finishFirst();

      // Let paused worker spin through waitWhilePaused intervals without picking up repo 2
      await vi.advanceTimersByTimeAsync(1500);
      expect(startedRepoIds).toEqual([1]);

      optimizer.resume();
      await vi.advanceTimersByTimeAsync(1500);
      const results = await runPromise;

      expect(startedRepoIds).toEqual([1, 2, 3]);
      expect(results).toHaveLength(3);
      expect(results.every((r) => r.success)).toBe(true);
    });

    it('stops promptly on abort() during active worker execution without starting remaining items', async () => {
      const optimizer = new AIAnalysisOptimizer({
        initialConcurrency: 1,
        maxRetries: 0,
        enableAdaptiveConcurrency: false,
        rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
      });

      let markStarted = () => {};
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const aiAborted = vi.fn();
      const startedRepoIds: number[] = [];

      const analyzeRepository = vi.fn(
        (
          repo: Repository,
          _readme: string,
          _cats: string[],
          _hints?: string,
          signal?: AbortSignal,
        ) => {
          startedRepoIds.push(repo.id);
          markStarted();
          return new Promise((_resolve, reject) => {
            const onAbort = () => {
              aiAborted();
              reject(new Error('Aborted'));
            };
            if (signal?.aborted) {
              onAbort();
            } else {
              signal?.addEventListener('abort', onAbort, { once: true });
            }
          });
        },
      );
      const fakeAi = { analyzeRepository } as unknown as AIService;

      const repos = [makeRepo(10), makeRepo(11), makeRepo(12)];
      const runPromise = runPool(mode, optimizer, repos, fakeAi);

      await started;
      optimizer.abort();
      await runPromise;

      expect(aiAborted).toHaveBeenCalledTimes(1);
      expect(startedRepoIds).toEqual([10]);
    });

    it('invokes onResult before onProgress with expected progress arguments', async () => {
      const optimizer = new AIAnalysisOptimizer({
        initialConcurrency: 1,
        maxRetries: 0,
        enableAdaptiveConcurrency: false,
        rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
      });

      const events: string[] = [];
      const progressCalls: Array<[number, number, number]> = [];
      const receivedReadmes: Array<[number, string]> = [];

      const analyzeRepository = vi.fn(async (repo: Repository, readme: string) => {
        receivedReadmes.push([repo.id, readme]);
        return { summary: `ok-${repo.id}`, tags: [], platforms: [] };
      });
      const fakeAi = { analyzeRepository } as unknown as AIService;

      const repos = [makeRepo(21), makeRepo(22), makeRepo(23)];
      const readmeCache = new Map<number, string>([
        [21, '# custom 21'],
        [23, '# custom 23'],
      ]);

      const results = await runPool(mode, optimizer, repos, fakeAi, {
        readmeCache,
        onResult: (result) => {
          events.push(`result:${result.repo.id}`);
        },
        onProgress: (completed, total, activeWorkers) => {
          events.push(`progress:${completed}/${total}`);
          progressCalls.push([completed, total, activeWorkers]);
        },
      });

      expect(results).toHaveLength(3);
      expect(events).toEqual([
        'result:21',
        'progress:1/3',
        'result:22',
        'progress:2/3',
        'result:23',
        'progress:3/3',
      ]);
      expect(progressCalls).toEqual([
        [1, 3, 1],
        [2, 3, 1],
        [3, 3, 1],
      ]);

      if (mode === 'batch') {
        expect(receivedReadmes).toEqual([
          [21, '# custom 21'],
          [22, ''],
          [23, '# custom 23'],
        ]);
      }
    });

    it('scales up workers dynamically via concurrencyMonitor when responses are fast', async () => {
      vi.useFakeTimers();
      const optimizer = new AIAnalysisOptimizer({
        initialConcurrency: 1,
        maxConcurrency: 3,
        minConcurrency: 1,
        targetResponseTime: 5000,
        maxRetries: 0,
        enableAdaptiveConcurrency: true,
        rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
      });

      let inFlight = 0;
      let peakInFlight = 0;

      const analyzeRepository = vi.fn(async (repo: Repository) => {
        inFlight++;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          // First 5 requests are very fast (10ms < 5000 * 0.7) to trigger scale-up;
          // later requests stay in flight across the 1000ms monitor tick so a 2nd worker can overlap.
          const delayMs = repo.id <= 5 ? 10 : 1500;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          return { summary: `fast-${repo.id}`, tags: [], platforms: [] };
        } finally {
          inFlight--;
        }
      });
      const fakeAi = { analyzeRepository } as unknown as AIService;

      const repos = Array.from({ length: 8 }, (_, idx) => makeRepo(idx + 1));
      const runPromise = runPool(mode, optimizer, repos, fakeAi);

      await vi.advanceTimersByTimeAsync(10000);
      const results = await runPromise;

      expect(results).toHaveLength(8);
      expect(optimizer.getStats().currentConcurrency).toBeGreaterThan(1);
      expect(peakInFlight).toBeGreaterThanOrEqual(2);
    });

    it('scales down workers dynamically when responses exceed targetResponseTime', async () => {
      vi.useFakeTimers();
      const optimizer = new AIAnalysisOptimizer({
        initialConcurrency: 3,
        maxConcurrency: 5,
        minConcurrency: 1,
        targetResponseTime: 100,
        maxRetries: 0,
        enableAdaptiveConcurrency: true,
        rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
      });

      const reportedActiveWorkers: number[] = [];
      const analyzeRepository = vi.fn(async (repo: Repository) => {
        // 300ms > targetResponseTime * 1.5 (150ms) triggers scale-down after 5 samples
        await new Promise((resolve) => setTimeout(resolve, 300));
        return { summary: `slow-${repo.id}`, tags: [], platforms: [] };
      });
      const fakeAi = { analyzeRepository } as unknown as AIService;

      const repos = Array.from({ length: 12 }, (_, idx) => makeRepo(idx + 1));
      const runPromise = runPool(mode, optimizer, repos, fakeAi, {
        onProgress: (_completed, _total, activeWorkers) => {
          reportedActiveWorkers.push(activeWorkers);
        },
      });

      await vi.advanceTimersByTimeAsync(20000);
      const results = await runPromise;

      expect(results).toHaveLength(12);
      expect(optimizer.getStats().currentConcurrency).toBeLessThan(3);
      // Confirm excess worker exited during the run
      expect(reportedActiveWorkers[reportedActiveWorkers.length - 1]).toBeLessThan(3);
    });

    it('continues processing remaining repos if onResult throws unexpectedly', async () => {
      const optimizer = new AIAnalysisOptimizer({
        initialConcurrency: 1,
        maxRetries: 0,
        enableAdaptiveConcurrency: false,
        rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
      });

      const analyzeRepository = vi.fn(async (repo: Repository) => ({
        summary: `ok-${repo.id}`,
        tags: [],
        platforms: [],
      }));
      const fakeAi = { analyzeRepository } as unknown as AIService;

      const progressCompleted: number[] = [];
      const results = await runPool(mode, optimizer, [makeRepo(31), makeRepo(32)], fakeAi, {
        onResult: (result) => {
          if (result.repo.id === 31) {
            throw new Error('unexpected callback error');
          }
        },
        onProgress: (completed) => {
          progressCompleted.push(completed);
        },
      });

      expect(results).toHaveLength(2);
      // First item increments completedCount before onResult and again in catch; second item increments once -> 3
      expect(progressCompleted).toEqual([3]);
    });
  });

  it('analyzeRepositoriesPipelined prefetches up to currentConcurrency * 2 queued READMEs without duplicate concurrent fetches', async () => {
    const optimizer = new AIAnalysisOptimizer({
      initialConcurrency: 2,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const readmeResolvers = new Map<string, (content: string) => void>();
    const readmeCallCounts = new Map<string, number>();

    const githubApi = {
      getRepositoryReadme: vi.fn((_owner: string, name: string) => {
        readmeCallCounts.set(name, (readmeCallCounts.get(name) ?? 0) + 1);
        return new Promise<string>((resolve) => {
          readmeResolvers.set(name, resolve);
        });
      }),
    } as unknown as GitHubApiService;

    const analyzeResolvers = new Map<number, () => void>();
    const analyzeRepository = vi.fn((repo: Repository) => {
      return new Promise<{ summary: string; tags: string[]; platforms: string[] }>((resolve) => {
        analyzeResolvers.set(repo.id, () =>
          resolve({ summary: `ok-${repo.id}`, tags: [], platforms: [] }),
        );
      });
    });
    const fakeAi = { analyzeRepository } as unknown as AIService;

    const repos = Array.from({ length: 7 }, (_, idx) => makeRepo(idx + 1));
    const runPromise = optimizer.analyzeRepositoriesPipelined(repos, githubApi, fakeAi, []);

    // Wait for initial 2 workers to shift repo-1 and repo-2 and start fetching their READMEs
    await vi.waitFor(() => {
      expect(readmeResolvers.has('repo-1')).toBe(true);
      expect(readmeResolvers.has('repo-2')).toBe(true);
    });
    expect(readmeCallCounts.size).toBe(2);

    // Resolve repo-1 README: pendingRepos has [repo-3, repo-4, repo-5, repo-6, repo-7].
    // Lookahead should prefetch currentConcurrency * 2 = 4 queued repos (repo-3..repo-6), not repo-7.
    readmeResolvers.get('repo-1')!('# readme 1');
    await vi.waitFor(() => {
      expect(readmeResolvers.has('repo-6')).toBe(true);
    });
    expect(Array.from(readmeCallCounts.keys()).sort()).toEqual([
      'repo-1',
      'repo-2',
      'repo-3',
      'repo-4',
      'repo-5',
      'repo-6',
    ]);
    expect(readmeCallCounts.has('repo-7')).toBe(false);

    // Resolve repo-2 README: lookahead triggers again over the exact same pendingRepos [repo-3..repo-6]
    // and must deduplicate against in-flight readmeFetching entries.
    readmeResolvers.get('repo-2')!('# readme 2');
    await vi.waitFor(() => {
      expect(analyzeResolvers.has(1)).toBe(true);
      expect(analyzeResolvers.has(2)).toBe(true);
    });
    for (const name of ['repo-1', 'repo-2', 'repo-3', 'repo-4', 'repo-5', 'repo-6']) {
      expect(readmeCallCounts.get(name)).toBe(1);
    }

    // Complete all remaining READMEs and AI analyses
    for (let id = 3; id <= 7; id++) {
      const name = `repo-${id}`;
      // Resolve already-started READMEs and any newly started ones
      if (readmeResolvers.has(name)) {
        readmeResolvers.get(name)!(`# readme ${id}`);
      }
    }
    // Drain remaining tasks dynamically
    const drain = async () => {
      while (true) {
        let progressed = false;
        for (const [name, resolve] of Array.from(readmeResolvers.entries())) {
          readmeResolvers.delete(name);
          resolve(`# ${name}`);
          progressed = true;
        }
        for (const [id, resolve] of Array.from(analyzeResolvers.entries())) {
          analyzeResolvers.delete(id);
          resolve();
          progressed = true;
        }
        if (!progressed) {
          await new Promise((r) => setTimeout(r, 10));
        }
        if (
          analyzeRepository.mock.calls.length === 7 &&
          analyzeResolvers.size === 0 &&
          readmeResolvers.size === 0
        ) {
          break;
        }
      }
    };

    const [results] = await Promise.all([runPromise, drain()]);
    expect(results).toHaveLength(7);
    expect(readmeCallCounts.get('repo-7')).toBe(1);
    for (let id = 1; id <= 7; id++) {
      expect(readmeCallCounts.get(`repo-${id}`)).toBe(1);
    }
  });
});

describe('AIAnalysisOptimizer GraphQL batch README fetching', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prefetchReadmes batches 64 repos into 2 GraphQL calls (32 each) without 100ms inter-batch sleep', async () => {
    const optimizer = new AIAnalysisOptimizer();
    const graphqlFetchRepositoryReadmes = vi.fn(
      async (fullNames: string[], options?: { signal?: AbortSignal; batchSize?: number }) => {
        void options;
        const map = new Map<string, string>();
        for (const fullName of fullNames) {
          map.set(fullName, `# README for ${fullName}`);
        }
        return map;
      },
    );
    const getRepositoryReadme = vi.fn();
    const githubApi = {
      canUseGraphQL: vi.fn(() => true),
      graphqlFetchRepositoryReadmes,
      getRepositoryReadme,
    } as unknown as GitHubApiService;

    vi.useFakeTimers();
    try {
      const repos = Array.from({ length: 64 }, (_, idx) => makeRepo(idx + 1));
      const progressCalls: Array<[number, number]> = [];
      const start = Date.now();
      const cache = await optimizer.prefetchReadmes(repos, githubApi, (completed, total) => {
        progressCalls.push([completed, total]);
      });

      expect(graphqlFetchRepositoryReadmes).toHaveBeenCalledTimes(2);
      expect(graphqlFetchRepositoryReadmes.mock.calls[0][0]).toHaveLength(32);
      expect(graphqlFetchRepositoryReadmes.mock.calls[1][0]).toHaveLength(32);
      expect(graphqlFetchRepositoryReadmes.mock.calls[0][1]?.batchSize).toBe(32);
      expect(getRepositoryReadme).not.toHaveBeenCalled();
      expect(progressCalls).toEqual([
        [32, 64],
        [64, 64],
      ]);
      expect(cache.size).toBe(64);
      expect(cache.get(1)).toBe('# README for acme/repo-1');
      expect(cache.get(64)).toBe('# README for acme/repo-64');
      // 假时钟下未推进任何定时器即完成，证明无多余退避等待
      expect(Date.now() - start).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefetchReadmes compresses 500 repos into 16 GraphQL batch requests with 0 REST requests', async () => {
    const optimizer = new AIAnalysisOptimizer();
    const graphqlFetchRepositoryReadmes = vi.fn(async (fullNames: string[]) => {
      const map = new Map<string, string>();
      for (const fullName of fullNames) {
        map.set(fullName, `content:${fullName}`);
      }
      return map;
    });
    const getRepositoryReadme = vi.fn();
    const githubApi = {
      canUseGraphQL: vi.fn(() => true),
      graphqlFetchRepositoryReadmes,
      getRepositoryReadme,
    } as unknown as GitHubApiService;

    const repos = Array.from({ length: 500 }, (_, idx) => makeRepo(idx + 1));
    const cache = await optimizer.prefetchReadmes(repos, githubApi);

    expect(graphqlFetchRepositoryReadmes).toHaveBeenCalledTimes(16);
    expect(getRepositoryReadme).not.toHaveBeenCalled();
    expect(cache.size).toBe(500);
    expect(cache.get(500)).toBe('content:acme/repo-500');
  });

  it('prefetchReadmes honors pause()/resume() between GraphQL chunks and aborts in-flight chunk on abort()', async () => {
    vi.useFakeTimers();
    const optimizer = new AIAnalysisOptimizer();
    let chunkCount = 0;

    const graphqlFetchRepositoryReadmes = vi.fn(
      async (fullNames: string[], options?: { signal?: AbortSignal }) => {
        chunkCount++;
        if (chunkCount === 1) {
          optimizer.pause();
        }
        const map = new Map<string, string>();
        for (const fullName of fullNames) {
          map.set(fullName, `readme:${fullName}`);
        }
        if (options?.signal?.aborted) {
          throw new Error('Aborted');
        }
        return map;
      },
    );
    const githubApi = {
      canUseGraphQL: vi.fn(() => true),
      graphqlFetchRepositoryReadmes,
      getRepositoryReadme: vi.fn(),
    } as unknown as GitHubApiService;

    const repos = Array.from({ length: 64 }, (_, idx) => makeRepo(idx + 1));
    const runPromise = optimizer.prefetchReadmes(repos, githubApi);

    await vi.advanceTimersByTimeAsync(1500);
    // Paused after chunk 1 — chunk 2 must not start yet
    expect(graphqlFetchRepositoryReadmes).toHaveBeenCalledTimes(1);

    optimizer.resume();
    await vi.advanceTimersByTimeAsync(1000);
    const cache = await runPromise;
    expect(graphqlFetchRepositoryReadmes).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(64);

    // Abort mid-flight
    vi.useRealTimers();
    const abortOptimizer = new AIAnalysisOptimizer();
    let signalAborted = false;
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const hangingApi = {
      canUseGraphQL: vi.fn(() => true),
      graphqlFetchRepositoryReadmes: vi.fn(
        (_fullNames: string[], options?: { signal?: AbortSignal }) => {
          markStarted();
          return new Promise<Map<string, string>>((_resolve, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => {
                signalAborted = true;
                reject(new Error('Aborted'));
              },
              { once: true },
            );
          });
        },
      ),
      getRepositoryReadme: vi.fn(),
    } as unknown as GitHubApiService;

    const pendingAbort = abortOptimizer.prefetchReadmes(repos, hangingApi);
    await started;
    abortOptimizer.abort();
    await pendingAbort;
    expect(signalAborted).toBe(true);
    expect(hangingApi.graphqlFetchRepositoryReadmes).toHaveBeenCalledTimes(1);
  });

  it('prefetchReadmes falls back to bounded concurrent REST pool without fixed 100ms sleep when GraphQL is unavailable', async () => {
    const optimizer = new AIAnalysisOptimizer();
    let inFlight = 0;
    let peakInFlight = 0;

    const getRepositoryReadme = vi.fn(async (_owner: string, name: string) => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 5));
        return `# rest ${name}`;
      } finally {
        inFlight--;
      }
    });
    const githubApi = {
      canUseGraphQL: vi.fn(() => false),
      graphqlFetchRepositoryReadmes: vi.fn(),
      getRepositoryReadme,
    } as unknown as GitHubApiService;

    const repos = Array.from({ length: 20 }, (_, idx) => makeRepo(idx + 1));
    const cache = await optimizer.prefetchReadmes(repos, githubApi);

    expect(githubApi.graphqlFetchRepositoryReadmes).not.toHaveBeenCalled();
    expect(getRepositoryReadme).toHaveBeenCalledTimes(20);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(8);
    expect(cache.size).toBe(20);
    expect(cache.get(20)).toBe('# rest repo-20');
  });

  it('analyzeRepositoriesPipelined deduplicates GraphQL batch fetches across concurrent workers and preserves stats', async () => {
    const optimizer = new AIAnalysisOptimizer({
      initialConcurrency: 4,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const requestedFullNames: string[] = [];
    const graphqlFetchRepositoryReadmes = vi.fn(async (fullNames: string[]) => {
      requestedFullNames.push(...fullNames);
      await new Promise((r) => setTimeout(r, 5));
      const map = new Map<string, string>();
      for (const fullName of fullNames) {
        map.set(fullName, `# gql ${fullName}`);
      }
      return map;
    });
    const getRepositoryReadme = vi.fn();
    const githubApi = {
      canUseGraphQL: vi.fn(() => true),
      graphqlFetchRepositoryReadmes,
      getRepositoryReadme,
    } as unknown as GitHubApiService;

    const seenReadmes = new Map<number, string>();
    const fakeAi = {
      analyzeRepository: vi.fn(async (repo: Repository, readme: string) => {
        seenReadmes.set(repo.id, readme);
        return { summary: `ok-${repo.id}`, tags: [], platforms: [] };
      }),
    } as unknown as AIService;

    const repos = Array.from({ length: 64 }, (_, idx) => makeRepo(idx + 1));
    const results = await optimizer.analyzeRepositoriesPipelined(repos, githubApi, fakeAi, []);

    expect(results).toHaveLength(64);
    expect(results.every((r) => r.success)).toBe(true);
    expect(graphqlFetchRepositoryReadmes).toHaveBeenCalledTimes(2);
    expect(getRepositoryReadme).not.toHaveBeenCalled();
    // Every repo requested exactly once (no duplicate fetches across 4 concurrent workers)
    expect(requestedFullNames).toHaveLength(64);
    expect(new Set(requestedFullNames).size).toBe(64);
    expect(seenReadmes.get(1)).toBe('# gql acme/repo-1');
    expect(seenReadmes.get(64)).toBe('# gql acme/repo-64');
    expect(optimizer.getStats().totalRequests).toBe(20);
  });

  it('analyzeRepositoriesPipelined falls back to REST pool when GraphQL batch throws', async () => {
    const optimizer = new AIAnalysisOptimizer({
      initialConcurrency: 2,
      maxRetries: 0,
      enableAdaptiveConcurrency: false,
      rateLimiter: { maxConcurrency: 0, requestsPerMinute: 0 },
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const graphqlFetchRepositoryReadmes = vi.fn().mockRejectedValue(new Error('GraphQL 502'));
    const getRepositoryReadme = vi.fn(async (_owner: string, name: string) => `# fallback ${name}`);
    const githubApi = {
      canUseGraphQL: vi.fn(() => true),
      graphqlFetchRepositoryReadmes,
      getRepositoryReadme,
    } as unknown as GitHubApiService;

    const received: Array<[number, string]> = [];
    const fakeAi = {
      analyzeRepository: vi.fn(async (repo: Repository, readme: string) => {
        received.push([repo.id, readme]);
        return { summary: `ok-${repo.id}`, tags: [], platforms: [] };
      }),
    } as unknown as AIService;

    const repos = [makeRepo(1), makeRepo(2), makeRepo(3)];
    const results = await optimizer.analyzeRepositoriesPipelined(repos, githubApi, fakeAi, []);
    warnSpy.mockRestore();

    expect(results).toHaveLength(3);
    expect(results.every((r) => r.success)).toBe(true);
    expect(getRepositoryReadme).toHaveBeenCalledTimes(3);
    expect(received.sort((a, b) => a[0] - b[0])).toEqual([
      [1, '# fallback repo-1'],
      [2, '# fallback repo-2'],
      [3, '# fallback repo-3'],
    ]);
  });
});

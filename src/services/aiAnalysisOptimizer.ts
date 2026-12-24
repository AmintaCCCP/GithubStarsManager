import { Repository } from '../types';
import { AIService } from './aiService';
import { GitHubApiService } from './githubApi';
import { backend } from './backendAdapter';
import { shouldBypassBackend } from './routeMode';
import { AIRateLimiter, AIRateLimitConfig } from './aiRequestLimiter';
import { AdaptiveBatchRunner } from './adaptiveBatchRunner';

export interface AnalysisTask {
  repo: Repository;
  readmeContent: string;
  retries: number;
  startTime?: number;
}

export interface AnalysisResult {
  repo: Repository;
  success: boolean;
  summary?: string;
  tags?: string[];
  platforms?: string[];
  category?: string;
  error?: Error;
  duration: number;
}

export interface OptimizerConfig {
  initialConcurrency: number;
  maxConcurrency: number;
  minConcurrency: number;
  targetResponseTime: number;
  batchDelayMs: number;
  maxRetries: number;
  retryDelayBaseMs: number;
  enableAdaptiveConcurrency: boolean;
  /** 共享 AI 请求限流配置；不传则使用默认（熔断开启，RPM/并发不限制） */
  rateLimiter?: AIRateLimitConfig;
}

const GRAPHQL_README_BATCH_SIZE = 32;
const FALLBACK_README_CONCURRENCY = 8;

const DEFAULT_CONFIG: OptimizerConfig = {
  initialConcurrency: 3,
  maxConcurrency: 10,
  minConcurrency: 1,
  targetResponseTime: 5000,
  batchDelayMs: 100,
  maxRetries: 3,
  retryDelayBaseMs: 1000,
  enableAdaptiveConcurrency: true,
  rateLimiter: {
    maxConcurrency: 0,
    requestsPerMinute: 0,
    cooldownThreshold: 3,
    backoffBaseMs: 1000,
    backoffCapMs: 60000,
    maxRetryAfterMs: 60000,
  },
};

export class AIAnalysisOptimizer {
  private readonly runner: AdaptiveBatchRunner;

  constructor(config: Partial<OptimizerConfig> = {}) {
    const merged = { ...DEFAULT_CONFIG, ...config };
    this.runner = new AdaptiveBatchRunner({
      initialConcurrency: merged.initialConcurrency,
      maxConcurrency: merged.maxConcurrency,
      minConcurrency: merged.minConcurrency,
      targetResponseTime: merged.targetResponseTime,
      maxRetries: merged.maxRetries,
      retryDelayBaseMs: merged.retryDelayBaseMs,
      enableAdaptiveConcurrency: merged.enableAdaptiveConcurrency,
      pausePollIntervalMs: 500,
      rateLimiter: merged.rateLimiter,
    });
  }

  /** 限流器实例：供外部（请求层 / 测试）复用同一份冷却与统计。 */
  get limiter(): AIRateLimiter {
    return this.runner.limiter;
  }

  /** 中止整个批次：所有在飞请求、限流等待与重试延迟立即停止。 */
  abort(): void {
    this.runner.abort();
  }

  pause(): void {
    this.runner.pause();
  }

  resume(): void {
    this.runner.resume();
  }

  isAborted(): boolean {
    return this.runner.isAborted();
  }

  isPaused(): boolean {
    return this.runner.isPaused();
  }

  private async fetchReadme(
    repo: Repository,
    githubApi: GitHubApiService,
    signal?: AbortSignal,
  ): Promise<string> {
    if (this.runner.isAborted() || signal?.aborted) return '';
    await this.runner.waitWhilePaused();
    if (this.runner.isAborted() || signal?.aborted) return '';

    try {
      if (!shouldBypassBackend() && backend.isAvailable) {
        const [owner, name] = repo.full_name.split('/');
        return await backend.getRepositoryReadme(owner, name, signal);
      }
      const [owner, name] = repo.full_name.split('/');
      return await githubApi.getRepositoryReadme(owner, name, signal);
    } catch (error) {
      if (this.runner.isAborted() || signal?.aborted) return '';
      console.warn(`Failed to fetch README for ${repo.full_name}:`, error);
      return '';
    }
  }

  private canUseBatchGraphQLReadme(githubApi: GitHubApiService): boolean {
    return (
      typeof githubApi.canUseGraphQL === 'function' &&
      typeof githubApi.graphqlFetchRepositoryReadmes === 'function' &&
      githubApi.canUseGraphQL()
    );
  }

  private async fetchReadmesFallbackPool(
    repos: Repository[],
    githubApi: GitHubApiService,
    signal: AbortSignal,
    onItemComplete?: (repo: Repository, content: string) => void,
  ): Promise<Map<number, string>> {
    const result = new Map<number, string>();
    if (repos.length === 0) return result;

    let cursor = 0;
    const workerCount = Math.min(FALLBACK_README_CONCURRENCY, repos.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < repos.length) {
        if (this.runner.isAborted() || signal.aborted) return;
        await this.runner.waitWhilePaused();
        if (this.runner.isAborted() || signal.aborted) return;

        const repo = repos[cursor++];
        if (!repo) return;
        try {
          const content = await this.fetchReadme(repo, githubApi, signal);
          result.set(repo.id, content);
          onItemComplete?.(repo, content);
        } catch {
          result.set(repo.id, '');
          onItemComplete?.(repo, '');
        }
      }
    });

    await Promise.all(workers);
    return result;
  }

  private async fetchReadmesBatch(
    repos: Repository[],
    githubApi: GitHubApiService,
    signal: AbortSignal,
  ): Promise<Map<number, string>> {
    const mapped = new Map<number, string>();
    if (repos.length === 0 || this.runner.isAborted() || signal.aborted) {
      return mapped;
    }

    const fullNames = repos.map((repo) => repo.full_name);
    try {
      const readmeByFullName = await githubApi.graphqlFetchRepositoryReadmes(fullNames, {
        signal,
        batchSize: GRAPHQL_README_BATCH_SIZE,
      });
      for (const repo of repos) {
        mapped.set(repo.id, readmeByFullName.get(repo.full_name) ?? '');
      }
      return mapped;
    } catch (error) {
      if (this.runner.isAborted() || signal.aborted) {
        return mapped;
      }
      console.warn('Batch GraphQL README fetch failed, falling back to REST pool:', error);
      return this.fetchReadmesFallbackPool(repos, githubApi, signal);
    }
  }

  async prefetchReadmes(
    repos: Repository[],
    githubApi: GitHubApiService,
    onProgress?: (completed: number, total: number) => void,
  ): Promise<Map<number, string>> {
    const readmeCache = new Map<number, string>();
    if (repos.length === 0) {
      return readmeCache;
    }

    const signal = this.runner.signal;
    if (this.canUseBatchGraphQLReadme(githubApi)) {
      let completed = 0;
      for (let i = 0; i < repos.length; i += GRAPHQL_README_BATCH_SIZE) {
        if (this.runner.isAborted() || signal.aborted) break;
        await this.runner.waitWhilePaused();
        if (this.runner.isAborted() || signal.aborted) break;

        const batch = repos.slice(i, i + GRAPHQL_README_BATCH_SIZE);
        const batchResult = await this.fetchReadmesBatch(batch, githubApi, signal);
        for (const repo of batch) {
          readmeCache.set(repo.id, batchResult.get(repo.id) ?? '');
        }

        completed = Math.min(i + batch.length, repos.length);
        if (onProgress) {
          onProgress(completed, repos.length);
        }
      }
      return readmeCache;
    }

    let completed = 0;
    await this.fetchReadmesFallbackPool(repos, githubApi, signal, (repo, content) => {
      readmeCache.set(repo.id, content || '');
      completed++;
      if (onProgress) {
        onProgress(completed, repos.length);
      }
    });

    return readmeCache;
  }

  async analyzeWithRetry(
    task: AnalysisTask,
    aiService: AIService,
    categoryNames: string[],
    categoryHints?: string,
  ): Promise<AnalysisResult> {
    const outcome = await this.runner.executeWithRetry((signal) =>
      aiService.analyzeRepository(
        task.repo,
        task.readmeContent,
        categoryNames,
        categoryHints,
        signal,
      ),
    );

    if (outcome.ok) {
      return {
        repo: task.repo,
        success: true,
        summary: outcome.value.summary,
        tags: outcome.value.tags,
        platforms: outcome.value.platforms,
        duration: outcome.duration,
      };
    }

    return {
      repo: task.repo,
      success: false,
      error: outcome.error,
      duration: outcome.duration,
    };
  }

  private async runAnalysisPool(
    repos: Repository[],
    aiService: AIService,
    categoryNames: string[],
    resolveReadme: (repo: Repository, pendingRepos: readonly Repository[]) => Promise<string>,
    categoryHints?: string,
    onProgress?: (completed: number, total: number, currentConcurrency: number) => void,
    onResult?: (result: AnalysisResult) => void,
    onItemStart?: (repo: Repository) => void,
  ): Promise<AnalysisResult[]> {
    return this.runner.runPool(
      repos,
      async (repo, { pendingItems }) => {
        const readmeContent = await resolveReadme(repo, pendingItems);
        const task: AnalysisTask = { repo, readmeContent, retries: 0 };
        return this.analyzeWithRetry(task, aiService, categoryNames, categoryHints);
      },
      {
        onItemStart,
        onResult,
        onProgress,
        swallowItemErrors: true,
      },
    );
  }

  async analyzeRepositories(
    repos: Repository[],
    readmeCache: Map<number, string>,
    aiService: AIService,
    categoryNames: string[],
    categoryHints?: string,
    onProgress?: (completed: number, total: number, currentConcurrency: number) => void,
    onResult?: (result: AnalysisResult) => void,
    onItemStart?: (repo: Repository) => void,
  ): Promise<AnalysisResult[]> {
    return this.runAnalysisPool(
      repos,
      aiService,
      categoryNames,
      async (repo) => readmeCache.get(repo.id) || '',
      categoryHints,
      onProgress,
      onResult,
      onItemStart,
    );
  }

  async analyzeRepositoriesPipelined(
    repos: Repository[],
    githubApi: GitHubApiService,
    aiService: AIService,
    categoryNames: string[],
    categoryHints?: string,
    onProgress?: (completed: number, total: number, currentConcurrency: number) => void,
    onResult?: (result: AnalysisResult) => void,
    onItemStart?: (repo: Repository) => void,
  ): Promise<AnalysisResult[]> {
    const readmeCache = new Map<number, string>();
    const readmeFetching = new Map<number, Promise<string>>();
    const useBatchGraphQL = this.canUseBatchGraphQLReadme(githubApi);

    const scheduleGraphQLBatch = (batch: Repository[]): void => {
      if (batch.length === 0 || this.runner.isAborted() || this.runner.signal.aborted) {
        return;
      }
      const batchPromise = this.fetchReadmesBatch(batch, githubApi, this.runner.signal);
      for (const item of batch) {
        const itemPromise = batchPromise
          .then((batchMap) => {
            const content = batchMap.get(item.id) ?? '';
            readmeCache.set(item.id, content);
            readmeFetching.delete(item.id);
            return content;
          })
          .catch(() => {
            readmeCache.set(item.id, '');
            readmeFetching.delete(item.id);
            return '';
          });
        readmeFetching.set(item.id, itemPromise);
      }
    };

    const collectUncachedBatch = (
      initial: Repository | null,
      pendingRepos: readonly Repository[],
    ): Repository[] => {
      const batch: Repository[] = [];
      const seenIds = new Set<number>();
      const tryAdd = (candidate: Repository) => {
        if (batch.length >= GRAPHQL_README_BATCH_SIZE) return;
        if (
          seenIds.has(candidate.id) ||
          readmeCache.has(candidate.id) ||
          readmeFetching.has(candidate.id)
        ) {
          return;
        }
        seenIds.add(candidate.id);
        batch.push(candidate);
      };
      if (initial) {
        tryAdd(initial);
      }
      for (let i = 0; i < pendingRepos.length && batch.length < GRAPHQL_README_BATCH_SIZE; i++) {
        tryAdd(pendingRepos[i]);
      }
      return batch;
    };

    const prefetchReadmeSingle = async (repo: Repository): Promise<string> => {
      if (readmeCache.has(repo.id)) {
        return readmeCache.get(repo.id)!;
      }
      if (readmeFetching.has(repo.id)) {
        return readmeFetching.get(repo.id)!;
      }

      const promise = this.fetchReadme(repo, githubApi, this.runner.signal)
        .then((content) => {
          readmeCache.set(repo.id, content);
          readmeFetching.delete(repo.id);
          return content;
        })
        .catch(() => {
          readmeCache.set(repo.id, '');
          readmeFetching.delete(repo.id);
          return '';
        });

      readmeFetching.set(repo.id, promise);
      return promise;
    };

    return this.runAnalysisPool(
      repos,
      aiService,
      categoryNames,
      async (repo, pendingRepos) => {
        if (useBatchGraphQL) {
          if (!readmeCache.has(repo.id) && !readmeFetching.has(repo.id)) {
            const batch = collectUncachedBatch(repo, pendingRepos);
            scheduleGraphQLBatch(batch);
          }

          const readmeContent = readmeCache.has(repo.id)
            ? readmeCache.get(repo.id)!
            : await (readmeFetching.get(repo.id) ?? Promise.resolve(''));

          if (!this.runner.isAborted() && !this.runner.signal.aborted) {
            const lookaheadWindow = Math.min(
              this.runner.currentConcurrency * 2,
              pendingRepos.length,
            );
            let needsLookahead = false;
            for (let i = 0; i < lookaheadWindow; i++) {
              const candidate = pendingRepos[i];
              if (!readmeCache.has(candidate.id) && !readmeFetching.has(candidate.id)) {
                needsLookahead = true;
                break;
              }
            }
            if (needsLookahead) {
              const lookaheadBatch = collectUncachedBatch(null, pendingRepos);
              scheduleGraphQLBatch(lookaheadBatch);
            }
          }

          return readmeContent;
        }

        const readmeContent = await prefetchReadmeSingle(repo);

        const readmePrefetchCount = Math.min(
          this.runner.currentConcurrency * 2,
          pendingRepos.length,
        );
        for (let i = 0; i < readmePrefetchCount; i++) {
          void prefetchReadmeSingle(pendingRepos[i]);
        }

        return readmeContent;
      },
      categoryHints,
      onProgress,
      onResult,
      onItemStart,
    );
  }

  getStats(): {
    averageResponseTime: number;
    currentConcurrency: number;
    totalRequests: number;
  } {
    return this.runner.getStats();
  }
}

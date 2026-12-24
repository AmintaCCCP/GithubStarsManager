import { useSyncExternalStore } from 'react';
import {
  DEFAULT_AI_CACHE_SETTINGS,
  type AIConfig,
  type Category,
  type DiscoveryChannelId,
  type DiscoveryPlatform,
  type DiscoveryRepo,
  type Gist,
  type Repository,
} from '../types';
import { getAllCategories, useAppStore } from '../store/useAppStore';
import { AIAnalysisOptimizer, type AnalysisResult } from '../services/aiAnalysisOptimizer';
import { AIRateLimiter } from '../services/aiRequestLimiter';
import { AIService, getRetryAfterMsFromError, isRateLimitedError } from '../services/aiService';
import { createGitHubApiService } from '../services/githubApiFactory';
import { forceSyncToBackend } from '../services/autoSync';
import { discoveryAnalysisStorage } from '../services/discoveryAnalysisStorage';
import { buildCategoryHints, resolveCategoryAssignment } from '../utils/categoryUtils';
import { requireActiveAIConfig } from '../utils/configGuards';
import { getGistTitle } from '../utils/gistUtils';
import { isValidGitHubRepositoryId } from '../utils/repositoryIdentity';
import {
  applyAnalysisFailure,
  applyAnalysisSuccess,
} from '../features/repositories/application/repositoryPatches';
import { retainForegroundGuard } from './useForegroundTaskGuard';
import { getCurrentAppLanguage } from '../i18n';
import { makeT } from '../i18n/useT';
import type { ToastOptions, ToastType } from '../components/ui/Toast';
import type { AppLanguage } from '../i18n/languages';

export type AIAnalysisJobKind = 'repositories' | 'discovery' | 'gists';
export type AIAnalysisOriginView = 'repositories' | 'subscription' | 'gists';
export type RepositoryAnalysisScope = 'all' | 'unanalyzed' | 'failed' | 'selected';

export interface AIAnalysisJobSnapshot {
  kind: AIAnalysisJobKind;
  originView: AIAnalysisOriginView;
  isRunning: boolean;
  isPaused: boolean;
  progress: { current: number; total: number };
  currentItemLabel: string | null;
}

export interface AIAnalysisJobsSnapshot {
  repositories: AIAnalysisJobSnapshot;
  discovery: AIAnalysisJobSnapshot;
  gists: AIAnalysisJobSnapshot;
}

type ToastFn = (message: string, type?: ToastType, options?: ToastOptions) => void;
type ConfirmFn = (
  title: string,
  message: string,
  options?: { type?: 'info' | 'warning' | 'danger' },
) => Promise<boolean>;

export interface RunRepositoryJobParams {
  repositories: Repository[];
  scope: RepositoryAnalysisScope;
  syncOnComplete: boolean;
  allCategories: Category[];
  githubToken: string | null;
  aiConfigs: AIConfig[];
  activeAIConfig: string | null;
  language: AppLanguage;
  updateRepository: (repo: Repository) => void;
  setLoading: (loading: boolean) => void;
  setAnalysisProgress: (progress: { current: number; total: number }) => void;
  toast: ToastFn;
  confirm: ConfirmFn;
  tRepo: (key: string, params?: Record<string, unknown>) => string;
}

export interface RunDiscoveryJobParams {
  githubToken: string | null;
  aiConfigs: AIConfig[];
  activeAIConfig: string | null;
  language: AppLanguage;
  selectedDiscoveryChannel: DiscoveryChannelId;
  discoveryPlatform: DiscoveryPlatform;
  discoveryRepos: Partial<Record<DiscoveryChannelId, DiscoveryRepo[]>>;
  updateDiscoveryRepo: (repo: DiscoveryRepo) => void;
  setAnalysisProgress: (progress: { current: number; total: number }) => void;
  toast: ToastFn;
  tDiscovery: (key: string, params?: Record<string, unknown>) => string;
}

export interface RunGistsJobParams {
  gists: Gist[];
  githubToken: string | null;
  aiConfigs: AIConfig[];
  activeAIConfig: string | null;
  language: AppLanguage;
  updateGist: (gist: Gist) => void;
  setAnalyzingGist: (gistId: string, analyzing: boolean) => void;
  toast: ToastFn;
  confirm: ConfirmFn;
  tGists: (key: string, params?: Record<string, unknown>) => string;
}

interface ControllableOptimizer {
  pause(): void;
  resume(): void;
  abort(): void;
  isAborted(): boolean;
  isPaused(): boolean;
}

interface GistBatchResult {
  gist: Gist;
  detail?: Gist;
  success: boolean;
  summary?: string;
  error?: Error;
  aborted?: boolean;
}

class GistBatchOptimizer implements ControllableOptimizer {
  private readonly maxConcurrency = 10;
  private readonly minConcurrency = 1;
  private readonly targetResponseTime = 5000;
  private readonly maxRetries = 3;
  private readonly retryDelayBaseMs = 1000;
  private currentConcurrency: number;
  private responseTimes: number[] = [];
  private aborted = false;
  private paused = false;
  private activeWorkers = 0;
  private shouldExitWorkers = false;
  private readonly batchAbortController = new AbortController();
  private readonly sharedLimiter: AIRateLimiter;

  constructor(concurrency?: number, requestsPerMinute?: number) {
    this.currentConcurrency = Math.max(1, concurrency || 3);
    this.sharedLimiter = new AIRateLimiter({
      maxConcurrency: 0,
      requestsPerMinute: requestsPerMinute || 0,
    });
  }

  abort(): void {
    this.aborted = true;
    this.shouldExitWorkers = true;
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

  private abortableDelay(ms: number): Promise<void> {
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

  private async waitWhilePaused(): Promise<void> {
    while (this.paused && !this.aborted) {
      await this.abortableDelay(200);
    }
  }

  private recordResponseTime(duration: number): void {
    this.responseTimes.push(duration);
    if (this.responseTimes.length > 20) {
      this.responseTimes.shift();
    }
    if (this.responseTimes.length >= 5) {
      const recent = this.responseTimes.slice(-5);
      const recentAvg = recent.reduce((acc, value) => acc + value, 0) / recent.length;
      const oldConcurrency = this.currentConcurrency;
      if (recentAvg > this.targetResponseTime * 1.5) {
        this.currentConcurrency = Math.max(
          this.minConcurrency,
          Math.floor(this.currentConcurrency * 0.8),
        );
      } else if (
        recentAvg < this.targetResponseTime * 0.7 &&
        this.currentConcurrency < this.maxConcurrency
      ) {
        this.currentConcurrency = Math.min(this.maxConcurrency, this.currentConcurrency + 1);
      }
      if (this.currentConcurrency < oldConcurrency) {
        this.shouldExitWorkers = true;
      }
    }
  }

  private calculateRetryDelay(attempt: number): number {
    return this.retryDelayBaseMs * Math.pow(2, attempt) + Math.random() * 500;
  }

  private async analyzeGistWithRetry(
    gist: Gist,
    githubApi: ReturnType<typeof createGitHubApiService>,
    aiService: AIService,
  ): Promise<GistBatchResult> {
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.aborted) {
        return { gist, success: false, aborted: true };
      }
      await this.waitWhilePaused();
      if (this.aborted) {
        return { gist, success: false, aborted: true };
      }

      try {
        const release = await this.sharedLimiter.acquire(this.batchAbortController.signal);
        try {
          const analysisStart = Date.now();
          const detail = await githubApi.getGistForAnalysis(
            gist.id,
            gist,
            this.batchAbortController.signal,
          );
          if (this.aborted) {
            return { gist, success: false, aborted: true };
          }
          const summary = await aiService.analyzeGist(
            detail,
            githubApi.getGistContentPreview(detail),
            this.batchAbortController.signal,
          );
          const duration = Date.now() - analysisStart;
          this.sharedLimiter.notifySuccess();
          this.recordResponseTime(duration);
          return { gist, detail, success: true, summary };
        } finally {
          release();
        }
      } catch (error) {
        if (this.aborted || this.batchAbortController.signal.aborted) {
          return { gist, success: false, aborted: true };
        }
        lastError = error instanceof Error ? error : new Error(String(error));
        if (isRateLimitedError(error)) {
          this.sharedLimiter.notifyRateLimit(getRetryAfterMsFromError(error));
        }
        if (attempt < this.maxRetries) {
          const cooldownWait = this.sharedLimiter.getStatus().cooldownRemainingMs;
          const delayMs = Math.max(this.calculateRetryDelay(attempt), cooldownWait);
          await this.abortableDelay(delayMs);
        }
      }
    }

    return { gist, success: false, error: lastError };
  }

  async analyzeGists(
    gists: Gist[],
    githubApi: ReturnType<typeof createGitHubApiService>,
    aiService: AIService,
    callbacks: {
      onItemStart?: (gist: Gist) => void;
      onItemFinish?: (gist: Gist) => void;
      onResult?: (result: GistBatchResult) => void;
      onProgress?: (completed: number, total: number) => void;
    },
  ): Promise<GistBatchResult[]> {
    const results: GistBatchResult[] = [];
    const pending = [...gists];
    const total = gists.length;
    let completed = 0;
    const workerPromises: Promise<void>[] = [];
    let totalWorkersStarted = 0;

    const worker = async (workerId: number): Promise<void> => {
      this.activeWorkers++;
      try {
        while (pending.length > 0) {
          if (this.aborted) break;
          if (this.shouldExitWorkers && workerId >= this.currentConcurrency) break;

          await this.waitWhilePaused();
          if (this.aborted) break;
          if (this.shouldExitWorkers && workerId >= this.currentConcurrency) break;

          const gist = pending.shift();
          if (!gist) break;

          callbacks.onItemStart?.(gist);
          try {
            const result = await this.analyzeGistWithRetry(gist, githubApi, aiService);
            if (result.aborted || this.aborted) break;
            completed += 1;
            results.push(result);
            callbacks.onResult?.(result);
            callbacks.onProgress?.(completed, total);
          } finally {
            callbacks.onItemFinish?.(gist);
          }
        }
      } finally {
        this.activeWorkers--;
      }
    };

    const initialWorkers = Math.min(this.currentConcurrency, gists.length);
    for (let i = 0; i < initialWorkers; i++) {
      workerPromises.push(worker(totalWorkersStarted++));
    }

    const concurrencyMonitor = async (): Promise<void> => {
      while (pending.length > 0 && !this.aborted) {
        await this.abortableDelay(1000);
        if (this.shouldExitWorkers) {
          this.shouldExitWorkers = false;
          continue;
        }
        if (this.activeWorkers < this.currentConcurrency) {
          workerPromises.push(worker(totalWorkersStarted++));
        }
      }
    };

    workerPromises.push(concurrencyMonitor());
    await Promise.all(workerPromises);
    return results;
  }
}

const createIdleJobSnapshot = (
  kind: AIAnalysisJobKind,
  originView: AIAnalysisOriginView,
): AIAnalysisJobSnapshot => ({
  kind,
  originView,
  isRunning: false,
  isPaused: false,
  progress: { current: 0, total: 0 },
  currentItemLabel: null,
});

const createRepositoryOptimizer = (concurrency?: number, requestsPerMinute?: number) =>
  new AIAnalysisOptimizer({
    initialConcurrency: concurrency || 3,
    maxConcurrency: 10,
    minConcurrency: 1,
    targetResponseTime: 5000,
    batchDelayMs: 100,
    maxRetries: 3,
    retryDelayBaseMs: 1000,
    enableAdaptiveConcurrency: true,
    rateLimiter: {
      maxConcurrency: 0,
      requestsPerMinute: requestsPerMinute || 0,
    },
  });

interface JobRuntime {
  optimizer: ControllableOptimizer | null;
  stopRequested: boolean;
  silentAbort: boolean;
  unsyncedCompletedCount: number;
  setLoading?: (loading: boolean) => void;
  setAnalysisProgress?: (progress: { current: number; total: number }) => void;
}

const createRuntime = (): JobRuntime => ({
  optimizer: null,
  stopRequested: false,
  silentAbort: false,
  unsyncedCompletedCount: 0,
});

let snapshot: AIAnalysisJobsSnapshot = {
  repositories: createIdleJobSnapshot('repositories', 'repositories'),
  discovery: createIdleJobSnapshot('discovery', 'subscription'),
  gists: createIdleJobSnapshot('gists', 'gists'),
};

const runtimes: Record<AIAnalysisJobKind, JobRuntime> = {
  repositories: createRuntime(),
  discovery: createRuntime(),
  gists: createRuntime(),
};

const listeners = new Set<() => void>();
let releaseForegroundGuard: (() => void) | null = null;

function syncForegroundGuard(): void {
  const shouldGuard =
    (snapshot.repositories.isRunning && !snapshot.repositories.isPaused) ||
    (snapshot.discovery.isRunning && !snapshot.discovery.isPaused) ||
    (snapshot.gists.isRunning && !snapshot.gists.isPaused);

  if (shouldGuard && !releaseForegroundGuard) {
    releaseForegroundGuard = retainForegroundGuard();
  } else if (!shouldGuard && releaseForegroundGuard) {
    const release = releaseForegroundGuard;
    releaseForegroundGuard = null;
    release();
  }
}

function emitChange(): void {
  syncForegroundGuard();
  for (const listener of listeners) {
    listener();
  }
}

function updateJobSnapshot(
  kind: AIAnalysisJobKind,
  updater: (prev: AIAnalysisJobSnapshot) => AIAnalysisJobSnapshot,
): void {
  snapshot = {
    ...snapshot,
    [kind]: updater(snapshot[kind]),
  };
  emitChange();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): AIAnalysisJobsSnapshot {
  return snapshot;
}

function pauseJob(kind: AIAnalysisJobKind): void {
  const runtime = runtimes[kind];
  const current = snapshot[kind];
  if (!current.isRunning || !runtime.optimizer || current.isPaused) return;
  runtime.optimizer.pause();
  updateJobSnapshot(kind, (prev) => ({ ...prev, isPaused: true }));

  if (kind === 'repositories' && runtime.unsyncedCompletedCount > 0) {
    runtime.unsyncedCompletedCount = 0;
    void Promise.resolve(forceSyncToBackend()).catch(() => {
      // Best-effort flush on pause; autoSync retains dirty slices on failure.
    });
  }
}

function resumeJob(kind: AIAnalysisJobKind): void {
  const runtime = runtimes[kind];
  const current = snapshot[kind];
  if (!current.isRunning || !runtime.optimizer || !current.isPaused) return;
  runtime.optimizer.resume();
  updateJobSnapshot(kind, (prev) => ({ ...prev, isPaused: false }));
}

async function requestStopJob(
  kind: AIAnalysisJobKind,
  confirm: ConfirmFn,
  options?: { title?: string; message?: string },
): Promise<boolean> {
  if (!snapshot[kind].isRunning) return false;

  const lang =
    (typeof useAppStore.getState === 'function' ? useAppStore.getState()?.language : undefined) ??
    getCurrentAppLanguage();
  const repoT = makeT(lang, 'repositories');
  const title = options?.title ?? repoT('useRepositoryAnalysisJob.stop-ai-analysis');
  const message =
    options?.message ??
    repoT('useRepositoryAnalysisJob.are-you-sure-you-want-to-stop-ai-analysis-analyz');

  const confirmed = await confirm(title, message, { type: 'warning' });
  if (!confirmed || !snapshot[kind].isRunning) return false;

  const runtime = runtimes[kind];
  runtime.stopRequested = true;
  runtime.optimizer?.abort();
  updateJobSnapshot(kind, (prev) => ({ ...prev, isPaused: false }));
  return true;
}

function abortJobImmediately(kind: AIAnalysisJobKind, silent = false): void {
  const runtime = runtimes[kind];
  const optimizer = runtime.optimizer;
  if (!optimizer && !snapshot[kind].isRunning) return;

  runtime.silentAbort = silent;
  runtime.stopRequested = !silent;
  runtime.optimizer = null;
  runtime.unsyncedCompletedCount = 0;
  optimizer?.abort();

  runtime.setLoading?.(false);
  runtime.setAnalysisProgress?.({ current: 0, total: 0 });
  const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
  if (kind === 'repositories') {
    store?.setLoading?.(false);
  }
  store?.setAnalysisProgress?.({ current: 0, total: 0 });

  updateJobSnapshot(kind, (prev) => createIdleJobSnapshot(prev.kind, prev.originView));
}

function abortAllJobs(): void {
  abortJobImmediately('repositories', true);
  abortJobImmediately('discovery', true);
  abortJobImmediately('gists', true);
}

async function runRepositoryJob(params: RunRepositoryJobParams): Promise<boolean> {
  const {
    repositories,
    scope,
    syncOnComplete,
    allCategories,
    githubToken,
    aiConfigs,
    activeAIConfig,
    language,
    updateRepository,
    setLoading,
    setAnalysisProgress,
    toast,
    confirm,
    tRepo,
  } = params;

  if (snapshot.repositories.isRunning) return false;

  if (!githubToken) {
    toast(tRepo('useRepositoryAnalysisJob.github-token-not-found-please-login-again'), 'error');
    return false;
  }

  const activeConfig = requireActiveAIConfig({
    aiConfigs,
    activeAIConfig,
    toast,
    language,
  });
  if (!activeConfig) {
    return false;
  }

  if (repositories.length === 0) {
    const message =
      scope === 'failed'
        ? tRepo('useRepositoryAnalysisJob.no-failed-repositories-to-re-analyze')
        : scope === 'unanalyzed'
          ? tRepo('useRepositoryAnalysisJob.all-repositories-have-been-analyzed')
          : tRepo('useRepositoryAnalysisJob.no-repositories-to-analyze');
    toast(message, 'info');
    return false;
  }

  const actionText =
    scope === 'failed'
      ? tRepo('useRepositoryAnalysisJob.failed')
      : scope === 'unanalyzed'
        ? tRepo('useRepositoryAnalysisJob.unanalyzed')
        : tRepo('useRepositoryAnalysisJob.all');
  const baseConfirmationMessage =
    scope === 'selected'
      ? tRepo('useRepositoryAnalysisJob.will-analyze-v1-repositories-with-ai-this-may-ta', {
          v1: repositories.length,
        })
      : tRepo('useRepositoryAnalysisJob.will-analyze-v1-actiontext-repositories-with-ai', {
          v1: repositories.length,
          actionText,
        });
  const confirmationMessage = `${baseConfirmationMessage}\n\n${tRepo('useRepositoryAnalysisJob.foreground-execution-warning')}`;

  const confirmed = await confirm(
    tRepo('useRepositoryAnalysisJob.ai-analysis-confirmation'),
    confirmationMessage,
    { type: 'warning' },
  );
  if (!confirmed) return false;

  if (snapshot.repositories.isRunning) return false;

  const optimizer = createRepositoryOptimizer(
    activeConfig.concurrency,
    activeConfig.requestsPerMinute,
  );
  const runtime = runtimes.repositories;
  runtime.optimizer = optimizer;
  runtime.stopRequested = false;
  runtime.silentAbort = false;
  runtime.unsyncedCompletedCount = 0;
  runtime.setLoading = setLoading;
  runtime.setAnalysisProgress = setAnalysisProgress;

  setLoading(true);
  setAnalysisProgress({ current: 0, total: repositories.length });
  updateJobSnapshot('repositories', () => ({
    kind: 'repositories',
    originView: 'repositories',
    isRunning: true,
    isPaused: false,
    progress: { current: 0, total: repositories.length },
    currentItemLabel: repositories[0]?.full_name ?? null,
  }));

  let successCount = 0;
  let failedCount = 0;

  try {
    const githubApi = createGitHubApiService(githubToken);
    const aiService = new AIService(activeConfig, language);
    const categoryNames = allCategories
      .filter((category) => category.id !== 'all')
      .map((category) => category.name);
    const aiCategoryHints = buildCategoryHints(allCategories);

    const onResult = (result: AnalysisResult) => {
      if (runtime.optimizer !== optimizer || runtime.silentAbort) return;

      if (result.success) {
        const resolvedCategory = resolveCategoryAssignment(
          { ...result.repo, ai_summary: result.summary },
          result.tags || [],
          allCategories,
        );
        const wasCategoryLocked = !!result.repo.category_locked;
        updateRepository(
          applyAnalysisSuccess(result.repo, {
            summary: result.summary,
            tags: result.tags,
            platforms: result.platforms,
            category: resolvedCategory,
            categoryLocked: wasCategoryLocked,
            analyzedAt: new Date().toISOString(),
          }),
        );
        successCount += 1;
        runtime.unsyncedCompletedCount += 1;
        return;
      }

      updateRepository(
        applyAnalysisFailure(result.repo, {
          analyzedAt: new Date().toISOString(),
          error: result.error?.message || undefined,
        }),
      );
      failedCount += 1;
      runtime.unsyncedCompletedCount += 1;
    };

    await optimizer.analyzeRepositoriesPipelined(
      repositories,
      githubApi,
      aiService,
      categoryNames,
      aiCategoryHints,
      (current, total, currentConcurrency) => {
        if (runtime.optimizer !== optimizer || runtime.silentAbort) return;
        setAnalysisProgress({ current, total });
        updateJobSnapshot('repositories', (prev) => ({
          ...prev,
          progress: { current, total },
        }));
        console.log(
          `AI Analysis Progress: ${current}/${total}, Concurrency: ${currentConcurrency}`,
        );
      },
      onResult,
      (repo) => {
        if (runtime.optimizer !== optimizer || runtime.silentAbort) return;
        updateJobSnapshot('repositories', (prev) => ({
          ...prev,
          currentItemLabel: repo.full_name,
        }));
      },
    );

    if (runtime.silentAbort) {
      return false;
    }

    const stats = optimizer.getStats();
    console.log('AI Analysis Stats:', stats);
    if (syncOnComplete || runtime.unsyncedCompletedCount > 0) {
      runtime.unsyncedCompletedCount = 0;
      await forceSyncToBackend();
    }

    if (scope === 'selected') {
      toast(
        tRepo('useRepositoryAnalysisJob.successfully-analyzed-successcount-repositories', {
          successCount,
          failedCount,
          v3: stats.averageResponseTime,
        }),
        failedCount > 0 ? 'error' : 'success',
      );
    } else {
      toast(
        runtime.stopRequested
          ? tRepo('useRepositoryAnalysisJob.ai-analysis-stopped-success-successcount-failed', {
              successCount,
              failedCount,
            })
          : tRepo('useRepositoryAnalysisJob.ai-analysis-completed-success-successcount-faile', {
              successCount,
              failedCount,
              v3: stats.averageResponseTime,
            }),
        'success',
      );
    }
    return true;
  } catch (error) {
    if (runtime.silentAbort) {
      return false;
    }
    if (runtime.unsyncedCompletedCount > 0) {
      runtime.unsyncedCompletedCount = 0;
      await Promise.resolve(forceSyncToBackend()).catch(() => {
        // Best-effort flush of completed items before surfacing the error.
      });
    }
    console.error(scope === 'selected' ? 'Bulk AI analysis failed:' : 'AI analysis failed:', error);
    toast(
      scope === 'selected'
        ? tRepo('useRepositoryAnalysisJob.bulk-ai-analysis-failed')
        : tRepo('useRepositoryAnalysisJob.ai-analysis-failed-please-check-ai-configuration'),
      'error',
    );
    return false;
  } finally {
    if (runtime.optimizer === optimizer) {
      runtime.optimizer = null;
      runtime.stopRequested = false;
      runtime.silentAbort = false;
      runtime.unsyncedCompletedCount = 0;
      setLoading(false);
      setAnalysisProgress({ current: 0, total: 0 });
      updateJobSnapshot('repositories', () =>
        createIdleJobSnapshot('repositories', 'repositories'),
      );
    }
  }
}

async function runDiscoveryJob(params: RunDiscoveryJobParams): Promise<void> {
  const {
    githubToken,
    aiConfigs,
    activeAIConfig,
    language,
    selectedDiscoveryChannel,
    discoveryPlatform,
    discoveryRepos,
    updateDiscoveryRepo,
    setAnalysisProgress,
    toast,
    tDiscovery,
  } = params;

  if (snapshot.discovery.isRunning) return;
  if (!githubToken) return;

  const activeConfig = requireActiveAIConfig({
    aiConfigs,
    activeAIConfig,
    toast,
    language,
  });
  if (!activeConfig) {
    return;
  }

  const pageRepos = discoveryRepos[selectedDiscoveryChannel] || [];
  const unanalyzed = pageRepos.filter((repo) => !repo.analyzed_at || repo.analysis_failed);
  if (unanalyzed.length === 0) {
    toast(tDiscovery('useDiscoveryActions.all-loaded-projects-have-been-analyzed'), 'info');
    return;
  }

  const current = useAppStore.getState();
  const categories = getAllCategories(
    current.customCategories,
    current.language,
    current.hiddenDefaultCategoryIds,
    current.defaultCategoryOverrides,
  );
  const categoryNames = categories
    .filter((category) => category.id !== 'all')
    .map((category) => category.name);

  const optimizer = new AIAnalysisOptimizer({
    initialConcurrency: activeConfig.concurrency || 3,
    rateLimiter: { maxConcurrency: 0, requestsPerMinute: activeConfig.requestsPerMinute || 0 },
  });
  const runtime = runtimes.discovery;
  runtime.optimizer = optimizer;
  runtime.stopRequested = false;
  runtime.silentAbort = false;
  runtime.setAnalysisProgress = setAnalysisProgress;

  setAnalysisProgress({ current: 0, total: unanalyzed.length });
  updateJobSnapshot('discovery', () => ({
    kind: 'discovery',
    originView: 'subscription',
    isRunning: true,
    isPaused: false,
    progress: { current: 0, total: unanalyzed.length },
    currentItemLabel: unanalyzed[0]?.full_name ?? null,
  }));

  try {
    const api = createGitHubApiService(githubToken);
    const service = new AIService(activeConfig, language);
    const readmeCache = await optimizer.prefetchReadmes(unanalyzed, api);
    if (optimizer.isAborted() || runtime.optimizer !== optimizer || runtime.silentAbort) return;

    const results = await optimizer.analyzeRepositories(
      unanalyzed,
      readmeCache,
      service,
      categoryNames,
      buildCategoryHints(current.customCategories),
      (progressCurrent, total) => {
        if (optimizer.isAborted() || runtime.optimizer !== optimizer || runtime.silentAbort) return;
        setAnalysisProgress({ current: progressCurrent, total });
        updateJobSnapshot('discovery', (prev) => ({
          ...prev,
          progress: { current: progressCurrent, total },
        }));
      },
      (result) => {
        if (
          optimizer.isAborted() ||
          runtime.optimizer !== optimizer ||
          runtime.silentAbort ||
          !result.repo
        )
          return;
        const analyzedAt = new Date().toISOString();
        const discoveryCachePolicy =
          useAppStore.getState().aiCacheSettings?.discoveryAnalysis ??
          DEFAULT_AI_CACHE_SETTINGS.discoveryAnalysis;
        if (result.success) {
          const updatedRepo: DiscoveryRepo = {
            ...result.repo,
            rank: 0,
            channel: selectedDiscoveryChannel,
            platform: discoveryPlatform,
            ai_summary: result.summary,
            ai_tags: result.tags,
            ai_platforms: result.platforms,
            custom_category: resolveCategoryAssignment(
              { ...result.repo, ai_summary: result.summary },
              result.tags || [],
              categories,
            ),
            category_locked: !!result.repo.category_locked,
            analyzed_at: analyzedAt,
            analysis_failed: false,
            analysis_error: undefined,
          };
          updateDiscoveryRepo(updatedRepo);
          if (discoveryCachePolicy.enabled && isValidGitHubRepositoryId(updatedRepo.id)) {
            void discoveryAnalysisStorage.saveAnalysis(updatedRepo.id, {
              ai_summary: result.summary,
              ai_tags: result.tags,
              ai_platforms: result.platforms,
              analyzed_at: analyzedAt,
              analysis_failed: false,
              analysis_error: undefined,
            });
          }
        } else {
          const failedRepo: DiscoveryRepo = {
            ...result.repo,
            rank: 0,
            channel: selectedDiscoveryChannel,
            platform: discoveryPlatform,
            analyzed_at: analyzedAt,
            analysis_failed: true,
            analysis_error: result.error?.message || undefined,
          };
          updateDiscoveryRepo(failedRepo);
          if (discoveryCachePolicy.enabled && isValidGitHubRepositoryId(failedRepo.id)) {
            void discoveryAnalysisStorage.saveAnalysis(failedRepo.id, {
              analyzed_at: analyzedAt,
              analysis_failed: true,
              analysis_error: failedRepo.analysis_error,
            });
          }
        }
      },
      (repo) => {
        if (optimizer.isAborted() || runtime.optimizer !== optimizer || runtime.silentAbort) return;
        updateJobSnapshot('discovery', (prev) => ({
          ...prev,
          currentItemLabel: repo.full_name,
        }));
      },
    );

    if (optimizer.isAborted() || runtime.optimizer !== optimizer || runtime.silentAbort) return;
    const successCount = results.filter((result) => result.success).length;
    const failCount = results.length - successCount;
    toast(
      tDiscovery(
        failCount > 0
          ? 'useDiscoveryActions.ai-analysis-complete-with-failures'
          : 'useDiscoveryActions.ai-analysis-complete',
        { successCount, failCount },
      ),
      successCount === 0 ? 'error' : failCount > 0 ? 'info' : 'success',
    );
  } catch (error) {
    if (optimizer.isAborted() || runtime.optimizer !== optimizer || runtime.silentAbort) return;
    console.error('AI analysis error:', error);
    toast(
      tDiscovery('useDiscoveryActions.ai-analysis-failed-please-check-your-ai-configur'),
      'error',
    );
  } finally {
    if (runtime.optimizer === optimizer) {
      runtime.optimizer = null;
      runtime.stopRequested = false;
      runtime.silentAbort = false;
      setAnalysisProgress({ current: 0, total: 0 });
      updateJobSnapshot('discovery', () => createIdleJobSnapshot('discovery', 'subscription'));
    }
  }
}

async function runGistsJob(params: RunGistsJobParams): Promise<boolean> {
  const {
    gists,
    githubToken,
    aiConfigs,
    activeAIConfig,
    language,
    updateGist,
    setAnalyzingGist,
    toast,
    confirm,
    tGists,
  } = params;

  if (snapshot.gists.isRunning) return false;

  if (!githubToken) {
    toast(tGists('useGistActions.github-token-not-found-please-login-again'), 'error');
    return false;
  }

  const activeConfig = requireActiveAIConfig({
    aiConfigs,
    activeAIConfig,
    toast,
    language,
  });
  if (!activeConfig) {
    return false;
  }

  const targets = gists.filter((gist) => !gist.analyzed_at || gist.analysis_failed);
  if (targets.length === 0) {
    toast(tGists('useGistActions.no-gists-need-analysis-in-the-current-list'), 'info');
    return false;
  }

  const confirmed = await confirm(
    tGists('useGistActions.batch-ai-analysis'),
    tGists('useGistActions.analyze-v1-gists-continue', { v1: targets.length }),
    { type: 'warning' },
  );
  if (!confirmed) return false;
  if (snapshot.gists.isRunning) return false;

  const optimizer = new GistBatchOptimizer(
    activeConfig.concurrency,
    activeConfig.requestsPerMinute,
  );
  const runtime = runtimes.gists;
  runtime.optimizer = optimizer;
  runtime.stopRequested = false;
  runtime.silentAbort = false;
  runtime.unsyncedCompletedCount = 0;

  updateJobSnapshot('gists', () => ({
    kind: 'gists',
    originView: 'gists',
    isRunning: true,
    isPaused: false,
    progress: { current: 0, total: targets.length },
    currentItemLabel: targets[0] ? getGistTitle(targets[0]) : null,
  }));

  let success = 0;
  let failed = 0;
  let completedCount = 0;

  try {
    const githubApi = createGitHubApiService(githubToken);
    const aiService = new AIService(activeConfig, language);

    await optimizer.analyzeGists(targets, githubApi, aiService, {
      onItemStart: (gist) => {
        if (runtime.optimizer !== optimizer || runtime.silentAbort) return;
        setAnalyzingGist(gist.id, true);
        updateJobSnapshot('gists', (prev) => ({
          ...prev,
          currentItemLabel: getGistTitle(gist),
        }));
      },
      onItemFinish: (gist) => {
        setAnalyzingGist(gist.id, false);
      },
      onResult: (result) => {
        if (runtime.optimizer !== optimizer || runtime.silentAbort) return;
        const now = new Date().toISOString();
        if (result.success && result.detail && result.summary !== undefined) {
          updateGist({
            ...result.detail,
            ai_summary: result.summary.trim(),
            analyzed_at: now,
            analysis_failed: false,
            analysis_error: undefined,
          });
          success += 1;
        } else {
          updateGist({
            ...result.gist,
            analyzed_at: now,
            analysis_failed: true,
            analysis_error: result.error?.message || String(result.error || ''),
          });
          failed += 1;
        }
        completedCount += 1;
      },
      onProgress: (current, total) => {
        if (runtime.optimizer !== optimizer || runtime.silentAbort) return;
        updateJobSnapshot('gists', (prev) => ({
          ...prev,
          progress: { current, total },
        }));
      },
    });

    if (runtime.silentAbort) {
      return false;
    }

    if (runtime.stopRequested) {
      const remaining = Math.max(0, targets.length - completedCount);
      toast(
        tGists('useGistActions.ai-analysis-stopped', { success, failed, remaining }),
        failed > 0 ? 'error' : 'warning',
      );
      return true;
    }

    toast(
      tGists('useGistActions.ai-analysis-done-success-succeeded-failed-failed', {
        success,
        failed,
      }),
      failed > 0 ? 'error' : 'success',
    );
    return true;
  } catch (error) {
    if (runtime.silentAbort) {
      return false;
    }
    console.error('Gist batch AI analysis failed:', error);
    toast(tGists('useGistActions.gist-ai-analysis-failed'), 'error');
    return false;
  } finally {
    if (runtime.optimizer === optimizer) {
      runtime.optimizer = null;
      runtime.stopRequested = false;
      runtime.silentAbort = false;
      runtime.unsyncedCompletedCount = 0;
      updateJobSnapshot('gists', () => createIdleJobSnapshot('gists', 'gists'));
    }
  }
}

export const aiAnalysisJobController = {
  subscribe,
  getSnapshot,
  runRepositoryJob,
  runDiscoveryJob,
  runGistsJob,
  pauseJob,
  resumeJob,
  requestStopJob,
  abortJobImmediately,
  abortAllJobs,
};

export function useAIAnalysisJobs(): AIAnalysisJobsSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

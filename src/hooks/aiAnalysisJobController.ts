import { useSyncExternalStore } from 'react';
import {
  DEFAULT_AI_CACHE_SETTINGS,
  type AIConfig,
  type AiBatchDraftItem,
  type Category,
  type DiscoveryChannelId,
  type DiscoveryPlatform,
  type DiscoveryRepo,
  type Gist,
  type Repository,
} from '../types';
import { getAllCategories, useAppStore } from '../store/useAppStore';
import { AdaptiveBatchRunner } from '../services/adaptiveBatchRunner';
import { AIAnalysisOptimizer, type AnalysisResult } from '../services/aiAnalysisOptimizer';
import { AIService } from '../services/aiService';
import { createGitHubApiService } from '../services/githubApiFactory';
import { forceSyncToBackend } from '../services/autoSync';
import { discoveryAnalysisStorage } from '../services/discoveryAnalysisStorage';
import { buildCategoryHints, resolveCategoryAssignment } from '../utils/categoryUtils';
import { requireActiveAIConfig } from '../utils/configGuards';
import { getGistTitle, isLocalGist } from '../utils/gistUtils';
import { localSnippetStorage } from '../services/localSnippetStorage';
import { isValidGitHubRepositoryId } from '../utils/repositoryIdentity';
import {
  applyAnalysisFailure,
  applyAnalysisSuccess,
} from '../features/repositories/application/repositoryPatches';
import { buildAiBatchDraftItem } from '../features/repositories/application/aiBatchReview';
import {
  buildLocalRuleCommitPlan,
  evaluateLocalRulesDryRun,
} from '../features/repositories/application/localRuleEngine';
import { retainForegroundGuard } from './useForegroundTaskGuard';
import { getCurrentAppLanguage } from '../i18n';
import { makeT } from '../i18n/useT';
import type { ToastOptions, ToastType } from '../components/ui/Toast';
import type { AppLanguage } from '../i18n/languages';

export type AIAnalysisJobKind = 'repositories' | 'discovery' | 'gists';
export type AIAnalysisOriginView = 'repositories' | 'subscription' | 'gists';
export type RepositoryAnalysisScope = 'all' | 'unanalyzed' | 'failed' | 'selected';
export type RepositoryAnalysisApplyMode = 'direct' | 'review';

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
  applyMode?: RepositoryAnalysisApplyMode;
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

const createGistBatchRunner = (concurrency?: number, requestsPerMinute?: number) =>
  new AdaptiveBatchRunner({
    initialConcurrency: Math.max(1, concurrency || 3),
    maxConcurrency: 10,
    minConcurrency: 1,
    targetResponseTime: 5000,
    maxRetries: 3,
    retryDelayBaseMs: 1000,
    enableAdaptiveConcurrency: true,
    pausePollIntervalMs: 200,
    rateLimiter: {
      maxConcurrency: 0,
      requestsPerMinute: requestsPerMinute || 0,
    },
  });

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

  // Dual-engine synergy (Task 6): evaluate zero-cost local IF-THEN rules read-only
  // before confirmation so cancelling never mutates repository state or syncs.
  let targetRepositories = repositories;
  let pendingLocalRulePrepass: {
    dryRun: ReturnType<typeof evaluateLocalRulesDryRun>;
    localRules: NonNullable<ReturnType<typeof useAppStore.getState>['localAutoRules']>;
    skippedAiCount: number;
  } | null = null;
  if (scope === 'unanalyzed') {
    const storeState = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
    const localRules = storeState?.localAutoRules ?? [];
    const localSettings = storeState?.localRuleSettings;
    if (localSettings?.runBeforeAiAnalysis && localRules.some((r) => r.enabled)) {
      const dryRun = evaluateLocalRulesDryRun(repositories, localRules, {
        existingReleaseSubscriptions: storeState?.releaseSubscriptions,
      });
      // Only exclude repositories whose category was deterministically assigned by local rules.
      // Tag-only, release-subscription-only, or locked-category-skipped repos still enter AI analysis.
      const skippedAiRepoIds = new Set(
        dryRun.diffs.filter((item) => item.categoryChanged === true).map((item) => item.repoId),
      );
      if (skippedAiRepoIds.size > 0) {
        targetRepositories = repositories.filter((repo) => !skippedAiRepoIds.has(repo.id));
      }
      if (dryRun.changedCount > 0 || skippedAiRepoIds.size > 0) {
        pendingLocalRulePrepass = {
          dryRun,
          localRules,
          skippedAiCount: skippedAiRepoIds.size,
        };
      }
    }
  }

  const actionText =
    scope === 'failed'
      ? tRepo('useRepositoryAnalysisJob.failed')
      : scope === 'unanalyzed'
        ? tRepo('useRepositoryAnalysisJob.unanalyzed')
        : tRepo('useRepositoryAnalysisJob.all');
  const baseConfirmationMessage =
    targetRepositories.length === 0 && pendingLocalRulePrepass
      ? tRepo('localRules.ai-prepass-confirm-only', {
          changedCount: pendingLocalRulePrepass.dryRun.changedCount,
          skippedCount: pendingLocalRulePrepass.skippedAiCount,
        })
      : scope === 'selected'
        ? tRepo('useRepositoryAnalysisJob.will-analyze-v1-repositories-with-ai-this-may-ta', {
            v1: targetRepositories.length,
          })
        : tRepo('useRepositoryAnalysisJob.will-analyze-v1-actiontext-repositories-with-ai', {
            v1: targetRepositories.length,
            actionText,
          });

  const prepassSummaryNotice =
    pendingLocalRulePrepass && targetRepositories.length > 0
      ? `\n\n${tRepo('localRules.ai-prepass-confirm-summary', {
          changedCount: pendingLocalRulePrepass.dryRun.changedCount,
          skippedCount: pendingLocalRulePrepass.skippedAiCount,
          remainingCount: targetRepositories.length,
        })}`
      : '';

  const isReviewMode = params.applyMode === 'review';
  const existingDrafts =
    isReviewMode && targetRepositories.length > 0 && typeof useAppStore.getState === 'function'
      ? (useAppStore.getState().aiBatchDrafts ?? [])
      : [];
  const manualOverrideCount = existingDrafts.filter(
    (item) =>
      !item.failed &&
      !item.categoryLocked &&
      (item.selectedCategory ?? null) !== (item.suggestedCategory ?? null),
  ).length;
  const overwriteWarning =
    existingDrafts.length > 0
      ? `\n\n${tRepo('aiBatchReview.overwrite-drafts-warning', {
          count: existingDrafts.length,
          overrideCount: manualOverrideCount,
        })}`
      : '';
  const foregroundWarning =
    targetRepositories.length > 0
      ? `\n\n${tRepo('useRepositoryAnalysisJob.foreground-execution-warning')}`
      : '';
  const confirmationMessage = `${baseConfirmationMessage}${prepassSummaryNotice}${overwriteWarning}${foregroundWarning}`;

  const confirmed = await confirm(
    tRepo('useRepositoryAnalysisJob.ai-analysis-confirmation'),
    confirmationMessage,
    { type: 'warning' },
  );
  if (!confirmed) return false;

  if (snapshot.repositories.isRunning) return false;

  if (pendingLocalRulePrepass) {
    const storeState = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
    if (pendingLocalRulePrepass.dryRun.changedCount > 0) {
      const plan = buildLocalRuleCommitPlan(
        pendingLocalRulePrepass.dryRun.diffs,
        repositories,
        pendingLocalRulePrepass.localRules,
      );
      storeState?.applyLocalRuleBatch?.(plan.patches, plan.subscribeRepoIds, plan.snapshot);
      await forceSyncToBackend();
      if (plan.patches.length > 0 && targetRepositories.length > 0) {
        const patchByRepoId = new Map(plan.patches.map((entry) => [entry.id, entry.patch]));
        targetRepositories = targetRepositories.map((repo) => {
          const patch = patchByRepoId.get(repo.id);
          return patch ? { ...repo, ...patch } : repo;
        });
      }
    }
    if (pendingLocalRulePrepass.skippedAiCount > 0) {
      toast(
        tRepo('localRules.ai-prepass-handled', {
          count: pendingLocalRulePrepass.skippedAiCount,
        }),
        'info',
      );
    }
    if (targetRepositories.length === 0) {
      return true;
    }
  }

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
  setAnalysisProgress({ current: 0, total: targetRepositories.length });
  updateJobSnapshot('repositories', () => ({
    kind: 'repositories',
    originView: 'repositories',
    isRunning: true,
    isPaused: false,
    progress: { current: 0, total: targetRepositories.length },
    currentItemLabel: targetRepositories[0]?.full_name ?? null,
  }));

  const drafts: AiBatchDraftItem[] = [];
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

      if (isReviewMode) {
        const analyzedAt = new Date().toISOString();
        if (result.success) {
          const resolvedCategory = resolveCategoryAssignment(
            { ...result.repo, ai_summary: result.summary },
            result.tags || [],
            allCategories,
          );
          drafts.push(
            buildAiBatchDraftItem(
              {
                repo: result.repo,
                success: true,
                summary: result.summary,
                tags: result.tags,
                platforms: result.platforms,
                resolvedCategory,
                analyzedAt,
              },
              allCategories,
            ),
          );
          successCount += 1;
        } else {
          updateRepository(
            applyAnalysisFailure(result.repo, {
              analyzedAt,
              error: result.error?.message || undefined,
            }),
          );
          runtime.unsyncedCompletedCount += 1;
          drafts.push(
            buildAiBatchDraftItem(
              {
                repo: result.repo,
                success: false,
                errorMessage: result.error?.message || undefined,
                analyzedAt,
              },
              allCategories,
            ),
          );
          failedCount += 1;
        }
        return;
      }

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
      targetRepositories,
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

    if (isReviewMode) {
      if (runtime.unsyncedCompletedCount > 0) {
        runtime.unsyncedCompletedCount = 0;
        await forceSyncToBackend();
      }
      if (drafts.length > 0) {
        const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
        store?.setAiBatchDrafts?.(drafts);
        store?.setAiBatchReviewOpen?.(true);
        toast(
          tRepo('aiBatchReview.drafts-ready-toast', {
            count: drafts.length,
            successCount,
            failedCount,
          }),
          'info',
        );
      }
      return true;
    }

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

  const targets = gists.filter((gist) => !gist.analyzed_at || gist.analysis_failed);
  if (targets.length === 0) {
    toast(tGists('useGistActions.no-gists-need-analysis-in-the-current-list'), 'info');
    return false;
  }

  const hasRemoteTarget = targets.some((gist) => !isLocalGist(gist));
  if (hasRemoteTarget && !githubToken) {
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

  const confirmed = await confirm(
    tGists('useGistActions.batch-ai-analysis'),
    tGists('useGistActions.analyze-v1-gists-continue', { v1: targets.length }),
    { type: 'warning' },
  );
  if (!confirmed) return false;
  if (snapshot.gists.isRunning) return false;

  const optimizer = createGistBatchRunner(activeConfig.concurrency, activeConfig.requestsPerMinute);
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
    const githubApi = githubToken ? createGitHubApiService(githubToken) : null;
    const aiService = new AIService(activeConfig, language);

    const buildLocalContentPreview = (gist: Gist): string =>
      Object.values(gist.files || {})
        .slice(0, 5)
        .map((file) => `// ${file.filename}\n${(file.content || '').slice(0, 3000)}`)
        .join('\n\n')
        .slice(0, 8000);

    await optimizer.runPool<Gist, GistBatchResult>(
      targets,
      async (gist) => {
        const outcome = await optimizer.executeWithRetry(async (signal) => {
          const detail = isLocalGist(gist)
            ? gist
            : await githubApi!.getGistForAnalysis(gist.id, gist, signal);
          if (optimizer.isAborted() || signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          const preview = isLocalGist(detail)
            ? buildLocalContentPreview(detail)
            : githubApi!.getGistContentPreview(detail);
          const summary = await aiService.analyzeGist(detail, preview, signal);
          return { detail, summary };
        });

        if (outcome.ok) {
          return {
            gist,
            detail: outcome.value.detail,
            success: true,
            summary: outcome.value.summary,
          };
        }
        if (outcome.aborted) {
          return { gist, success: false, aborted: true };
        }
        return { gist, success: false, error: outcome.error };
      },
      {
        shouldSkipResult: (result) => Boolean(result.aborted) || optimizer.isAborted(),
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
            const updated: Gist = {
              ...result.detail,
              ai_summary: result.summary.trim(),
              analyzed_at: now,
              analysis_failed: false,
              analysis_error: undefined,
            };
            updateGist(updated);
            if (isLocalGist(updated)) {
              void localSnippetStorage.saveSnippet(updated);
            }
            success += 1;
          } else {
            const failedGist: Gist = {
              ...result.gist,
              analyzed_at: now,
              analysis_failed: true,
              analysis_error: result.error?.message || String(result.error || ''),
            };
            updateGist(failedGist);
            if (isLocalGist(failedGist)) {
              void localSnippetStorage.saveSnippet(failedGist);
            }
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
      },
    );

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

export interface RetryAiBatchDraftsResult {
  retriedCount: number;
  successCount: number;
  failedCount: number;
}

async function retryAiBatchDrafts(
  repoIds: number[],
  allCategories: Category[],
  toast?: ToastFn,
): Promise<RetryAiBatchDraftsResult> {
  if (snapshot.repositories.isRunning || repoIds.length === 0) {
    return { retriedCount: 0, successCount: 0, failedCount: 0 };
  }
  const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
  if (!store) return { retriedCount: 0, successCount: 0, failedCount: 0 };

  const language = store.language;
  const tRepo = makeT(language, 'repositories');
  const safeToast: ToastFn = toast ?? (() => {});

  if (!store.githubToken) {
    safeToast(tRepo('useRepositoryAnalysisJob.github-token-not-found-please-login-again'), 'error');
    return { retriedCount: 0, successCount: 0, failedCount: 0 };
  }

  const activeConfig = requireActiveAIConfig({
    aiConfigs: store.aiConfigs,
    activeAIConfig: store.activeAIConfig,
    toast: safeToast,
    language,
  });
  if (!activeConfig) {
    return { retriedCount: 0, successCount: 0, failedCount: 0 };
  }

  const targetIdSet = new Set(repoIds);
  const targets = store.repositories.filter((repo) => targetIdSet.has(repo.id));
  if (targets.length === 0) {
    return { retriedCount: 0, successCount: 0, failedCount: 0 };
  }

  const optimizer = createRepositoryOptimizer(
    activeConfig.concurrency,
    activeConfig.requestsPerMinute,
  );
  const runtime = runtimes.repositories;
  runtime.optimizer = optimizer;
  runtime.stopRequested = false;
  runtime.silentAbort = false;
  runtime.unsyncedCompletedCount = 0;

  updateJobSnapshot('repositories', () => ({
    kind: 'repositories',
    originView: 'repositories',
    isRunning: true,
    isPaused: false,
    progress: { current: 0, total: targets.length },
    currentItemLabel: targets[0]?.full_name ?? null,
  }));

  let successCount = 0;
  let failedCount = 0;

  try {
    const githubApi = createGitHubApiService(store.githubToken);
    const aiService = new AIService(activeConfig, language);
    const categoryNames = allCategories
      .filter((category) => category.id !== 'all')
      .map((category) => category.name);
    const aiCategoryHints = buildCategoryHints(allCategories);

    const onResult = (result: AnalysisResult) => {
      if (runtime.optimizer !== optimizer || runtime.silentAbort) return;
      const analyzedAt = new Date().toISOString();
      const latestStore = useAppStore.getState();

      if (result.success) {
        const resolvedCategory = resolveCategoryAssignment(
          { ...result.repo, ai_summary: result.summary },
          result.tags || [],
          allCategories,
        );
        const rebuilt = buildAiBatchDraftItem(
          {
            repo: result.repo,
            success: true,
            summary: result.summary,
            tags: result.tags,
            platforms: result.platforms,
            resolvedCategory,
            analyzedAt,
          },
          allCategories,
        );
        latestStore.updateAiBatchDraft(result.repo.id, {
          ...rebuilt,
          selected: true,
          failed: false,
          errorMessage: undefined,
        });
        latestStore.updateRepository({
          ...result.repo,
          analysis_failed: false,
          analysis_error: undefined,
        });
        successCount += 1;
        runtime.unsyncedCompletedCount += 1;
      } else {
        latestStore.updateAiBatchDraft(result.repo.id, {
          failed: true,
          selected: false,
          errorMessage: result.error?.message || undefined,
          analyzedAt,
        });
        latestStore.updateRepository(
          applyAnalysisFailure(result.repo, {
            analyzedAt,
            error: result.error?.message || undefined,
          }),
        );
        failedCount += 1;
        runtime.unsyncedCompletedCount += 1;
      }
    };

    await optimizer.analyzeRepositoriesPipelined(
      targets,
      githubApi,
      aiService,
      categoryNames,
      aiCategoryHints,
      (current, total) => {
        if (runtime.optimizer !== optimizer || runtime.silentAbort) return;
        updateJobSnapshot('repositories', (prev) => ({
          ...prev,
          progress: { current, total },
        }));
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

    if (runtime.unsyncedCompletedCount > 0) {
      runtime.unsyncedCompletedCount = 0;
      await forceSyncToBackend();
    }

    return { retriedCount: targets.length, successCount, failedCount };
  } finally {
    if (runtime.optimizer === optimizer) {
      runtime.optimizer = null;
      runtime.stopRequested = false;
      runtime.silentAbort = false;
      runtime.unsyncedCompletedCount = 0;
      updateJobSnapshot('repositories', () =>
        createIdleJobSnapshot('repositories', 'repositories'),
      );
    }
  }
}

export const aiAnalysisJobController = {
  subscribe,
  getSnapshot,
  runRepositoryJob,
  retryAiBatchDrafts,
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

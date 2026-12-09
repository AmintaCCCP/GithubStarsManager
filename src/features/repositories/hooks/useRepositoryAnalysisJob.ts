import { useT } from "../../../i18n/useT";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Category, Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { AIAnalysisOptimizer, type AnalysisResult } from '../../../services/aiAnalysisOptimizer';
import { AIService } from '../../../services/aiService';
import { backend, type BackendBatchAnalysisJob } from '../../../services/backendAdapter';
import { shouldBypassBackend } from '../../../services/routeMode';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { forceSyncToBackend, syncBatchAnalysisPrerequisites, syncFromBackend, type SyncFromBackendResult } from '../../../services/autoSync';
import { buildCategoryHints, resolveCategoryAssignment } from '../../../utils/categoryUtils';
import { applyAnalysisFailure, applyAnalysisSuccess } from '../application/repositoryPatches';

export type RepositoryAnalysisScope = 'all' | 'unanalyzed' | 'failed' | 'selected';
export type RepositoryAnalysisExecutionMode = 'local' | 'submitting' | 'backend' | null;
export type RepositoryAnalysisRunResult = 'started' | 'attached' | 'uncertain' | 'cancelled';

interface UseRepositoryAnalysisJobOptions {
  allCategories: Category[];
}

interface RunRepositoryAnalysisOptions {
  repositories: Repository[];
  scope: RepositoryAnalysisScope;
  syncOnComplete: boolean;
}

export interface RepositoryAnalysisJob {
  run: (options: RunRepositoryAnalysisOptions) => Promise<RepositoryAnalysisRunResult>;
  pause: () => void;
  resume: () => void;
  requestStop: () => Promise<boolean>;
  reconnect: () => Promise<boolean>;
  dismissReconnect: () => void;
  retryResultSync: () => Promise<boolean>;
  dismissResultSync: () => void;
  isRunning: boolean;
  isPaused: boolean;
  isPausePending: boolean;
  executionMode: RepositoryAnalysisExecutionMode;
  backendConnectionLost: boolean;
  needsReconnect: boolean;
  pendingResultSync: boolean;
  progress: { current: number; total: number };
}

const BACKEND_POLL_INTERVAL_MS = 2000;
const POLL_FAILURE_NOTICE_THRESHOLD = 2;
const UNKNOWN_SUBMIT_MAX_ATTEMPTS = 15;

const createOptimizer = (concurrency?: number, requestsPerMinute?: number) => new AIAnalysisOptimizer({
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

const isTerminalBackendStatus = (status: BackendBatchAnalysisJob['status']): boolean => (
  status === 'completed' || status === 'stopped' || status === 'failed'
);

const createClientRequestId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `batch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

interface PendingSubmission {
  clientRequestId: string;
  stopRequested: boolean;
  previousJobId?: string;
}

/**
 * Owns the lifecycle of one RepositoryList batch-analysis job. Supports both
 * local foreground execution (with sleep/unload reminders) and asynchronous
 * backend execution when connected to a compatible server.
 */
export const useRepositoryAnalysisJob = ({
  allCategories,
}: UseRepositoryAnalysisJobOptions): RepositoryAnalysisJob => {
  const {
    githubToken,
    aiConfigs,
    activeAIConfig,
    language,
    updateRepository,
    setLoading,
    setAnalysisProgress,
  } = useAppStore(useShallow((state) => ({
    githubToken: state.githubToken,
    aiConfigs: state.aiConfigs,
    activeAIConfig: state.activeAIConfig,
    language: state.language,
    updateRepository: state.updateRepository,
    setLoading: state.setLoading,
    setAnalysisProgress: state.setAnalysisProgress,
  })));

  const { toast, confirm } = useDialog();
  const optimizerRef = useRef<AIAnalysisOptimizer | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeBackendJobIdRef = useRef<string | null>(null);
  const finishingJobIdRef = useRef<string | null>(null);
  const consecutivePollFailuresRef = useRef(0);
  const lastSyncedCompletedRef = useRef(0);
  const executionModeRef = useRef<RepositoryAnalysisExecutionMode>(null);
  const isRunningRef = useRef(false);
  const isPausedRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const queuedPausedTargetRef = useRef<boolean | null>(null);
  const controlQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingControlCountRef = useRef(0);
  const controlEpochRef = useRef(0);
  const operationVersionRef = useRef(0);
  const pendingSubmissionRef = useRef<PendingSubmission | null>(null);
  const submitRecoveryRef = useRef<{ timer?: ReturnType<typeof setTimeout> } | null>(null);
  const mountedRef = useRef(true);
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isPausePending, setIsPausePending] = useState(false);
  const [executionMode, setExecutionMode] = useState<RepositoryAnalysisExecutionMode>(null);
  const [backendConnectionLost, setBackendConnectionLost] = useState(false);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [pendingResultSync, setPendingResultSync] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });

  const t = useT('repositories');

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const clearSubmitRecovery = useCallback(() => {
    clearTimeout(submitRecoveryRef.current?.timer);
    submitRecoveryRef.current = null;
  }, []);

  const resetVisibleState = useCallback(() => {
    operationVersionRef.current += 1;
    clearPollTimer();
    clearSubmitRecovery();
    activeBackendJobIdRef.current = null;
    finishingJobIdRef.current = null;
    consecutivePollFailuresRef.current = 0;
    lastSyncedCompletedRef.current = 0;
    executionModeRef.current = null;
    queuedPausedTargetRef.current = null;
    pendingControlCountRef.current = 0;
    controlEpochRef.current += 1;
    setLoading(false);
    setAnalysisProgress({ current: 0, total: 0 });
    if (mountedRef.current) {
      setIsRunning(false);
      setExecutionMode(null);
      setBackendConnectionLost(false);
      isPausedRef.current = false;
      setIsPaused(false);
      setIsPausePending(false);
      setProgress({ current: 0, total: 0 });
    }
  }, [clearPollTimer, clearSubmitRecovery, setAnalysisProgress, setLoading]);

  const finishBackendJob = useCallback(async (job: BackendBatchAnalysisJob) => {
    if (finishingJobIdRef.current === job.jobId) return;
    finishingJobIdRef.current = job.jobId;
    clearPollTimer();

    let syncSucceeded = true;
    let syncFailureReason: NonNullable<SyncFromBackendResult['reason']> = 'error';
    try {
      const syncResult = await syncFromBackend({ waitForInFlight: true });
      if (syncResult && !syncResult.repositoriesSynced) {
        syncSucceeded = false;
        syncFailureReason = syncResult.reason ?? 'error';
      }
    } catch (error) {
      console.warn('Failed to sync backend analysis results:', error);
      syncSucceeded = false;
      syncFailureReason = 'error';
    }

    if (!mountedRef.current || activeBackendJobIdRef.current !== job.jobId) {
      if (finishingJobIdRef.current === job.jobId) {
        finishingJobIdRef.current = null;
      }
      return;
    }

    if (!syncSucceeded) {
      setPendingResultSync(true);
      toast(
        t(
          syncFailureReason === 'pending_local_changes'
            ? 'useRepositoryAnalysisJob.backend-sync-results-pending-local'
            : 'useRepositoryAnalysisJob.backend-sync-results-failed',
          {
            successCount: job.succeeded,
            failedCount: job.failed,
          },
        ),
        'warning',
      );
    } else {
      setPendingResultSync(false);
      if (job.status === 'stopped') {
        toast(
          t('useRepositoryAnalysisJob.ai-analysis-stopped-success-successcount-failed', {
            successCount: job.succeeded,
            failedCount: job.failed,
          }),
          'success',
        );
      } else if (job.status === 'failed') {
        toast(
          t('useRepositoryAnalysisJob.ai-analysis-failed-please-check-ai-configuration'),
          'error',
        );
      } else {
        toast(
          t('useRepositoryAnalysisJob.backend-analysis-completed-success-failed', {
            successCount: job.succeeded,
            failedCount: job.failed,
          }),
          job.failed > 0 ? 'error' : 'success',
        );
      }
    }

    stopRequestedRef.current = false;
    resetVisibleState();
    isRunningRef.current = false;
  }, [clearPollTimer, resetVisibleState, t, toast]);

  const scheduleBackendPoll = useCallback((jobId: string) => {
    clearPollTimer();
    pollTimerRef.current = setTimeout(async () => {
      if (!mountedRef.current || activeBackendJobIdRef.current !== jobId) return;
      try {
        const pollControlEpoch = controlEpochRef.current;
        const res = await backend.getBatchAnalysisStatus();
        if (!mountedRef.current || activeBackendJobIdRef.current !== jobId) return;

        if (consecutivePollFailuresRef.current > 0) {
          consecutivePollFailuresRef.current = 0;
          setBackendConnectionLost(false);
        }

        const latest = res.job;
        if (!latest) {
          clearPollTimer();
          toast(t('useRepositoryAnalysisJob.backend-job-missing'), 'warning');
          let missingSyncOk = true;
          try {
            const syncResult = await syncFromBackend({ waitForInFlight: true });
            if (syncResult && !syncResult.repositoriesSynced) {
              missingSyncOk = false;
            }
          } catch {
            missingSyncOk = false;
          }
          if (!mountedRef.current || activeBackendJobIdRef.current !== jobId) return;
          if (!missingSyncOk) {
            setPendingResultSync(true);
          }
          stopRequestedRef.current = false;
          resetVisibleState();
          isRunningRef.current = false;
          return;
        }

        if (latest.jobId !== jobId) {
          if (isTerminalBackendStatus(latest.status)) {
            activeBackendJobIdRef.current = latest.jobId;
            finishingJobIdRef.current = null;
            setAnalysisProgress({ current: latest.completed, total: latest.total });
            setProgress({ current: latest.completed, total: latest.total });
            await finishBackendJob(latest);
            return;
          }
          attachBackendJobRef.current(latest, true);
          return;
        }

        if (pendingControlCountRef.current === 0 && controlEpochRef.current === pollControlEpoch) {
          const nextPaused = latest.status === 'paused';
          isPausedRef.current = nextPaused;
          setIsPaused(nextPaused);
        }
        setAnalysisProgress({ current: latest.completed, total: latest.total });
        setProgress({ current: latest.completed, total: latest.total });

        if (isTerminalBackendStatus(latest.status)) {
          await finishBackendJob(latest);
          return;
        }

        if (latest.completed > lastSyncedCompletedRef.current) {
          lastSyncedCompletedRef.current = latest.completed;
          void syncFromBackend();
        }
      } catch (error) {
        console.warn('Backend batch analysis poll error:', error);
        if (mountedRef.current && activeBackendJobIdRef.current === jobId) {
          consecutivePollFailuresRef.current += 1;
          if (consecutivePollFailuresRef.current >= POLL_FAILURE_NOTICE_THRESHOLD) {
            setBackendConnectionLost(true);
            if (consecutivePollFailuresRef.current === POLL_FAILURE_NOTICE_THRESHOLD) {
              toast(t('useRepositoryAnalysisJob.backend-poll-connection-lost'), 'warning');
            }
          }
        }
      }

      if (mountedRef.current && activeBackendJobIdRef.current === jobId) {
        scheduleBackendPoll(jobId);
      }
    }, BACKEND_POLL_INTERVAL_MS);
  }, [clearPollTimer, finishBackendJob, resetVisibleState, setAnalysisProgress, t, toast]);

  const attachBackendJob = useCallback((job: BackendBatchAnalysisJob, notifyExisting = false) => {
    operationVersionRef.current += 1;
    clearPollTimer();
    activeBackendJobIdRef.current = job.jobId;
    finishingJobIdRef.current = null;
    consecutivePollFailuresRef.current = 0;
    lastSyncedCompletedRef.current = job.completed;
    executionModeRef.current = 'backend';
    isRunningRef.current = true;
    const paused = job.status === 'paused';
    isPausedRef.current = paused;
    queuedPausedTargetRef.current = null;
    pendingControlCountRef.current = 0;
    controlEpochRef.current += 1;
    stopRequestedRef.current = false;

    setLoading(true);
    setAnalysisProgress({ current: job.completed, total: job.total });
    if (mountedRef.current) {
      setExecutionMode('backend');
      setBackendConnectionLost(false);
      setNeedsReconnect(false);
      setPendingResultSync(false);
      setIsRunning(true);
      setIsPaused(paused);
      setIsPausePending(false);
      setProgress({ current: job.completed, total: job.total });
    }
    if (notifyExisting) {
      toast(t('useRepositoryAnalysisJob.attached-to-running-backend-job'), 'info');
    }
    scheduleBackendPoll(job.jobId);
  }, [clearPollTimer, scheduleBackendPoll, setAnalysisProgress, setLoading, t, toast]);

  const attachBackendJobRef = useRef(attachBackendJob);
  attachBackendJobRef.current = attachBackendJob;

  // 页面加载或切回视图时，若后端仍有活跃批量任务则自动恢复进度接管
  useEffect(() => {
    let cancelled = false;
    let checking = false;
    const recoverActiveJob = async () => {
      if (checking || !backend.isAvailable || shouldBypassBackend() || isRunningRef.current) return;
      checking = true;
      try {
        const { job } = await backend.getBatchAnalysisStatus();
        if (!cancelled && mountedRef.current && !isRunningRef.current
          && job && !isTerminalBackendStatus(job.status)) {
          attachBackendJob(job);
        }
      } catch {
        // A later availability change or explicit start can check again.
      } finally {
        checking = false;
      }
    };
    const unsubscribe = backend.subscribeAvailability?.(() => { void recoverActiveJob(); });
    void recoverActiveJob();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [attachBackendJob]);

  // 仅在本地前台分析或正在提交到后端确认前防误关页面；后端已接管任务允许关闭页面或睡眠
  useEffect(() => {
    if (!isRunning || (executionMode !== 'local' && executionMode !== 'submitting') || typeof window === 'undefined') return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [executionMode, isRunning]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationVersionRef.current += 1;
      clearPollTimer();
      clearSubmitRecovery();
      pendingSubmissionRef.current = null;
      activeBackendJobIdRef.current = null;
      finishingJobIdRef.current = null;
      consecutivePollFailuresRef.current = 0;
      if (optimizerRef.current) {
        optimizerRef.current.abort();
        optimizerRef.current = null;
      }
      executionModeRef.current = null;
      isRunningRef.current = false;
      isPausedRef.current = false;
      stopRequestedRef.current = false;
      setLoading(false);
      setAnalysisProgress({ current: 0, total: 0 });
    };
  }, [clearPollTimer, clearSubmitRecovery, setAnalysisProgress, setLoading]);

  const enqueueBackendPauseToggle = useCallback((targetPaused: boolean) => {
    const jobId = activeBackendJobIdRef.current;
    if (!jobId) return;

    const effectiveTarget = queuedPausedTargetRef.current ?? isPausedRef.current;
    if (effectiveTarget === targetPaused) return;

    queuedPausedTargetRef.current = targetPaused;
    pendingControlCountRef.current += 1;
    controlEpochRef.current += 1;
    if (mountedRef.current) {
      setIsPausePending(true);
    }

    const runControl = async () => {
      try {
        if (!mountedRef.current || activeBackendJobIdRef.current !== jobId) return;
        const job = targetPaused
          ? await backend.pauseBatchAnalysis(jobId)
          : await backend.resumeBatchAnalysis(jobId);
        if (!mountedRef.current || activeBackendJobIdRef.current !== jobId) return;

        if (!job) {
          toast(
            t(targetPaused ? 'useRepositoryAnalysisJob.backend-pause-failed' : 'useRepositoryAnalysisJob.backend-resume-failed'),
            'error',
          );
          return;
        }

        if (isTerminalBackendStatus(job.status)) {
          await finishBackendJob(job);
          return;
        }

        const confirmedPaused = job.status === 'paused';
        isPausedRef.current = confirmedPaused;
        setIsPaused(confirmedPaused);
        setAnalysisProgress({ current: job.completed, total: job.total });
        setProgress({ current: job.completed, total: job.total });

        if (confirmedPaused !== targetPaused) {
          toast(
            t(targetPaused ? 'useRepositoryAnalysisJob.backend-pause-failed' : 'useRepositoryAnalysisJob.backend-resume-failed'),
            'error',
          );
        }
      } catch (error) {
        console.error(`Failed to ${targetPaused ? 'pause' : 'resume'} backend batch analysis:`, error);
        if (mountedRef.current && activeBackendJobIdRef.current === jobId) {
          toast(
            t(targetPaused ? 'useRepositoryAnalysisJob.backend-pause-failed' : 'useRepositoryAnalysisJob.backend-resume-failed'),
            'error',
          );
        }
      } finally {
        pendingControlCountRef.current = Math.max(0, pendingControlCountRef.current - 1);
        controlEpochRef.current += 1;
        if (pendingControlCountRef.current === 0) {
          queuedPausedTargetRef.current = null;
          if (mountedRef.current) {
            setIsPausePending(false);
          }
        }
      }
    };

    controlQueueRef.current = controlQueueRef.current.then(runControl, runControl);
  }, [finishBackendJob, setAnalysisProgress, t, toast]);

  const pause = useCallback(() => {
    if (!isRunningRef.current) return;

    if (executionModeRef.current === 'submitting') return;
    if (executionModeRef.current === 'backend') {
      enqueueBackendPauseToggle(true);
      return;
    }

    if (isPausedRef.current) return;
    const optimizer = optimizerRef.current;
    if (!optimizer) return;
    optimizer.pause();
    isPausedRef.current = true;
    setIsPaused(true);
    console.log('Analysis paused');
  }, [enqueueBackendPauseToggle]);

  const resume = useCallback(() => {
    if (!isRunningRef.current) return;

    if (executionModeRef.current === 'submitting') return;
    if (executionModeRef.current === 'backend') {
      enqueueBackendPauseToggle(false);
      return;
    }

    if (!isPausedRef.current) return;
    const optimizer = optimizerRef.current;
    if (!optimizer) return;
    optimizer.resume();
    isPausedRef.current = false;
    setIsPaused(false);
    console.log('Analysis resumed');
  }, [enqueueBackendPauseToggle]);

  const stopBackendJob = useCallback(async (jobId: string) => {
    try {
      const job = await backend.stopBatchAnalysis(jobId);
      if (!mountedRef.current || activeBackendJobIdRef.current !== jobId) return false;
      if (!job || !isTerminalBackendStatus(job.status)) {
        throw new Error('Backend did not confirm a terminal batch analysis status');
      }
      await finishBackendJob(job);
      return job.status === 'stopped';
    } catch (error) {
      console.error('Failed to stop backend batch analysis:', error);
      if (mountedRef.current && activeBackendJobIdRef.current === jobId) {
        toast(t('settings:useMcpActions.operation-failed'), 'error');
      }
      return false;
    }
  }, [finishBackendJob, t, toast]);

  const scheduleUnknownSubmitRecovery = useCallback(() => {
    const recovery: NonNullable<typeof submitRecoveryRef.current> = {};
    submitRecoveryRef.current = recovery;
    let attemptsRemaining = UNKNOWN_SUBMIT_MAX_ATTEMPTS;
    setBackendConnectionLost(true);
    setNeedsReconnect(false);
    toast(t('useRepositoryAnalysisJob.backend-poll-connection-lost'), 'warning');

    const checkStatus = async () => {
      if (submitRecoveryRef.current !== recovery || !mountedRef.current) return;
      attemptsRemaining -= 1;
      const status = await backend.getBatchAnalysisStatus().catch(() => null);
      if (submitRecoveryRef.current !== recovery || !mountedRef.current) return;

      const pending = pendingSubmissionRef.current;
      const job = status?.job;
      if (job) {
        const isOwnedByPending = Boolean(pending && job.clientRequestId === pending.clientRequestId);
        if (isOwnedByPending) {
          const shouldStop = stopRequestedRef.current || Boolean(pending?.stopRequested);
          clearSubmitRecovery();
          pendingSubmissionRef.current = null;
          attachBackendJob(job, !isTerminalBackendStatus(job.status));
          if (isTerminalBackendStatus(job.status)) {
            await finishBackendJob(job);
          } else if (shouldStop) {
            await stopBackendJob(job.jobId);
          }
          return;
        }

        const isActiveOtherJob = !isTerminalBackendStatus(job.status);
        const isNewTerminalOtherJob = isTerminalBackendStatus(job.status) && job.jobId !== pending?.previousJobId;
        if (isActiveOtherJob || isNewTerminalOtherJob) {
          const hadStopRequested = stopRequestedRef.current || Boolean(pending?.stopRequested);
          clearSubmitRecovery();
          pendingSubmissionRef.current = null;
          if (hadStopRequested && isActiveOtherJob) {
            attachBackendJob(job, false);
            toast(t('useRepositoryAnalysisJob.backend-other-job-active-not-stopped'), 'warning');
          } else {
            attachBackendJob(job, !isTerminalBackendStatus(job.status));
          }
          if (isTerminalBackendStatus(job.status)) {
            await finishBackendJob(job);
          }
          return;
        }
      }

      if (attemptsRemaining === 0 || status?.supported === false) {
        clearSubmitRecovery();
        if (status?.supported === false) {
          pendingSubmissionRef.current = null;
          isRunningRef.current = false;
          stopRequestedRef.current = false;
          resetVisibleState();
          toast(t('settings:useMcpActions.operation-failed'), 'error');
        } else {
          if (pendingSubmissionRef.current) {
            pendingSubmissionRef.current = {
              ...pendingSubmissionRef.current,
              stopRequested: pendingSubmissionRef.current.stopRequested || stopRequestedRef.current,
            };
          }
          isRunningRef.current = false;
          stopRequestedRef.current = false;
          resetVisibleState();
          if (mountedRef.current) {
            setNeedsReconnect(true);
          }
          toast(t('useRepositoryAnalysisJob.backend-submit-recovery-exhausted'), 'error');
        }
        return;
      }
      recovery.timer = setTimeout(() => { void checkStatus(); }, BACKEND_POLL_INTERVAL_MS);
    };

    recovery.timer = setTimeout(() => { void checkStatus(); }, BACKEND_POLL_INTERVAL_MS);
  }, [attachBackendJob, clearSubmitRecovery, finishBackendJob, resetVisibleState, stopBackendJob, t, toast]);

  const reconnect = useCallback(async (): Promise<boolean> => {
    if (isRunningRef.current || activeBackendJobIdRef.current !== null) return false;
    if (!backend.isAvailable) {
      toast(t('useRepositoryAnalysisJob.backend-reconnect-failed'), 'error');
      return false;
    }
    const myVersion = ++operationVersionRef.current;
    try {
      const status = await backend.getBatchAnalysisStatus();
      if (
        !mountedRef.current
        || operationVersionRef.current !== myVersion
        || isRunningRef.current
        || activeBackendJobIdRef.current !== null
      ) {
        return false;
      }
      const pending = pendingSubmissionRef.current;
      const job = status?.job;

      if (job) {
        const isOwnedByPending = Boolean(pending && job.clientRequestId === pending.clientRequestId);
        if (isOwnedByPending) {
          const shouldStop = Boolean(pending?.stopRequested);
          pendingSubmissionRef.current = null;
          setNeedsReconnect(false);
          attachBackendJob(job, !isTerminalBackendStatus(job.status));
          if (isTerminalBackendStatus(job.status)) {
            await finishBackendJob(job);
          } else if (shouldStop) {
            await stopBackendJob(job.jobId);
          }
          return true;
        }

        const isActiveOtherJob = !isTerminalBackendStatus(job.status);
        const isNewTerminalOtherJob = Boolean(
          pending && isTerminalBackendStatus(job.status) && job.jobId !== pending.previousJobId,
        );
        if (isActiveOtherJob || isNewTerminalOtherJob) {
          const hadStopRequested = Boolean(pending?.stopRequested);
          pendingSubmissionRef.current = null;
          setNeedsReconnect(false);
          if (hadStopRequested && isActiveOtherJob) {
            attachBackendJob(job, false);
            toast(t('useRepositoryAnalysisJob.backend-other-job-active-not-stopped'), 'warning');
          } else {
            attachBackendJob(job, !isTerminalBackendStatus(job.status));
          }
          if (isTerminalBackendStatus(job.status)) {
            await finishBackendJob(job);
          }
          return true;
        }
      }

      pendingSubmissionRef.current = null;
      setNeedsReconnect(false);
      toast(t('useRepositoryAnalysisJob.backend-reconnect-no-active-job'), 'info');
      return false;
    } catch (error) {
      console.warn('Failed to reconnect to backend batch analysis:', error);
      if (mountedRef.current && operationVersionRef.current === myVersion) {
        toast(t('useRepositoryAnalysisJob.backend-reconnect-failed'), 'error');
      }
      return false;
    }
  }, [attachBackendJob, finishBackendJob, stopBackendJob, t, toast]);

  const dismissReconnect = useCallback(() => {
    pendingSubmissionRef.current = null;
    setNeedsReconnect(false);
  }, []);

  const retryResultSync = useCallback(async (): Promise<boolean> => {
    if (!backend.isAvailable) {
      toast(t('useRepositoryAnalysisJob.backend-reconnect-failed'), 'error');
      return false;
    }
    try {
      const syncResult = await syncFromBackend({ waitForInFlight: true, flushPendingFirst: true });
      if (!mountedRef.current) return false;
      if (syncResult && !syncResult.repositoriesSynced) {
        const reason = syncResult.reason ?? 'error';
        setPendingResultSync(true);
        toast(
          t(
            reason === 'push_failed'
              ? 'useRepositoryAnalysisJob.backend-sync-results-push-failed'
              : reason === 'pending_local_changes'
                ? 'useRepositoryAnalysisJob.backend-sync-results-pending-local'
                : 'useRepositoryAnalysisJob.backend-sync-results-failed',
            { successCount: 0, failedCount: 0 },
          ),
          'warning',
        );
        return false;
      }
      setPendingResultSync(false);
      toast(t('useRepositoryAnalysisJob.backend-sync-retry-succeeded'), 'success');
      return true;
    } catch (error) {
      console.warn('Failed to retry syncing backend analysis results:', error);
      if (mountedRef.current) {
        toast(t('useRepositoryAnalysisJob.backend-sync-results-failed', { successCount: 0, failedCount: 0 }), 'warning');
      }
      return false;
    }
  }, [t, toast]);

  const dismissResultSync = useCallback(() => {
    setPendingResultSync(false);
  }, []);

  const requestStop = useCallback(async () => {
    if (!isRunningRef.current) return false;
    const backendJobId = activeBackendJobIdRef.current;

    const confirmed = await confirm(
      t('useRepositoryAnalysisJob.stop-ai-analysis'),
      t('useRepositoryAnalysisJob.are-you-sure-you-want-to-stop-ai-analysis-analyz'),
      { type: 'warning' },
    );
    if (!confirmed || !mountedRef.current || !isRunningRef.current) return false;
    if (backendJobId && activeBackendJobIdRef.current !== backendJobId) return false;

    if (executionModeRef.current === 'submitting' || executionModeRef.current === 'backend') {
      const jobId = activeBackendJobIdRef.current;
      // 尚在同步或提交途中、尚未拿到 jobId 时，仅标记 stopRequested，交由 run() 或恢复流程消费
      if (!jobId) {
        stopRequestedRef.current = true;
        if (pendingSubmissionRef.current) {
          pendingSubmissionRef.current.stopRequested = true;
        }
        return true;
      }
      return stopBackendJob(jobId);
    }

    stopRequestedRef.current = true;
    optimizerRef.current?.abort();
    isPausedRef.current = false;
    if (mountedRef.current) {
      setIsPaused(false);
    }
    console.log('Stop requested by user');
    return true;
  }, [confirm, stopBackendJob, t]);

  const runLocalOptimizer = useCallback(async ({
    repositories,
    scope,
    syncOnComplete,
    activeConfig,
  }: RunRepositoryAnalysisOptions & {
    activeConfig: NonNullable<ReturnType<typeof aiConfigs.find>>;
  }): Promise<RepositoryAnalysisRunResult> => {
    const optimizer = createOptimizer(activeConfig.concurrency, activeConfig.requestsPerMinute);
    optimizerRef.current = optimizer;
    executionModeRef.current = 'local';
    stopRequestedRef.current = false;
    isPausedRef.current = false;
    isRunningRef.current = true;
    setLoading(true);
    setAnalysisProgress({ current: 0, total: repositories.length });
    if (mountedRef.current) {
      setExecutionMode('local');
      setBackendConnectionLost(false);
      setIsRunning(true);
      setIsPaused(false);
      setProgress({ current: 0, total: repositories.length });
    }

    let successCount = 0;
    let failedCount = 0;

    try {
      const githubApi = createGitHubApiService(githubToken!);
      const aiService = new AIService(activeConfig, language);
      const categoryNames = allCategories.filter((category) => category.id !== 'all').map((category) => category.name);
      const aiCategoryHints = buildCategoryHints(allCategories);
      const onResult = (result: AnalysisResult) => {
        if (!mountedRef.current || optimizerRef.current !== optimizer) return;

        if (result.success) {
          const resolvedCategory = resolveCategoryAssignment(
            { ...result.repo, ai_summary: result.summary },
            result.tags || [],
            allCategories,
          );
          const wasCategoryLocked = !!result.repo.category_locked;
          updateRepository(applyAnalysisSuccess(result.repo, {
            summary: result.summary,
            tags: result.tags,
            platforms: result.platforms,
            category: resolvedCategory,
            categoryLocked: wasCategoryLocked,
            analyzedAt: new Date().toISOString(),
          }));
          successCount += 1;
          return;
        }

        updateRepository(applyAnalysisFailure(result.repo, {
          analyzedAt: new Date().toISOString(),
          error: result.error?.message || undefined,
        }));
        failedCount += 1;
      };

      await optimizer.analyzeRepositoriesPipelined(
        repositories,
        githubApi,
        aiService,
        categoryNames,
        aiCategoryHints,
        (current, total, currentConcurrency) => {
          if (!mountedRef.current || optimizerRef.current !== optimizer) return;
          setAnalysisProgress({ current, total });
          setProgress({ current, total });
          console.log(`AI Analysis Progress: ${current}/${total}, Concurrency: ${currentConcurrency}`);
        },
        onResult,
      );

      const stats = optimizer.getStats();
      console.log('AI Analysis Stats:', stats);
      if (syncOnComplete) {
        await forceSyncToBackend();
      }

      if (scope === 'selected') {
        toast(
          t('useRepositoryAnalysisJob.successfully-analyzed-successcount-repositories', { successCount, failedCount, v3: stats.averageResponseTime }),
          failedCount > 0 ? 'error' : 'success',
        );
      } else {
        toast(
          stopRequestedRef.current
            ? (t('useRepositoryAnalysisJob.ai-analysis-stopped-success-successcount-failed', { successCount, failedCount }))
            : (t('useRepositoryAnalysisJob.ai-analysis-completed-success-successcount-faile', { successCount, failedCount, v3: stats.averageResponseTime })),
          'success',
        );
      }
      return 'started';
    } catch (error) {
      console.error(scope === 'selected' ? 'Bulk AI analysis failed:' : 'AI analysis failed:', error);
      toast(
        scope === 'selected'
          ? (t('useRepositoryAnalysisJob.bulk-ai-analysis-failed'))
          : (t('useRepositoryAnalysisJob.ai-analysis-failed-please-check-ai-configuration')),
        'error',
      );
      return 'cancelled';
    } finally {
      if (optimizerRef.current === optimizer) {
        optimizerRef.current = null;
        isRunningRef.current = false;
        stopRequestedRef.current = false;
        resetVisibleState();
      }
    }
  }, [allCategories, githubToken, language, resetVisibleState, setAnalysisProgress, setLoading, t, toast, updateRepository]);

  const run = useCallback(async ({
    repositories,
    scope,
    syncOnComplete,
  }: RunRepositoryAnalysisOptions): Promise<RepositoryAnalysisRunResult> => {
    if (isRunningRef.current) return 'cancelled';

    if (!githubToken) {
      toast(t('useRepositoryAnalysisJob.github-token-not-found-please-login-again'), 'error');
      return 'cancelled';
    }

    const activeConfig = aiConfigs.find((config) => config.id === activeAIConfig);
    if (!activeConfig) {
      toast(t('useRepositoryAnalysisJob.please-configure-ai-service-in-settings-first'), 'error');
      return 'cancelled';
    }

    if (scope !== 'selected' && (activeConfig.apiKeyStatus === 'decrypt_failed' || activeConfig.apiKeyStatus === 'empty')) {
      toast(t('useRepositoryAnalysisJob.the-ai-service-api-key-could-not-be-decrypted-or'), 'error');
      return 'cancelled';
    }

    if (scope !== 'selected' && (!activeConfig.baseUrl || !activeConfig.apiKey || !activeConfig.model)) {
      toast(t('useRepositoryAnalysisJob.ai-service-configuration-is-incomplete-please-ch'), 'error');
      return 'cancelled';
    }

    if (repositories.length === 0) {
      const message = scope === 'failed'
        ? t('useRepositoryAnalysisJob.no-failed-repositories-to-re-analyze')
        : scope === 'unanalyzed'
          ? t('useRepositoryAnalysisJob.all-repositories-have-been-analyzed')
          : t('useRepositoryAnalysisJob.no-repositories-to-analyze');
      toast(message, 'info');
      return 'cancelled';
    }

    const canUseBackend = Boolean(backend.isAvailable && !shouldBypassBackend());
    const actionText = scope === 'failed'
      ? (t('useRepositoryAnalysisJob.failed'))
      : scope === 'unanalyzed'
        ? (t('useRepositoryAnalysisJob.unanalyzed'))
        : (t('useRepositoryAnalysisJob.all'));

    const confirmationMessage = canUseBackend
      ? (scope === 'selected'
          ? t('useRepositoryAnalysisJob.will-analyze-v1-repositories-in-backend', { v1: repositories.length })
          : t('useRepositoryAnalysisJob.will-analyze-v1-actiontext-repositories-in-backend', { v1: repositories.length, actionText }))
      : (scope === 'selected'
          ? t('useRepositoryAnalysisJob.will-analyze-v1-repositories-with-ai-this-may-ta', { v1: repositories.length })
          : t('useRepositoryAnalysisJob.will-analyze-v1-actiontext-repositories-with-ai', { v1: repositories.length, actionText }));

    const confirmed = await confirm(
      t('useRepositoryAnalysisJob.ai-analysis-confirmation'),
      confirmationMessage,
      { type: 'warning' },
    );
    if (!confirmed || !mountedRef.current || isRunningRef.current) return 'cancelled';

    if (canUseBackend) {
      operationVersionRef.current += 1;
      pendingSubmissionRef.current = null;
      executionModeRef.current = 'submitting';
      stopRequestedRef.current = false;
      isRunningRef.current = true;
      setLoading(true);
      setAnalysisProgress({ current: 0, total: repositories.length });
      if (mountedRef.current) {
        setExecutionMode('submitting');
        setBackendConnectionLost(false);
        setNeedsReconnect(false);
        setPendingResultSync(false);
        setIsRunning(true);
        setIsPaused(false);
        setIsPausePending(false);
        setProgress({ current: 0, total: repositories.length });
      }

      try {
        const { job: currentJob, supported } = await backend.getBatchAnalysisStatus();
        if (!mountedRef.current) return 'cancelled';
        if (!stopRequestedRef.current && currentJob && !isTerminalBackendStatus(currentJob.status)) {
          attachBackendJob(currentJob, true);
          return 'attached';
        }
        if (supported && !stopRequestedRef.current) {
          await syncBatchAnalysisPrerequisites(repositories);
        }

        if (!mountedRef.current) return 'cancelled';
        if (stopRequestedRef.current) {
          stopRequestedRef.current = false;
          isRunningRef.current = false;
          resetVisibleState();
          toast(
            t('useRepositoryAnalysisJob.ai-analysis-stopped-success-successcount-failed', {
              successCount: 0,
              failedCount: 0,
            }),
            'success',
          );
          return 'cancelled';
        }

        const clientRequestId = createClientRequestId();
        if (supported) {
          pendingSubmissionRef.current = {
            clientRequestId,
            stopRequested: stopRequestedRef.current,
            previousJobId: currentJob?.jobId,
          };
        }

        const startResult: Awaited<ReturnType<typeof backend.startBatchAnalysis>> & {
          recovered?: boolean;
          recoveredOtherJob?: boolean;
          submitUnknown?: boolean;
        } = supported ? await backend.startBatchAnalysis({
          repositoryIds: repositories.map((repo) => repo.id),
          configId: activeConfig.id,
          clientRequestId,
          scope,
          language,
          concurrency: activeConfig.concurrency,
          requestsPerMinute: activeConfig.requestsPerMinute,
          categories: allCategories
            .filter((cat) => cat.id !== 'all')
            .map((cat) => ({
              id: cat.id,
              name: cat.name,
              keywords: cat.keywords,
              isCustom: cat.isCustom,
            })),
        }).catch(async (error: unknown) => {
          const statusCode = error && typeof error === 'object' && 'statusCode' in error
            && typeof error.statusCode === 'number'
            ? error.statusCode
            : undefined;
          if (!mountedRef.current || (statusCode !== undefined && statusCode >= 400 && statusCode < 500 && statusCode !== 408)) {
            throw error;
          }
          const status = await backend.getBatchAnalysisStatus().catch(() => null);
          if (!mountedRef.current) throw error;
          if (status?.supported === false) throw error;
          const job = status?.job;
          if (job && job.clientRequestId === clientRequestId) {
            return { supported: true, job, recovered: true };
          }
          if (job && (!isTerminalBackendStatus(job.status) || job.jobId !== currentJob?.jobId)) {
            return { supported: true, job, recoveredOtherJob: true };
          }
          if (status !== null && statusCode !== undefined && statusCode !== 408 && statusCode !== 502 && statusCode !== 504) {
            throw error;
          }
          return { supported: true, job: null, submitUnknown: true };
        }) : { supported: false, job: null };

        if (!mountedRef.current) return 'cancelled';
        if (startResult.supported && startResult.job) {
          const wasAlreadyRunning = Boolean(startResult.alreadyRunning);
          const isOtherJob = Boolean(startResult.recoveredOtherJob);
          const pendingStop = Boolean(pendingSubmissionRef.current?.stopRequested);
          const hadStopRequested = stopRequestedRef.current || pendingStop;
          const isOwnedByThisSubmission = !wasAlreadyRunning
            && !isOtherJob
            && (!startResult.job.clientRequestId || startResult.job.clientRequestId === clientRequestId);
          pendingSubmissionRef.current = null;
          const shouldStop = hadStopRequested && isOwnedByThisSubmission;
          const terminal = isTerminalBackendStatus(startResult.job.status);

          if ((wasAlreadyRunning || isOtherJob) && hadStopRequested && !terminal) {
            attachBackendJob(startResult.job, false);
            toast(t('useRepositoryAnalysisJob.backend-other-job-active-not-stopped'), 'warning');
          } else {
            attachBackendJob(startResult.job, !terminal && Boolean(wasAlreadyRunning || startResult.recovered || isOtherJob));
          }

          if (terminal) {
            await finishBackendJob(startResult.job);
            return (wasAlreadyRunning || isOtherJob) ? 'attached' : 'started';
          }
          if (shouldStop) {
            const stopped = await stopBackendJob(startResult.job.jobId);
            return stopped ? 'cancelled' : 'started';
          }
          return (wasAlreadyRunning || isOtherJob) ? 'attached' : 'started';
        }

        if (startResult.alreadyRunning) {
          const fallbackStatus = await backend.getBatchAnalysisStatus().catch(() => null);
          if (!mountedRef.current) return 'cancelled';
          const hadStopRequested = stopRequestedRef.current || Boolean(pendingSubmissionRef.current?.stopRequested);
          pendingSubmissionRef.current = null;
          if (fallbackStatus?.job && !isTerminalBackendStatus(fallbackStatus.job.status)) {
            attachBackendJob(fallbackStatus.job, !hadStopRequested);
            if (hadStopRequested) {
              toast(t('useRepositoryAnalysisJob.backend-other-job-active-not-stopped'), 'warning');
            }
            return 'attached';
          }
          stopRequestedRef.current = false;
          isRunningRef.current = false;
          resetVisibleState();
          toast(t('settings:useMcpActions.operation-failed'), 'error');
          return 'cancelled';
        }

        if (startResult.submitUnknown) {
          if (pendingSubmissionRef.current) {
            pendingSubmissionRef.current = {
              ...pendingSubmissionRef.current,
              stopRequested: pendingSubmissionRef.current.stopRequested || stopRequestedRef.current,
            };
          }
          scheduleUnknownSubmitRecovery();
          return 'uncertain';
        }

        pendingSubmissionRef.current = null;
        if (stopRequestedRef.current) {
          stopRequestedRef.current = false;
          isRunningRef.current = false;
          resetVisibleState();
          if (mountedRef.current) {
            toast(
              t('useRepositoryAnalysisJob.ai-analysis-stopped-success-successcount-failed', {
                successCount: 0,
                failedCount: 0,
              }),
              'success',
            );
          }
          return 'cancelled';
        }

        // 旧版后端未实现异步任务接口：先释放占位态，再重新确认是否切换至前台运行
        isRunningRef.current = false;
        resetVisibleState();
        if (!mountedRef.current) return 'cancelled';

        const confirmLocalFallback = await confirm(
          t('useRepositoryAnalysisJob.ai-analysis-confirmation'),
          t('useRepositoryAnalysisJob.backend-unsupported-confirm-local', { v1: repositories.length }),
          { type: 'warning' },
        );
        if (!confirmLocalFallback || !mountedRef.current || isRunningRef.current) {
          return 'cancelled';
        }
      } catch (error) {
        console.error('Failed to start backend batch analysis:', error);
        pendingSubmissionRef.current = null;
        if (!mountedRef.current) return 'cancelled';
        stopRequestedRef.current = false;
        isRunningRef.current = false;
        resetVisibleState();
        toast(
          scope === 'selected'
            ? t('useRepositoryAnalysisJob.bulk-ai-analysis-failed')
            : t('useRepositoryAnalysisJob.ai-analysis-failed-please-check-ai-configuration'),
          'error',
        );
        return 'cancelled';
      }
    }

    operationVersionRef.current += 1;
    return runLocalOptimizer({ repositories, scope, syncOnComplete, activeConfig });
  }, [
    activeAIConfig,
    aiConfigs,
    allCategories,
    attachBackendJob,
    confirm,
    finishBackendJob,
    githubToken,
    language,
    resetVisibleState,
    runLocalOptimizer,
    scheduleUnknownSubmitRecovery,
    setAnalysisProgress,
    setLoading,
    stopBackendJob,
    t,
    toast,
  ]);

  return useMemo(() => ({
    run,
    pause,
    resume,
    requestStop,
    reconnect,
    dismissReconnect,
    retryResultSync,
    dismissResultSync,
    isRunning,
    isPaused,
    isPausePending,
    executionMode,
    backendConnectionLost,
    needsReconnect,
    pendingResultSync,
    progress,
  }), [
    backendConnectionLost,
    dismissReconnect,
    dismissResultSync,
    executionMode,
    isPausePending,
    isPaused,
    isRunning,
    needsReconnect,
    pause,
    pendingResultSync,
    progress,
    reconnect,
    requestStop,
    resume,
    retryResultSync,
    run,
  ]);
};

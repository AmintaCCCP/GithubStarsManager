import { useCallback, useEffect, useRef, useState } from 'react';
import type { ForkMonitorConfig, ForkMonitorSummary, ForkRepo } from '../../../types';
import {
  isWithinQuietHours,
  loadForkMonitorSnapshot,
  saveForkMonitorConfig,
  saveForkMonitorSummary,
} from '../../../services/forkMonitorStorage';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { mapPool } from '../../../services/githubListsApi';
import { logger } from '../../../services/logger';
import { useAppStore } from '../../../store/useAppStore';
import { applyForkSyncSnapshots, type ForkSyncSnapshot } from '../../../store/slices/timelineSlice';
import { useDialog } from '../../../hooks/useDialog';
import { useAuthSessionGeneration } from '../../../hooks/useAuthSessionGeneration';
import { useT } from '../../../i18n/useT';
import { isAbortError } from '../../../utils/abortUtils';
import { isGitHubRateLimitError } from '../../../utils/userFacingError';

export const FORK_MONITOR_CONCURRENCY = 3;

interface UseForkMonitorOptions {
  accountKey: string;
  ownerForks: ForkRepo[];
  forkSyncMap: Record<number, ForkSyncSnapshot>;
  forkIsRefreshing: boolean;
  onSnapshotsUpdated: (updates: Map<number, ForkSyncSnapshot>) => void;
}

const isRateLimitFailureReason = (reason: string | undefined): boolean => {
  if (!reason) return false;
  return /rate[\s_-]*limit|429|abuse detection|too many requests/i.test(reason);
};

export const useForkMonitor = ({
  accountKey,
  ownerForks,
  forkSyncMap,
  forkIsRefreshing,
  onSnapshotsUpdated,
}: UseForkMonitorOptions) => {
  const t = useT('services');
  const { toast } = useDialog();

  const [initialSnapshot] = useState(() => loadForkMonitorSnapshot(accountKey));
  const [config, setConfig] = useState<ForkMonitorConfig>(initialSnapshot.config);
  const [lastSummary, setLastSummary] = useState<ForkMonitorSummary | null>(
    initialSnapshot.lastSummary,
  );
  const [isMonitoringNow, setIsMonitoringNow] = useState(false);
  const [nextRunAt, setNextRunAt] = useState<string | null>(null);

  const githubToken = useAppStore((s) => s.githubToken);
  const userId = useAppStore((s) => s.user?.id ?? '');
  const authSessionIdentity = `${githubToken ?? ''}\u0000${userId}`;
  const { captureSession, isCurrentSession } = useAuthSessionGeneration(authSessionIdentity);

  const isRunningRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const ownerForksRef = useRef(ownerForks);
  const forkSyncMapRef = useRef(forkSyncMap);
  const forkIsRefreshingRef = useRef(forkIsRefreshing);
  const configRef = useRef(config);
  const accountKeyRef = useRef(accountKey);

  useEffect(() => {
    ownerForksRef.current = ownerForks;
  }, [ownerForks]);

  useEffect(() => {
    forkSyncMapRef.current = forkSyncMap;
  }, [forkSyncMap]);

  useEffect(() => {
    forkIsRefreshingRef.current = forkIsRefreshing;
  }, [forkIsRefreshing]);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    accountKeyRef.current = accountKey;
  }, [accountKey]);

  // Reload persisted config & summary when account scope changes
  useEffect(() => {
    const snap = loadForkMonitorSnapshot(accountKey);
    setConfig(snap.config);
    setLastSummary(snap.lastSummary);
  }, [accountKey]);

  // Abort any in-flight monitor run on session switch or unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      isRunningRef.current = false;
    };
  }, [authSessionIdentity]);

  const sendNotifications = useCallback(
    (summary: ForkMonitorSummary, cfg: ForkMonitorConfig) => {
      if (summary.newlyDetectedRepos.length === 0) return;
      if (isWithinQuietHours(cfg.quietHours)) return;

      const title = t('forkMonitor.notification-title');
      const bodies = cfg.aggregateSummary
        ? [
            t('forkMonitor.notification-summary-body', {
              count: summary.newlyDetectedRepos.length,
              repos: summary.newlyDetectedRepos.slice(0, 3).join(', '),
            }),
          ]
        : summary.newlyDetectedRepos.map((repo) =>
            t('forkMonitor.notification-single-body', { repo }),
          );

      for (const body of bodies) {
        toast(`${title}: ${body}`, 'info');
        if (
          cfg.desktopNotificationEnabled &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          try {
            new Notification(title, { body });
          } catch {
            // Ignore environments where Notification constructor is restricted
          }
        }
      }
    },
    [t, toast],
  );

  const runMonitorNow = useCallback(
    async (options: { manual?: boolean } = {}): Promise<ForkMonitorSummary | null> => {
      const manual = Boolean(options.manual);
      if (isRunningRef.current) return null;
      if (!manual && forkIsRefreshingRef.current) return null;

      const currentToken = useAppStore.getState().githubToken;
      if (!currentToken) {
        if (manual) {
          toast(
            t('common:useForkTimelineActions.github-token-not-found-please-login-again'),
            'error',
          );
        }
        return null;
      }

      const requestAccountKey = accountKeyRef.current;
      const requestConfig = configRef.current;
      const targets = ownerForksRef.current.filter((fork) => fork.fork === true && !fork.archived);
      if (targets.length === 0) {
        const emptySummary: ForkMonitorSummary = {
          checkedAt: new Date().toISOString(),
          checkedCount: 0,
          behindCount: 0,
          divergedCount: 0,
          failedCount: 0,
          newlyDetectedRepos: [],
        };
        saveForkMonitorSummary(requestAccountKey, emptySummary);
        setLastSummary(emptySummary);
        if (manual) {
          toast(t('forkMonitor.run-now-empty'), 'info');
        }
        return emptySummary;
      }

      const requestSession = captureSession();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      isRunningRef.current = true;
      setIsMonitoringNow(true);

      const previousMap = forkSyncMapRef.current;
      const updates = new Map<number, ForkSyncSnapshot>();
      const newlyDetectedRepos: string[] = [];
      let checkedCount = 0;
      let behindCount = 0;
      let divergedCount = 0;
      let failedCount = 0;
      let rateLimited = false;

      try {
        const api = createGitHubApiService(currentToken);

        await mapPool(
          targets,
          async (fork) => {
            if (controller.signal.aborted || !isCurrentSession(requestSession)) return;
            const [owner, repo] = fork.full_name.split('/');
            const branch = fork.default_branch || 'main';
            const parentFullName = fork.parent?.full_name || fork.source?.full_name;
            const parentHtmlUrl = fork.parent?.html_url || fork.source?.html_url;
            const parentArchived = Boolean(fork.parent?.archived || fork.source?.archived);

            try {
              const result = await api.checkForkSyncNeeded(
                owner,
                repo,
                branch,
                parentFullName,
                controller.signal,
                {
                  parentHtmlUrl,
                  forkArchived: Boolean(fork.archived),
                  parentArchived,
                },
              );

              if (controller.signal.aborted || !isCurrentSession(requestSession)) return;

              if (
                result.status === 'check_failed' &&
                isRateLimitFailureReason(result.errorReason)
              ) {
                rateLimited = true;
                failedCount += 1;
                controller.abort();
                return;
              }

              checkedCount += 1;
              const snapshot: ForkSyncSnapshot = {
                ...result,
                checkedAt: new Date().toISOString(),
                checkedBranch: branch,
              };
              updates.set(fork.id, snapshot);

              if (result.status === 'behind') {
                behindCount += 1;
              } else if (result.status === 'diverged') {
                divergedCount += 1;
              } else if (result.status === 'check_failed') {
                failedCount += 1;
              }

              const prev = previousMap[fork.id];
              const isNewlyBehindOrDiverged =
                (result.status === 'behind' || result.status === 'diverged') &&
                (!prev ||
                  (prev.status !== 'behind' && prev.status !== 'diverged') ||
                  result.behindBy > prev.behindBy);
              if (isNewlyBehindOrDiverged) {
                newlyDetectedRepos.push(fork.full_name);
              }
            } catch (error) {
              if (isAbortError(error, controller.signal)) return;
              if (isGitHubRateLimitError(error)) {
                rateLimited = true;
                failedCount += 1;
                controller.abort();
                return;
              }
              failedCount += 1;
            }
          },
          FORK_MONITOR_CONCURRENCY,
          controller.signal,
        );
      } catch (error) {
        if (!isAbortError(error, controller.signal)) {
          logger.warn('forkMonitor', 'Scheduled fork monitor run encountered error', error);
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        isRunningRef.current = false;
        if (isCurrentSession(requestSession)) {
          setIsMonitoringNow(false);
        }
      }

      if (!isCurrentSession(requestSession)) return null;

      if (updates.size > 0) {
        const latestForks = useAppStore.getState().forks;
        const patchedForks = applyForkSyncSnapshots(latestForks, updates);
        if (patchedForks !== latestForks) {
          useAppStore.setState({ forks: patchedForks });
        }
        onSnapshotsUpdated(updates);
      }

      const summary: ForkMonitorSummary = {
        checkedAt: new Date().toISOString(),
        checkedCount,
        behindCount,
        divergedCount,
        failedCount,
        newlyDetectedRepos,
        ...(rateLimited ? { rateLimited: true } : {}),
      };
      saveForkMonitorSummary(requestAccountKey, summary);
      // The user may have switched fork owners while the run was in flight:
      // keep the summary scoped to the account that was actually monitored.
      if (accountKeyRef.current === requestAccountKey) {
        setLastSummary(summary);
      }

      if (rateLimited) {
        toast(t('forkMonitor.rate-limited-notice'), 'warning');
      } else if (newlyDetectedRepos.length > 0) {
        sendNotifications(summary, requestConfig);
      } else if (manual) {
        toast(
          t('forkMonitor.run-now-completed', {
            checked: checkedCount,
            updates: behindCount + divergedCount,
          }),
          'success',
        );
      }

      return summary;
    },
    [captureSession, isCurrentSession, onSnapshotsUpdated, sendNotifications, t, toast],
  );

  // Visible-tab periodic polling timer
  useEffect(() => {
    if (!config.enabled || !githubToken) {
      setNextRunAt(null);
      return;
    }

    const intervalMs = config.intervalMinutes * 60 * 1000;
    const scheduleNext = () => {
      setNextRunAt(new Date(Date.now() + intervalMs).toISOString());
    };
    scheduleNext();

    const timer = window.setInterval(() => {
      scheduleNext();
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void runMonitorNow({ manual: false });
    }, intervalMs);

    return () => {
      window.clearInterval(timer);
    };
  }, [config.enabled, config.intervalMinutes, githubToken, runMonitorNow]);

  const updateConfig = useCallback(
    async (nextConfig: ForkMonitorConfig) => {
      if (
        nextConfig.enabled &&
        nextConfig.desktopNotificationEnabled &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'default'
      ) {
        try {
          await Notification.requestPermission();
        } catch {
          // Ignore permission request errors in unsupported environments
        }
      }
      const saved = saveForkMonitorConfig(accountKeyRef.current, nextConfig);
      setConfig(saved.config);
      toast(t('forkMonitor.settings-saved'), 'success');
    },
    [t, toast],
  );

  return {
    monitorConfig: config,
    monitorLastSummary: lastSummary,
    monitorNextRunAt: nextRunAt,
    isMonitoringNow,
    updateMonitorConfig: updateConfig,
    runMonitorNow: () => runMonitorNow({ manual: true }),
  };
};

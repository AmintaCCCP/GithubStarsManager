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
import {
  applyForkBranchSyncSnapshots,
  applyForkSyncSnapshots,
  getForkTrackedBranches,
  type ForkBranchSnapshotUpdate,
  type ForkSyncSnapshot,
} from '../../../store/slices/timelineSlice';
import { useDialog } from '../../../hooks/useDialog';
import { useAuthSessionGeneration } from '../../../hooks/useAuthSessionGeneration';
import { useT } from '../../../i18n/useT';
import { isAbortError } from '../../../utils/abortUtils';
import { isGitHubRateLimitError } from '../../../utils/userFacingError';
import {
  convertBackendBranchStatusesToUpdates,
  convertBackendStatusesToMap,
  fetchBackendForkMonitorStatus,
  getElectronForkMonitorBridge,
  getForkMonitorSchedulerCapabilities,
  getForkMonitorSchedulerMode,
  subscribeForkMonitorRunEvents,
  syncBackendForkMonitorConfig,
  syncElectronForkMonitorConfig,
  toElectronForkTargets,
  triggerBackendForkMonitorRunNow,
  triggerElectronForkMonitorRunNow,
  type ForkMonitorOperationResult,
  type ForkMonitorSchedulerMode,
} from './useForkMonitorBridge';

export const FORK_MONITOR_CONCURRENCY = 3;

interface UseForkMonitorOptions {
  accountKey: string;
  ownerForks: ForkRepo[];
  forkSyncMap: Record<number, ForkSyncSnapshot>;
  forkIsRefreshing: boolean;
  onSnapshotsUpdated: (updates: Map<number, ForkSyncSnapshot>) => void;
  onBranchSnapshotsUpdated?: (updates: ForkBranchSnapshotUpdate[]) => void;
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
  onBranchSnapshotsUpdated,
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
  const [syncError, setSyncError] = useState<string | null>(null);
  const schedulerMode: ForkMonitorSchedulerMode = getForkMonitorSchedulerMode();
  const schedulerCapabilities = getForkMonitorSchedulerCapabilities(schedulerMode);

  const githubToken = useAppStore((s) => s.githubToken);
  const userId = useAppStore((s) => s.user?.id ?? '');
  const language = useAppStore((s) => s.language);
  const authSessionIdentity = `${githubToken ?? ''}\u0000${userId}`;
  const { captureSession, isCurrentSession } = useAuthSessionGeneration(authSessionIdentity);

  const isRunningRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const ownerForksRef = useRef(ownerForks);
  const forkSyncMapRef = useRef(forkSyncMap);
  const forkIsRefreshingRef = useRef(forkIsRefreshing);
  const configRef = useRef(config);
  const accountKeyRef = useRef(accountKey);
  const skipNextEffectSyncConfigRef = useRef<ForkMonitorConfig | null>(null);

  const resolveErrorReason = useCallback(
    (result: ForkMonitorOperationResult<unknown>): string => {
      if (result.error && result.error.trim()) {
        return result.error.trim();
      }
      if (result.errorCode === 'backend_unavailable') {
        return t('forkMonitor.error-reason-backend-unavailable');
      }
      if (result.errorCode === 'electron_unavailable') {
        return t('forkMonitor.error-reason-electron-unavailable');
      }
      if (result.statusCode) {
        return `HTTP ${result.statusCode}`;
      }
      return t('forkMonitor.error-reason-unknown');
    },
    [t],
  );

  const formatSyncError = useCallback(
    (mode: 'backend' | 'electron', result: ForkMonitorOperationResult<unknown>): string => {
      const reason = resolveErrorReason(result);
      return mode === 'backend'
        ? t('forkMonitor.sync-failed-backend', { reason })
        : t('forkMonitor.sync-failed-electron', { reason });
    },
    [resolveErrorReason, t],
  );

  const formatRunError = useCallback(
    (mode: 'backend' | 'electron', result: ForkMonitorOperationResult<unknown>): string => {
      const reason = resolveErrorReason(result);
      return mode === 'backend'
        ? t('forkMonitor.run-failed-backend', { reason })
        : t('forkMonitor.run-failed-electron', { reason });
    },
    [resolveErrorReason, t],
  );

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
            const notification = new Notification(title, { body });
            notification.onclick = () => {
              if (typeof window !== 'undefined' && typeof window.focus === 'function') {
                window.focus();
              }
              useAppStore.getState().setCurrentView('forks');
              notification.close();
            };
          } catch {
            // Ignore environments where Notification constructor is restricted
          }
        }
      }
    },
    [t, toast],
  );

  const runMonitorNow = useCallback(
    async (
      options: { manual?: boolean } = {},
    ): Promise<ForkMonitorOperationResult<ForkMonitorSummary>> => {
      const manual = Boolean(options.manual);
      if (isRunningRef.current) {
        return { ok: false, errorCode: 'already_running' };
      }
      if (!manual && forkIsRefreshingRef.current) {
        return { ok: false, errorCode: 'already_running' };
      }

      const currentToken = useAppStore.getState().githubToken;
      if (!currentToken) {
        const message = t(
          'common:useForkTimelineActions.github-token-not-found-please-login-again',
        );
        if (manual) {
          toast(message, 'error');
        }
        return { ok: false, errorCode: 'missing_token', error: message };
      }

      const requestAccountKey = accountKeyRef.current;
      const requestConfig = configRef.current;

      // Delegate manual run to Electron main-process scheduler when available
      const electronBridge = getElectronForkMonitorBridge();
      if (schedulerMode === 'electron' && electronBridge) {
        const requestSession = captureSession();
        isRunningRef.current = true;
        setIsMonitoringNow(true);
        try {
          const previousSyncMap: Record<number, { status?: string; behindBy?: number }> = {};
          for (const [idKey, snap] of Object.entries(forkSyncMapRef.current)) {
            previousSyncMap[Number(idKey)] = {
              status: snap.status,
              behindBy: snap.behindBy,
            };
          }
          const syncRes = await syncElectronForkMonitorConfig({
            accountKey: requestAccountKey,
            enabled: requestConfig.enabled,
            intervalMinutes: requestConfig.intervalMinutes,
            desktopNotificationEnabled: requestConfig.desktopNotificationEnabled,
            aggregateSummary: requestConfig.aggregateSummary,
            quietHours: requestConfig.quietHours,
            forks: toElectronForkTargets(ownerForksRef.current),
            authToken: currentToken,
            previousSyncMap,
            language,
          });
          if (!isCurrentSession(requestSession)) {
            return { ok: false, errorCode: 'session_changed' };
          }
          if (!syncRes.ok) {
            const errorMessage = formatSyncError('electron', syncRes);
            setSyncError(errorMessage);
            if (manual) {
              toast(errorMessage, 'error');
            }
            return {
              ok: false,
              errorCode: syncRes.errorCode,
              error: errorMessage,
            };
          }
          setSyncError(null);

          const runRes = await triggerElectronForkMonitorRunNow();
          if (!isCurrentSession(requestSession)) {
            return { ok: false, errorCode: 'session_changed' };
          }
          try {
            const status = await electronBridge.getStatus();
            if (isCurrentSession(requestSession)) {
              setNextRunAt(status.nextRunAt ?? null);
            }
          } catch (statusError) {
            logger.warn(
              'forkMonitor',
              'Failed to refresh Electron fork monitor status',
              statusError,
            );
          }

          if (!runRes.ok || !runRes.data) {
            const errorMessage = formatRunError('electron', runRes);
            if (manual) {
              toast(errorMessage, 'error');
            }
            return {
              ok: false,
              errorCode: runRes.errorCode,
              error: errorMessage,
            };
          }

          const summary: ForkMonitorSummary = {
            checkedAt: runRes.data.checkedAt,
            checkedCount: runRes.data.checkedCount,
            behindCount: runRes.data.behindCount,
            divergedCount: runRes.data.divergedCount,
            failedCount: runRes.data.failedCount,
            newlyDetectedRepos: runRes.data.newlyDetectedRepos ?? [],
            ...(runRes.data.rateLimited ? { rateLimited: true } : {}),
          };
          if (accountKeyRef.current === requestAccountKey) {
            setLastSummary(summary);
          }
          if (summary.rateLimited) {
            toast(t('forkMonitor.rate-limited-notice'), 'warning');
          } else if (manual) {
            toast(
              t('forkMonitor.run-now-completed', {
                checked: summary.checkedCount,
                updates: summary.behindCount + summary.divergedCount,
              }),
              'success',
            );
          }
          return { ok: true, data: summary };
        } finally {
          isRunningRef.current = false;
          if (isCurrentSession(requestSession)) {
            setIsMonitoringNow(false);
          }
        }
      }

      // Delegate manual run to backend scheduler in non-Electron backend mode
      if (schedulerMode === 'backend') {
        const requestSession = captureSession();
        isRunningRef.current = true;
        setIsMonitoringNow(true);
        try {
          const syncRes = await syncBackendForkMonitorConfig(
            requestConfig,
            ownerForksRef.current,
            currentToken,
          );
          if (!isCurrentSession(requestSession)) {
            return { ok: false, errorCode: 'session_changed' };
          }
          if (!syncRes.ok) {
            const errorMessage = formatSyncError('backend', syncRes);
            setSyncError(errorMessage);
            if (manual) {
              toast(errorMessage, 'error');
            }
            return {
              ok: false,
              errorCode: syncRes.errorCode,
              statusCode: syncRes.statusCode,
              error: errorMessage,
            };
          }
          setSyncError(null);

          const runRes = await triggerBackendForkMonitorRunNow();
          if (!isCurrentSession(requestSession)) {
            return { ok: false, errorCode: 'session_changed' };
          }
          if (!runRes.ok || !runRes.data) {
            const errorMessage = formatRunError('backend', runRes);
            if (manual) {
              toast(errorMessage, 'error');
            }
            return {
              ok: false,
              errorCode: runRes.errorCode,
              statusCode: runRes.statusCode,
              error: errorMessage,
            };
          }

          const statusRes = await fetchBackendForkMonitorStatus();
          if (isCurrentSession(requestSession) && statusRes) {
            const snapshotMap = convertBackendStatusesToMap(
              statusRes.statuses,
              ownerForksRef.current,
            );
            const branchUpdates = convertBackendBranchStatusesToUpdates(
              statusRes.branchStatuses,
              ownerForksRef.current,
            );
            if (snapshotMap.size > 0 || branchUpdates.length > 0) {
              const latestForks = useAppStore.getState().forks;
              let patchedForks = latestForks;
              if (snapshotMap.size > 0) {
                patchedForks = applyForkSyncSnapshots(patchedForks, snapshotMap);
              }
              if (branchUpdates.length > 0) {
                patchedForks = applyForkBranchSyncSnapshots(patchedForks, branchUpdates);
              }
              if (patchedForks !== latestForks) {
                useAppStore.setState({ forks: patchedForks });
              }
              if (snapshotMap.size > 0) {
                onSnapshotsUpdated(snapshotMap);
              }
              if (branchUpdates.length > 0) {
                onBranchSnapshotsUpdated?.(branchUpdates);
              }
            }
            if (requestConfig.enabled) {
              setNextRunAt(
                new Date(Date.now() + requestConfig.intervalMinutes * 60 * 1000).toISOString(),
              );
            }
          }

          const summary: ForkMonitorSummary = {
            checkedAt: runRes.data.checkedAt || new Date().toISOString(),
            checkedCount: runRes.data.checkedCount,
            behindCount: runRes.data.behindCount,
            divergedCount: runRes.data.divergedCount,
            failedCount: runRes.data.failedCount,
            newlyDetectedRepos: [],
            ...(runRes.data.rateLimited ? { rateLimited: true } : {}),
          };
          saveForkMonitorSummary(requestAccountKey, summary);
          if (accountKeyRef.current === requestAccountKey) {
            setLastSummary(summary);
          }
          if (summary.rateLimited) {
            toast(t('forkMonitor.rate-limited-notice'), 'warning');
          } else if (manual) {
            toast(
              t('forkMonitor.run-now-completed', {
                checked: summary.checkedCount,
                updates: summary.behindCount + summary.divergedCount,
              }),
              'success',
            );
          }
          return { ok: true, data: summary };
        } finally {
          isRunningRef.current = false;
          if (isCurrentSession(requestSession)) {
            setIsMonitoringNow(false);
          }
        }
      }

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
        return { ok: true, data: emptySummary };
      }

      const requestSession = captureSession();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      isRunningRef.current = true;
      setIsMonitoringNow(true);

      const previousMap = forkSyncMapRef.current;
      const updates = new Map<number, ForkSyncSnapshot>();
      const branchUpdates: ForkBranchSnapshotUpdate[] = [];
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
            const defaultBranch = fork.default_branch || 'main';
            const branchesToCheck = [defaultBranch, ...getForkTrackedBranches(fork)];
            const parentFullName = fork.parent?.full_name || fork.source?.full_name;
            const parentHtmlUrl = fork.parent?.html_url || fork.source?.html_url;
            const parentArchived = Boolean(fork.parent?.archived || fork.source?.archived);
            const upstreamDefaultBranch =
              fork.parent?.default_branch?.trim() ||
              fork.source?.default_branch?.trim() ||
              defaultBranch;

            for (const branch of branchesToCheck) {
              if (controller.signal.aborted || !isCurrentSession(requestSession)) return;
              const isDefaultBranch = branch === defaultBranch;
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
                    parentDefaultBranch: upstreamDefaultBranch,
                    upstreamBranch: isDefaultBranch ? upstreamDefaultBranch : branch,
                    isNonDefaultBranch: !isDefaultBranch,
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
                if (isDefaultBranch) {
                  updates.set(fork.id, snapshot);
                } else {
                  branchUpdates.push({ forkId: fork.id, branch, snapshot });
                }

                if (result.status === 'behind') {
                  behindCount += 1;
                } else if (result.status === 'diverged') {
                  divergedCount += 1;
                } else if (result.status === 'check_failed') {
                  failedCount += 1;
                }

                if (isDefaultBranch) {
                  const prev = previousMap[fork.id];
                  const isNewlyBehindOrDiverged =
                    (result.status === 'behind' || result.status === 'diverged') &&
                    (!prev ||
                      (prev.status !== 'behind' && prev.status !== 'diverged') ||
                      result.behindBy > prev.behindBy);
                  if (isNewlyBehindOrDiverged) {
                    newlyDetectedRepos.push(fork.full_name);
                  }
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

      if (!isCurrentSession(requestSession)) {
        return { ok: false, errorCode: 'session_changed' };
      }

      if (updates.size > 0 || branchUpdates.length > 0) {
        const latestForks = useAppStore.getState().forks;
        let patchedForks = latestForks;
        if (updates.size > 0) {
          patchedForks = applyForkSyncSnapshots(patchedForks, updates);
        }
        if (branchUpdates.length > 0) {
          patchedForks = applyForkBranchSyncSnapshots(patchedForks, branchUpdates);
        }
        if (patchedForks !== latestForks) {
          useAppStore.setState({ forks: patchedForks });
        }
        if (updates.size > 0) {
          onSnapshotsUpdated(updates);
        }
        if (branchUpdates.length > 0) {
          onBranchSnapshotsUpdated?.(branchUpdates);
        }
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

      return { ok: true, data: summary };
    },
    [
      captureSession,
      formatRunError,
      formatSyncError,
      isCurrentSession,
      language,
      onBranchSnapshotsUpdated,
      onSnapshotsUpdated,
      schedulerMode,
      sendNotifications,
      t,
      toast,
    ],
  );

  // Electron main-process scheduler sync & event subscription
  useEffect(() => {
    const bridge = getElectronForkMonitorBridge();
    if (schedulerMode !== 'electron' || !bridge) return;
    let cancelled = false;

    const unsubscribe = subscribeForkMonitorRunEvents((event, snapshotMap, branchUpdates) => {
      if (event.accountKey && event.accountKey !== accountKeyRef.current) return;
      if (snapshotMap.size > 0) {
        onSnapshotsUpdated(snapshotMap);
      }
      if (branchUpdates.length > 0) {
        onBranchSnapshotsUpdated?.(branchUpdates);
      }
      setLastSummary({
        checkedAt: event.summary.checkedAt,
        checkedCount: event.summary.checkedCount,
        behindCount: event.summary.behindCount,
        divergedCount: event.summary.divergedCount,
        failedCount: event.summary.failedCount,
        newlyDetectedRepos: event.summary.newlyDetectedRepos ?? [],
        ...(event.summary.rateLimited ? { rateLimited: true } : {}),
      });
      void bridge
        .getStatus()
        .then((status) => {
          if (!cancelled) {
            setNextRunAt(status.nextRunAt ?? null);
          }
        })
        .catch(() => {});
    });

    if (skipNextEffectSyncConfigRef.current === config) {
      skipNextEffectSyncConfigRef.current = null;
    } else if (githubToken) {
      const previousSyncMap: Record<number, { status?: string; behindBy?: number }> = {};
      for (const [idKey, snap] of Object.entries(forkSyncMapRef.current)) {
        previousSyncMap[Number(idKey)] = {
          status: snap.status,
          behindBy: snap.behindBy,
        };
      }
      void syncElectronForkMonitorConfig({
        accountKey,
        enabled: config.enabled,
        intervalMinutes: config.intervalMinutes,
        desktopNotificationEnabled: config.desktopNotificationEnabled,
        aggregateSummary: config.aggregateSummary,
        quietHours: config.quietHours,
        forks: toElectronForkTargets(ownerForks),
        authToken: githubToken,
        previousSyncMap,
        language,
      }).then((res) => {
        if (!cancelled && res.ok && res.data) {
          setNextRunAt(res.data.nextRunAt ?? null);
          if (res.data.lastSummary) {
            setLastSummary({
              checkedAt: res.data.lastSummary.checkedAt,
              checkedCount: res.data.lastSummary.checkedCount,
              behindCount: res.data.lastSummary.behindCount,
              divergedCount: res.data.lastSummary.divergedCount,
              failedCount: res.data.lastSummary.failedCount,
              newlyDetectedRepos: res.data.lastSummary.newlyDetectedRepos ?? [],
              ...(res.data.lastSummary.rateLimited ? { rateLimited: true } : {}),
            });
          }
        }
      });
    } else {
      setNextRunAt(null);
    }

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [
    accountKey,
    config,
    githubToken,
    language,
    onBranchSnapshotsUpdated,
    onSnapshotsUpdated,
    ownerForks,
    schedulerMode,
  ]);

  // Backend scheduler sync & status hydration in non-Electron backend mode
  useEffect(() => {
    if (schedulerMode !== 'backend') return;
    if (!githubToken) {
      setNextRunAt(null);
      return;
    }

    if (skipNextEffectSyncConfigRef.current === config) {
      skipNextEffectSyncConfigRef.current = null;
      return;
    }

    let cancelled = false;
    void (async () => {
      const syncRes = await syncBackendForkMonitorConfig(config, ownerForks, githubToken);
      if (cancelled || !syncRes.ok) return;
      const status = await fetchBackendForkMonitorStatus();
      if (cancelled || !status) return;
      const snapshotMap = convertBackendStatusesToMap(status.statuses, ownerForks);
      const branchUpdates = convertBackendBranchStatusesToUpdates(
        status.branchStatuses,
        ownerForks,
      );
      if (snapshotMap.size > 0) {
        onSnapshotsUpdated(snapshotMap);
      }
      if (branchUpdates.length > 0) {
        onBranchSnapshotsUpdated?.(branchUpdates);
      }
      if (status.enabled) {
        const baseMs = status.lastRunAt ? Date.parse(status.lastRunAt) : Date.now();
        const intervalMs = (status.intervalMinutes || config.intervalMinutes) * 60 * 1000;
        const nextMs = Number.isFinite(baseMs) ? baseMs + intervalMs : Date.now() + intervalMs;
        setNextRunAt(new Date(Math.max(nextMs, Date.now())).toISOString());
      } else {
        setNextRunAt(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    config,
    githubToken,
    onBranchSnapshotsUpdated,
    onSnapshotsUpdated,
    ownerForks,
    schedulerMode,
  ]);

  // Visible-tab periodic polling timer (renderer fallback ONLY — disabled when Electron or backend drives)
  useEffect(() => {
    if (schedulerMode !== 'renderer') return;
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
  }, [config.enabled, config.intervalMinutes, githubToken, runMonitorNow, schedulerMode]);

  const updateConfig = useCallback(
    async (nextConfig: ForkMonitorConfig): Promise<ForkMonitorOperationResult> => {
      if (
        schedulerCapabilities.usesBrowserNotificationPermission &&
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
      if (schedulerMode !== 'renderer') {
        skipNextEffectSyncConfigRef.current = saved.config;
      }
      setConfig(saved.config);

      const currentToken = useAppStore.getState().githubToken;
      if (schedulerMode === 'electron') {
        const syncRes = await syncElectronForkMonitorConfig({
          accountKey: accountKeyRef.current,
          enabled: saved.config.enabled,
          intervalMinutes: saved.config.intervalMinutes,
          desktopNotificationEnabled: saved.config.desktopNotificationEnabled,
          aggregateSummary: saved.config.aggregateSummary,
          quietHours: saved.config.quietHours,
          forks: toElectronForkTargets(ownerForksRef.current),
          authToken: currentToken,
          language,
        });
        if (!syncRes.ok) {
          const errorMessage = formatSyncError('electron', syncRes);
          setSyncError(errorMessage);
          toast(errorMessage, 'error');
          return {
            ok: false,
            errorCode: syncRes.errorCode,
            error: errorMessage,
          };
        }
        setSyncError(null);
        if (syncRes.data) {
          setNextRunAt(syncRes.data.nextRunAt ?? null);
        }
      } else if (schedulerMode === 'backend') {
        const syncRes = await syncBackendForkMonitorConfig(
          saved.config,
          ownerForksRef.current,
          currentToken,
        );
        if (!syncRes.ok) {
          const errorMessage = formatSyncError('backend', syncRes);
          setSyncError(errorMessage);
          toast(errorMessage, 'error');
          return {
            ok: false,
            errorCode: syncRes.errorCode,
            statusCode: syncRes.statusCode,
            error: errorMessage,
          };
        }
        setSyncError(null);
        if (saved.config.enabled) {
          setNextRunAt(
            new Date(Date.now() + saved.config.intervalMinutes * 60 * 1000).toISOString(),
          );
        } else {
          setNextRunAt(null);
        }
      } else {
        setSyncError(null);
      }

      toast(t('forkMonitor.settings-saved'), 'success');
      return { ok: true };
    },
    [
      formatSyncError,
      language,
      schedulerCapabilities.usesBrowserNotificationPermission,
      schedulerMode,
      t,
      toast,
    ],
  );

  return {
    monitorConfig: config,
    monitorLastSummary: lastSummary,
    monitorNextRunAt: nextRunAt,
    monitorSchedulerMode: schedulerMode,
    monitorSyncError: syncError,
    isMonitoringNow,
    updateMonitorConfig: updateConfig,
    runMonitorNow: () => runMonitorNow({ manual: true }),
  };
};

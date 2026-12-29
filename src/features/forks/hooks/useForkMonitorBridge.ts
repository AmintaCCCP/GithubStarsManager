import { useEffect, useRef } from 'react';
import type {
  ForkMonitorConfig,
  ForkMonitorSummary,
  ForkRepo,
  ForkSyncRiskSignals,
  ForkSyncStatus,
} from '../../../types';
import type {
  ElectronForkMonitorBridge,
  ElectronForkMonitorConfigPayload,
  ElectronForkMonitorRunEvent,
  ElectronForkMonitorStatus,
} from '../../../types/electron-desktop-extensions';
import { backend } from '../../../services/backendAdapter';
import { shouldBypassBackend } from '../../../services/routeMode';
import { getProfileHeader } from '../../../services/profileStorage';
import {
  loadForkMonitorSnapshot,
  saveForkMonitorSummary,
} from '../../../services/forkMonitorStorage';
import { logger } from '../../../services/logger';
import { useAppStore } from '../../../store/useAppStore';
import {
  applyForkBranchSyncSnapshots,
  applyForkSyncSnapshots,
  getForkTrackedBranches,
  type ForkBranchSnapshotUpdate,
  type ForkSyncSnapshot,
} from '../../../store/slices/timelineSlice';

export type ForkMonitorSchedulerMode = 'electron' | 'backend' | 'renderer';

export type ForkMonitorOperationErrorCode =
  | 'backend_unavailable'
  | 'electron_unavailable'
  | 'http_error'
  | 'network_error'
  | 'invalid_response'
  | 'scheduler_error'
  | 'missing_token'
  | 'already_running'
  | 'session_changed';

export interface ForkMonitorOperationResult<T = undefined> {
  ok: boolean;
  data?: T;
  error?: string;
  errorCode?: ForkMonitorOperationErrorCode;
  statusCode?: number;
}

export interface ForkMonitorSchedulerCapabilities {
  supportsDesktopNotification: boolean;
  usesBrowserNotificationPermission: boolean;
  requiresRemoteConfigSync: boolean;
}

export const FORK_MONITOR_SCHEDULER_CAPABILITIES: Readonly<
  Record<ForkMonitorSchedulerMode, ForkMonitorSchedulerCapabilities>
> = {
  renderer: {
    supportsDesktopNotification: true,
    usesBrowserNotificationPermission: true,
    requiresRemoteConfigSync: false,
  },
  electron: {
    supportsDesktopNotification: true,
    usesBrowserNotificationPermission: false,
    requiresRemoteConfigSync: true,
  },
  backend: {
    supportsDesktopNotification: false,
    usesBrowserNotificationPermission: false,
    requiresRemoteConfigSync: true,
  },
};

export const getForkMonitorSchedulerCapabilities = (
  mode: ForkMonitorSchedulerMode,
): ForkMonitorSchedulerCapabilities => FORK_MONITOR_SCHEDULER_CAPABILITIES[mode];

export interface BackendForkMonitorStatusEntry {
  status: string;
  behindBy: number;
  aheadBy: number;
  compareUrl?: string;
  checkedAt: string;
  errorReason?: string;
}

export interface BackendForkMonitorStatusResponse {
  enabled: boolean;
  intervalMinutes: number;
  isRunning: boolean;
  lastRunAt: string | null;
  lastRateLimited: boolean;
  forkCount: number;
  statuses: Record<string, BackendForkMonitorStatusEntry>;
  branchStatuses?: Record<string, Record<string, BackendForkMonitorStatusEntry>>;
}

export interface BackendForkMonitorRunResponse {
  ok: boolean;
  checkedCount: number;
  behindCount: number;
  divergedCount: number;
  failedCount: number;
  rateLimited: boolean;
  checkedAt: string;
}

const VALID_SYNC_STATUSES: ReadonlySet<ForkSyncStatus> = new Set([
  'behind',
  'diverged',
  'ahead',
  'identical',
  'detached',
  'upstream_missing',
  'check_failed',
  'unchecked',
]);

const normalizeForkSyncStatus = (status: string | undefined): ForkSyncStatus => {
  if (status && VALID_SYNC_STATUSES.has(status as ForkSyncStatus)) {
    return status as ForkSyncStatus;
  }
  return 'check_failed';
};

const createBaseRiskSignals = (fork?: ForkRepo): ForkSyncRiskSignals => {
  const forkArchived = Boolean(fork?.archived);
  const parentArchived = Boolean(fork?.parent?.archived || fork?.source?.archived);
  return {
    totalChangedFiles: 0,
    removedFilesCount: 0,
    removedFilesRatio: 0,
    highDeletionRisk: false,
    workflowFilesChanged: false,
    changedWorkflowPaths: [],
    hasActiveWorkflows: false,
    forkArchived,
    parentArchived,
    hasAnyRisk: forkArchived || parentArchived,
  };
};

export const getElectronForkMonitorBridge = (): ElectronForkMonitorBridge | undefined => {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { electronAPI?: { forkMonitor?: ElectronForkMonitorBridge } })
    .electronAPI?.forkMonitor;
};

export const getForkMonitorSchedulerMode = (): ForkMonitorSchedulerMode => {
  if (getElectronForkMonitorBridge()) {
    return 'electron';
  }
  if (!shouldBypassBackend() && backend.isAvailable && Boolean(backend.backendUrl)) {
    return 'backend';
  }
  return 'renderer';
};

export const toElectronForkTargets = (
  forks: ForkRepo[],
): ElectronForkMonitorConfigPayload['forks'] =>
  forks
    .filter((fork) => fork.fork === true && !fork.archived)
    .map((fork) => {
      const trackedBranches = getForkTrackedBranches(fork);
      const parentDefaultBranch =
        fork.parent?.default_branch?.trim() || fork.source?.default_branch?.trim();
      return {
        id: fork.id,
        full_name: fork.full_name,
        default_branch: fork.default_branch || 'main',
        ...(trackedBranches.length > 0 ? { tracked_branches: trackedBranches } : {}),
        ...(parentDefaultBranch ? { parent_default_branch: parentDefaultBranch } : {}),
        archived: Boolean(fork.archived),
        parent: fork.parent
          ? {
              full_name: fork.parent.full_name,
              html_url: fork.parent.html_url,
              archived: Boolean(fork.parent.archived),
            }
          : null,
        source: fork.source
          ? {
              full_name: fork.source.full_name,
              html_url: fork.source.html_url,
              archived: Boolean(fork.source.archived),
            }
          : null,
      };
    });

export const toBackendForkTargets = (forks: ForkRepo[]) =>
  forks
    .filter((fork) => fork.fork === true && !fork.archived)
    .map((fork) => {
      const trackedBranches = getForkTrackedBranches(fork);
      const parentDefaultBranch =
        fork.parent?.default_branch?.trim() || fork.source?.default_branch?.trim();
      return {
        id: fork.id,
        full_name: fork.full_name,
        default_branch: fork.default_branch || 'main',
        ...(trackedBranches.length > 0 ? { tracked_branches: trackedBranches } : {}),
        ...(parentDefaultBranch ? { parent_default_branch: parentDefaultBranch } : {}),
        parent_full_name: fork.parent?.full_name || fork.source?.full_name,
      };
    });

export const convertElectronSnapshotsToMap = (
  snapshots: ElectronForkMonitorRunEvent['snapshots'] | undefined,
  forks: ForkRepo[],
): Map<number, ForkSyncSnapshot> => {
  const map = new Map<number, ForkSyncSnapshot>();
  if (!snapshots) return map;
  const forkById = new Map<number, ForkRepo>(forks.map((fork) => [fork.id, fork]));
  for (const [idKey, entry] of Object.entries(snapshots)) {
    const forkId = Number(idKey);
    if (!Number.isFinite(forkId) || !entry) continue;
    const fork = forkById.get(forkId);
    map.set(forkId, {
      status: normalizeForkSyncStatus(entry.status),
      behindBy: Number.isFinite(entry.behindBy) ? entry.behindBy : 0,
      aheadBy: Number.isFinite(entry.aheadBy) ? entry.aheadBy : 0,
      checkedAt: entry.checkedAt || new Date().toISOString(),
      checkedBranch: entry.checkedBranch || fork?.default_branch || 'main',
      compareUrl: entry.compareUrl,
      errorReason: entry.errorReason,
      parentFullName: fork?.parent?.full_name || fork?.source?.full_name,
      parentHtmlUrl: fork?.parent?.html_url || fork?.source?.html_url,
      parentDefaultBranch:
        fork?.parent?.default_branch?.trim() || fork?.source?.default_branch?.trim(),
      parentArchived: Boolean(fork?.parent?.archived || fork?.source?.archived),
      riskSignals: createBaseRiskSignals(fork),
    });
  }
  return map;
};

export const convertBackendStatusesToMap = (
  statuses: BackendForkMonitorStatusResponse['statuses'] | undefined,
  forks: ForkRepo[],
): Map<number, ForkSyncSnapshot> => {
  const map = new Map<number, ForkSyncSnapshot>();
  if (!statuses) return map;
  const forkByFullName = new Map<string, ForkRepo>(
    forks.map((fork) => [fork.full_name.toLowerCase(), fork]),
  );
  for (const [fullName, entry] of Object.entries(statuses)) {
    const fork = forkByFullName.get(fullName.toLowerCase());
    if (!fork || !entry) continue;
    map.set(fork.id, {
      status: normalizeForkSyncStatus(entry.status),
      behindBy: Number.isFinite(entry.behindBy) ? entry.behindBy : 0,
      aheadBy: Number.isFinite(entry.aheadBy) ? entry.aheadBy : 0,
      checkedAt: entry.checkedAt || new Date().toISOString(),
      checkedBranch: fork.default_branch || 'main',
      compareUrl: entry.compareUrl,
      errorReason: entry.errorReason,
      parentFullName: fork.parent?.full_name || fork.source?.full_name,
      parentHtmlUrl: fork.parent?.html_url || fork.source?.html_url,
      parentDefaultBranch:
        fork.parent?.default_branch?.trim() || fork.source?.default_branch?.trim(),
      parentArchived: Boolean(fork.parent?.archived || fork.source?.archived),
      riskSignals: createBaseRiskSignals(fork),
    });
  }
  return map;
};

export const convertElectronBranchSnapshotsToUpdates = (
  branchSnapshots: ElectronForkMonitorRunEvent['branchSnapshots'] | undefined,
  forks: ForkRepo[],
): ForkBranchSnapshotUpdate[] => {
  const updates: ForkBranchSnapshotUpdate[] = [];
  if (!branchSnapshots) return updates;
  const forkById = new Map<number, ForkRepo>(forks.map((fork) => [fork.id, fork]));
  for (const [idKey, byBranch] of Object.entries(branchSnapshots)) {
    const forkId = Number(idKey);
    if (!Number.isFinite(forkId) || !byBranch || typeof byBranch !== 'object') continue;
    const fork = forkById.get(forkId);
    for (const [branch, entry] of Object.entries(byBranch)) {
      const trimmedBranch = branch.trim();
      if (!trimmedBranch || !entry) continue;
      updates.push({
        forkId,
        branch: trimmedBranch,
        snapshot: {
          status: normalizeForkSyncStatus(entry.status),
          behindBy: Number.isFinite(entry.behindBy) ? entry.behindBy : 0,
          aheadBy: Number.isFinite(entry.aheadBy) ? entry.aheadBy : 0,
          checkedAt: entry.checkedAt || new Date().toISOString(),
          checkedBranch: trimmedBranch,
          compareUrl: entry.compareUrl,
          errorReason: entry.errorReason,
          parentFullName: fork?.parent?.full_name || fork?.source?.full_name,
          parentHtmlUrl: fork?.parent?.html_url || fork?.source?.html_url,
          parentDefaultBranch:
            fork?.parent?.default_branch?.trim() || fork?.source?.default_branch?.trim(),
          parentArchived: Boolean(fork?.parent?.archived || fork?.source?.archived),
          riskSignals: createBaseRiskSignals(fork),
        },
      });
    }
  }
  return updates;
};

export const convertBackendBranchStatusesToUpdates = (
  branchStatuses: BackendForkMonitorStatusResponse['branchStatuses'] | undefined,
  forks: ForkRepo[],
): ForkBranchSnapshotUpdate[] => {
  const updates: ForkBranchSnapshotUpdate[] = [];
  if (!branchStatuses) return updates;
  const forkByFullName = new Map<string, ForkRepo>(
    forks.map((fork) => [fork.full_name.toLowerCase(), fork]),
  );
  for (const [fullName, byBranch] of Object.entries(branchStatuses)) {
    const fork = forkByFullName.get(fullName.toLowerCase());
    if (!fork || !byBranch || typeof byBranch !== 'object') continue;
    for (const [branch, entry] of Object.entries(byBranch)) {
      const trimmedBranch = branch.trim();
      if (!trimmedBranch || !entry) continue;
      updates.push({
        forkId: fork.id,
        branch: trimmedBranch,
        snapshot: {
          status: normalizeForkSyncStatus(entry.status),
          behindBy: Number.isFinite(entry.behindBy) ? entry.behindBy : 0,
          aheadBy: Number.isFinite(entry.aheadBy) ? entry.aheadBy : 0,
          checkedAt: entry.checkedAt || new Date().toISOString(),
          checkedBranch: trimmedBranch,
          compareUrl: entry.compareUrl,
          errorReason: entry.errorReason,
          parentFullName: fork.parent?.full_name || fork.source?.full_name,
          parentHtmlUrl: fork.parent?.html_url || fork.source?.html_url,
          parentDefaultBranch:
            fork.parent?.default_branch?.trim() || fork.source?.default_branch?.trim(),
          parentArchived: Boolean(fork.parent?.archived || fork.source?.archived),
          riskSignals: createBaseRiskSignals(fork),
        },
      });
    }
  }
  return updates;
};

const buildBackendHeaders = (includeJsonContentType = false): Record<string, string> => {
  const secret = useAppStore.getState().backendApiSecret;
  return {
    ...(includeJsonContentType ? { 'Content-Type': 'application/json' } : {}),
    ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
    ...getProfileHeader(),
  };
};

const extractErrorMessage = (error: unknown): string | undefined => {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  return undefined;
};

const extractHttpErrorMessage = async (response: Response): Promise<string> => {
  const statusFallback = response.statusText
    ? `HTTP ${response.status} ${response.statusText}`
    : `HTTP ${response.status}`;
  try {
    const text = (await response.text()).trim();
    if (!text) return statusFallback;
    try {
      const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      // Plain text error body
    }
    if (/^<!doctype\s+html|^<html[\s>]/i.test(text)) {
      return statusFallback;
    }
    return text.slice(0, 200);
  } catch {
    return statusFallback;
  }
};

const readJsonObjectResponse = async (
  response: Response,
): Promise<Record<string, unknown> | null> => {
  try {
    const data: unknown = await response.json();
    return data !== null && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

export const syncBackendForkMonitorConfig = async (
  config: ForkMonitorConfig,
  forks: ForkRepo[],
  githubToken: string | null,
): Promise<ForkMonitorOperationResult> => {
  if (!backend.backendUrl || shouldBypassBackend() || !backend.isAvailable) {
    return { ok: false, errorCode: 'backend_unavailable' };
  }
  try {
    const response = await fetch(`${backend.backendUrl}/api/fork-monitor/config`, {
      method: 'PUT',
      headers: buildBackendHeaders(true),
      body: JSON.stringify({
        enabled: config.enabled,
        intervalMinutes: config.intervalMinutes,
        aggregateSummary: config.aggregateSummary,
        quietHours: config.quietHours,
        forks: toBackendForkTargets(forks),
        ...(githubToken ? { githubToken } : {}),
      }),
    });
    if (!response.ok) {
      const detail = await extractHttpErrorMessage(response);
      logger.warn('forkMonitor', 'Backend rejected fork monitor config sync', {
        status: response.status,
        detail,
      });
      return {
        ok: false,
        errorCode: 'http_error',
        statusCode: response.status,
        error: detail,
      };
    }
    const data = await readJsonObjectResponse(response);
    if (!data) {
      logger.warn('forkMonitor', 'Backend returned invalid JSON for fork monitor config sync', {
        status: response.status,
      });
      return {
        ok: false,
        errorCode: 'invalid_response',
        statusCode: response.status,
      };
    }
    const error =
      typeof data.error === 'string' && data.error.trim() ? data.error.trim() : undefined;
    if (data.ok === false || error) {
      return {
        ok: false,
        errorCode: 'scheduler_error',
        statusCode: response.status,
        ...(error ? { error } : {}),
      };
    }
    return { ok: true };
  } catch (error) {
    logger.warn('forkMonitor', 'Failed to sync fork monitor config to backend', error);
    return {
      ok: false,
      errorCode: 'network_error',
      error: extractErrorMessage(error),
    };
  }
};

export const fetchBackendForkMonitorStatus =
  async (): Promise<BackendForkMonitorStatusResponse | null> => {
    if (!backend.backendUrl || shouldBypassBackend() || !backend.isAvailable) return null;
    try {
      const response = await fetch(`${backend.backendUrl}/api/fork-monitor/status`, {
        method: 'GET',
        headers: buildBackendHeaders(false),
      });
      if (!response.ok) return null;
      return (await response.json()) as BackendForkMonitorStatusResponse;
    } catch (error) {
      logger.warn('forkMonitor', 'Failed to fetch backend fork monitor status', error);
      return null;
    }
  };

export const triggerBackendForkMonitorRunNow = async (): Promise<
  ForkMonitorOperationResult<BackendForkMonitorRunResponse>
> => {
  if (!backend.backendUrl || shouldBypassBackend() || !backend.isAvailable) {
    return { ok: false, errorCode: 'backend_unavailable' };
  }
  try {
    const response = await fetch(`${backend.backendUrl}/api/fork-monitor/run-now`, {
      method: 'POST',
      headers: buildBackendHeaders(true),
    });
    if (!response.ok) {
      const detail = await extractHttpErrorMessage(response);
      logger.warn('forkMonitor', 'Backend rejected fork monitor run-now', {
        status: response.status,
        detail,
      });
      return {
        ok: false,
        errorCode: 'http_error',
        statusCode: response.status,
        error: detail,
      };
    }
    const data = await readJsonObjectResponse(response);
    if (!data) {
      logger.warn('forkMonitor', 'Backend returned invalid JSON for fork monitor run-now', {
        status: response.status,
      });
      return {
        ok: false,
        errorCode: 'invalid_response',
        statusCode: response.status,
      };
    }
    const error =
      typeof data.error === 'string' && data.error.trim() ? data.error.trim() : undefined;
    if (data.ok === false || error) {
      return {
        ok: false,
        errorCode: 'scheduler_error',
        statusCode: response.status,
        ...(error ? { error } : {}),
      };
    }
    const countKeys = ['checkedCount', 'behindCount', 'divergedCount', 'failedCount'] as const;
    const hasValidCounts = countKeys.every((key) => {
      const value = data[key];
      return typeof value === 'number' && Number.isFinite(value);
    });
    const hasValidOptionalFields =
      (data.ok === undefined || typeof data.ok === 'boolean') &&
      (data.rateLimited === undefined || typeof data.rateLimited === 'boolean') &&
      (data.checkedAt === undefined || typeof data.checkedAt === 'string');
    if (!hasValidCounts || !hasValidOptionalFields) {
      logger.warn('forkMonitor', 'Backend returned malformed fork monitor run-now payload', {
        status: response.status,
      });
      return {
        ok: false,
        errorCode: 'invalid_response',
        statusCode: response.status,
      };
    }
    return { ok: true, data: data as unknown as BackendForkMonitorRunResponse };
  } catch (error) {
    logger.warn('forkMonitor', 'Failed to trigger backend fork monitor run-now', error);
    return {
      ok: false,
      errorCode: 'network_error',
      error: extractErrorMessage(error),
    };
  }
};

export const syncElectronForkMonitorConfig = async (
  payload: ElectronForkMonitorConfigPayload,
): Promise<ForkMonitorOperationResult<ElectronForkMonitorStatus | undefined>> => {
  const bridge = getElectronForkMonitorBridge();
  if (!bridge) {
    return { ok: false, errorCode: 'electron_unavailable' };
  }
  try {
    const res = await bridge.syncConfig(payload);
    if (!res || !res.success) {
      return {
        ok: false,
        errorCode: 'scheduler_error',
        error: extractErrorMessage(res?.error),
      };
    }
    return { ok: true, data: res.status };
  } catch (error) {
    logger.warn('forkMonitor', 'Failed to sync Electron fork monitor config', error);
    return {
      ok: false,
      errorCode: 'scheduler_error',
      error: extractErrorMessage(error),
    };
  }
};

export const triggerElectronForkMonitorRunNow = async (): Promise<
  ForkMonitorOperationResult<NonNullable<ElectronForkMonitorStatus['lastSummary']>>
> => {
  const bridge = getElectronForkMonitorBridge();
  if (!bridge) {
    return { ok: false, errorCode: 'electron_unavailable' };
  }
  try {
    const res = await bridge.runNow();
    if (!res || !res.success || !res.summary) {
      return {
        ok: false,
        errorCode: 'scheduler_error',
        error: extractErrorMessage(res?.error),
      };
    }
    return { ok: true, data: res.summary };
  } catch (error) {
    logger.warn('forkMonitor', 'Electron fork monitor runNow failed', error);
    return {
      ok: false,
      errorCode: 'scheduler_error',
      error: extractErrorMessage(error),
    };
  }
};

type ForkMonitorRunListener = (
  event: ElectronForkMonitorRunEvent,
  snapshotMap: Map<number, ForkSyncSnapshot>,
  branchUpdates: ForkBranchSnapshotUpdate[],
) => void;

const forkMonitorRunListeners = new Set<ForkMonitorRunListener>();

export const subscribeForkMonitorRunEvents = (listener: ForkMonitorRunListener): (() => void) => {
  forkMonitorRunListeners.add(listener);
  return () => {
    forkMonitorRunListeners.delete(listener);
  };
};

/**
 * Root-level Electron Fork Monitor bridge mounted in App.tsx.
 * Ensures background scheduled checks start on app launch (even if the user
 * never opens the Forks view), persists results, updates the store, clears
 * main-process auth on logout, and focuses the Forks view when a notification
 * is clicked.
 */
export const useForkMonitorRootBridge = (): void => {
  const isAuthenticated = useAppStore((s) => s.isAuthenticated);
  const githubToken = useAppStore((s) => s.githubToken);
  const userLogin = useAppStore((s) => s.user?.login ?? '');
  const forks = useAppStore((s) => s.forks);
  const language = useAppStore((s) => s.language);
  const hasHydrated = useAppStore((s) => s.hasHydrated);
  const hadAuthRef = useRef(false);

  // Subscribe to Electron main-process fork monitor result & notification click events
  useEffect(() => {
    const bridge = getElectronForkMonitorBridge();
    if (!bridge) return;

    const unsubscribeFocus = bridge.onFocusForks(() => {
      useAppStore.getState().setCurrentView('forks');
    });

    const unsubscribeResult = bridge.onResult((event) => {
      if (!event?.summary) return;
      const summary: ForkMonitorSummary = {
        checkedAt: event.summary.checkedAt,
        checkedCount: event.summary.checkedCount,
        behindCount: event.summary.behindCount,
        divergedCount: event.summary.divergedCount,
        failedCount: event.summary.failedCount,
        newlyDetectedRepos: event.summary.newlyDetectedRepos ?? [],
        ...(event.summary.rateLimited ? { rateLimited: true } : {}),
      };
      saveForkMonitorSummary(event.accountKey, summary);

      const latestForks = useAppStore.getState().forks;
      const snapshotMap = convertElectronSnapshotsToMap(event.snapshots, latestForks);
      const branchUpdates = convertElectronBranchSnapshotsToUpdates(
        event.branchSnapshots,
        latestForks,
      );
      if (snapshotMap.size > 0 || branchUpdates.length > 0) {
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
      }

      for (const listener of forkMonitorRunListeners) {
        listener(event, snapshotMap, branchUpdates);
      }
    });

    return () => {
      unsubscribeFocus();
      unsubscribeResult();
    };
  }, []);

  // Bootstrap persisted fork monitor config into Electron main process on startup,
  // and clear main-process auth immediately on logout/token clear.
  useEffect(() => {
    const bridge = getElectronForkMonitorBridge();
    if (!bridge || !hasHydrated) return;

    if (!isAuthenticated || !githubToken) {
      if (hadAuthRef.current) {
        hadAuthRef.current = false;
        void bridge.clearAuth().catch((error) => {
          logger.warn('forkMonitor', 'Failed to clear Electron fork monitor auth', error);
        });
      }
      return;
    }

    hadAuthRef.current = true;
    const accountKey = userLogin || 'default';
    const snapshot = loadForkMonitorSnapshot(accountKey);
    const ownerForks = forks.filter((fork) => {
      if (!fork.fork) return false;
      if (!userLogin) return true;
      return fork.owner?.login?.toLowerCase() === userLogin.toLowerCase();
    });

    void bridge
      .syncConfig({
        accountKey,
        enabled: snapshot.config.enabled,
        intervalMinutes: snapshot.config.intervalMinutes,
        desktopNotificationEnabled: snapshot.config.desktopNotificationEnabled,
        aggregateSummary: snapshot.config.aggregateSummary,
        quietHours: snapshot.config.quietHours,
        forks: toElectronForkTargets(ownerForks),
        authToken: githubToken,
        language,
      })
      .catch((error) => {
        logger.warn('forkMonitor', 'Failed to bootstrap Electron fork monitor config', error);
      });
  }, [forks, githubToken, hasHydrated, isAuthenticated, language, userLogin]);
};

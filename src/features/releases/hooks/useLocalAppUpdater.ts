import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isElectron } from '../../../services/electronProxy';
import {
  applyAutoBoundLocalApps,
  updateRepoInstalledVersion,
} from '../../../services/releaseMonitorStorage';
import {
  matchLocalAppsToRepos,
  toLocalAppTarget,
  type LocalAppMatchRepoInput,
  type LocalAppMatchResult,
} from '../application/localAppMatcher';
import type {
  LocalAppTarget,
  PostDownloadHookConfig,
  RepoReleaseRule,
} from '../../../types/releaseMonitor';
import type {
  ElectronLocalAppApplyResult,
  ElectronLocalAppBackup,
  ElectronLocalAppHookResult,
  ElectronLocalAppInfo,
} from '../../../types/electron-desktop-extensions';

export const LOCAL_APP_SCAN_CACHE_TTL_MS = 15 * 60 * 1000;

interface LocalAppScanCacheState {
  apps: ElectronLocalAppInfo[];
  scannedAt: number;
  inFlight: Promise<ElectronLocalAppInfo[]> | null;
}

const localAppScanCache: LocalAppScanCacheState = {
  apps: [],
  scannedAt: 0,
  inFlight: null,
};

export function resetLocalAppScanCacheForTests(): void {
  localAppScanCache.apps = [];
  localAppScanCache.scannedAt = 0;
  localAppScanCache.inFlight = null;
}

export interface LocalAppUpdateLog {
  status: 'success' | 'error' | 'warning';
  message: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  backupId?: string;
}

export interface ScanLocalAppsOptions {
  force?: boolean;
}

export function useLocalAppUpdater(accountKey: string | null | undefined) {
  const isDesktop = isElectron() && Boolean(window.electronAPI?.localApps);
  const mountedRef = useRef(true);
  const accountKeyRef = useRef(accountKey);
  accountKeyRef.current = accountKey;
  const userModifiedRepoKeysRef = useRef<Set<string>>(new Set());
  const [scanningApps, setScanningApps] = useState(false);
  const [scannedApps, setScannedApps] = useState<ElectronLocalAppInfo[]>(() =>
    localAppScanCache.scannedAt > 0 ? localAppScanCache.apps : [],
  );
  const [lastScannedAt, setLastScannedAt] = useState<number>(() => localAppScanCache.scannedAt);
  const [autoBoundRules, setAutoBoundRules] = useState<Record<string, RepoReleaseRule>>({});
  const [probingVersion, setProbingVersion] = useState(false);
  const [applyingTaskId, setApplyingTaskId] = useState<string | null>(null);
  const [runningHookTaskId, setRunningHookTaskId] = useState<string | null>(null);
  const [rollingBackRepo, setRollingBackRepo] = useState<string | null>(null);
  const [logsByTaskId, setLogsByTaskId] = useState<Record<string, LocalAppUpdateLog>>({});
  const [backupsByRepo, setBackupsByRepo] = useState<Record<string, ElectronLocalAppBackup[]>>({});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    userModifiedRepoKeysRef.current.clear();
    setAutoBoundRules({});
  }, [accountKey]);

  const scanApps = useCallback(
    async (options?: ScanLocalAppsOptions): Promise<ElectronLocalAppInfo[]> => {
      if (!isDesktop || !window.electronAPI?.localApps) return [];

      const force = Boolean(options?.force);
      const now = Date.now();
      const cacheFresh =
        !force &&
        localAppScanCache.scannedAt > 0 &&
        now - localAppScanCache.scannedAt < LOCAL_APP_SCAN_CACHE_TTL_MS;

      if (cacheFresh) {
        if (mountedRef.current) {
          setScannedApps(localAppScanCache.apps);
          setLastScannedAt(localAppScanCache.scannedAt);
        }
        return localAppScanCache.apps;
      }

      if (localAppScanCache.inFlight) {
        if (mountedRef.current) setScanningApps(true);
        try {
          const apps = await localAppScanCache.inFlight;
          if (mountedRef.current) {
            setScannedApps(apps);
            setLastScannedAt(localAppScanCache.scannedAt);
          }
          return apps;
        } finally {
          if (mountedRef.current) setScanningApps(false);
        }
      }

      if (mountedRef.current) setScanningApps(true);
      const localAppsApi = window.electronAPI.localApps;
      const runPromise = (async (): Promise<ElectronLocalAppInfo[]> => {
        try {
          const res = await localAppsApi.scan();
          if (res.ok && Array.isArray(res.apps)) {
            localAppScanCache.apps = res.apps;
            localAppScanCache.scannedAt = Date.now();
            return res.apps;
          }
          return localAppScanCache.scannedAt > 0 ? localAppScanCache.apps : [];
        } catch (error) {
          console.error('Failed to scan local apps:', error);
          return localAppScanCache.scannedAt > 0 ? localAppScanCache.apps : [];
        } finally {
          localAppScanCache.inFlight = null;
        }
      })();

      localAppScanCache.inFlight = runPromise;
      try {
        const apps = await runPromise;
        if (mountedRef.current) {
          setScannedApps(apps);
          setLastScannedAt(localAppScanCache.scannedAt);
        }
        return apps;
      } finally {
        if (mountedRef.current) setScanningApps(false);
      }
    },
    [isDesktop],
  );

  const autoBindHighConfidenceApps = useCallback(
    (
      apps: readonly ElectronLocalAppInfo[],
      repositories: readonly LocalAppMatchRepoInput[],
      existingRules: Record<string, RepoReleaseRule>,
    ): { matchResult: LocalAppMatchResult; appliedRepoKeys: string[] } => {
      const matchResult = matchLocalAppsToRepos(apps, repositories, existingRules);
      const eligibleEntries = matchResult.autoBindable
        .filter(
          (candidate) =>
            !userModifiedRepoKeysRef.current.has(candidate.repoKey) &&
            Boolean(candidate.app.version?.trim()),
        )
        .map((candidate) => ({
          repoFullName: candidate.repoFullName,
          installedVersion: candidate.app.version!.trim(),
          localTarget: toLocalAppTarget(candidate.app),
        }));

      if (eligibleEntries.length === 0 || accountKeyRef.current !== accountKey) {
        return { matchResult, appliedRepoKeys: [] };
      }

      const { snapshot, appliedRepoKeys } = applyAutoBoundLocalApps(accountKey, eligibleEntries);
      if (
        appliedRepoKeys.length > 0 &&
        mountedRef.current &&
        accountKeyRef.current === accountKey
      ) {
        setAutoBoundRules((prev) => {
          const next = { ...prev };
          for (const key of appliedRepoKeys) {
            const persisted = snapshot.repoRules[key];
            if (persisted) {
              next[key] = persisted;
            }
          }
          return next;
        });
      }

      return { matchResult, appliedRepoKeys };
    },
    [accountKey],
  );

  const syncLocalAppsInBackground = useCallback(
    async (
      repositories: readonly LocalAppMatchRepoInput[],
      existingRules: Record<string, RepoReleaseRule>,
      options?: ScanLocalAppsOptions,
    ): Promise<{
      apps: ElectronLocalAppInfo[];
      matchResult: LocalAppMatchResult;
      appliedRepoKeys: string[];
    } | null> => {
      if (!isDesktop || !window.electronAPI?.localApps || repositories.length === 0) {
        return null;
      }
      const apps = await scanApps(options);
      if (!mountedRef.current || accountKeyRef.current !== accountKey) return null;
      const { matchResult, appliedRepoKeys } = autoBindHighConfidenceApps(
        apps,
        repositories,
        existingRules,
      );
      return { apps, matchResult, appliedRepoKeys };
    },
    [accountKey, isDesktop, scanApps, autoBindHighConfidenceApps],
  );

  const clearAutoBoundRule = useCallback((repoFullName: string) => {
    const key = repoFullName.trim().toLowerCase();
    if (!key) return;
    userModifiedRepoKeysRef.current.add(key);
    setAutoBoundRules((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const probeTargetVersion = useCallback(
    async (target: LocalAppTarget): Promise<{ ok: boolean; version?: string; error?: string }> => {
      if (!isDesktop || !window.electronAPI?.localApps) {
        return { ok: false, error: 'DESKTOP_ONLY' };
      }
      setProbingVersion(true);
      try {
        return await window.electronAPI.localApps.probeVersion(target);
      } catch (error) {
        console.error('Failed to probe local app version:', error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        setProbingVersion(false);
      }
    },
    [isDesktop],
  );

  const selectLocalPath = useCallback(
    async (mode: 'app' | 'executable' = 'executable') => {
      if (!isDesktop || !window.electronAPI?.localApps) return null;
      try {
        return await window.electronAPI.localApps.selectPath(mode);
      } catch (error) {
        console.error('Failed to select local path:', error);
        return null;
      }
    },
    [isDesktop],
  );

  const markInstalled = useCallback(
    (repoFullName: string, version: string, localTarget?: LocalAppTarget) => {
      return updateRepoInstalledVersion(accountKey, repoFullName, version, {
        ...(localTarget !== undefined ? { localTarget } : {}),
      });
    },
    [accountKey],
  );

  const refreshBackups = useCallback(
    async (repoFullName: string): Promise<ElectronLocalAppBackup[]> => {
      if (!isDesktop || !window.electronAPI?.localApps) return [];
      try {
        const res = await window.electronAPI.localApps.listBackups(repoFullName);
        const list = res.ok && Array.isArray(res.backups) ? res.backups : [];
        setBackupsByRepo((prev) => ({ ...prev, [repoFullName.toLowerCase()]: list }));
        return list;
      } catch (error) {
        console.error('Failed to refresh local app backups:', error);
        return [];
      }
    },
    [isDesktop],
  );

  const applyUpdate = useCallback(
    async (request: {
      task: {
        id: string;
        repoFullName: string;
        tagName?: string;
        assetName?: string;
        finalPath?: string;
        checksumStatus?: string;
      };
      rule?: RepoReleaseRule;
      forceSignatureOverride?: boolean;
      quitRunningApp?: boolean;
    }): Promise<ElectronLocalAppApplyResult> => {
      if (!isDesktop || !window.electronAPI?.localApps) {
        return { ok: false, errorCode: 'DESKTOP_ONLY', error: 'Desktop app required' };
      }
      setApplyingTaskId(request.task.id);
      try {
        const res = await window.electronAPI.localApps.applyUpdate(request);
        if (res.ok) {
          setLogsByTaskId((prev) => ({
            ...prev,
            [request.task.id]: {
              status: 'success',
              message: res.installedVersion || request.task.tagName || '',
              backupId: res.backupId,
            },
          }));
          if (res.backupId) {
            void refreshBackups(request.task.repoFullName);
          }
        } else {
          setLogsByTaskId((prev) => ({
            ...prev,
            [request.task.id]: {
              status: res.requiresSignatureConfirmation || res.appRunning ? 'warning' : 'error',
              message: res.error || res.errorCode || 'Update failed',
            },
          }));
        }
        return res;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Failed to apply local app update:', error);
        setLogsByTaskId((prev) => ({
          ...prev,
          [request.task.id]: {
            status: 'error',
            message,
          },
        }));
        return { ok: false, errorCode: 'IPC_ERROR', error: message };
      } finally {
        setApplyingTaskId(null);
      }
    },
    [isDesktop, refreshBackups],
  );

  const runHook = useCallback(
    async (request: {
      taskId: string;
      task: {
        repoFullName: string;
        tagName?: string;
        assetName?: string;
        finalPath?: string;
        checksumStatus?: string;
      };
      hook: PostDownloadHookConfig;
    }): Promise<ElectronLocalAppHookResult> => {
      if (!isDesktop || !window.electronAPI?.localApps) {
        return { ok: false, exitCode: -1, stdout: '', stderr: 'Desktop app required' };
      }
      setRunningHookTaskId(request.taskId);
      try {
        const res = await window.electronAPI.localApps.runHook({
          task: request.task,
          hook: request.hook,
        });
        setLogsByTaskId((prev) => ({
          ...prev,
          [request.taskId]: {
            status: res.ok ? 'success' : 'error',
            message: res.ok
              ? `exit ${res.exitCode}`
              : res.stderr || res.errorCode || `exit ${res.exitCode}`,
            stdout: res.stdout,
            stderr: res.stderr,
            exitCode: res.exitCode,
          },
        }));
        return res;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Failed to run post-download hook:', error);
        setLogsByTaskId((prev) => ({
          ...prev,
          [request.taskId]: {
            status: 'error',
            message,
            stdout: '',
            stderr: message,
            exitCode: -1,
          },
        }));
        return {
          ok: false,
          exitCode: -1,
          stdout: '',
          stderr: message,
          errorCode: 'IPC_ERROR',
        };
      } finally {
        setRunningHookTaskId(null);
      }
    },
    [isDesktop],
  );

  const rollbackUpdate = useCallback(
    async (repoFullName: string, backupId?: string) => {
      if (!isDesktop || !window.electronAPI?.localApps) {
        return { ok: false, error: 'Desktop app required' };
      }
      setRollingBackRepo(repoFullName);
      try {
        const res = await window.electronAPI.localApps.rollback({ repoFullName, backupId });
        if (res.ok) {
          void refreshBackups(repoFullName);
        }
        return res;
      } catch (error) {
        console.error('Failed to rollback local app update:', error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        setRollingBackRepo(null);
      }
    },
    [isDesktop, refreshBackups],
  );

  return useMemo(
    () => ({
      isDesktop,
      scanningApps,
      scannedApps,
      lastScannedAt,
      autoBoundRules,
      probingVersion,
      applyingTaskId,
      runningHookTaskId,
      rollingBackRepo,
      logsByTaskId,
      backupsByRepo,
      scanApps,
      autoBindHighConfidenceApps,
      syncLocalAppsInBackground,
      clearAutoBoundRule,
      probeTargetVersion,
      selectLocalPath,
      markInstalled,
      refreshBackups,
      applyUpdate,
      runHook,
      rollbackUpdate,
    }),
    [
      isDesktop,
      scanningApps,
      scannedApps,
      lastScannedAt,
      autoBoundRules,
      probingVersion,
      applyingTaskId,
      runningHookTaskId,
      rollingBackRepo,
      logsByTaskId,
      backupsByRepo,
      scanApps,
      autoBindHighConfidenceApps,
      syncLocalAppsInBackground,
      clearAutoBoundRule,
      probeTargetVersion,
      selectLocalPath,
      markInstalled,
      refreshBackups,
      applyUpdate,
      runHook,
      rollbackUpdate,
    ],
  );
}

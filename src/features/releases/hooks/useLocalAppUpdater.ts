import { useCallback, useMemo, useState } from 'react';
import { isElectron } from '../../../services/electronProxy';
import { updateRepoInstalledVersion } from '../../../services/releaseMonitorStorage';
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

export interface LocalAppUpdateLog {
  status: 'success' | 'error' | 'warning';
  message: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  backupId?: string;
}

export function useLocalAppUpdater(accountKey: string | null | undefined) {
  const isDesktop = isElectron() && Boolean(window.electronAPI?.localApps);
  const [scanningApps, setScanningApps] = useState(false);
  const [scannedApps, setScannedApps] = useState<ElectronLocalAppInfo[]>([]);
  const [probingVersion, setProbingVersion] = useState(false);
  const [applyingTaskId, setApplyingTaskId] = useState<string | null>(null);
  const [runningHookTaskId, setRunningHookTaskId] = useState<string | null>(null);
  const [rollingBackRepo, setRollingBackRepo] = useState<string | null>(null);
  const [logsByTaskId, setLogsByTaskId] = useState<Record<string, LocalAppUpdateLog>>({});
  const [backupsByRepo, setBackupsByRepo] = useState<Record<string, ElectronLocalAppBackup[]>>({});

  const scanApps = useCallback(async (): Promise<ElectronLocalAppInfo[]> => {
    if (!isDesktop || !window.electronAPI?.localApps) return [];
    setScanningApps(true);
    try {
      const res = await window.electronAPI.localApps.scan();
      const apps = res.ok && Array.isArray(res.apps) ? res.apps : [];
      setScannedApps(apps);
      return apps;
    } finally {
      setScanningApps(false);
    }
  }, [isDesktop]);

  const probeTargetVersion = useCallback(
    async (target: LocalAppTarget): Promise<{ ok: boolean; version?: string; error?: string }> => {
      if (!isDesktop || !window.electronAPI?.localApps) {
        return { ok: false, error: 'DESKTOP_ONLY' };
      }
      setProbingVersion(true);
      try {
        return await window.electronAPI.localApps.probeVersion(target);
      } finally {
        setProbingVersion(false);
      }
    },
    [isDesktop],
  );

  const selectLocalPath = useCallback(
    async (mode: 'app' | 'executable' = 'executable') => {
      if (!isDesktop || !window.electronAPI?.localApps) return null;
      return window.electronAPI.localApps.selectPath(mode);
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
      const res = await window.electronAPI.localApps.listBackups(repoFullName);
      const list = res.ok && Array.isArray(res.backups) ? res.backups : [];
      setBackupsByRepo((prev) => ({ ...prev, [repoFullName.toLowerCase()]: list }));
      return list;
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
      probingVersion,
      applyingTaskId,
      runningHookTaskId,
      rollingBackRepo,
      logsByTaskId,
      backupsByRepo,
      scanApps,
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
      probingVersion,
      applyingTaskId,
      runningHookTaskId,
      rollingBackRepo,
      logsByTaskId,
      backupsByRepo,
      scanApps,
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

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isElectron } from '../../../services/electronProxy';
import {
  applyAutoBoundLocalApps,
  loadReleaseMonitorSnapshot,
  refreshBoundLocalAppVersions,
  updateRepoInstalledVersion,
  type RefreshBoundLocalAppEntry,
} from '../../../services/releaseMonitorStorage';
import {
  matchLocalAppsToRepos,
  resolveBoundTargetUpdates,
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
  ElectronLocalAppRollbackResult,
} from '../../../types/electron-desktop-extensions';
import type { LocalAppErrorMeta } from '../application/localAppUpdaterErrors';

export const LOCAL_APP_SCAN_CACHE_TTL_MS = 15 * 60 * 1000;
const BACKUP_FETCH_BATCH_SIZE = 4;

interface LocalAppScanResult {
  apps: ElectronLocalAppInfo[];
  didScan: boolean;
  scanError: string | null;
}

interface LocalAppScanCacheState {
  apps: ElectronLocalAppInfo[];
  scannedAt: number;
  inFlight: Promise<LocalAppScanResult> | null;
}

const localAppScanCache: LocalAppScanCacheState = {
  apps: [],
  scannedAt: 0,
  inFlight: null,
};

interface LocalAppBackupCacheState {
  byRepo: Record<string, ElectronLocalAppBackup[]>;
  loadedRepos: Set<string>;
  allHydrated: boolean;
  inFlightAll: Promise<Record<string, ElectronLocalAppBackup[]>> | null;
  inFlightByRepo: Map<string, Promise<ElectronLocalAppBackup[]>>;
}

const localAppBackupCache: LocalAppBackupCacheState = {
  byRepo: {},
  loadedRepos: new Set(),
  allHydrated: false,
  inFlightAll: null,
  inFlightByRepo: new Map(),
};

export function resetLocalAppBackupCacheForTests(): void {
  localAppBackupCache.byRepo = {};
  localAppBackupCache.loadedRepos.clear();
  localAppBackupCache.allHydrated = false;
  localAppBackupCache.inFlightAll = null;
  localAppBackupCache.inFlightByRepo.clear();
}

export function resetLocalAppScanCacheForTests(): void {
  localAppScanCache.apps = [];
  localAppScanCache.scannedAt = 0;
  localAppScanCache.inFlight = null;
  resetLocalAppBackupCacheForTests();
}

export interface LocalAppUpdateLog {
  status: 'success' | 'error' | 'warning';
  kind?: 'install' | 'installer_launched' | 'file_opened' | 'hook' | 'rollback';
  message: string;
  errorCode?: string;
  errorMeta?: LocalAppErrorMeta;
  rawDetail?: string;
  restoredVersion?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  backupId?: string;
}

export interface RollbackLocalAppOptions {
  backupId?: string;
  quitRunningApp?: boolean;
  taskId?: string;
}

export interface ScanLocalAppsOptions {
  force?: boolean;
}

export interface UseLocalAppUpdaterOptions {
  onRepoRulesUpdated?: (repoRules: Record<string, RepoReleaseRule>) => void;
}

const PROBE_BATCH_SIZE = 4;

export function useLocalAppUpdater(
  accountKey: string | null | undefined,
  options?: UseLocalAppUpdaterOptions,
) {
  const isDesktop = isElectron() && Boolean(window.electronAPI?.localApps);
  const mountedRef = useRef(true);
  const accountKeyRef = useRef(accountKey);
  accountKeyRef.current = accountKey;
  const onRepoRulesUpdatedRef = useRef(options?.onRepoRulesUpdated);
  onRepoRulesUpdatedRef.current = options?.onRepoRulesUpdated;
  const userModifiedRepoKeysRef = useRef<Set<string>>(new Set());
  const repoEditVersionsRef = useRef<Map<string, number>>(new Map());
  const lastRefreshedScanAtByAccountRef = useRef<Map<string, number>>(new Map());
  const [scanningApps, setScanningApps] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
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
  const [rollbackLogsByRepo, setRollbackLogsByRepo] = useState<Record<string, LocalAppUpdateLog>>(
    {},
  );
  const [backupsByRepo, setBackupsByRepo] = useState<Record<string, ElectronLocalAppBackup[]>>(
    () => ({ ...localAppBackupCache.byRepo }),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    userModifiedRepoKeysRef.current.clear();
    repoEditVersionsRef.current.clear();
    setAutoBoundRules({});
    setScanError(null);
  }, [accountKey]);

  const performScan = useCallback(
    async (scanOptions?: ScanLocalAppsOptions): Promise<LocalAppScanResult> => {
      if (!isDesktop || !window.electronAPI?.localApps) {
        return { apps: [], didScan: false, scanError: null };
      }

      const force = Boolean(scanOptions?.force);
      const now = Date.now();
      const cacheFresh =
        !force &&
        localAppScanCache.scannedAt > 0 &&
        now - localAppScanCache.scannedAt < LOCAL_APP_SCAN_CACHE_TTL_MS;

      if (cacheFresh) {
        if (mountedRef.current) {
          setScannedApps(localAppScanCache.apps);
          setLastScannedAt(localAppScanCache.scannedAt);
          setScanError(null);
        }
        return { apps: localAppScanCache.apps, didScan: false, scanError: null };
      }

      if (localAppScanCache.inFlight) {
        if (mountedRef.current) setScanningApps(true);
        try {
          const result = await localAppScanCache.inFlight;
          if (mountedRef.current) {
            setScannedApps(result.apps);
            setLastScannedAt(localAppScanCache.scannedAt);
            setScanError(result.scanError);
          }
          return result;
        } finally {
          if (mountedRef.current) setScanningApps(false);
        }
      }

      if (mountedRef.current) setScanningApps(true);
      const localAppsApi = window.electronAPI.localApps;
      const runPromise = (async (): Promise<LocalAppScanResult> => {
        try {
          const res = await localAppsApi.scan();
          if (res.ok && Array.isArray(res.apps)) {
            localAppScanCache.apps = res.apps;
            localAppScanCache.scannedAt = Date.now();
            return { apps: res.apps, didScan: true, scanError: null };
          }
          const errorMsg =
            typeof res?.error === 'string' && res.error.trim()
              ? res.error.trim()
              : 'Local app scan failed';
          return {
            apps: localAppScanCache.scannedAt > 0 ? localAppScanCache.apps : [],
            didScan: false,
            scanError: errorMsg,
          };
        } catch (error) {
          console.error('Failed to scan local apps:', error);
          const errorMsg =
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : String(error || 'Local app scan failed');
          return {
            apps: localAppScanCache.scannedAt > 0 ? localAppScanCache.apps : [],
            didScan: false,
            scanError: errorMsg,
          };
        } finally {
          localAppScanCache.inFlight = null;
        }
      })();

      localAppScanCache.inFlight = runPromise;
      try {
        const result = await runPromise;
        if (mountedRef.current) {
          setScannedApps(result.apps);
          setLastScannedAt(localAppScanCache.scannedAt);
          setScanError(result.scanError);
        }
        return result;
      } finally {
        if (mountedRef.current) setScanningApps(false);
      }
    },
    [isDesktop],
  );

  const scanApps = useCallback(
    async (scanOptions?: ScanLocalAppsOptions): Promise<ElectronLocalAppInfo[]> => {
      const { apps } = await performScan(scanOptions);
      return apps;
    },
    [performScan],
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
        onRepoRulesUpdatedRef.current?.(snapshot.repoRules);
      }

      return { matchResult, appliedRepoKeys };
    },
    [accountKey],
  );

  const syncLocalAppsInBackground = useCallback(
    async (
      repositories: readonly LocalAppMatchRepoInput[],
      _existingRules: Record<string, RepoReleaseRule>,
      scanOptions?: ScanLocalAppsOptions,
    ): Promise<{
      apps: ElectronLocalAppInfo[];
      matchResult: LocalAppMatchResult;
      appliedRepoKeys: string[];
      refreshedRepoKeys: string[];
      scanError: string | null;
    } | null> => {
      void _existingRules;
      if (!isDesktop || !window.electronAPI?.localApps || repositories.length === 0) {
        return null;
      }
      const editVersionSnapshot = new Map(repoEditVersionsRef.current);
      const wasEditedSinceStart = (repoKey: string): boolean =>
        (repoEditVersionsRef.current.get(repoKey) ?? 0) !== (editVersionSnapshot.get(repoKey) ?? 0);

      const { apps, didScan, scanError: latestScanError } = await performScan(scanOptions);
      if (!mountedRef.current || accountKeyRef.current !== accountKey) return null;

      let latestRules: Record<string, RepoReleaseRule> =
        loadReleaseMonitorSnapshot(accountKey).repoRules;
      let refreshedRepoKeys: string[] = [];

      const accountScope = accountKey?.trim() || 'default';
      const currentScannedAt = localAppScanCache.scannedAt;
      const needsAccountRefreshForCachedScan =
        !didScan &&
        currentScannedAt > 0 &&
        lastRefreshedScanAtByAccountRef.current.get(accountScope) !== currentScannedAt;

      if (didScan || scanOptions?.force || needsAccountRefreshForCachedScan) {
        const refreshPlan = resolveBoundTargetUpdates(apps, repositories, latestRules);
        const refreshEntries: RefreshBoundLocalAppEntry[] = refreshPlan.scannedUpdates
          .filter((entry) => !wasEditedSinceStart(entry.repoKey))
          .map((entry) => ({
            repoFullName: entry.repoFullName,
            installedVersion: entry.installedVersion,
            localTarget: entry.localTarget,
          }));

        const targetsToProbe = refreshPlan.targetsToProbe.filter(
          (item) => !wasEditedSinceStart(item.repoKey),
        );
        const probeFn = window.electronAPI.localApps.probeVersion;
        if (targetsToProbe.length > 0 && typeof probeFn === 'function') {
          for (let i = 0; i < targetsToProbe.length; i += PROBE_BATCH_SIZE) {
            const batch = targetsToProbe.slice(i, i + PROBE_BATCH_SIZE);
            const probedBatch = await Promise.all(
              batch.map(async (item) => {
                if (wasEditedSinceStart(item.repoKey)) return null;
                try {
                  const res = await probeFn(item.target);
                  const probedBundleId =
                    typeof res?.bundleId === 'string' ? res.bundleId.trim().toLowerCase() : '';
                  const targetBundleId = item.target.bundle_id?.trim().toLowerCase() || '';
                  const bundleIdConflict = Boolean(
                    probedBundleId && targetBundleId && probedBundleId !== targetBundleId,
                  );
                  const nextVersion =
                    !bundleIdConflict && res?.ok && typeof res.version === 'string'
                      ? res.version.trim()
                      : '';
                  if (nextVersion && nextVersion !== item.currentVersion) {
                    return {
                      repoFullName: item.repoFullName,
                      installedVersion: nextVersion,
                    };
                  }
                } catch (error) {
                  console.error('Failed to probe bound local target during rescan:', error);
                }
                return null;
              }),
            );
            for (const entry of probedBatch) {
              if (entry) refreshEntries.push(entry);
            }
          }
        }

        if (!mountedRef.current || accountKeyRef.current !== accountKey) return null;

        const safeRefreshEntries = refreshEntries.filter(
          (entry) => !wasEditedSinceStart(entry.repoFullName.trim().toLowerCase()),
        );

        if (safeRefreshEntries.length > 0) {
          const { snapshot, updatedRepoKeys } = refreshBoundLocalAppVersions(
            accountKey,
            safeRefreshEntries,
          );
          refreshedRepoKeys = updatedRepoKeys;
          latestRules = snapshot.repoRules;
          if (updatedRepoKeys.length > 0) {
            setAutoBoundRules((prev) => {
              const next = { ...prev };
              for (const key of updatedRepoKeys) {
                const persisted = snapshot.repoRules[key];
                if (persisted) {
                  next[key] = persisted;
                }
              }
              return next;
            });
            onRepoRulesUpdatedRef.current?.(snapshot.repoRules);
          }
        } else {
          latestRules = loadReleaseMonitorSnapshot(accountKey).repoRules;
        }

        if (currentScannedAt > 0) {
          lastRefreshedScanAtByAccountRef.current.set(accountScope, currentScannedAt);
        }
      }

      const { matchResult, appliedRepoKeys } = autoBindHighConfidenceApps(
        apps,
        repositories,
        latestRules,
      );
      return {
        apps,
        matchResult,
        appliedRepoKeys,
        refreshedRepoKeys,
        scanError: latestScanError,
      };
    },
    [accountKey, isDesktop, performScan, autoBindHighConfidenceApps],
  );

  const clearAutoBoundRule = useCallback((repoFullName: string) => {
    const key = repoFullName.trim().toLowerCase();
    if (!key) return;
    userModifiedRepoKeysRef.current.add(key);
    repoEditVersionsRef.current.set(key, (repoEditVersionsRef.current.get(key) ?? 0) + 1);
    // 规则/安装版本刚被改写（如应用内更新或回滚），旧扫描缓存可能回退版本，必须重新扫描
    localAppScanCache.scannedAt = 0;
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
      const normalizedKey = repoFullName.trim().toLowerCase();
      if (!normalizedKey) return [];

      const existingInFlight = localAppBackupCache.inFlightByRepo.get(normalizedKey);
      if (existingInFlight) {
        const list = await existingInFlight;
        if (mountedRef.current) {
          setBackupsByRepo((prev) => ({ ...prev, [normalizedKey]: list }));
        }
        return list;
      }

      const localAppsApi = window.electronAPI.localApps;
      const promise = (async (): Promise<ElectronLocalAppBackup[]> => {
        try {
          const res = await localAppsApi.listBackups?.(repoFullName);
          if (res?.ok && Array.isArray(res.backups)) {
            localAppBackupCache.byRepo[normalizedKey] = res.backups;
            localAppBackupCache.loadedRepos.add(normalizedKey);
            return res.backups;
          }
          // A failed listing must not erase a previously known-good list.
          return localAppBackupCache.byRepo[normalizedKey] ?? [];
        } catch (error) {
          console.error('Failed to refresh local app backups:', error);
          return localAppBackupCache.byRepo[normalizedKey] ?? [];
        } finally {
          localAppBackupCache.inFlightByRepo.delete(normalizedKey);
        }
      })();

      localAppBackupCache.inFlightByRepo.set(normalizedKey, promise);
      const list = await promise;
      if (mountedRef.current) {
        setBackupsByRepo((prev) => ({ ...prev, [normalizedKey]: list }));
      }
      return list;
    },
    [isDesktop],
  );

  const ensureBackupsLoaded = useCallback(
    async (repoFullNames: readonly string[]): Promise<void> => {
      if (!isDesktop || !window.electronAPI?.localApps || repoFullNames.length === 0) return;
      const pendingRepos: Array<{ key: string; repoFullName: string }> = [];
      const seen = new Set<string>();
      for (const raw of repoFullNames) {
        const trimmed = raw.trim();
        const key = trimmed.toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        if (localAppBackupCache.loadedRepos.has(key)) {
          if (mountedRef.current && key in localAppBackupCache.byRepo) {
            setBackupsByRepo((prev) =>
              prev[key] === localAppBackupCache.byRepo[key]
                ? prev
                : { ...prev, [key]: localAppBackupCache.byRepo[key] },
            );
          }
          continue;
        }
        pendingRepos.push({ key, repoFullName: trimmed });
      }

      if (pendingRepos.length === 0) return;
      for (let i = 0; i < pendingRepos.length; i += BACKUP_FETCH_BATCH_SIZE) {
        const batch = pendingRepos.slice(i, i + BACKUP_FETCH_BATCH_SIZE);
        await Promise.all(batch.map((item) => refreshBackups(item.repoFullName)));
      }
    },
    [isDesktop, refreshBackups],
  );

  const hydrateAllBackups = useCallback(
    async (options?: {
      force?: boolean;
      fallbackRepos?: readonly string[];
    }): Promise<Record<string, ElectronLocalAppBackup[]>> => {
      if (!isDesktop || !window.electronAPI?.localApps) return {};
      const listAllBackupsFn = window.electronAPI.localApps.listAllBackups;
      if (typeof listAllBackupsFn !== 'function') {
        if (options?.fallbackRepos && options.fallbackRepos.length > 0) {
          await ensureBackupsLoaded(options.fallbackRepos);
        }
        return { ...localAppBackupCache.byRepo };
      }

      const force = Boolean(options?.force);
      if (!force && localAppBackupCache.allHydrated) {
        if (mountedRef.current) {
          setBackupsByRepo({ ...localAppBackupCache.byRepo });
        }
        return { ...localAppBackupCache.byRepo };
      }

      if (localAppBackupCache.inFlightAll) {
        const grouped = await localAppBackupCache.inFlightAll;
        if (mountedRef.current) {
          setBackupsByRepo({ ...grouped });
        }
        return { ...grouped };
      }

      const promise = (async (): Promise<Record<string, ElectronLocalAppBackup[]>> => {
        try {
          const res = await listAllBackupsFn();
          if (res?.ok && res.backupsByRepo && typeof res.backupsByRepo === 'object') {
            const nextByRepo: Record<string, ElectronLocalAppBackup[]> = {};
            for (const [rawKey, list] of Object.entries(res.backupsByRepo)) {
              const key = rawKey.trim().toLowerCase();
              if (!key || !Array.isArray(list)) continue;
              nextByRepo[key] = list;
              localAppBackupCache.loadedRepos.add(key);
            }
            localAppBackupCache.byRepo = nextByRepo;
            localAppBackupCache.allHydrated = true;
            return nextByRepo;
          }
          return { ...localAppBackupCache.byRepo };
        } catch (error) {
          console.error('Failed to hydrate local app backups:', error);
          return { ...localAppBackupCache.byRepo };
        } finally {
          localAppBackupCache.inFlightAll = null;
        }
      })();

      localAppBackupCache.inFlightAll = promise;
      const grouped = await promise;
      if (mountedRef.current) {
        setBackupsByRepo({ ...grouped });
      }
      return { ...grouped };
    },
    [isDesktop, ensureBackupsLoaded],
  );

  useEffect(() => {
    if (!isDesktop || typeof window.electronAPI?.localApps?.listAllBackups !== 'function') {
      return;
    }
    void hydrateAllBackups();
  }, [isDesktop, hydrateAllBackups]);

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
          if (res.mode === 'installer_launched') {
            setLogsByTaskId((prev) => ({
              ...prev,
              [request.task.id]: {
                status: 'warning',
                kind: 'installer_launched',
                message: '',
              },
            }));
          } else if (res.mode === 'file_opened') {
            setLogsByTaskId((prev) => ({
              ...prev,
              [request.task.id]: {
                status: 'warning',
                kind: 'file_opened',
                message: '',
              },
            }));
          } else {
            setLogsByTaskId((prev) => ({
              ...prev,
              [request.task.id]: {
                status: 'success',
                kind: 'install',
                message: res.installedVersion || request.task.tagName || '',
                backupId: res.backupId,
              },
            }));
            if (res.backupId) {
              void refreshBackups(request.task.repoFullName);
            }
          }
        } else {
          setLogsByTaskId((prev) => ({
            ...prev,
            [request.task.id]: {
              status: res.requiresSignatureConfirmation || res.appRunning ? 'warning' : 'error',
              kind: 'install',
              message: res.error || res.errorCode || 'Update failed',
              errorCode: res.errorCode,
              errorMeta: {
                expectedBundleId: res.expectedBundleId,
                actualBundleId: res.actualBundleId,
                expectedTeamId: res.expectedTeamId,
                actualTeamId: res.actualTeamId,
                installedVersion: res.installedVersion,
                targetVersion: (res as { targetVersion?: string }).targetVersion,
              },
              rawDetail: res.error,
            },
          }));
          // A macOS swap failure happens after the backup was written, so the
          // rollback-able list on disk has changed even though the update failed.
          if (res.errorCode === 'APPLY_FAILED') {
            void refreshBackups(request.task.repoFullName);
          }
        }
        return res;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Failed to apply local app update:', error);
        setLogsByTaskId((prev) => ({
          ...prev,
          [request.task.id]: {
            status: 'error',
            kind: 'install',
            message,
            errorCode: 'IPC_ERROR',
            rawDetail: message,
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
            kind: 'hook',
            message: res.ok
              ? `exit ${res.exitCode}`
              : res.stderr || res.errorCode || `exit ${res.exitCode}`,
            errorCode: res.errorCode,
            rawDetail: res.stderr || undefined,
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
            kind: 'hook',
            message,
            errorCode: 'IPC_ERROR',
            rawDetail: message,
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
    async (
      repoFullName: string,
      backupIdOrOptions?: string | RollbackLocalAppOptions,
    ): Promise<ElectronLocalAppRollbackResult> => {
      const options: RollbackLocalAppOptions =
        typeof backupIdOrOptions === 'string'
          ? { backupId: backupIdOrOptions }
          : (backupIdOrOptions ?? {});
      const repoKey = repoFullName.trim().toLowerCase();
      const recordRollbackLog = (entry: LocalAppUpdateLog) => {
        if (!mountedRef.current) return;
        if (repoKey) {
          setRollbackLogsByRepo((prev) => ({ ...prev, [repoKey]: entry }));
        }
        if (options.taskId) {
          const targetTaskId = options.taskId;
          setLogsByTaskId((prev) => ({ ...prev, [targetTaskId]: entry }));
        }
      };

      if (!isDesktop || !window.electronAPI?.localApps) {
        const res: ElectronLocalAppRollbackResult = {
          ok: false,
          errorCode: 'DESKTOP_ONLY',
          error: 'Desktop app required',
        };
        recordRollbackLog({
          status: 'error',
          kind: 'rollback',
          message: res.error || '',
          errorCode: res.errorCode,
          rawDetail: res.error,
        });
        return res;
      }
      setRollingBackRepo(repoFullName);
      try {
        const res = await window.electronAPI.localApps.rollback({
          repoFullName,
          backupId: options.backupId,
          ...(options.quitRunningApp ? { quitRunningApp: true } : {}),
        });
        if (res.ok) {
          recordRollbackLog({
            status: 'success',
            kind: 'rollback',
            message: res.restoredVersion || '',
            restoredVersion: res.restoredVersion,
            backupId: res.backupId,
          });
        } else {
          recordRollbackLog({
            status: res.appRunning ? 'warning' : 'error',
            kind: 'rollback',
            message: res.error || res.errorCode || 'Rollback failed',
            errorCode: res.errorCode,
            rawDetail: res.error,
          });
        }
        // Re-read the disk list after every attempt: a failure such as
        // NO_BACKUP_FOUND / BACKUP_MISSING means the cached quick-rollback entry
        // no longer exists and must disappear instead of lingering for the
        // session behind the module-level "hydrated" latch.
        void refreshBackups(repoFullName);
        return res;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('Failed to rollback local app update:', error);
        recordRollbackLog({
          status: 'error',
          kind: 'rollback',
          message,
          errorCode: 'IPC_ERROR',
          rawDetail: message,
        });
        return {
          ok: false,
          errorCode: 'IPC_ERROR',
          error: message,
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
      scanError,
      scannedApps,
      lastScannedAt,
      autoBoundRules,
      probingVersion,
      applyingTaskId,
      runningHookTaskId,
      rollingBackRepo,
      logsByTaskId,
      rollbackLogsByRepo,
      backupsByRepo,
      scanApps,
      autoBindHighConfidenceApps,
      syncLocalAppsInBackground,
      clearAutoBoundRule,
      probeTargetVersion,
      selectLocalPath,
      markInstalled,
      refreshBackups,
      ensureBackupsLoaded,
      hydrateAllBackups,
      applyUpdate,
      runHook,
      rollbackUpdate,
    }),
    [
      isDesktop,
      scanningApps,
      scanError,
      scannedApps,
      lastScannedAt,
      autoBoundRules,
      probingVersion,
      applyingTaskId,
      runningHookTaskId,
      rollingBackRepo,
      logsByTaskId,
      rollbackLogsByRepo,
      backupsByRepo,
      scanApps,
      autoBindHighConfidenceApps,
      syncLocalAppsInBackground,
      clearAutoBoundRule,
      probeTargetVersion,
      selectLocalPath,
      markInstalled,
      refreshBackups,
      ensureBackupsLoaded,
      hydrateAllBackups,
      applyUpdate,
      runHook,
      rollbackUpdate,
    ],
  );
}

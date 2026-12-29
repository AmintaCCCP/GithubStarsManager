import { useT } from '../../../i18n/useT';
import { useUserFacingError } from '../../../utils/userFacingError';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { WebDAVConfig } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { WebDAVService } from '../../../services/webdavService';
import {
  buildBackupSnapshots,
  formatBackupFilename,
  type BackupSnapshot,
} from '../application/backupSnapshots';
import {
  buildAtomicRestorePatch,
  buildWorkspaceBackupPayload,
  parseWorkspaceBackupSummary,
  validateWorkspaceBackupPayload,
  type AtomicRestoreOptions,
  type WorkspaceBackupSummary,
} from '../application/workspaceBackup';
import { requireActiveWebDAVConfig } from '../../../utils/configGuards';

export type SnapshotInspectionErrorCode =
  'auth' | 'timeout' | 'not_found' | 'network' | 'invalid_json' | 'invalid_structure' | 'unknown';

export type SnapshotInspectionResult =
  | {
      status: 'ready';
      summary: WorkspaceBackupSummary;
      cached: boolean;
    }
  | {
      status: 'error';
      errorCode: SnapshotInspectionErrorCode;
      message: string;
      blocksRestore: boolean;
    };

export interface InspectSnapshotOptions {
  signal?: AbortSignal;
  forceRefresh?: boolean;
}

interface CachedSnapshotEntry {
  payload: Record<string, unknown>;
  summary: WorkspaceBackupSummary;
}

export interface BackupActions {
  activeConfig: WebDAVConfig | undefined;
  isBackingUp: boolean;
  isLoadingSnapshots: boolean;
  isRestoring: boolean;
  backup: () => Promise<void>;
  listSnapshots: () => Promise<BackupSnapshot[] | null>;
  inspectSnapshot: (
    snapshot: BackupSnapshot,
    options?: InspectSnapshotOptions,
  ) => Promise<SnapshotInspectionResult>;
  clearSnapshotCache: () => void;
  restoreSnapshot: (
    snapshot: BackupSnapshot,
    displayTimestamp?: string,
    options?: AtomicRestoreOptions,
  ) => Promise<boolean>;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function createAbortError(message = 'Snapshot inspection aborted'): Error {
  const abortError = new Error(message);
  abortError.name = 'AbortError';
  return abortError;
}

function classifyDownloadError(error: unknown): SnapshotInspectionErrorCode {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const lower = message.toLowerCase();

  if (
    message.includes('身份验证失败') ||
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('unauthorized') ||
    lower.includes('authentication')
  ) {
    return 'auth';
  }
  if (
    message.includes('下载超时') ||
    message.includes('超时') ||
    lower.includes('timeout') ||
    lower.includes('timed out')
  ) {
    return 'timeout';
  }
  if (lower.includes('404') || message.includes('未找到') || lower.includes('not found')) {
    return 'not_found';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network') ||
    lower.includes('cors') ||
    lower.includes('econn') ||
    message.includes('网络')
  ) {
    return 'network';
  }
  return 'unknown';
}

type SnapshotConnectionConfig = Pick<WebDAVConfig, 'id' | 'url' | 'username' | 'path'>;

function getSnapshotCacheKey(config: SnapshotConnectionConfig, filename: string): string {
  return JSON.stringify([config.id, config.url, config.username, config.path, filename]);
}

function isSameWebDAVConnection(a: WebDAVConfig, b: WebDAVConfig): boolean {
  return a.id === b.id && a.url === b.url && a.username === b.username && a.path === b.path;
}

function isActiveWebDAVConnection(config: WebDAVConfig): boolean {
  const state = useAppStore.getState();
  const activeConfig = state.webdavConfigs.find(
    (candidate) => candidate.id === state.activeWebDAVConfig,
  );
  return Boolean(activeConfig && isSameWebDAVConnection(activeConfig, config));
}

/**
 * Owns WebDAV backup and restore orchestration using the unified v2.0 workspace
 * backup schema and single atomic Zustand state restoration.
 */
export const useBackupActions = (): BackupActions => {
  const t = useT('settings');
  const resolveError = useUserFacingError();
  const state = useAppStore(
    useShallow((store) => ({
      webdavConfigs: store.webdavConfigs,
      activeWebDAVConfig: store.activeWebDAVConfig,
      setLastBackup: store.setLastBackup,
    })),
  );
  const { toast, confirm } = useDialog();
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [isLoadingSnapshots, setIsLoadingSnapshots] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const backupInFlightRef = useRef(false);
  const restoreInFlightRef = useRef(false);
  const snapshotCacheRef = useRef<Map<string, CachedSnapshotEntry>>(new Map());
  const inspectRequestIdRef = useRef(0);
  const latestInspectRequestByKeyRef = useRef<Map<string, number>>(new Map());
  const activeConfig = useMemo(
    () => state.webdavConfigs.find((config) => config.id === state.activeWebDAVConfig),
    [state.activeWebDAVConfig, state.webdavConfigs],
  );
  const activeConfigScopeKey = activeConfig ? getSnapshotCacheKey(activeConfig, '') : '';

  const clearSnapshotCache = useCallback(() => {
    snapshotCacheRef.current.clear();
    inspectRequestIdRef.current += 1;
    latestInspectRequestByKeyRef.current.clear();
  }, []);

  useEffect(() => {
    clearSnapshotCache();
  }, [activeConfigScopeKey, clearSnapshotCache]);

  useEffect(
    () => () => {
      snapshotCacheRef.current.clear();
      latestInspectRequestByKeyRef.current.clear();
    },
    [],
  );

  const backup = useCallback(async () => {
    if (backupInFlightRef.current) {
      return;
    }
    const resolvedConfig = requireActiveWebDAVConfig({
      activeConfig,
      toast,
    });
    if (!resolvedConfig) {
      return;
    }
    backupInFlightRef.current = true;
    setIsBackingUp(true);
    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const backupData = buildWorkspaceBackupPayload(useAppStore.getState(), nowIso);
      const filename = formatBackupFilename(now);
      const success = await new WebDAVService(resolvedConfig).uploadFile(filename, backupData);
      if (success) {
        state.setLastBackup(nowIso);
        toast(t('useBackupActions.data-backup-successful'), 'success');
      } else {
        console.error('Backup failed: uploadFile returned falsy');
        toast(t('useBackupActions.data-backup-failed'), 'error');
      }
    } catch (error) {
      console.error('Backup failed:', error);
      toast(`${t('useBackupActions.backup-failed')}: ${resolveError(error)}`, 'error');
    } finally {
      backupInFlightRef.current = false;
      setIsBackingUp(false);
    }
  }, [activeConfig, resolveError, state, t, toast]);

  const listSnapshots = useCallback(async (): Promise<BackupSnapshot[] | null> => {
    const resolvedConfig = requireActiveWebDAVConfig({
      activeConfig,
      toast,
    });
    if (!resolvedConfig) {
      return null;
    }

    snapshotCacheRef.current.clear();
    setIsLoadingSnapshots(true);
    try {
      const service = new WebDAVService(resolvedConfig);
      const entries = await service.listFileEntries();
      if (!isActiveWebDAVConnection(resolvedConfig)) {
        return null;
      }
      const snapshots = buildBackupSnapshots(entries);
      if (snapshots.length === 0) {
        toast(t('useBackupActions.no-backup-files-found'), 'error');
        return null;
      }
      return snapshots;
    } catch (error) {
      if (!isActiveWebDAVConnection(resolvedConfig)) {
        return null;
      }
      console.error('List backup snapshots failed:', error);
      toast(`${t('useBackupActions.restore-failed')}: ${resolveError(error)}`, 'error');
      return null;
    } finally {
      setIsLoadingSnapshots(false);
    }
  }, [activeConfig, resolveError, t, toast]);

  const inspectSnapshot = useCallback(
    async (
      snapshot: BackupSnapshot,
      options?: InspectSnapshotOptions,
    ): Promise<SnapshotInspectionResult> => {
      if (!activeConfig) {
        return {
          status: 'error',
          errorCode: 'auth',
          message: t('useBackupActions.please-configure-and-activate-webdav-service-fir'),
          blocksRestore: true,
        };
      }

      if (options?.signal?.aborted) {
        throw createAbortError();
      }

      const cacheKey = getSnapshotCacheKey(activeConfig, snapshot.filename);
      if (!options?.forceRefresh) {
        const cached = snapshotCacheRef.current.get(cacheKey);
        if (cached) {
          return {
            status: 'ready',
            summary: cached.summary,
            cached: true,
          };
        }
      } else {
        snapshotCacheRef.current.delete(cacheKey);
      }

      const requestId = ++inspectRequestIdRef.current;
      latestInspectRequestByKeyRef.current.set(cacheKey, requestId);

      try {
        const service = new WebDAVService(activeConfig);
        const content = options?.signal
          ? await service.downloadFile(snapshot.filename, options.signal)
          : await service.downloadFile(snapshot.filename);

        if (options?.signal?.aborted) {
          throw createAbortError();
        }
        if (!isActiveWebDAVConnection(activeConfig)) {
          throw createAbortError();
        }

        if (content === null) {
          return {
            status: 'error',
            errorCode: 'not_found',
            message: t('backupPanel.snapshot-error-not-found-desc'),
            blocksRestore: true,
          };
        }

        if (!content.trim()) {
          return {
            status: 'error',
            errorCode: 'invalid_structure',
            message: t('backupPanel.snapshot-error-invalid-structure-desc'),
            blocksRestore: true,
          };
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(content) as unknown;
        } catch {
          return {
            status: 'error',
            errorCode: 'invalid_json',
            message: t('backupPanel.snapshot-error-invalid-json-desc'),
            blocksRestore: true,
          };
        }

        const validation = validateWorkspaceBackupPayload(parsed);
        const summary = validation.valid ? parseWorkspaceBackupSummary(validation.payload) : null;
        if (!validation.valid || !summary) {
          return {
            status: 'error',
            errorCode: 'invalid_structure',
            message: t('backupPanel.snapshot-error-invalid-structure-desc'),
            blocksRestore: true,
          };
        }

        if (
          latestInspectRequestByKeyRef.current.get(cacheKey) === requestId &&
          isActiveWebDAVConnection(activeConfig)
        ) {
          snapshotCacheRef.current.set(cacheKey, {
            payload: validation.payload,
            summary,
          });
        }

        return {
          status: 'ready',
          summary,
          cached: true,
        };
      } catch (error) {
        if (options?.signal?.aborted) {
          throw createAbortError();
        }
        if (isAbortError(error)) {
          throw error;
        }
        if (!isActiveWebDAVConnection(activeConfig)) {
          throw createAbortError();
        }
        const errorCode = classifyDownloadError(error);
        const fallbackMessage =
          errorCode === 'auth'
            ? t('backupPanel.snapshot-error-auth-desc')
            : errorCode === 'timeout'
              ? t('backupPanel.snapshot-error-timeout-desc')
              : errorCode === 'not_found'
                ? t('backupPanel.snapshot-error-not-found-desc')
                : errorCode === 'network'
                  ? t('backupPanel.snapshot-error-network-desc')
                  : resolveError(error);
        return {
          status: 'error',
          errorCode,
          message: fallbackMessage,
          blocksRestore: errorCode === 'not_found',
        };
      }
    },
    [activeConfig, resolveError, t],
  );

  const restoreSnapshot = useCallback(
    async (
      snapshot: BackupSnapshot,
      displayTimestamp?: string,
      options?: AtomicRestoreOptions,
    ): Promise<boolean> => {
      if (restoreInFlightRef.current) {
        return false;
      }
      const resolvedConfig = requireActiveWebDAVConfig({
        activeConfig,
        toast,
      });
      if (!resolvedConfig) {
        return false;
      }

      restoreInFlightRef.current = true;
      setIsRestoring(true);
      try {
        const snapshotLabel =
          displayTimestamp && displayTimestamp !== snapshot.filename
            ? `${displayTimestamp} (${snapshot.filename})`
            : snapshot.filename;
        const confirmed = await confirm(
          t('useBackupActions.restore-data'),
          t('useBackupActions.restoring-snapshot-will-overwrite-all-current-data', {
            snapshot: snapshotLabel,
          }),
          { type: 'danger', confirmText: t('useBackupActions.restore-and-overwrite') },
        );
        if (!confirmed) return false;

        const latestState = useAppStore.getState();
        const latestConfig = latestState.webdavConfigs.find(
          (config) => config.id === latestState.activeWebDAVConfig,
        );
        if (!latestConfig || !isSameWebDAVConnection(latestConfig, resolvedConfig)) {
          return false;
        }

        const cacheKey = getSnapshotCacheKey(latestConfig, snapshot.filename);
        const cachedEntry = snapshotCacheRef.current.get(cacheKey);

        let rawBackupData: unknown;
        if (cachedEntry) {
          rawBackupData = cachedEntry.payload;
        } else {
          const service = new WebDAVService(latestConfig);
          const content = await service.downloadFile(snapshot.filename);
          if (!isActiveWebDAVConnection(latestConfig)) {
            return false;
          }
          if (!content || !content.trim()) {
            toast(t('useBackupActions.backup-file-is-empty-cannot-restore'), 'error');
            return false;
          }
          try {
            rawBackupData = JSON.parse(content) as unknown;
          } catch {
            toast(t('useBackupActions.backup-file-invalid-cannot-restore'), 'error');
            return false;
          }
        }

        const validation = validateWorkspaceBackupPayload(rawBackupData);
        if (!validation.valid) {
          snapshotCacheRef.current.delete(cacheKey);
          toast(t('useBackupActions.backup-file-invalid-cannot-restore'), 'error');
          return false;
        }

        const backupData = validation.payload;
        const patch = buildAtomicRestorePatch(useAppStore.getState(), backupData, {
          keepCurrentWebDAV: options?.keepCurrentWebDAV ?? true,
        });

        // Single atomic store update: avoids intermediate renders and category-deletion side-effects.
        useAppStore.setState(patch);
        snapshotCacheRef.current.clear();

        toast(
          t('useBackupActions.data-restored-from-backup-repositories-v1-releas', {
            v1: (backupData.repositories as unknown[] | undefined)?.length ?? 0,
            v2: (backupData.releases as unknown[] | undefined)?.length ?? 0,
            v3: (backupData.customCategories as unknown[] | undefined)?.length ?? 0,
          }),
          'success',
        );
        return true;
      } catch (error) {
        console.error('Restore failed:', error);
        toast(`${t('useBackupActions.restore-failed')}: ${resolveError(error)}`, 'error');
        return false;
      } finally {
        restoreInFlightRef.current = false;
        setIsRestoring(false);
      }
    },
    [activeConfig, confirm, resolveError, t, toast],
  );

  return {
    activeConfig,
    isBackingUp,
    isLoadingSnapshots,
    isRestoring,
    backup,
    listSnapshots,
    inspectSnapshot,
    clearSnapshotCache,
    restoreSnapshot,
  };
};

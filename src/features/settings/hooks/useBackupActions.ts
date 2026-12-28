import { useT } from '../../../i18n/useT';
import { useUserFacingError } from '../../../utils/userFacingError';
import { useCallback, useMemo, useRef, useState } from 'react';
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
  type AtomicRestoreOptions,
  type WorkspaceBackupSummary,
} from '../application/workspaceBackup';
import { requireActiveWebDAVConfig } from '../../../utils/configGuards';

export interface BackupActions {
  activeConfig: WebDAVConfig | undefined;
  isBackingUp: boolean;
  isLoadingSnapshots: boolean;
  isRestoring: boolean;
  backup: () => Promise<void>;
  listSnapshots: () => Promise<BackupSnapshot[] | null>;
  inspectSnapshot: (snapshot: BackupSnapshot) => Promise<WorkspaceBackupSummary | null>;
  restoreSnapshot: (
    snapshot: BackupSnapshot,
    displayTimestamp?: string,
    options?: AtomicRestoreOptions,
  ) => Promise<boolean>;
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
  const activeConfig = useMemo(
    () => state.webdavConfigs.find((config) => config.id === state.activeWebDAVConfig),
    [state.activeWebDAVConfig, state.webdavConfigs],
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

    setIsLoadingSnapshots(true);
    try {
      const service = new WebDAVService(resolvedConfig);
      const entries = await service.listFileEntries();
      if (useAppStore.getState().activeWebDAVConfig !== resolvedConfig.id) {
        return null;
      }
      const snapshots = buildBackupSnapshots(entries);
      if (snapshots.length === 0) {
        toast(t('useBackupActions.no-backup-files-found'), 'error');
        return null;
      }
      return snapshots;
    } catch (error) {
      if (useAppStore.getState().activeWebDAVConfig !== resolvedConfig.id) {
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
    async (snapshot: BackupSnapshot): Promise<WorkspaceBackupSummary | null> => {
      if (!activeConfig) return null;
      try {
        const service = new WebDAVService(activeConfig);
        const content = await service.downloadFile(snapshot.filename);
        if (!content) return null;
        const parsed = JSON.parse(content) as unknown;
        return parseWorkspaceBackupSummary(parsed);
      } catch {
        return null;
      }
    },
    [activeConfig],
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
        if (!latestConfig || latestConfig.id !== resolvedConfig.id) {
          return false;
        }

        const service = new WebDAVService(latestConfig);
        const content = await service.downloadFile(snapshot.filename);
        if (!content) {
          toast(t('useBackupActions.backup-file-is-empty-cannot-restore'), 'error');
          return false;
        }
        const backupData = JSON.parse(content) as Record<string, unknown>;
        const patch = buildAtomicRestorePatch(useAppStore.getState(), backupData, {
          keepCurrentWebDAV: options?.keepCurrentWebDAV ?? true,
        });

        // Single atomic store update: avoids intermediate renders and category-deletion side-effects.
        useAppStore.setState(patch);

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
    restoreSnapshot,
  };
};

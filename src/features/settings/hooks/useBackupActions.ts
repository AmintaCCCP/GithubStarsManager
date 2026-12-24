import { useT } from '../../../i18n/useT';
import { useUserFacingError } from '../../../utils/userFacingError';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { AIConfig, WebDAVConfig } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { WebDAVService } from '../../../services/webdavService';
import {
  buildBackupSnapshots,
  formatBackupFilename,
  type BackupSnapshot,
} from '../application/backupSnapshots';
import { requireActiveWebDAVConfig } from '../../../utils/configGuards';

export interface BackupActions {
  activeConfig: WebDAVConfig | undefined;
  isBackingUp: boolean;
  isLoadingSnapshots: boolean;
  isRestoring: boolean;
  backup: () => Promise<void>;
  listSnapshots: () => Promise<BackupSnapshot[] | null>;
  restoreSnapshot: (snapshot: BackupSnapshot, displayTimestamp?: string) => Promise<boolean>;
}

/**
 * Owns WebDAV backup and restore orchestration. The payload deliberately keeps
 * the existing key-masking rules, including proxy password and RPC secret.
 */
export const useBackupActions = (): BackupActions => {
  const t = useT('settings');
  const resolveError = useUserFacingError();
  const state = useAppStore(
    useShallow((store) => ({
      repositories: store.repositories,
      releases: store.releases,
      customCategories: store.customCategories,
      hiddenDefaultCategoryIds: store.hiddenDefaultCategoryIds,
      aiConfigs: store.aiConfigs,
      webdavConfigs: store.webdavConfigs,
      activeWebDAVConfig: store.activeWebDAVConfig,
      proxyConfig: store.proxyConfig,
      rpcDownloadConfig: store.rpcDownloadConfig,
      routeMode: store.routeMode,
      backendApiSecret: store.backendApiSecret,
      includeKeysInBackup: store.includeKeysInBackup,
      setLastBackup: store.setLastBackup,
      setRepositories: store.setRepositories,
      setReleases: store.setReleases,
      addCustomCategory: store.addCustomCategory,
      deleteCustomCategory: store.deleteCustomCategory,
      hideDefaultCategory: store.hideDefaultCategory,
      showDefaultCategory: store.showDefaultCategory,
      addAIConfig: store.addAIConfig,
      updateAIConfig: store.updateAIConfig,
      deleteAIConfig: store.deleteAIConfig,
      addWebDAVConfig: store.addWebDAVConfig,
      updateWebDAVConfig: store.updateWebDAVConfig,
      deleteWebDAVConfig: store.deleteWebDAVConfig,
      setProxyConfig: store.setProxyConfig,
      setRpcDownloadConfig: store.setRpcDownloadConfig,
      setRouteMode: store.setRouteMode,
      setBackendApiSecret: store.setBackendApiSecret,
      setReleaseSourceSettings: store.setReleaseSourceSettings,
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
      const backupData = {
        repositories: state.repositories,
        releases: state.releases,
        customCategories: state.customCategories,
        hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
        aiConfigs: state.aiConfigs.map((config) => ({
          ...config,
          apiKey: state.includeKeysInBackup ? config.apiKey : config.apiKey ? '***' : '',
        })),
        webdavConfigs: state.webdavConfigs.map((config) => ({
          ...config,
          password: state.includeKeysInBackup ? config.password : config.password ? '***' : '',
        })),
        proxyConfig: {
          ...state.proxyConfig,
          password: state.includeKeysInBackup
            ? state.proxyConfig.password
            : state.proxyConfig.password
              ? '***'
              : '',
        },
        rpcDownloadConfig: {
          ...state.rpcDownloadConfig,
          secret: state.includeKeysInBackup
            ? state.rpcDownloadConfig.secret
            : state.rpcDownloadConfig.secret
              ? '***'
              : '',
        },
        routeMode: state.routeMode,
        backendApiSecret: state.includeKeysInBackup
          ? state.backendApiSecret
          : state.backendApiSecret
            ? '***'
            : null,
        releaseSubscriptions: Array.from(useAppStore.getState().releaseSubscriptions),
        releaseSourceSettings: useAppStore.getState().releaseSourceSettings,
        readReleases: Array.from(useAppStore.getState().readReleases),
        includeKeysInBackup: state.includeKeysInBackup,
        exportedAt: nowIso,
        version: '1.2',
      };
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

  const restoreSnapshot = useCallback(
    async (snapshot: BackupSnapshot, displayTimestamp?: string): Promise<boolean> => {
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
        const backupIncludedKeys = backupData.includeKeysInBackup ?? true;
        if (Array.isArray(backupData.repositories))
          state.setRepositories(backupData.repositories as typeof state.repositories, {
            allowEmpty: true,
          });
        if (Array.isArray(backupData.releases))
          state.setReleases(backupData.releases as typeof state.releases, { allowEmpty: true });

        try {
          if (Array.isArray(backupData.releaseSubscriptions)) {
            const values = backupData.releaseSubscriptions.filter(
              (id): id is number => typeof id === 'number',
            );
            useAppStore.setState({ releaseSubscriptions: new Set(values) });
          }
          if (backupData.releaseSourceSettings)
            state.setReleaseSourceSettings(
              backupData.releaseSourceSettings as Parameters<
                typeof state.setReleaseSourceSettings
              >[0],
            );
          if (Array.isArray(backupData.readReleases)) {
            const values = backupData.readReleases.filter(
              (id): id is number => typeof id === 'number',
            );
            useAppStore.setState({ readReleases: new Set(values) });
          }
        } catch (error) {
          console.warn('恢复 Release 订阅与已读状态时发生问题：', error);
        }

        try {
          for (const category of useAppStore.getState().customCategories) {
            if (category?.id) state.deleteCustomCategory(category.id);
          }
          if (Array.isArray(backupData.customCategories)) {
            for (const category of backupData.customCategories) {
              if (
                category &&
                typeof category === 'object' &&
                'id' in category &&
                'name' in category
              ) {
                state.addCustomCategory({
                  ...(category as Parameters<typeof state.addCustomCategory>[0]),
                  isCustom: true,
                });
              }
            }
          }
          for (const categoryId of useAppStore.getState().hiddenDefaultCategoryIds) {
            if (typeof categoryId === 'string') state.showDefaultCategory(categoryId);
          }
          if (Array.isArray(backupData.hiddenDefaultCategoryIds)) {
            for (const categoryId of backupData.hiddenDefaultCategoryIds) {
              if (typeof categoryId === 'string') state.hideDefaultCategory(categoryId);
            }
          }
        } catch (error) {
          console.warn('恢复自定义分类时发生问题：', error);
        }

        try {
          if (Array.isArray(backupData.aiConfigs)) {
            const currentMap = new Map(
              useAppStore.getState().aiConfigs.map((config: AIConfig) => [config.id, config]),
            );
            const backupConfigs = backupData.aiConfigs as AIConfig[];
            const backupIds = new Set(backupConfigs.map((config) => config?.id).filter(Boolean));
            for (const [id] of currentMap) if (!backupIds.has(id)) state.deleteAIConfig(id);
            for (const config of backupConfigs) {
              if (!config?.id) continue;
              const existing = currentMap.get(config.id);
              const apiKey =
                backupIncludedKeys && config.apiKey && config.apiKey !== '***'
                  ? config.apiKey
                  : (existing?.apiKey ?? '');
              if (existing) {
                state.updateAIConfig(config.id, { ...config, apiKey, isActive: existing.isActive });
              } else {
                state.addAIConfig({ ...config, apiKey, isActive: config.isActive });
              }
            }
          }
        } catch (error) {
          console.warn('恢复 AI 配置时发生问题：', error);
        }

        try {
          if (Array.isArray(backupData.webdavConfigs)) {
            const currentMap = new Map(
              useAppStore
                .getState()
                .webdavConfigs.map((config: WebDAVConfig) => [config.id, config]),
            );
            const backupConfigs = backupData.webdavConfigs as WebDAVConfig[];
            const backupIds = new Set(backupConfigs.map((config) => config?.id).filter(Boolean));
            for (const [id] of currentMap) if (!backupIds.has(id)) state.deleteWebDAVConfig(id);
            for (const config of backupConfigs) {
              if (!config?.id) continue;
              const existing = currentMap.get(config.id);
              const password =
                backupIncludedKeys && config.password && config.password !== '***'
                  ? config.password
                  : (existing?.password ?? '');
              if (existing) {
                state.updateWebDAVConfig(config.id, {
                  ...config,
                  password,
                  isActive: existing.isActive,
                });
              } else {
                state.addWebDAVConfig({ ...config, password, isActive: false });
              }
            }
          }
        } catch (error) {
          console.warn('恢复 WebDAV 配置时发生问题：', error);
        }

        try {
          if (backupData.proxyConfig && typeof backupData.proxyConfig === 'object') {
            const backupConfig = backupData.proxyConfig as typeof state.proxyConfig;
            state.setProxyConfig({
              ...backupConfig,
              password:
                backupIncludedKeys && backupConfig.password && backupConfig.password !== '***'
                  ? backupConfig.password
                  : useAppStore.getState().proxyConfig.password,
            });
          }
        } catch (error) {
          console.warn('恢复代理配置时发生问题：', error);
        }
        try {
          if (backupData.rpcDownloadConfig && typeof backupData.rpcDownloadConfig === 'object') {
            const backupConfig = backupData.rpcDownloadConfig as typeof state.rpcDownloadConfig;
            state.setRpcDownloadConfig({
              ...backupConfig,
              secret:
                backupIncludedKeys && backupConfig.secret && backupConfig.secret !== '***'
                  ? backupConfig.secret
                  : useAppStore.getState().rpcDownloadConfig.secret,
            });
          }
        } catch (error) {
          console.warn('恢复远程下载配置时发生问题：', error);
        }
        // routeMode 是本地偏好：仅接受合法枚举，缺失/非法回退 auto（随 1.2 备份导出）
        try {
          const restored = backupData.routeMode;
          const next: 'auto' | 'backend' | 'browser' =
            restored === 'backend' || restored === 'browser' || restored === 'auto'
              ? restored
              : 'auto';
          if (useAppStore.getState().routeMode !== next) {
            useAppStore.getState().setRouteMode(next);
          }
        } catch (error) {
          console.warn('恢复网络路由偏好时发生问题：', error);
        }
        try {
          if (
            backupIncludedKeys &&
            backupData.backendApiSecret !== undefined &&
            backupData.backendApiSecret !== '***'
          ) {
            state.setBackendApiSecret(
              typeof backupData.backendApiSecret === 'string' ? backupData.backendApiSecret : null,
            );
          }
        } catch (error) {
          console.warn('恢复后端 API 密钥时发生问题：', error);
        }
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
    [activeConfig, confirm, resolveError, state, t, toast],
  );

  return {
    activeConfig,
    isBackingUp,
    isLoadingSnapshots,
    isRestoring,
    backup,
    listSnapshots,
    restoreSnapshot,
  };
};

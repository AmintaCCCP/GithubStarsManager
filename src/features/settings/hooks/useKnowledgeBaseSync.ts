import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TranslateFn } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
import type { Repository } from '../../../types';
import {
  usePluginExporters,
  type RegisteredPluginExporter,
} from '../../../plugins/hooks/usePluginExporters';
import {
  deliverPluginExporterResult,
  pluginExporterBridge,
  resolvePluginExportErrorKey,
  type PluginExportDeliveryMode,
} from '../../../services/electronProxy';
import { logger } from '../../../services/logger';
import { ACTIVE_PROFILE_ID } from '../../../services/profileStorage';
import {
  OBSIDIAN_EXPORTER_ID,
  OBSIDIAN_EXPORTER_PLUGIN_ID,
  buildKnowledgeBaseAccountKey,
  buildKnowledgeBaseExporterKey,
  clearLastKnowledgeBaseSyncError,
  loadKnowledgeBaseSyncPreferences,
  loadLastKnowledgeBaseSyncError,
  loadLastKnowledgeBaseSyncSummary,
  resolveObsidianExporter,
  saveKnowledgeBaseSyncPreferences,
  saveLastKnowledgeBaseSyncError,
  saveLastKnowledgeBaseSyncSummary,
  subscribeKnowledgeBaseSyncState,
  type KnowledgeBaseLastSyncError,
  type KnowledgeBaseLastSyncSummary,
  type KnowledgeBaseSyncPreferences,
} from '../application/knowledgeBaseSyncConfig';

const AUTO_SYNC_DEBOUNCE_MS = 3500;

export function selectActiveKnowledgeBaseRepositories(
  repositories: Repository[] | undefined,
): Repository[] {
  return (repositories ?? []).filter(
    (repository) => !repository.star_status || repository.star_status === 'active',
  );
}

export function buildExporterKey(exporter: RegisteredPluginExporter, accountKey: string): string {
  return buildKnowledgeBaseExporterKey(accountKey, exporter);
}

export function useKnowledgeBaseSync(options: {
  t: TranslateFn;
  toast: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}) {
  const { t, toast } = options;
  const repositories = useAppStore((state) => state.repositories);
  const user = useAppStore((state) => state.user);
  const accountKey = buildKnowledgeBaseAccountKey(user, ACTIVE_PROFILE_ID);
  const accountKeyRef = useRef(accountKey);
  accountKeyRef.current = accountKey;
  const activeRepositories = useMemo(
    () => selectActiveKnowledgeBaseRepositories(repositories),
    [repositories],
  );
  const {
    exporters: pluginExporters,
    runExporter,
    supported: pluginsSupported,
  } = usePluginExporters();
  const canWriteDirectory = pluginExporterBridge.canWriteDirectory();

  const obsidianExporter = useMemo(
    () => resolveObsidianExporter(pluginExporters),
    [pluginExporters],
  );
  const otherExporters = useMemo(
    () => pluginExporters.filter((exporter) => exporter.pluginId !== OBSIDIAN_EXPORTER_PLUGIN_ID),
    [pluginExporters],
  );

  const [prefs, setPrefs] = useState<KnowledgeBaseSyncPreferences>(() =>
    loadKnowledgeBaseSyncPreferences(accountKey),
  );
  const [lastSyncSummary, setLastSyncSummary] = useState<KnowledgeBaseLastSyncSummary | null>(() =>
    loadLastKnowledgeBaseSyncSummary(accountKey),
  );
  const [lastSyncError, setLastSyncError] = useState<KnowledgeBaseLastSyncError | null>(() =>
    loadLastKnowledgeBaseSyncError(accountKey),
  );
  const [rememberedDir, setRememberedDir] = useState<string | null>(null);
  const [isSyncingObsidian, setIsSyncingObsidian] = useState(false);
  const [isExportingObsidianZip, setIsExportingObsidianZip] = useState(false);
  const [isSelectingDir, setIsSelectingDir] = useState(false);
  const [runningGenericExporterKey, setRunningGenericExporterKey] = useState<string | null>(null);
  const [lastGenericDirectoryExport, setLastGenericDirectoryExport] = useState<{
    targetDir: string;
    fileCount: number;
    exporterTitle: string;
  } | null>(null);

  useEffect(() => {
    setPrefs(loadKnowledgeBaseSyncPreferences(accountKey));
    setLastSyncSummary(loadLastKnowledgeBaseSyncSummary(accountKey));
    setLastSyncError(loadLastKnowledgeBaseSyncError(accountKey));
    return subscribeKnowledgeBaseSyncState(() => {
      const currentAccountKey = accountKeyRef.current;
      setPrefs(loadKnowledgeBaseSyncPreferences(currentAccountKey));
      setLastSyncSummary(loadLastKnowledgeBaseSyncSummary(currentAccountKey));
      setLastSyncError(loadLastKnowledgeBaseSyncError(currentAccountKey));
    });
  }, [accountKey]);

  const obsidianExporterKey = useMemo(
    () =>
      obsidianExporter
        ? buildExporterKey(obsidianExporter, accountKey)
        : buildKnowledgeBaseExporterKey(accountKey, {
            pluginId: OBSIDIAN_EXPORTER_PLUGIN_ID,
            id: OBSIDIAN_EXPORTER_ID,
          }),
    [accountKey, obsidianExporter],
  );

  useEffect(() => {
    if (!obsidianExporter || !canWriteDirectory) {
      setRememberedDir(null);
      return;
    }
    let cancelled = false;
    void pluginExporterBridge.getRememberedExportDirectory(obsidianExporterKey).then((dir) => {
      if (!cancelled) {
        setRememberedDir(dir);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [canWriteDirectory, obsidianExporter, obsidianExporterKey]);

  const updatePrefs = useCallback(
    (patch: Partial<KnowledgeBaseSyncPreferences>) => {
      const next = saveKnowledgeBaseSyncPreferences(patch, accountKey);
      setPrefs(next);
    },
    [accountKey],
  );

  const changeObsidianDirectory = useCallback(async () => {
    if (!obsidianExporter || !canWriteDirectory) return;
    setIsSelectingDir(true);
    try {
      const selected = await pluginExporterBridge.selectExportDirectory(obsidianExporterKey);
      if (selected.success) {
        setRememberedDir(selected.targetDir);
        toast(
          t('plugins:knowledgeBaseExport.vault-dir-updated', {
            targetDir: selected.targetDir,
          }),
          'success',
        );
      } else if (!selected.canceled) {
        toast(t(resolvePluginExportErrorKey(selected.error?.code)), 'error');
      }
    } finally {
      setIsSelectingDir(false);
    }
  }, [canWriteDirectory, obsidianExporter, obsidianExporterKey, t, toast]);

  const openExportDirectory = useCallback(
    async (targetDir: string) => {
      const opened = await pluginExporterBridge.openExportDirectory(targetDir);
      if (!opened) {
        toast(t(resolvePluginExportErrorKey('PLUGIN_EXPORT_OPEN_FAILED')), 'error');
      }
    },
    [t, toast],
  );

  const syncObsidianNow = useCallback(
    async (promptForDirectory = false) => {
      if (!obsidianExporter) return;
      if (activeRepositories.length === 0 && (promptForDirectory || !rememberedDir)) {
        toast(t('plugins:knowledgeBaseExport.no-repositories'), 'warning');
        return;
      }
      const syncAccountKey = accountKey;
      setIsSyncingObsidian(true);
      try {
        const operation = await runExporter(obsidianExporter, activeRepositories, {
          groupByCategory: prefs.groupByCategory,
          useWikilinks: prefs.useWikilinks,
        });
        if (!operation.success) {
          if (accountKeyRef.current === syncAccountKey) {
            const persistedError = saveLastKnowledgeBaseSyncError(
              {
                errorCode: operation.error.code || 'PLUGIN_EXPORT_WRITE_FAILED',
                failedAt: new Date().toISOString(),
                trigger: 'manual',
                targetDir: rememberedDir,
                message: operation.error.message,
              },
              syncAccountKey,
            );
            setLastSyncError(persistedError);
          }
          toast(t(resolvePluginExportErrorKey(operation.error.code)), 'error');
          return;
        }
        const delivery = await deliverPluginExporterResult(operation.result, 'directory', {
          exporterKey: obsidianExporterKey,
          targetDir: !promptForDirectory && rememberedDir ? rememberedDir : undefined,
          promptForDirectory,
          unstarredPolicy: prefs.unstarredPolicy,
        });
        if (delivery.status === 'canceled') return;
        if (delivery.status === 'error') {
          if (accountKeyRef.current === syncAccountKey) {
            const persistedError = saveLastKnowledgeBaseSyncError(
              {
                errorCode: delivery.errorCode || 'PLUGIN_EXPORT_WRITE_FAILED',
                failedAt: new Date().toISOString(),
                trigger: 'manual',
                targetDir: rememberedDir,
                message: delivery.errorMessage,
              },
              syncAccountKey,
            );
            setLastSyncError(persistedError);
          }
          toast(t(resolvePluginExportErrorKey(delivery.errorCode)), 'error');
          return;
        }
        if (delivery.status === 'saved-directory') {
          if (accountKeyRef.current !== syncAccountKey) return;
          setRememberedDir(delivery.targetDir);
          clearLastKnowledgeBaseSyncError(syncAccountKey);
          setLastSyncError(null);
          const movedCount = Number.isFinite((delivery as { movedCount?: number }).movedCount)
            ? Number((delivery as { movedCount?: number }).movedCount)
            : 0;
          const summary = saveLastKnowledgeBaseSyncSummary(
            {
              targetDir: delivery.targetDir,
              fileCount: delivery.fileCount,
              createdCount: delivery.createdCount,
              updatedCount: delivery.updatedCount,
              skippedCount: delivery.skippedCount,
              archivedCount: delivery.archivedCount,
              movedCount,
              syncedAt: new Date().toISOString(),
              trigger: 'manual',
            },
            syncAccountKey,
          );
          setLastSyncSummary(summary);
          toast(
            movedCount > 0
              ? t('plugins:knowledgeBaseExport.obsidian-incremental-sync-success-with-moved', {
                  created: delivery.createdCount,
                  updated: delivery.updatedCount,
                  moved: movedCount,
                  skipped: delivery.skippedCount,
                  archived: delivery.archivedCount,
                })
              : t('plugins:knowledgeBaseExport.obsidian-incremental-sync-success', {
                  created: delivery.createdCount,
                  updated: delivery.updatedCount,
                  skipped: delivery.skippedCount,
                  archived: delivery.archivedCount,
                }),
            'success',
          );
        }
      } catch (error) {
        if (accountKeyRef.current === syncAccountKey) {
          const persistedError = saveLastKnowledgeBaseSyncError(
            {
              errorCode: 'PLUGIN_EXPORT_WRITE_FAILED',
              failedAt: new Date().toISOString(),
              trigger: 'manual',
              targetDir: rememberedDir,
              message: error instanceof Error ? error.message : undefined,
            },
            syncAccountKey,
          );
          setLastSyncError(persistedError);
        }
        toast(t('plugins:knowledgeBaseExport.export-failed'), 'error');
      } finally {
        setIsSyncingObsidian(false);
      }
    },
    [
      accountKey,
      activeRepositories,
      obsidianExporter,
      obsidianExporterKey,
      prefs.groupByCategory,
      prefs.unstarredPolicy,
      prefs.useWikilinks,
      rememberedDir,
      runExporter,
      t,
      toast,
    ],
  );

  const exportObsidianZip = useCallback(async () => {
    if (!obsidianExporter) return;
    if (activeRepositories.length === 0) {
      toast(t('plugins:knowledgeBaseExport.no-repositories'), 'warning');
      return;
    }
    setIsExportingObsidianZip(true);
    try {
      const operation = await runExporter(obsidianExporter, activeRepositories, {
        groupByCategory: prefs.groupByCategory,
        useWikilinks: prefs.useWikilinks,
      });
      if (!operation.success) {
        toast(t(resolvePluginExportErrorKey(operation.error.code)), 'error');
        return;
      }
      const delivery = await deliverPluginExporterResult(operation.result, 'zip');
      if (delivery.status === 'downloaded-zip') {
        toast(
          t('plugins:knowledgeBaseExport.export-zip-success', {
            fileName: delivery.fileName,
            count: delivery.fileCount,
          }),
          'success',
        );
      } else if (delivery.status === 'downloaded-file') {
        toast(
          t('plugins:knowledgeBaseExport.export-success', { fileName: delivery.fileName }),
          'success',
        );
      } else if (delivery.status === 'error') {
        toast(t(resolvePluginExportErrorKey(delivery.errorCode)), 'error');
      }
    } catch {
      toast(t('plugins:knowledgeBaseExport.export-failed'), 'error');
    } finally {
      setIsExportingObsidianZip(false);
    }
  }, [
    activeRepositories,
    obsidianExporter,
    prefs.groupByCategory,
    prefs.useWikilinks,
    runExporter,
    t,
    toast,
  ]);

  const runGenericExporter = useCallback(
    async (exporter: RegisteredPluginExporter, mode: PluginExportDeliveryMode = 'zip') => {
      if (repositories.length === 0) {
        toast(t('plugins:knowledgeBaseExport.no-repositories'), 'warning');
        return;
      }
      const key = `${exporter.pluginId}:${exporter.id}:${mode}`;
      setRunningGenericExporterKey(key);
      try {
        const operation = await runExporter(exporter, repositories);
        if (!operation.success) {
          toast(t(resolvePluginExportErrorKey(operation.error.code)), 'error');
          return;
        }
        const delivery = await deliverPluginExporterResult(operation.result, mode);
        if (delivery.status === 'canceled') return;
        if (delivery.status === 'error') {
          toast(t(resolvePluginExportErrorKey(delivery.errorCode)), 'error');
          return;
        }
        if (delivery.status === 'saved-directory') {
          setLastGenericDirectoryExport({
            targetDir: delivery.targetDir,
            fileCount: delivery.fileCount,
            exporterTitle: exporter.title,
          });
          toast(
            t('plugins:knowledgeBaseExport.export-directory-success', {
              count: delivery.fileCount,
              targetDir: delivery.targetDir,
            }),
            'success',
          );
          return;
        }
        if (delivery.status === 'downloaded-zip') {
          toast(
            t('plugins:knowledgeBaseExport.export-zip-success', {
              fileName: delivery.fileName,
              count: delivery.fileCount,
            }),
            'success',
          );
          return;
        }
        toast(
          t('plugins:knowledgeBaseExport.export-success', { fileName: delivery.fileName }),
          'success',
        );
      } catch {
        toast(t('plugins:knowledgeBaseExport.export-failed'), 'error');
      } finally {
        setRunningGenericExporterKey(null);
      }
    },
    [repositories, runExporter, t, toast],
  );

  return {
    pluginsSupported,
    canWriteDirectory,
    pluginExporters,
    obsidianExporter,
    otherExporters,
    prefs,
    updatePrefs,
    rememberedDir,
    lastSyncSummary,
    lastSyncError,
    lastSyncErrorKey: lastSyncError ? resolvePluginExportErrorKey(lastSyncError.errorCode) : null,
    isSyncingObsidian,
    isExportingObsidianZip,
    isSelectingDir,
    runningGenericExporterKey,
    lastGenericDirectoryExport,
    syncObsidianNow,
    changeObsidianDirectory,
    openExportDirectory,
    exportObsidianZip,
    runGenericExporter,
  };
}

/**
 * Opt-in background incremental sync hook mounted at the App root.
 * Strictly inert when the official Obsidian plugin is not installed/enabled,
 * when `autoSyncAfterStars` is disabled, or when no remembered Vault directory exists.
 */
export function useKnowledgeBaseAutoSync(): void {
  const lastSync = useAppStore((state) => state.lastSync);
  const user = useAppStore((state) => state.user);
  const accountKey = buildKnowledgeBaseAccountKey(user, ACTIVE_PROFILE_ID);
  const { exporters, runExporter, supported } = usePluginExporters();
  const [prefs, setPrefs] = useState<KnowledgeBaseSyncPreferences>(() =>
    loadKnowledgeBaseSyncPreferences(accountKey),
  );
  const obsidianExporter = useMemo(() => resolveObsidianExporter(exporters), [exporters]);

  const accountKeyRef = useRef(accountKey);
  const prefsRef = useRef(prefs);
  const obsidianExporterRef = useRef(obsidianExporter);
  const supportedRef = useRef(supported);
  const runExporterRef = useRef(runExporter);
  const runAutoSyncRef = useRef<() => Promise<void>>(async () => undefined);
  const previousLastSyncRef = useRef<string | null | undefined>(undefined);
  const mountedRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const pendingSyncRef = useRef(false);

  accountKeyRef.current = accountKey;
  prefsRef.current = prefs;
  obsidianExporterRef.current = obsidianExporter;
  supportedRef.current = supported;
  runExporterRef.current = runExporter;

  const clearAutoSyncTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleAutoSync = useCallback((delay: number) => {
    if (!mountedRef.current || timerRef.current !== null) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void runAutoSyncRef.current();
    }, delay);
  }, []);

  const runAutoSync = useCallback(async () => {
    if (!mountedRef.current) return;
    if (inFlightRef.current) {
      pendingSyncRef.current = true;
      return;
    }
    const currentExporter = obsidianExporterRef.current;
    const currentPrefs = prefsRef.current;
    if (!currentPrefs.autoSyncAfterStars) {
      pendingSyncRef.current = false;
      return;
    }
    if (!supportedRef.current || !currentExporter || !pluginExporterBridge.canWriteDirectory()) {
      return;
    }

    const flightAccountKey = accountKeyRef.current;
    const exporterKey = buildKnowledgeBaseExporterKey(flightAccountKey, currentExporter);
    inFlightRef.current = true;
    pendingSyncRef.current = false;
    try {
      const rememberedDir = await pluginExporterBridge.getRememberedExportDirectory(exporterKey);
      if (!rememberedDir) return;
      if (accountKeyRef.current !== flightAccountKey) return;
      const activeRepositories = selectActiveKnowledgeBaseRepositories(
        useAppStore.getState().repositories,
      );
      const operation = await runExporterRef.current(currentExporter, activeRepositories, {
        groupByCategory: prefsRef.current.groupByCategory,
        useWikilinks: prefsRef.current.useWikilinks,
      });
      if (!operation.success) {
        if (accountKeyRef.current === flightAccountKey) {
          saveLastKnowledgeBaseSyncError(
            {
              errorCode: operation.error.code || 'PLUGIN_EXPORT_WRITE_FAILED',
              failedAt: new Date().toISOString(),
              trigger: 'auto',
              targetDir: rememberedDir,
              message: operation.error.message,
            },
            flightAccountKey,
          );
        }
        logger.warn('plugins', 'Auto Obsidian incremental sync failed in plugin worker', {
          error: operation.error,
        });
        return;
      }
      const delivery = await deliverPluginExporterResult(operation.result, 'directory', {
        exporterKey,
        targetDir: rememberedDir,
        promptForDirectory: false,
        unstarredPolicy: prefsRef.current.unstarredPolicy,
      });
      if (delivery.status === 'error') {
        if (accountKeyRef.current === flightAccountKey) {
          saveLastKnowledgeBaseSyncError(
            {
              errorCode: delivery.errorCode || 'PLUGIN_EXPORT_WRITE_FAILED',
              failedAt: new Date().toISOString(),
              trigger: 'auto',
              targetDir: rememberedDir,
              message: delivery.errorMessage,
            },
            flightAccountKey,
          );
        }
        logger.warn('plugins', 'Auto Obsidian incremental sync failed to write directory', {
          errorCode: delivery.errorCode,
          errorMessage: delivery.errorMessage,
        });
        return;
      }
      if (delivery.status === 'saved-directory' && accountKeyRef.current === flightAccountKey) {
        clearLastKnowledgeBaseSyncError(flightAccountKey);
        const movedCount = Number.isFinite((delivery as { movedCount?: number }).movedCount)
          ? Number((delivery as { movedCount?: number }).movedCount)
          : 0;
        saveLastKnowledgeBaseSyncSummary(
          {
            targetDir: delivery.targetDir,
            fileCount: delivery.fileCount,
            createdCount: delivery.createdCount,
            updatedCount: delivery.updatedCount,
            skippedCount: delivery.skippedCount,
            archivedCount: delivery.archivedCount,
            movedCount,
            syncedAt: new Date().toISOString(),
            trigger: 'auto',
          },
          flightAccountKey,
        );
        logger.info('plugins', 'Auto Obsidian incremental sync completed', {
          created: delivery.createdCount,
          updated: delivery.updatedCount,
          moved: movedCount,
          skipped: delivery.skippedCount,
          archived: delivery.archivedCount,
        });
      }
    } catch (error) {
      if (accountKeyRef.current === flightAccountKey) {
        saveLastKnowledgeBaseSyncError(
          {
            errorCode: 'PLUGIN_EXPORT_WRITE_FAILED',
            failedAt: new Date().toISOString(),
            trigger: 'auto',
            targetDir: null,
            message: error instanceof Error ? error.message : undefined,
          },
          flightAccountKey,
        );
      }
      logger.warn('plugins', 'Auto Obsidian incremental sync threw unexpected error', {
        error,
      });
    } finally {
      inFlightRef.current = false;
      if (
        mountedRef.current &&
        accountKeyRef.current === flightAccountKey &&
        pendingSyncRef.current
      ) {
        pendingSyncRef.current = false;
        clearAutoSyncTimer();
        scheduleAutoSync(0);
      }
    }
  }, [clearAutoSyncTimer, scheduleAutoSync]);
  runAutoSyncRef.current = runAutoSync;

  useEffect(() => {
    pendingSyncRef.current = false;
    clearAutoSyncTimer();
    setPrefs(loadKnowledgeBaseSyncPreferences(accountKey));
    return subscribeKnowledgeBaseSyncState(() => {
      setPrefs(loadKnowledgeBaseSyncPreferences(accountKeyRef.current));
    });
  }, [accountKey, clearAutoSyncTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAutoSyncTimer();
    };
  }, [clearAutoSyncTimer]);

  useEffect(() => {
    if (previousLastSyncRef.current === undefined) {
      previousLastSyncRef.current = lastSync;
      return;
    }
    if (!lastSync || lastSync === previousLastSyncRef.current) {
      previousLastSyncRef.current = lastSync;
      return;
    }
    previousLastSyncRef.current = lastSync;

    if (!prefsRef.current.autoSyncAfterStars) {
      return;
    }
    pendingSyncRef.current = true;
    scheduleAutoSync(AUTO_SYNC_DEBOUNCE_MS);
  }, [lastSync, scheduleAutoSync]);

  useEffect(() => {
    if (!prefs.autoSyncAfterStars) {
      pendingSyncRef.current = false;
      return;
    }
    if (pendingSyncRef.current && supported && obsidianExporter && !inFlightRef.current) {
      scheduleAutoSync(0);
    }
  }, [obsidianExporter, prefs.autoSyncAfterStars, scheduleAutoSync, supported]);
}

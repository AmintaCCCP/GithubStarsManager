import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TranslateFn } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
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
import {
  OBSIDIAN_EXPORTER_KEY,
  OBSIDIAN_EXPORTER_PLUGIN_ID,
  loadKnowledgeBaseSyncPreferences,
  loadLastKnowledgeBaseSyncSummary,
  saveKnowledgeBaseSyncPreferences,
  saveLastKnowledgeBaseSyncSummary,
  subscribeKnowledgeBaseSyncState,
  type KnowledgeBaseLastSyncSummary,
  type KnowledgeBaseSyncPreferences,
} from '../application/knowledgeBaseSyncConfig';

const AUTO_SYNC_DEBOUNCE_MS = 3500;

export function buildExporterKey(exporter: RegisteredPluginExporter): string {
  return `${exporter.pluginId}:${exporter.id}`;
}

export function useKnowledgeBaseSync(options: {
  t: TranslateFn;
  toast: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}) {
  const { t, toast } = options;
  const repositories = useAppStore((state) => state.repositories);
  const {
    exporters: pluginExporters,
    runExporter,
    supported: pluginsSupported,
  } = usePluginExporters();
  const canWriteDirectory = pluginExporterBridge.canWriteDirectory();

  const obsidianExporter = useMemo(
    () =>
      pluginExporters.find((exporter) => exporter.pluginId === OBSIDIAN_EXPORTER_PLUGIN_ID) ?? null,
    [pluginExporters],
  );
  const otherExporters = useMemo(
    () => pluginExporters.filter((exporter) => exporter.pluginId !== OBSIDIAN_EXPORTER_PLUGIN_ID),
    [pluginExporters],
  );

  const [prefs, setPrefs] = useState<KnowledgeBaseSyncPreferences>(() =>
    loadKnowledgeBaseSyncPreferences(),
  );
  const [lastSyncSummary, setLastSyncSummary] = useState<KnowledgeBaseLastSyncSummary | null>(() =>
    loadLastKnowledgeBaseSyncSummary(),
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
    return subscribeKnowledgeBaseSyncState(() => {
      setPrefs(loadKnowledgeBaseSyncPreferences());
      setLastSyncSummary(loadLastKnowledgeBaseSyncSummary());
    });
  }, []);

  const obsidianExporterKey = obsidianExporter
    ? buildExporterKey(obsidianExporter)
    : OBSIDIAN_EXPORTER_KEY;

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

  const updatePrefs = useCallback((patch: Partial<KnowledgeBaseSyncPreferences>) => {
    const next = saveKnowledgeBaseSyncPreferences(patch);
    setPrefs(next);
  }, []);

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
      if (repositories.length === 0) {
        toast(t('plugins:knowledgeBaseExport.no-repositories'), 'warning');
        return;
      }
      setIsSyncingObsidian(true);
      try {
        const operation = await runExporter(obsidianExporter, repositories, {
          groupByCategory: prefs.groupByCategory,
          useWikilinks: prefs.useWikilinks,
        });
        if (!operation.success) {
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
          toast(t(resolvePluginExportErrorKey(delivery.errorCode)), 'error');
          return;
        }
        if (delivery.status === 'saved-directory') {
          setRememberedDir(delivery.targetDir);
          const summary = saveLastKnowledgeBaseSyncSummary({
            targetDir: delivery.targetDir,
            fileCount: delivery.fileCount,
            createdCount: delivery.createdCount,
            updatedCount: delivery.updatedCount,
            skippedCount: delivery.skippedCount,
            archivedCount: delivery.archivedCount,
            syncedAt: new Date().toISOString(),
            trigger: 'manual',
          });
          setLastSyncSummary(summary);
          toast(
            t('plugins:knowledgeBaseExport.obsidian-incremental-sync-success', {
              created: delivery.createdCount,
              updated: delivery.updatedCount,
              skipped: delivery.skippedCount,
              archived: delivery.archivedCount,
            }),
            'success',
          );
        }
      } catch {
        toast(t('plugins:knowledgeBaseExport.export-failed'), 'error');
      } finally {
        setIsSyncingObsidian(false);
      }
    },
    [
      obsidianExporter,
      obsidianExporterKey,
      prefs.groupByCategory,
      prefs.unstarredPolicy,
      prefs.useWikilinks,
      rememberedDir,
      repositories,
      runExporter,
      t,
      toast,
    ],
  );

  const exportObsidianZip = useCallback(async () => {
    if (!obsidianExporter) return;
    if (repositories.length === 0) {
      toast(t('plugins:knowledgeBaseExport.no-repositories'), 'warning');
      return;
    }
    setIsExportingObsidianZip(true);
    try {
      const operation = await runExporter(obsidianExporter, repositories, {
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
    obsidianExporter,
    prefs.groupByCategory,
    prefs.useWikilinks,
    repositories,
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
  const { exporters, runExporter, supported } = usePluginExporters();
  const [prefs, setPrefs] = useState<KnowledgeBaseSyncPreferences>(() =>
    loadKnowledgeBaseSyncPreferences(),
  );
  const previousLastSyncRef = useRef<string | null | undefined>(undefined);
  const inFlightRef = useRef(false);

  useEffect(() => {
    return subscribeKnowledgeBaseSyncState(() => {
      setPrefs(loadKnowledgeBaseSyncPreferences());
    });
  }, []);

  const obsidianExporter = useMemo(
    () => exporters.find((exporter) => exporter.pluginId === OBSIDIAN_EXPORTER_PLUGIN_ID) ?? null,
    [exporters],
  );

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

    if (!supported || !obsidianExporter || !prefs.autoSyncAfterStars) {
      return;
    }
    if (!pluginExporterBridge.canWriteDirectory()) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (inFlightRef.current) return;
      const currentRepos = useAppStore.getState().repositories;
      if (!currentRepos.length) return;

      const exporterKey = buildExporterKey(obsidianExporter);
      inFlightRef.current = true;
      void (async () => {
        try {
          const rememberedDir =
            await pluginExporterBridge.getRememberedExportDirectory(exporterKey);
          if (!rememberedDir) {
            return;
          }
          const operation = await runExporter(obsidianExporter, currentRepos, {
            groupByCategory: prefs.groupByCategory,
            useWikilinks: prefs.useWikilinks,
          });
          if (!operation.success) {
            logger.warn('plugins', 'Auto Obsidian incremental sync failed in plugin worker', {
              error: operation.error,
            });
            return;
          }
          const delivery = await deliverPluginExporterResult(operation.result, 'directory', {
            exporterKey,
            targetDir: rememberedDir,
            promptForDirectory: false,
            unstarredPolicy: prefs.unstarredPolicy,
          });
          if (delivery.status === 'saved-directory') {
            saveLastKnowledgeBaseSyncSummary({
              targetDir: delivery.targetDir,
              fileCount: delivery.fileCount,
              createdCount: delivery.createdCount,
              updatedCount: delivery.updatedCount,
              skippedCount: delivery.skippedCount,
              archivedCount: delivery.archivedCount,
              syncedAt: new Date().toISOString(),
              trigger: 'auto',
            });
            logger.info('plugins', 'Auto Obsidian incremental sync completed', {
              created: delivery.createdCount,
              updated: delivery.updatedCount,
              skipped: delivery.skippedCount,
              archived: delivery.archivedCount,
            });
          }
        } catch (error) {
          logger.warn('plugins', 'Auto Obsidian incremental sync threw unexpected error', {
            error,
          });
        } finally {
          inFlightRef.current = false;
        }
      })();
    }, AUTO_SYNC_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    lastSync,
    obsidianExporter,
    prefs.autoSyncAfterStars,
    prefs.groupByCategory,
    prefs.unstarredPolicy,
    prefs.useWikilinks,
    runExporter,
    supported,
  ]);
}

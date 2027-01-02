import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Package,
  ShieldCheck,
  TriangleAlert,
  Download,
  LoaderCircle,
  Upload,
  FolderOutput,
  FileArchive,
  FolderOpen,
  ArrowRight,
  Layers,
  FileSpreadsheet,
  FileText,
  RotateCcw,
  Sparkles,
  RefreshCw,
  FolderSync,
  CheckCircle2,
} from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import { formatDate, parseValidDate } from '../../../i18n/format';
import { useAppStore } from '../../../store/useAppStore';
import { useOptionalDialog } from '../../../hooks/useDialog';
import { useKnowledgeBaseSync } from '../../../features/settings/hooks/useKnowledgeBaseSync';
import type { KnowledgeBaseUnstarredPolicy } from '../../../features/settings/application/knowledgeBaseSyncConfig';
import { navigateToSettingsTab } from '../../../utils/settingsNavigation';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { Switch } from '../../ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { IncludeKeysToggle } from '../IncludeKeysToggle';
import {
  SettingsCard,
  SettingsNotice,
  SettingsPageStack,
  SettingsSection,
  SettingsSubheading,
} from '../SettingsPrimitives';
import { DataOverviewSection } from './DataStatSharedViews';
import { MigrationImportWizardModal } from './MigrationImportWizardModal';
import { useMigrationImport } from '../../../features/settings/hooks/useMigrationImport';
import type { DataStatItem, ExportData, ExportItemOption, ImportPreviewState } from './types';

interface DataBackupSubPanelProps {
  t: TranslateFn;
  dataStats: DataStatItem[];
  exportItems: ExportItemOption[];
  selectedExportTypes: string[];
  onToggleExportType: (key: string, checked: boolean) => void;
  onSetSelectedExportTypes?: (keys: string[]) => void;
  isExporting: boolean;
  onExportSelected: () => void;
  onImportFile: (file: File) => void;
  onImportFileChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  importPreview: ImportPreviewState;
  isImporting: boolean;
  importingMode?: 'merge' | 'replace' | null;
  onCloseImportPreview: () => void;
  onImportMerge: () => void;
  onImportReplace: () => void;
  hasMaskedSecrets: (data: ExportData['data']) => boolean;
  hideOverview?: boolean;
  hideIncludeKeysToggle?: boolean;
}

interface PreviewEntry {
  key: string;
  label: string;
  detail: string;
  sensitive?: boolean;
}

interface PreviewGroup {
  key: string;
  title: string;
  items: PreviewEntry[];
}

const sumRecordArrays = (record?: Record<string, unknown[]>): number => {
  if (!record) return 0;
  return Object.values(record).reduce(
    (sum, items) => sum + (Array.isArray(items) ? items.length : 0),
    0,
  );
};

const hasUiSettingsData = (data: ExportData['data']): boolean =>
  data.theme !== undefined ||
  data.themeMode !== undefined ||
  data.themePreset !== undefined ||
  data.themePresetLight !== undefined ||
  data.themePresetDark !== undefined ||
  data.language !== undefined ||
  data.isSidebarCollapsed !== undefined ||
  data.releaseViewMode !== undefined ||
  data.releaseSelectedFilters !== undefined ||
  data.releaseSearchQuery !== undefined ||
  data.releaseExpandedRepositories !== undefined ||
  data.pluginCustomIcons !== undefined ||
  data.aiCacheSettings !== undefined ||
  data.releaseSourceSettings !== undefined ||
  data.hiddenDefaultCategoryIds !== undefined ||
  data.defaultCategoryOverrides !== undefined ||
  data.categoryOrder !== undefined ||
  data.readReleases !== undefined;

export const DataBackupSubPanel: React.FC<DataBackupSubPanelProps> = ({
  t,
  dataStats,
  exportItems,
  selectedExportTypes,
  onToggleExportType,
  onSetSelectedExportTypes,
  isExporting,
  onExportSelected,
  onImportFile,
  onImportFileChange,
  importPreview,
  isImporting,
  importingMode,
  onCloseImportPreview,
  onImportMerge,
  onImportReplace,
  hasMaskedSecrets,
  hideOverview = false,
  hideIncludeKeysToggle = false,
}) => {
  const language = useAppStore((state) => state.language);
  const repositories = useAppStore((state) => state.repositories);
  const dialog = useOptionalDialog();
  const toast = useCallback(
    (message: string, type?: 'success' | 'error' | 'warning' | 'info') => {
      dialog?.toast(message, type);
    },
    [dialog],
  );
  const kbSync = useKnowledgeBaseSync({ t, toast });
  const migration = useMigrationImport(t);
  const [migrationWizardOpen, setMigrationWizardOpen] = useState(false);
  const importPreviewExportDate = parseValidDate(importPreview.data?.exportDate);
  const [isDragOver, setIsDragOver] = useState(false);
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  const [pendingImportMode, setPendingImportMode] = useState<'merge' | 'replace' | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    setConfirmingReplace(false);
  }, [importPreview.isOpen, importPreview.fileName, importPreview.data]);

  useEffect(() => {
    if (!isImporting) {
      setPendingImportMode(null);
    }
  }, [isImporting]);

  const activeImportMode = importingMode ?? (isImporting ? pendingImportMode : null);

  const selectedCount = useMemo(
    () => exportItems.filter((item) => selectedExportTypes.includes(item.key)).length,
    [exportItems, selectedExportTypes],
  );
  const allSelected = exportItems.length > 0 && selectedCount === exportItems.length;

  const handleToggleAllExportTypes = useCallback(() => {
    const nextChecked = !allSelected;
    if (onSetSelectedExportTypes) {
      onSetSelectedExportTypes(nextChecked ? exportItems.map((item) => item.key) : []);
      return;
    }
    exportItems.forEach((item) => {
      const isSelected = selectedExportTypes.includes(item.key);
      if (isSelected !== nextChecked) {
        onToggleExportType(item.key, nextChecked);
      }
    });
  }, [allSelected, exportItems, onSetSelectedExportTypes, onToggleExportType, selectedExportTypes]);

  const previewGroups = useMemo<PreviewGroup[]>(() => {
    const payload = importPreview.data?.data;
    if (!payload) return [];

    const itemsUnit = t('dataManagementPanel.items');
    const includedLabel = t('services:dataManagementPanel.included');

    const coreItems: PreviewEntry[] = [];
    if (payload.repositories) {
      coreItems.push({
        key: 'repositories',
        label: t('dataManagementPanel.repositories'),
        detail: `${payload.repositories.length} ${itemsUnit}`,
      });
    }
    if (payload.releases) {
      coreItems.push({
        key: 'releases',
        label: t('dataManagementPanel.releases'),
        detail: `${payload.releases.length} ${itemsUnit}`,
      });
    }
    if (payload.aiConfigs) {
      coreItems.push({
        key: 'aiConfigs',
        label: t('dataManagementPanel.ai-configs'),
        detail: `${payload.aiConfigs.length} ${itemsUnit}`,
      });
    }
    if (payload.webdavConfigs) {
      coreItems.push({
        key: 'webdavConfigs',
        label: t('dataManagementPanel.webdav-configs'),
        detail: `${payload.webdavConfigs.length} ${itemsUnit}`,
      });
    }
    if (payload.customCategories) {
      coreItems.push({
        key: 'customCategories',
        label: t('dataManagementPanel.categories'),
        detail: `${payload.customCategories.length} ${itemsUnit}`,
      });
    }
    if (payload.assetFilters) {
      coreItems.push({
        key: 'assetFilters',
        label: t('dataManagementPanel.asset-filters'),
        detail: `${payload.assetFilters.length} ${itemsUnit}`,
      });
    }

    const subscriptionItems: PreviewEntry[] = [];
    if (payload.discoveryRepos) {
      subscriptionItems.push({
        key: 'discoveryRepos',
        label: t('services:dataManagementPanel.discovery-data'),
        detail: `${sumRecordArrays(payload.discoveryRepos)} ${itemsUnit}`,
      });
    }
    if (payload.subscriptionRepos || payload.subscriptionChannels) {
      const subCount =
        sumRecordArrays(payload.subscriptionRepos) + (payload.subscriptionChannels?.length ?? 0);
      subscriptionItems.push({
        key: 'subscriptionRepos',
        label: t('services:dataManagementPanel.subscription-data'),
        detail: `${subCount} ${itemsUnit}`,
      });
    }
    if (payload.releaseSubscriptions) {
      subscriptionItems.push({
        key: 'releaseSubscriptions',
        label: t('services:dataManagementPanel.release-subscriptions'),
        detail: `${payload.releaseSubscriptions.length} ${itemsUnit}`,
      });
    }
    if (payload.searchFilters) {
      subscriptionItems.push({
        key: 'searchFilters',
        label: t('services:dataManagementPanel.search-filters'),
        detail: includedLabel,
      });
    }

    const settingsItems: PreviewEntry[] = [];
    if (hasUiSettingsData(payload)) {
      settingsItems.push({
        key: 'uiSettings',
        label: t('services:dataManagementPanel.ui-settings'),
        detail: includedLabel,
      });
    }
    if (payload.proxyConfig) {
      settingsItems.push({
        key: 'proxyConfig',
        label: t('services:dataManagementPanel.proxy-config'),
        detail: includedLabel,
        sensitive: true,
      });
    }
    if (payload.rpcDownloadConfig) {
      settingsItems.push({
        key: 'rpcDownloadConfig',
        label: t('services:dataManagementPanel.rpc-download-config'),
        detail: includedLabel,
        sensitive: true,
      });
    }
    if (payload.backendApiSecret) {
      settingsItems.push({
        key: 'backendApiSecret',
        label: t('services:dataManagementPanel.backend-api-secret'),
        detail: includedLabel,
        sensitive: true,
      });
    }

    return [
      {
        key: 'core',
        title: t('services:dataManagementPanel.preview-group-core'),
        items: coreItems,
      },
      {
        key: 'subscriptions',
        title: t('services:dataManagementPanel.preview-group-subscriptions'),
        items: subscriptionItems,
      },
      {
        key: 'settings',
        title: t('services:dataManagementPanel.preview-group-settings'),
        items: settingsItems,
      },
    ].filter((group) => group.items.length > 0);
  }, [importPreview.data, t]);

  const hasImportableData = previewGroups.length > 0;

  const affectedLocalSummary = useMemo(() => {
    const nonEmptyStats = dataStats.filter((item) => item.count > 0);
    if (nonEmptyStats.length === 0) return '';
    return nonEmptyStats
      .slice(0, 4)
      .map((item) => `${item.label}: ${item.count}`)
      .join(' · ');
  }, [dataStats]);

  const handleImportDragEnter = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    setIsDragOver(true);
  }, []);

  const handleImportDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    setIsDragOver(true);
  }, []);

  const handleImportDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  }, []);

  const handleImportDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragOver(false);

      const file = event.dataTransfer?.files?.[0];
      if (!file) return;

      onImportFile(file);
    },
    [onImportFile],
  );

  const handleMergeClick = useCallback(() => {
    setPendingImportMode('merge');
    onImportMerge();
  }, [onImportMerge]);

  const handleConfirmReplaceClick = useCallback(() => {
    setPendingImportMode('replace');
    onImportReplace();
  }, [onImportReplace]);

  return (
    <SettingsPageStack>
      {!hideOverview && <DataOverviewSection t={t} dataStats={dataStats} />}

      <SettingsSection title={t('dataManagementPanel.data-export-import')}>
        {!hideIncludeKeysToggle && <IncludeKeysToggle t={t} />}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <SettingsCard className="flex flex-col p-3.5">
            <div className="mb-3 flex items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary">
                  <Download className="size-4" />
                </span>
                <div className="min-w-0">
                  <SettingsSubheading>{t('dataManagementPanel.export-data-2')}</SettingsSubheading>
                  <p className="text-label-sm text-secondary">
                    {t('dataManagementPanel.export-data-to-json-file')}
                  </p>
                </div>
              </div>
            </div>

            {exportItems.length > 0 && (
              <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-subtle pb-2">
                <span className="text-label-sm text-secondary tabular-nums">
                  {t('services:dataManagementPanel.selected-count', {
                    selected: selectedCount,
                    total: exportItems.length,
                  })}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleToggleAllExportTypes}
                  disabled={isExporting}
                  className="h-6 px-2 text-label-sm"
                >
                  {allSelected
                    ? t('services:dataManagementPanel.clear-all')
                    : t('services:dataManagementPanel.select-all')}
                </Button>
              </div>
            )}

            <div className="mb-4 flex-1 space-y-1.5">
              {exportItems.map((item) => (
                <div key={item.key} className="flex items-center gap-2 text-label text-foreground">
                  <Checkbox
                    id={`export-type-${item.key}`}
                    checked={selectedExportTypes.includes(item.key)}
                    onCheckedChange={(checked) => onToggleExportType(item.key, checked === true)}
                  />
                  <label htmlFor={`export-type-${item.key}`} className="cursor-pointer select-none">
                    {item.label}
                  </label>
                </div>
              ))}
            </div>
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={onExportSelected}
              disabled={isExporting || selectedCount === 0}
              className="w-full"
            >
              {isExporting ? (
                <>
                  <LoaderCircle className="size-4 animate-spin" />
                  <span>{t('dataManagementPanel.exporting')}</span>
                </>
              ) : (
                <>
                  <Download className="size-4" />
                  <span>{t('dataManagementPanel.export-selected')}</span>
                </>
              )}
            </Button>

            <div className="mt-3 border-t border-subtle pt-3">
              <p className="mb-2 text-caption font-medium text-secondary">
                {t('settings:migrationImport.quick-export-formats-label')}
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => migration.exportRepositoriesAs('builtin-csv')}
                  disabled={(repositories?.length ?? 0) === 0}
                >
                  <FileSpreadsheet className="size-3.5" />
                  <span>{t('settings:migrationImport.export-csv')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    migration.exportRepositoriesAs('builtin-markdown', {
                      markdownLayout: 'grouped',
                    })
                  }
                  disabled={(repositories?.length ?? 0) === 0}
                >
                  <FileText className="size-3.5" />
                  <span>{t('settings:migrationImport.export-markdown-grouped')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    migration.exportRepositoriesAs('builtin-markdown', {
                      markdownLayout: 'table',
                    })
                  }
                  disabled={(repositories?.length ?? 0) === 0}
                >
                  <FileText className="size-3.5" />
                  <span>{t('settings:migrationImport.export-markdown-table')}</span>
                </Button>
              </div>
            </div>
          </SettingsCard>

          <SettingsCard className="flex flex-col p-3.5">
            <div className="mb-3 flex items-center gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary">
                <Upload className="size-4" />
              </span>
              <div className="min-w-0">
                <SettingsSubheading>{t('dataManagementPanel.import-data-2')}</SettingsSubheading>
                <p className="text-label-sm text-secondary">
                  {t('dataManagementPanel.import-data-from-json-file')}
                </p>
              </div>
            </div>
            <div
              onDragEnter={handleImportDragEnter}
              onDragOver={handleImportDragOver}
              onDragLeave={handleImportDragLeave}
              onDrop={handleImportDrop}
              data-drag-over={isDragOver ? 'true' : undefined}
              className={`flex flex-1 flex-col items-center justify-center rounded-md border border-dashed p-6 text-center transition-colors duration-micro ease-out-subtle ${
                isDragOver ? 'border-primary bg-accent-tint' : 'border-default bg-sunken/50'
              }`}
            >
              <Upload className="mx-auto mb-2 size-7 stroke-[1.5] text-tertiary" />
              <p className="mb-3 text-label-sm text-secondary">
                {t('dataManagementPanel.click-to-select-or-drag-file-here')}
              </p>
              <Input
                type="file"
                accept=".json"
                onChange={onImportFileChange}
                className="peer sr-only"
                id="import-file-input"
              />
              <label
                htmlFor="import-file-input"
                className="motion-press inline-flex h-control cursor-pointer items-center justify-center rounded-md bg-raised px-3 text-label font-medium text-foreground shadow-elev-1 hover:bg-fill-hover peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
              >
                {t('dataManagementPanel.select-file')}
              </label>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-3">
              <div className="min-w-0">
                <p className="text-caption font-medium text-foreground">
                  {t('settings:migrationImport.third-party-entry-title')}
                </p>
                <p className="text-caption text-tertiary">
                  {t('settings:migrationImport.third-party-entry-desc')}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMigrationWizardOpen(true)}
                data-testid="open-migration-wizard-btn"
              >
                <Sparkles className="size-3.5" />
                <span>{t('settings:migrationImport.open-wizard-button')}</span>
              </Button>
            </div>
          </SettingsCard>
        </div>

        {migration.recentBatches.some((batch) => !batch.undone) && (
          <SettingsCard className="mt-3 p-3.5">
            <p className="mb-2 text-label-sm font-medium text-foreground">
              {t('settings:migrationImport.recent-batches-title')}
            </p>
            <ul className="space-y-2">
              {migration.recentBatches
                .filter((batch) => !batch.undone)
                .slice(0, 5)
                .map((batch) => (
                  <li
                    key={batch.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle bg-sunken/40 px-3 py-2 text-caption"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-foreground">{batch.fileName}</span>
                      <span className="ml-2 text-secondary">
                        ({batch.sourceName} · +{batch.addedCount} / ~{batch.updatedCount})
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => migration.undoBatch(batch.id)}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>{t('settings:migrationImport.undo-button')}</span>
                    </Button>
                  </li>
                ))}
            </ul>
          </SettingsCard>
        )}
      </SettingsSection>

      {kbSync.pluginsSupported && (
        <SettingsSection
          title={t('plugins:knowledgeBaseExport.protocol-title')}
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => navigateToSettingsTab('plugins')}
              className="text-secondary hover:text-foreground"
            >
              <span>{t('plugins:knowledgeBaseExport.manage-plugins')}</span>
              <ArrowRight className="size-3.5" />
            </Button>
          }
        >
          <SettingsCard className="flex flex-col p-3.5" data-testid="plugin-exporters-card">
            <div className="mb-3 flex items-center gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary">
                <Package className="size-4" />
              </span>
              <div className="min-w-0">
                <SettingsSubheading>
                  {t('plugins:knowledgeBaseExport.protocol-title')}
                </SettingsSubheading>
                <p className="text-label-sm text-secondary">
                  {t('plugins:knowledgeBaseExport.protocol-description')}
                </p>
              </div>
            </div>

            {kbSync.pluginExporters.length === 0 ? (
              <div
                className="flex flex-col items-start justify-between gap-3 rounded-md border border-dashed border-default bg-sunken/40 p-3.5 sm:flex-row sm:items-center"
                data-testid="plugin-exporters-empty"
              >
                <div className="min-w-0 space-y-1">
                  <p className="text-label-sm font-medium text-foreground">
                    {t('plugins:knowledgeBaseExport.empty-title')}
                  </p>
                  <p className="text-caption text-secondary">
                    {t('plugins:knowledgeBaseExport.empty-description')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => navigateToSettingsTab('plugins')}
                >
                  <span>{t('plugins:knowledgeBaseExport.go-to-marketplace')}</span>
                  <ArrowRight className="size-3.5" />
                </Button>
              </div>
            ) : (
              <div className="flex-1 space-y-3">
                {kbSync.obsidianExporter && (
                  <div
                    className="space-y-3 rounded-md border border-subtle bg-sunken/40 p-3.5"
                    data-testid="obsidian-exporter-card"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <FolderSync className="size-4 text-primary" aria-hidden="true" />
                          <span className="truncate text-label font-medium text-foreground">
                            {kbSync.obsidianExporter.title}
                          </span>
                          <Badge variant="secondary" className="gap-1 px-1.5 py-0 text-caption">
                            <Layers className="size-3" aria-hidden="true" />
                            <span>{t('plugins:knowledgeBaseExport.incremental-sync-badge')}</span>
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-caption text-secondary">
                          <span>{kbSync.obsidianExporter.pluginName}</span>
                          {kbSync.obsidianExporter.permissions.includes(
                            'repositories:personal-read',
                          ) && (
                            <span className="inline-flex items-center gap-1 rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption text-secondary">
                              <ShieldCheck className="size-3 text-tertiary" aria-hidden="true" />
                              <span>
                                {t('plugins:knowledgeBaseExport.permission-personal-read')}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {kbSync.canWriteDirectory && (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={kbSync.isSyncingObsidian || kbSync.isExportingObsidianZip}
                            onClick={() => void kbSync.syncObsidianNow(false)}
                            data-testid="obsidian-sync-now-btn"
                          >
                            {kbSync.isSyncingObsidian ? (
                              <LoaderCircle className="size-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="size-3.5" />
                            )}
                            <span>
                              {kbSync.rememberedDir
                                ? t('plugins:knowledgeBaseExport.obsidian-sync-now')
                                : t('plugins:knowledgeBaseExport.write-vault-dir')}
                            </span>
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={kbSync.isSyncingObsidian || kbSync.isExportingObsidianZip}
                          onClick={() => void kbSync.exportObsidianZip()}
                          data-testid="obsidian-export-zip-btn"
                        >
                          {kbSync.isExportingObsidianZip ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <FileArchive className="size-3.5" />
                          )}
                          <span>{t('plugins:knowledgeBaseExport.export-zip')}</span>
                        </Button>
                      </div>
                    </div>

                    {kbSync.canWriteDirectory && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle bg-raised px-3 py-2 text-caption">
                        <div className="min-w-0 flex-1">
                          <span className="text-tertiary">
                            {t('plugins:knowledgeBaseExport.vault-dir-label')}:{' '}
                          </span>
                          <span
                            className="break-all font-mono text-foreground"
                            data-testid="obsidian-vault-dir"
                          >
                            {kbSync.rememberedDir ||
                              t('plugins:knowledgeBaseExport.vault-dir-unbound')}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={kbSync.isSelectingDir || kbSync.isSyncingObsidian}
                            onClick={() => void kbSync.changeObsidianDirectory()}
                            data-testid="obsidian-change-dir-btn"
                          >
                            <FolderOutput className="size-3.5" />
                            <span>{t('plugins:knowledgeBaseExport.change-directory')}</span>
                          </Button>
                          {kbSync.rememberedDir && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                kbSync.rememberedDir &&
                                void kbSync.openExportDirectory(kbSync.rememberedDir)
                              }
                              data-testid="obsidian-open-dir-btn"
                            >
                              <FolderOpen className="size-3.5" />
                              <span>{t('plugins:knowledgeBaseExport.open-directory')}</span>
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="space-y-2 rounded-md border border-subtle bg-raised p-2.5">
                        <p className="text-caption font-medium text-foreground">
                          {t('plugins:knowledgeBaseExport.note-format-heading')}
                        </p>
                        <label className="flex items-center justify-between gap-2 text-caption text-secondary">
                          <span>{t('plugins:knowledgeBaseExport.group-by-category-label')}</span>
                          <Switch
                            checked={kbSync.prefs.groupByCategory}
                            onCheckedChange={(checked) =>
                              kbSync.updatePrefs({ groupByCategory: checked })
                            }
                            aria-label={t('plugins:knowledgeBaseExport.group-by-category-label')}
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-caption text-secondary">
                          <span>{t('plugins:knowledgeBaseExport.use-wikilinks-label')}</span>
                          <Switch
                            checked={kbSync.prefs.useWikilinks}
                            onCheckedChange={(checked) =>
                              kbSync.updatePrefs({ useWikilinks: checked })
                            }
                            aria-label={t('plugins:knowledgeBaseExport.use-wikilinks-label')}
                          />
                        </label>
                      </div>

                      <div className="space-y-2 rounded-md border border-subtle bg-raised p-2.5">
                        <p className="text-caption font-medium text-foreground">
                          {t('plugins:knowledgeBaseExport.sync-strategy-heading')}
                        </p>
                        {kbSync.canWriteDirectory && (
                          <div className="space-y-1.5">
                            <label className="flex items-center justify-between gap-2 text-caption text-secondary">
                              <span>{t('plugins:knowledgeBaseExport.auto-sync-after-stars')}</span>
                              <Switch
                                checked={kbSync.prefs.autoSyncAfterStars}
                                disabled={!kbSync.rememberedDir && !kbSync.prefs.autoSyncAfterStars}
                                onCheckedChange={(checked) => {
                                  if (checked && !kbSync.rememberedDir) return;
                                  kbSync.updatePrefs({ autoSyncAfterStars: checked });
                                }}
                                aria-label={t('plugins:knowledgeBaseExport.auto-sync-after-stars')}
                              />
                            </label>
                            {!kbSync.rememberedDir && (
                              <div
                                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-subtle bg-sunken/70 px-2.5 py-1.5 text-caption text-secondary"
                                data-testid="obsidian-auto-sync-dir-guide"
                              >
                                <span className="min-w-0 flex-1">
                                  {kbSync.prefs.autoSyncAfterStars
                                    ? t('plugins:knowledgeBaseExport.auto-sync-enabled-without-dir')
                                    : t('plugins:knowledgeBaseExport.auto-sync-requires-dir')}
                                </span>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={kbSync.isSelectingDir || kbSync.isSyncingObsidian}
                                  onClick={() => void kbSync.changeObsidianDirectory()}
                                  className="h-6 shrink-0 gap-1 px-2 text-caption"
                                  data-testid="obsidian-bind-dir-guide-btn"
                                >
                                  <FolderOutput className="size-3" aria-hidden="true" />
                                  <span>{t('plugins:knowledgeBaseExport.bind-directory-now')}</span>
                                </Button>
                              </div>
                            )}
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2 text-caption text-secondary">
                          <label htmlFor="obsidian-unstarred-policy">
                            {t('plugins:knowledgeBaseExport.unstarred-policy-label')}
                          </label>
                          <Select
                            value={kbSync.prefs.unstarredPolicy}
                            onValueChange={(value) =>
                              kbSync.updatePrefs({
                                unstarredPolicy: value as KnowledgeBaseUnstarredPolicy,
                              })
                            }
                          >
                            <SelectTrigger
                              id="obsidian-unstarred-policy"
                              aria-label={t('plugins:knowledgeBaseExport.unstarred-policy-label')}
                              className="h-7 w-auto min-w-[170px] rounded-sm bg-raised px-2 text-caption"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="mark-unstarred" className="text-caption">
                                {t('plugins:knowledgeBaseExport.unstarred-policy-mark')}
                              </SelectItem>
                              <SelectItem value="move-archived" className="text-caption">
                                {t('plugins:knowledgeBaseExport.unstarred-policy-archive')}
                              </SelectItem>
                              <SelectItem value="none" className="text-caption">
                                {t('plugins:knowledgeBaseExport.unstarred-policy-keep')}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    </div>

                    {kbSync.lastSyncError && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-destructive/30 bg-destructive-tint px-3 py-2.5 text-caption"
                        data-testid="obsidian-last-sync-error"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2">
                          <TriangleAlert
                            className="mt-0.5 size-4 shrink-0 text-destructive"
                            aria-hidden="true"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                              <span>
                                {kbSync.lastSyncError.trigger === 'auto'
                                  ? t('plugins:knowledgeBaseExport.auto-sync-failed-title')
                                  : t('plugins:knowledgeBaseExport.manual-sync-failed-title')}
                              </span>
                              <span className="font-normal text-tertiary">
                                ·{' '}
                                {formatDate(
                                  parseValidDate(kbSync.lastSyncError.failedAt) ??
                                    new Date(kbSync.lastSyncError.failedAt),
                                  language,
                                )}
                              </span>
                            </div>
                            <p className="text-secondary">
                              {t(
                                kbSync.lastSyncErrorKey ??
                                  'plugins:knowledgeBaseExport.export-failed',
                              )}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {kbSync.canWriteDirectory && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={kbSync.isSelectingDir || kbSync.isSyncingObsidian}
                              onClick={() => void kbSync.changeObsidianDirectory()}
                              className="h-7 gap-1 px-2 text-caption"
                              data-testid="obsidian-error-change-dir-btn"
                            >
                              <FolderOutput className="size-3" aria-hidden="true" />
                              <span>{t('plugins:knowledgeBaseExport.change-directory')}</span>
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={kbSync.isSyncingObsidian || kbSync.isExportingObsidianZip}
                            onClick={() => void kbSync.syncObsidianNow(false)}
                            className="h-7 gap-1 px-2 text-caption"
                            data-testid="obsidian-error-retry-btn"
                          >
                            {kbSync.isSyncingObsidian ? (
                              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="size-3" aria-hidden="true" />
                            )}
                            <span>{t('plugins:knowledgeBaseExport.retry-sync-now')}</span>
                          </Button>
                        </div>
                      </div>
                    )}

                    {kbSync.lastSyncSummary && (
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle px-3 py-2 text-caption ${
                          kbSync.lastSyncError
                            ? 'bg-sunken/50 text-tertiary'
                            : 'bg-raised text-secondary'
                        }`}
                        data-testid="obsidian-last-sync-summary"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {!kbSync.lastSyncError && (
                            <CheckCircle2
                              className="size-3.5 shrink-0 text-success"
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            {(kbSync.lastSyncSummary.movedCount ?? 0) > 0
                              ? t(
                                  'plugins:knowledgeBaseExport.obsidian-last-sync-stats-with-moved',
                                  {
                                    created: kbSync.lastSyncSummary.createdCount,
                                    updated: kbSync.lastSyncSummary.updatedCount,
                                    moved: kbSync.lastSyncSummary.movedCount ?? 0,
                                    skipped: kbSync.lastSyncSummary.skippedCount,
                                    archived: kbSync.lastSyncSummary.archivedCount,
                                  },
                                )
                              : t('plugins:knowledgeBaseExport.obsidian-last-sync-stats', {
                                  created: kbSync.lastSyncSummary.createdCount,
                                  updated: kbSync.lastSyncSummary.updatedCount,
                                  skipped: kbSync.lastSyncSummary.skippedCount,
                                  archived: kbSync.lastSyncSummary.archivedCount,
                                })}
                          </span>
                        </div>
                        <span className="shrink-0 text-tertiary">
                          {formatDate(
                            parseValidDate(kbSync.lastSyncSummary.syncedAt) ??
                              new Date(kbSync.lastSyncSummary.syncedAt),
                            language,
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {kbSync.otherExporters.map((exporter) => {
                  const exporterKey = `${exporter.pluginId}:${exporter.id}`;
                  const isRunningDir =
                    kbSync.runningGenericExporterKey === `${exporterKey}:directory`;
                  const isRunningZip = kbSync.runningGenericExporterKey === `${exporterKey}:zip`;
                  const hasPersonalRead = Array.isArray(exporter.permissions)
                    ? exporter.permissions.includes('repositories:personal-read')
                    : false;
                  return (
                    <div
                      key={exporterKey}
                      className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-subtle bg-sunken/40 p-2.5"
                      data-testid={`plugin-exporter-${exporter.id}`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-label-sm font-medium text-foreground">
                            {exporter.title}
                          </span>
                          <Badge variant="secondary" className="gap-1 px-1.5 py-0 text-caption">
                            <Layers className="size-3" aria-hidden="true" />
                            <span>{t('plugins:knowledgeBaseExport.multi-file-badge')}</span>
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-caption text-secondary">
                          <span>{exporter.pluginName}</span>
                          {hasPersonalRead && (
                            <span className="inline-flex items-center gap-1 rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption text-secondary">
                              <ShieldCheck className="size-3 text-tertiary" aria-hidden="true" />
                              <span>
                                {t('plugins:knowledgeBaseExport.permission-personal-read')}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {kbSync.canWriteDirectory && (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            disabled={kbSync.runningGenericExporterKey !== null}
                            onClick={() => void kbSync.runGenericExporter(exporter, 'directory')}
                          >
                            {isRunningDir ? (
                              <LoaderCircle className="size-3.5 animate-spin" />
                            ) : (
                              <FolderOutput className="size-3.5" />
                            )}
                            <span>{t('plugins:knowledgeBaseExport.write-vault-dir')}</span>
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={kbSync.runningGenericExporterKey !== null}
                          onClick={() => void kbSync.runGenericExporter(exporter, 'zip')}
                        >
                          {isRunningZip ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <FileArchive className="size-3.5" />
                          )}
                          <span>{t('plugins:knowledgeBaseExport.export-zip')}</span>
                        </Button>
                      </div>
                    </div>
                  );
                })}

                {kbSync.lastGenericDirectoryExport && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle bg-raised px-3 py-2 text-caption text-secondary"
                    data-testid="plugin-export-last-status"
                  >
                    <span className="min-w-0 truncate">
                      {t('plugins:knowledgeBaseExport.last-export-summary', {
                        exporter: kbSync.lastGenericDirectoryExport.exporterTitle,
                        count: kbSync.lastGenericDirectoryExport.fileCount,
                        targetDir: kbSync.lastGenericDirectoryExport.targetDir,
                      })}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (kbSync.lastGenericDirectoryExport) {
                          void kbSync.openExportDirectory(
                            kbSync.lastGenericDirectoryExport.targetDir,
                          );
                        }
                      }}
                    >
                      <FolderOpen className="size-3.5" />
                      <span>{t('plugins:knowledgeBaseExport.open-directory')}</span>
                    </Button>
                  </div>
                )}
              </div>
            )}
          </SettingsCard>
        </SettingsSection>
      )}

      <MigrationImportWizardModal
        open={migrationWizardOpen}
        onOpenChange={setMigrationWizardOpen}
        t={t}
        migration={migration}
      />

      {importPreview.isOpen && importPreview.data && (
        <Dialog
          open={importPreview.isOpen}
          onOpenChange={(open) => {
            if (!open && !isImporting) {
              setConfirmingReplace(false);
              onCloseImportPreview();
            }
          }}
        >
          <DialogContent className="max-w-lg" closeLabel={t('dataManagementPanel.close')}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Upload className="size-4 text-tertiary" />
                <span>{t('dataManagementPanel.import-data-preview')}</span>
              </DialogTitle>
              <DialogDescription>
                {t('dataManagementPanel.review-the-backup-contents-before-choosing-an-im')}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div className="space-y-1 rounded-md bg-sunken px-3 py-2.5 text-label-sm text-secondary shadow-elev-0">
                <p>
                  <strong className="font-medium text-foreground">
                    {t('dataManagementPanel.file')}
                  </strong>{' '}
                  {importPreview.fileName}
                </p>
                {importPreviewExportDate && (
                  <p>
                    <strong className="font-medium text-foreground">
                      {t('dataManagementPanel.export-date')}
                    </strong>{' '}
                    {formatDate(importPreviewExportDate, language, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </p>
                )}
                <p>
                  <strong className="font-medium text-foreground">
                    {t('dataManagementPanel.version')}
                  </strong>{' '}
                  {importPreview.data.appVersion}
                </p>
              </div>

              <div className="border-t border-subtle pt-3">
                <p className="mb-2 text-label font-medium text-foreground">
                  {t('dataManagementPanel.included-data')}
                </p>
                {hasImportableData ? (
                  <div className="max-h-56 space-y-3 overflow-y-auto pr-1">
                    {previewGroups.map((group) => (
                      <div key={group.key} className="space-y-1">
                        <p className="text-caption font-medium text-tertiary">{group.title}</p>
                        <div className="space-y-1 text-label-sm text-secondary tabular-nums">
                          {group.items.map((item) => (
                            <div key={item.key} className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5">
                                <span>
                                  • {item.label}: {item.detail}
                                </span>
                                {item.sensitive && (
                                  <Badge
                                    variant="outline"
                                    className="border-warning/30 bg-warning-tint px-1.5 py-0 text-caption font-medium text-warning"
                                  >
                                    {t('services:dataManagementPanel.sensitive-badge')}
                                  </Badge>
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <SettingsNotice tone="warning" icon={<TriangleAlert />}>
                    {t('services:dataManagementPanel.empty-backup-notice')}
                  </SettingsNotice>
                )}
              </div>

              {hasMaskedSecrets(importPreview.data.data) && (
                <SettingsNotice tone="warning" icon={<TriangleAlert />}>
                  {t('dataManagementPanel.warning-some-secrets-in-this-backup-are-masked-p')}
                </SettingsNotice>
              )}

              {confirmingReplace && (
                <SettingsNotice tone="destructive" icon={<TriangleAlert />}>
                  <p className="font-medium text-foreground">
                    {t('services:dataManagementPanel.replace-confirm-title')}
                  </p>
                  <p className="mt-0.5 text-secondary">
                    {affectedLocalSummary
                      ? t('services:dataManagementPanel.replace-confirm-desc-with-stats', {
                          stats: affectedLocalSummary,
                        })
                      : t('services:dataManagementPanel.replace-confirm-desc')}
                  </p>
                </SettingsNotice>
              )}

              <DialogFooter className="pt-2">
                {confirmingReplace ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setConfirmingReplace(false)}
                      disabled={isImporting}
                      className="flex-1"
                    >
                      {t('services:dataManagementPanel.back')}
                    </Button>
                    <Button
                      type="button"
                      variant="danger-solid"
                      onClick={handleConfirmReplaceClick}
                      disabled={isImporting || !hasImportableData}
                      className="flex-1"
                    >
                      {activeImportMode === 'replace' ? (
                        <>
                          <LoaderCircle className="size-4 animate-spin" />
                          <span>{t('dataManagementPanel.importing')}</span>
                        </>
                      ) : (
                        <span>
                          {t('services:dataManagementPanel.confirm-overwrite-existing-data')}
                        </span>
                      )}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={onCloseImportPreview}
                      disabled={isImporting}
                      className="flex-1"
                    >
                      {t('dataManagementPanel.cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      onClick={handleMergeClick}
                      disabled={isImporting || !hasImportableData}
                      className="flex-1"
                    >
                      {activeImportMode === 'merge' ? (
                        <>
                          <LoaderCircle className="size-4 animate-spin" />
                          <span>{t('dataManagementPanel.importing')}</span>
                        </>
                      ) : (
                        <span>{t('dataManagementPanel.merge-import')}</span>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="danger-solid"
                      onClick={() => setConfirmingReplace(true)}
                      disabled={isImporting || !hasImportableData}
                      className="flex-1"
                    >
                      {activeImportMode === 'replace' ? (
                        <>
                          <LoaderCircle className="size-4 animate-spin" />
                          <span>{t('dataManagementPanel.importing')}</span>
                        </>
                      ) : (
                        <span>{t('dataManagementPanel.replace-import')}</span>
                      )}
                    </Button>
                  </>
                )}
              </DialogFooter>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </SettingsPageStack>
  );
};

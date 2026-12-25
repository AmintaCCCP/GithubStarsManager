import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TriangleAlert, Download, LoaderCircle, Upload } from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import { formatDate, parseValidDate } from '../../../i18n/format';
import { useAppStore } from '../../../store/useAppStore';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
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
} from '../SettingsPrimitives';
import { DataOverviewSection } from './DataStatSharedViews';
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
  data.readReleases !== undefined ||
  data.includeKeysInBackup !== undefined;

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
                  <h4 className="text-label font-medium text-foreground">
                    {t('dataManagementPanel.export-data-2')}
                  </h4>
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
          </SettingsCard>

          <SettingsCard className="flex flex-col p-3.5">
            <div className="mb-3 flex items-center gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary">
                <Upload className="size-4" />
              </span>
              <div className="min-w-0">
                <h4 className="text-label font-medium text-foreground">
                  {t('dataManagementPanel.import-data-2')}
                </h4>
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
          </SettingsCard>
        </div>
      </SettingsSection>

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
                                    className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-caption font-medium text-amber-700 dark:text-amber-300"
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

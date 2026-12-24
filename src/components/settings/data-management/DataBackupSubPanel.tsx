import React, { useCallback, useRef, useState } from 'react';
import { TriangleAlert, Download, LoaderCircle, Upload } from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import { formatDate, parseValidDate } from '../../../i18n/format';
import { useAppStore } from '../../../store/useAppStore';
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
import type { DataStatItem, ExportData, ExportItemOption, ImportPreviewState } from './types';

interface DataBackupSubPanelProps {
  t: TranslateFn;
  dataStats: DataStatItem[];
  exportItems: ExportItemOption[];
  selectedExportTypes: string[];
  onToggleExportType: (key: string, checked: boolean) => void;
  isExporting: boolean;
  onExportSelected: () => void;
  onImportFile: (file: File) => void;
  onImportFileChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  importPreview: ImportPreviewState;
  isImporting: boolean;
  onCloseImportPreview: () => void;
  onImportMerge: () => void;
  onImportReplace: () => void;
  hasMaskedSecrets: (data: ExportData['data']) => boolean;
  hideOverview?: boolean;
  hideIncludeKeysToggle?: boolean;
}

export const DataBackupSubPanel: React.FC<DataBackupSubPanelProps> = ({
  t,
  dataStats,
  exportItems,
  selectedExportTypes,
  onToggleExportType,
  isExporting,
  onExportSelected,
  onImportFile,
  onImportFileChange,
  importPreview,
  isImporting,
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
  const dragDepthRef = useRef(0);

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

  return (
    <SettingsPageStack>
      {!hideOverview && (
        <SettingsSection title={t('dataManagementPanel.data-overview')}>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {dataStats.map((stat) => (
              <SettingsCard key={stat.key} className="flex items-center gap-3 px-3.5 py-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary [&_svg]:size-4">
                  {stat.icon}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-label-sm text-secondary">{stat.label}</p>
                  <p className="text-title font-semibold text-foreground tabular-nums">
                    {stat.count}
                  </p>
                </div>
              </SettingsCard>
            ))}
          </div>
        </SettingsSection>
      )}

      <SettingsSection title={t('dataManagementPanel.data-export-import')}>
        {!hideIncludeKeysToggle && <IncludeKeysToggle t={t} />}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <SettingsCard className="flex flex-col p-3.5">
            <div className="mb-3 flex items-center gap-2.5">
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
              disabled={isExporting}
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
                className="motion-press inline-flex h-control cursor-pointer items-center justify-center rounded-md bg-raised px-3 text-label font-medium text-foreground shadow-elev-1 hover:bg-fill-hover peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50"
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
                <p className="mb-1.5 text-label font-medium text-foreground">
                  {t('dataManagementPanel.included-data')}
                </p>
                <div className="space-y-1 text-label-sm text-secondary tabular-nums">
                  {importPreview.data.data.repositories && (
                    <p>
                      • {t('dataManagementPanel.repositories')}:{' '}
                      {importPreview.data.data.repositories.length} {t('dataManagementPanel.items')}
                    </p>
                  )}
                  {importPreview.data.data.releases && (
                    <p>
                      • {t('dataManagementPanel.releases')}:{' '}
                      {importPreview.data.data.releases.length} {t('dataManagementPanel.items')}
                    </p>
                  )}
                  {importPreview.data.data.aiConfigs && (
                    <p>
                      • {t('dataManagementPanel.ai-configs')}:{' '}
                      {importPreview.data.data.aiConfigs.length} {t('dataManagementPanel.items')}
                    </p>
                  )}
                  {importPreview.data.data.webdavConfigs && (
                    <p>
                      • {t('dataManagementPanel.webdav-configs')}:{' '}
                      {importPreview.data.data.webdavConfigs.length}{' '}
                      {t('dataManagementPanel.items')}
                    </p>
                  )}
                  {importPreview.data.data.customCategories && (
                    <p>
                      • {t('dataManagementPanel.categories')}:{' '}
                      {importPreview.data.data.customCategories.length}{' '}
                      {t('dataManagementPanel.items')}
                    </p>
                  )}
                  {importPreview.data.data.assetFilters && (
                    <p>
                      • {t('dataManagementPanel.asset-filters')}:{' '}
                      {importPreview.data.data.assetFilters.length} {t('dataManagementPanel.items')}
                    </p>
                  )}
                </div>
              </div>

              {hasMaskedSecrets(importPreview.data.data) && (
                <SettingsNotice tone="warning" icon={<TriangleAlert />}>
                  {t('dataManagementPanel.warning-some-secrets-in-this-backup-are-masked-p')}
                </SettingsNotice>
              )}

              <DialogFooter className="pt-2">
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
                  onClick={onImportMerge}
                  disabled={isImporting}
                  className="flex-1"
                >
                  {isImporting ? (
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
                  onClick={onImportReplace}
                  disabled={isImporting}
                  className="flex-1"
                >
                  {isImporting ? (
                    <>
                      <LoaderCircle className="size-4 animate-spin" />
                      <span>{t('dataManagementPanel.importing')}</span>
                    </>
                  ) : (
                    <span>{t('dataManagementPanel.replace-import')}</span>
                  )}
                </Button>
              </DialogFooter>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </SettingsPageStack>
  );
};

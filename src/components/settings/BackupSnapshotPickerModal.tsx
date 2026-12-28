import React, { useEffect, useRef, useState } from 'react';
import { LoaderCircle, ShieldCheck } from 'lucide-react';
import type { TranslateFn } from '../../i18n/useT';
import type { AppLanguage } from '../../i18n/languages';
import { formatDate } from '../../i18n/format';
import { formatFileSize } from '../../utils/formatBytes';
import type { BackupSnapshot } from '../../features/settings/application/backupSnapshots';
import type {
  AtomicRestoreOptions,
  WorkspaceBackupSummary,
} from '../../features/settings/application/workspaceBackup';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import { Switch } from '../ui/switch';

interface BackupSnapshotPickerModalProps {
  open: boolean;
  snapshots: BackupSnapshot[];
  selectedFilename: string;
  language: AppLanguage;
  isRestoring: boolean;
  t: TranslateFn;
  onSelectFilename: (filename: string) => void;
  onOpenChange: (open: boolean) => void;
  onInspectSnapshot?: (snapshot: BackupSnapshot) => Promise<WorkspaceBackupSummary | null>;
  onConfirmRestore: (
    snapshot: BackupSnapshot,
    formattedTimestamp?: string,
    options?: AtomicRestoreOptions,
  ) => void;
  onCloseAutoFocus?: React.ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}

function formatSnapshotTimestamp(snapshot: BackupSnapshot, language: AppLanguage): string | null {
  if (snapshot.timestampMs === null || !Number.isFinite(snapshot.timestampMs)) return null;
  if (snapshot.isDateOnly) {
    return formatDate(snapshot.timestampMs, language, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    });
  }
  return formatDate(snapshot.timestampMs, language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export const BackupSnapshotPickerModal: React.FC<BackupSnapshotPickerModalProps> = ({
  open,
  snapshots,
  selectedFilename,
  language,
  isRestoring,
  t,
  onSelectFilename,
  onOpenChange,
  onInspectSnapshot,
  onConfirmRestore,
  onCloseAutoFocus,
}) => {
  const selectedSnapshot = snapshots.find((item) => item.filename === selectedFilename) ?? null;
  const [keepCurrentWebDAV, setKeepCurrentWebDAV] = useState(true);
  const [summaryCache, setSummaryCache] = useState<Record<string, WorkspaceBackupSummary | null>>(
    {},
  );
  const [loadingSummaryFilename, setLoadingSummaryFilename] = useState<string | null>(null);
  const inspectRef = useRef(onInspectSnapshot);
  inspectRef.current = onInspectSnapshot;

  useEffect(() => {
    if (!open) {
      setKeepCurrentWebDAV(true);
      setSummaryCache({});
      setLoadingSummaryFilename(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !selectedSnapshot || !inspectRef.current) return;
    const filename = selectedSnapshot.filename;
    if (Object.hasOwn(summaryCache, filename)) return;

    let cancelled = false;
    setLoadingSummaryFilename(filename);
    void inspectRef.current(selectedSnapshot).then((summary) => {
      if (cancelled) return;
      setSummaryCache((prev) => ({ ...prev, [filename]: summary }));
      setLoadingSummaryFilename((current) => (current === filename ? null : current));
    });

    return () => {
      cancelled = true;
    };
  }, [open, selectedSnapshot, summaryCache]);

  const selectedSummary = selectedSnapshot ? summaryCache[selectedSnapshot.filename] : undefined;
  const isLoadingSelectedSummary =
    Boolean(selectedSnapshot) && loadingSummaryFilename === selectedSnapshot?.filename;

  const handleRestoreClick = () => {
    if (!selectedSnapshot) return;
    const formattedTimestamp = formatSnapshotTimestamp(selectedSnapshot, language) ?? undefined;
    onConfirmRestore(selectedSnapshot, formattedTimestamp, { keepCurrentWebDAV });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        onCloseAutoFocus={onCloseAutoFocus}
        className={cn('gap-0 overflow-hidden p-0', onInspectSnapshot ? 'max-w-2xl' : 'max-w-lg')}
      >
        <DialogHeader className="border-b border-separator px-5 pb-4 pt-5">
          <DialogTitle>{t('backupPanel.select-backup-snapshot')}</DialogTitle>
          <DialogDescription>
            {t('backupPanel.select-backup-snapshot-description')}
          </DialogDescription>
        </DialogHeader>

        <div
          className={cn(
            onInspectSnapshot
              ? 'grid grid-cols-[minmax(0,1fr)_240px] divide-x divide-separator'
              : '',
          )}
        >
          <div className="max-h-80 overflow-y-auto p-3">
            <RadioGroup
              aria-label={t('backupPanel.backup-snapshots-list')}
              value={selectedFilename}
              onValueChange={onSelectFilename}
              className="gap-1"
            >
              {snapshots.map((snapshot, index) => {
                const isSelected = snapshot.filename === selectedFilename;
                const formattedTimestamp = formatSnapshotTimestamp(snapshot, language);
                const optionId = `backup-snapshot-option-${index}`;
                return (
                  <label
                    key={snapshot.filename}
                    htmlFor={optionId}
                    className={cn(
                      'flex w-full cursor-pointer items-center justify-between gap-4 rounded-lg border px-3.5 py-3 text-left transition-colors',
                      isSelected
                        ? 'border-primary/50 bg-accent-tint'
                        : 'border-transparent hover:bg-fill-hover',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <RadioGroupItem
                        id={optionId}
                        value={snapshot.filename}
                        className="shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-label font-medium text-foreground">
                          {formattedTimestamp ?? snapshot.filename}
                        </div>
                        {formattedTimestamp && (
                          <div
                            className={cn(
                              'mt-0.5 truncate text-label-sm',
                              isSelected ? 'text-secondary' : 'text-tertiary',
                            )}
                          >
                            {snapshot.filename}
                          </div>
                        )}
                      </div>
                    </div>
                    {snapshot.size !== null && (
                      <span
                        className={cn(
                          'shrink-0 text-label-sm tabular-nums',
                          isSelected ? 'text-foreground' : 'text-secondary',
                        )}
                      >
                        {formatFileSize(snapshot.size)}
                      </span>
                    )}
                  </label>
                );
              })}
            </RadioGroup>
          </div>

          {onInspectSnapshot && (
            <div className="flex flex-col justify-between gap-3 bg-sunken/40 p-4 text-label-sm">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {t('settings:backupPanel.snapshot-preview-title')}
                  </span>
                  {selectedSummary && (
                    <Badge variant={selectedSummary.isV2 ? 'success' : 'secondary'}>
                      v{selectedSummary.version}
                    </Badge>
                  )}
                </div>

                {isLoadingSelectedSummary ? (
                  <div className="flex items-center gap-2 py-4 text-secondary">
                    <LoaderCircle className="size-4 animate-spin" />
                    <span>{t('settings:backupPanel.snapshot-preview-loading')}</span>
                  </div>
                ) : selectedSummary ? (
                  <dl className="space-y-1.5 text-caption">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-secondary">
                        {t('settings:backupPanel.snapshot-repos-label')}
                      </dt>
                      <dd className="font-medium text-foreground tabular-nums">
                        {selectedSummary.repositoryCount}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-secondary">
                        {t('settings:backupPanel.snapshot-releases-label')}
                      </dt>
                      <dd className="font-medium text-foreground tabular-nums">
                        {selectedSummary.releaseCount}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-secondary">
                        {t('settings:backupPanel.snapshot-categories-label')}
                      </dt>
                      <dd className="font-medium text-foreground tabular-nums">
                        {selectedSummary.customCategoryCount}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-secondary">
                        {t('settings:backupPanel.snapshot-ai-configs-label')}
                      </dt>
                      <dd className="font-medium text-foreground tabular-nums">
                        {selectedSummary.aiConfigCount}
                      </dd>
                    </div>
                    {selectedSummary.assetFilterCount > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-secondary">
                          {t('settings:backupPanel.snapshot-asset-filters-label')}
                        </dt>
                        <dd className="font-medium text-foreground tabular-nums">
                          {selectedSummary.assetFilterCount}
                        </dd>
                      </div>
                    )}
                    {selectedSummary.hasUiPreferences && (
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-secondary">
                          {t('settings:backupPanel.snapshot-ui-prefs-label')}
                        </dt>
                        <dd className="font-medium text-success">
                          {t('settings:backupPanel.snapshot-included')}
                        </dd>
                      </div>
                    )}
                    <div className="pt-1 text-tertiary">
                      {selectedSummary.includeKeysInBackup
                        ? t('settings:backupPanel.snapshot-keys-included')
                        : t('settings:backupPanel.snapshot-keys-masked')}
                    </div>
                  </dl>
                ) : (
                  <p className="py-2 text-caption text-tertiary">
                    {t('settings:backupPanel.snapshot-preview-unavailable')}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-separator bg-sunken/30 px-5 py-3">
          <div className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            <div>
              <label
                htmlFor="keep-current-webdav-switch"
                className="cursor-pointer text-label-sm font-medium text-foreground"
              >
                {t('settings:backupPanel.keep-current-webdav-label')}
              </label>
              <p className="text-caption text-secondary">
                {t('settings:backupPanel.keep-current-webdav-hint')}
              </p>
            </div>
          </div>
          <Switch
            id="keep-current-webdav-switch"
            checked={keepCurrentWebDAV}
            onCheckedChange={setKeepCurrentWebDAV}
            disabled={isRestoring}
          />
        </div>

        <DialogFooter className="border-t border-separator bg-raised/60 px-5 py-3.5 sm:justify-between">
          <Button type="button" variant="outline" size="md" onClick={() => onOpenChange(false)}>
            {t('backupPanel.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            disabled={!selectedSnapshot || isRestoring}
            onClick={handleRestoreClick}
          >
            {t('backupPanel.restore-selected')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

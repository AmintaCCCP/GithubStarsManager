import React from 'react';
import type { TranslateFn } from '../../i18n/useT';
import type { AppLanguage } from '../../i18n/languages';
import { formatDate } from '../../i18n/format';
import { formatFileSize } from '../../utils/formatBytes';
import type { BackupSnapshot } from '../../features/settings/application/backupSnapshots';
import { cn } from '../../lib/utils';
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

interface BackupSnapshotPickerModalProps {
  open: boolean;
  snapshots: BackupSnapshot[];
  selectedFilename: string;
  language: AppLanguage;
  isRestoring: boolean;
  t: TranslateFn;
  onSelectFilename: (filename: string) => void;
  onOpenChange: (open: boolean) => void;
  onConfirmRestore: (snapshot: BackupSnapshot, formattedTimestamp?: string) => void;
  onCloseAutoFocus?: React.ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}

function formatSnapshotTimestamp(
  snapshot: BackupSnapshot,
  language: AppLanguage,
): string | null {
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
  onConfirmRestore,
  onCloseAutoFocus,
}) => {
  const selectedSnapshot = snapshots.find((item) => item.filename === selectedFilename) ?? null;

  const handleRestoreClick = () => {
    if (!selectedSnapshot) return;
    const formattedTimestamp = formatSnapshotTimestamp(selectedSnapshot, language) ?? undefined;
    onConfirmRestore(selectedSnapshot, formattedTimestamp);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        onCloseAutoFocus={onCloseAutoFocus}
        className="max-w-lg gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="border-b border-separator px-5 pb-4 pt-5">
          <DialogTitle>{t('backupPanel.select-backup-snapshot')}</DialogTitle>
          <DialogDescription>
            {t('backupPanel.select-backup-snapshot-description')}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-72 overflow-y-auto p-3">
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

        <DialogFooter className="border-t border-separator bg-raised/60 px-5 py-3.5 sm:justify-between">
          <Button
            type="button"
            variant="outline"
            size="md"
            onClick={() => onOpenChange(false)}
          >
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

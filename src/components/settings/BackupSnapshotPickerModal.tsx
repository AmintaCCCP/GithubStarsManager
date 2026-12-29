import React, { useEffect, useRef, useState } from 'react';
import { CircleAlert, LoaderCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import type { TranslateFn } from '../../i18n/useT';
import type { AppLanguage } from '../../i18n/languages';
import { formatDate } from '../../i18n/format';
import { formatFileSize } from '../../utils/formatBytes';
import type { BackupSnapshot } from '../../features/settings/application/backupSnapshots';
import type {
  AtomicRestoreOptions,
  WorkspaceBackupSummary,
} from '../../features/settings/application/workspaceBackup';
import type {
  InspectSnapshotOptions,
  SnapshotInspectionErrorCode,
  SnapshotInspectionResult,
} from '../../features/settings/hooks/useBackupActions';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { LiveStatusRegion } from '../ui/live-status-region';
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
  onInspectSnapshot?: (
    snapshot: BackupSnapshot,
    options?: InspectSnapshotOptions,
  ) => Promise<SnapshotInspectionResult | WorkspaceBackupSummary | null>;
  onConfirmRestore: (
    snapshot: BackupSnapshot,
    formattedTimestamp?: string,
    options?: AtomicRestoreOptions,
  ) => void;
  onCloseAutoFocus?: React.ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function normalizeInspectionResult(
  raw: SnapshotInspectionResult | WorkspaceBackupSummary | null,
  t: TranslateFn,
): SnapshotInspectionResult {
  if (raw && typeof raw === 'object' && 'status' in raw) {
    return raw;
  }
  if (raw) {
    return {
      status: 'ready',
      summary: raw,
      cached: false,
    };
  }
  return {
    status: 'error',
    errorCode: 'unknown',
    message: t('settings:backupPanel.snapshot-preview-unavailable'),
    blocksRestore: false,
  };
}

function getErrorPresentation(
  errorCode: SnapshotInspectionErrorCode,
  t: TranslateFn,
): { badge: string; title: string } {
  switch (errorCode) {
    case 'invalid_structure':
      return {
        badge: t('settings:backupPanel.snapshot-error-badge-invalid-structure'),
        title: t('settings:backupPanel.snapshot-error-invalid-structure-title'),
      };
    case 'invalid_json':
      return {
        badge: t('settings:backupPanel.snapshot-error-badge-invalid-json'),
        title: t('settings:backupPanel.snapshot-error-invalid-json-title'),
      };
    case 'auth':
      return {
        badge: t('settings:backupPanel.snapshot-error-badge-auth'),
        title: t('settings:backupPanel.snapshot-error-auth-title'),
      };
    case 'timeout':
      return {
        badge: t('settings:backupPanel.snapshot-error-badge-timeout'),
        title: t('settings:backupPanel.snapshot-error-timeout-title'),
      };
    case 'not_found':
      return {
        badge: t('settings:backupPanel.snapshot-error-badge-not-found'),
        title: t('settings:backupPanel.snapshot-error-not-found-title'),
      };
    case 'network':
      return {
        badge: t('settings:backupPanel.snapshot-error-badge-network'),
        title: t('settings:backupPanel.snapshot-error-network-title'),
      };
    default:
      return {
        badge: t('settings:backupPanel.snapshot-error-badge-unknown'),
        title: t('settings:backupPanel.snapshot-error-unknown-title'),
      };
  }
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
  const [inspectionCache, setInspectionCache] = useState<Record<string, SnapshotInspectionResult>>(
    {},
  );
  const [loadingSummaryFilename, setLoadingSummaryFilename] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const forceRefreshFilenameRef = useRef<string | null>(null);
  const inspectRef = useRef(onInspectSnapshot);
  inspectRef.current = onInspectSnapshot;
  const tRef = useRef(t);
  tRef.current = t;
  const inspectionCacheRef = useRef(inspectionCache);
  inspectionCacheRef.current = inspectionCache;

  useEffect(() => {
    if (!open) {
      setKeepCurrentWebDAV(true);
      setInspectionCache({});
      setLoadingSummaryFilename(null);
      setReloadNonce(0);
      forceRefreshFilenameRef.current = null;
    }
  }, [open]);

  const hasCachedSelected = Boolean(
    selectedSnapshot && Object.hasOwn(inspectionCache, selectedSnapshot.filename),
  );

  useEffect(() => {
    if (!open || !selectedSnapshot || !inspectRef.current) return;
    const filename = selectedSnapshot.filename;
    const shouldForceRefresh = forceRefreshFilenameRef.current === filename;
    if (Object.hasOwn(inspectionCacheRef.current, filename) && !shouldForceRefresh) return;
    forceRefreshFilenameRef.current = null;

    const controller = new AbortController();
    setLoadingSummaryFilename(filename);

    void Promise.resolve(
      inspectRef.current(selectedSnapshot, {
        signal: controller.signal,
        forceRefresh: shouldForceRefresh,
      }),
    )
      .then((rawResult) => {
        if (controller.signal.aborted) return;
        const normalized = normalizeInspectionResult(rawResult, tRef.current);
        setInspectionCache((prev) => ({ ...prev, [filename]: normalized }));
        setLoadingSummaryFilename((current) => (current === filename ? null : current));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadingSummaryFilename((current) => (current === filename ? null : current));
        if (isAbortError(error)) return;
        setInspectionCache((prev) => ({
          ...prev,
          [filename]: {
            status: 'error',
            errorCode: 'unknown',
            message:
              error instanceof Error && error.message
                ? error.message
                : tRef.current('settings:backupPanel.snapshot-preview-unavailable'),
            blocksRestore: false,
          },
        }));
      });

    return () => {
      controller.abort();
      setLoadingSummaryFilename((current) => (current === filename ? null : current));
    };
  }, [open, selectedSnapshot, reloadNonce]);

  const selectedInspection = selectedSnapshot
    ? inspectionCache[selectedSnapshot.filename]
    : undefined;
  const selectedSummary =
    selectedInspection?.status === 'ready' ? selectedInspection.summary : null;
  const selectedError = selectedInspection?.status === 'error' ? selectedInspection : null;
  const isLoadingSelectedSummary =
    Boolean(selectedSnapshot) && loadingSummaryFilename === selectedSnapshot?.filename;
  const isRestoreBlocked = Boolean(selectedError?.blocksRestore);
  const isRestoreLoadingBlocked = Boolean(
    onInspectSnapshot && selectedSnapshot && (!hasCachedSelected || isLoadingSelectedSummary),
  );

  const handleReloadPreview = () => {
    if (!selectedSnapshot) return;
    const filename = selectedSnapshot.filename;
    forceRefreshFilenameRef.current = filename;
    setInspectionCache((prev) => {
      if (!Object.hasOwn(prev, filename)) return prev;
      const next = { ...prev };
      delete next[filename];
      return next;
    });
    setReloadNonce((n) => n + 1);
  };

  const handleRestoreClick = () => {
    if (!selectedSnapshot || isRestoring || isRestoreBlocked || isRestoreLoadingBlocked) return;
    const formattedTimestamp = formatSnapshotTimestamp(selectedSnapshot, language) ?? undefined;
    onConfirmRestore(selectedSnapshot, formattedTimestamp, { keepCurrentWebDAV });
  };

  const errorPresentation = selectedError ? getErrorPresentation(selectedError.errorCode, t) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        onCloseAutoFocus={onCloseAutoFocus}
        className={cn('gap-0 overflow-hidden p-0', onInspectSnapshot ? 'max-w-3xl' : 'max-w-lg')}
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
              ? 'grid grid-cols-[minmax(0,1fr)_268px] divide-x divide-separator'
              : '',
          )}
        >
          <div className="max-h-80 overflow-y-auto p-3">
            <RadioGroup
              aria-label={t('backupPanel.backup-snapshots-list')}
              value={selectedFilename}
              onValueChange={onSelectFilename}
              className="gap-1.5"
            >
              {snapshots.map((snapshot, index) => {
                const isSelected = snapshot.filename === selectedFilename;
                const formattedTimestamp = formatSnapshotTimestamp(snapshot, language);
                const optionId = `backup-snapshot-option-${index}`;
                const itemInspection = inspectionCache[snapshot.filename];
                const isVerified = itemInspection?.status === 'ready';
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
                        <div className="flex items-center gap-2">
                          <span className="truncate text-label font-medium text-foreground tabular-nums">
                            {formattedTimestamp ?? snapshot.filename}
                          </span>
                          {isVerified && (
                            <Badge variant="success" className="shrink-0">
                              {t('settings:backupPanel.snapshot-verified-badge')}
                            </Badge>
                          )}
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
              <LiveStatusRegion
                message={
                  isLoadingSelectedSummary
                    ? t('settings:backupPanel.snapshot-preview-loading')
                    : selectedSummary
                      ? `${t('settings:backupPanel.snapshot-preview-title')} v${selectedSummary.version}${
                          selectedInspection?.status === 'ready' && selectedInspection.cached
                            ? ` (${t('settings:backupPanel.snapshot-cached-hint')})`
                            : ''
                        }`
                      : ''
                }
              />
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
                  {!isLoadingSelectedSummary && errorPresentation && (
                    <Badge variant="destructive" data-testid="snapshot-error-badge">
                      {errorPresentation.badge}
                    </Badge>
                  )}
                </div>

                {isLoadingSelectedSummary ? (
                  <div className="flex items-center gap-2 py-4 text-secondary">
                    <LoaderCircle className="size-4 animate-spin" />
                    <span>{t('settings:backupPanel.snapshot-preview-loading')}</span>
                  </div>
                ) : selectedSummary ? (
                  <div className="space-y-2.5">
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
                    {selectedInspection?.status === 'ready' && selectedInspection.cached && (
                      <p className="rounded-md border border-subtle bg-raised/70 px-2.5 py-1.5 text-caption text-success">
                        {t('settings:backupPanel.snapshot-cached-hint')}
                      </p>
                    )}
                  </div>
                ) : selectedError && errorPresentation ? (
                  <div
                    role="alert"
                    data-testid="snapshot-diagnostic-card"
                    className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive-tint/60 p-3"
                  >
                    <div className="flex items-start gap-2">
                      <CircleAlert
                        className="mt-0.5 size-4 shrink-0 text-destructive"
                        aria-hidden="true"
                      />
                      <div className="min-w-0 space-y-1">
                        <p className="text-label-sm font-medium text-destructive">
                          {errorPresentation.title}
                        </p>
                        <p className="text-caption leading-relaxed text-foreground/85">
                          {selectedError.message}
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleReloadPreview}
                      disabled={isRestoring}
                    >
                      <RefreshCw className="size-3.5" />
                      <span>{t('settings:backupPanel.snapshot-reload-button')}</span>
                    </Button>
                  </div>
                ) : (
                  <p className="py-2 text-caption text-tertiary">
                    {t('settings:backupPanel.snapshot-preview-unavailable')}
                  </p>
                )}
              </div>

              <p className="text-caption leading-relaxed text-tertiary">
                {t('settings:backupPanel.snapshot-preview-cache-note')}
              </p>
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
          <div className="flex items-center gap-3">
            {isRestoreBlocked && (
              <span
                className="text-caption font-medium text-destructive"
                data-testid="snapshot-restore-blocked-hint"
              >
                {t('settings:backupPanel.snapshot-invalid-cannot-restore')}
              </span>
            )}
            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={
                !selectedSnapshot || isRestoring || isRestoreBlocked || isRestoreLoadingBlocked
              }
              onClick={handleRestoreClick}
            >
              {t('backupPanel.restore-selected')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

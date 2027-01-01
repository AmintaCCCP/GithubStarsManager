import React, { useEffect, useMemo, useState } from 'react';
import {
  BellOff,
  CircleAlert,
  Clock,
  CloudCog,
  Info,
  LoaderCircle,
  Play,
  Server,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import type {
  ForkMonitorConfig,
  ForkMonitorIntervalMinutes,
  ForkMonitorSummary,
} from '../../../types';
import type { AppLanguage } from '../../../i18n/languages';
import {
  getForkMonitorSchedulerCapabilities,
  type ForkMonitorOperationResult,
  type ForkMonitorSchedulerMode,
} from '../hooks/useForkMonitorBridge';
import { getDateFnsLocale, parseValidDate } from '../../../i18n/format';
import { useT } from '../../../i18n/useT';
import { Modal } from '../../../components/Modal';
import { Button } from '../../../components/ui/button';
import { ForkCloudSyncModal } from './ForkCloudSyncModal';
import { Switch } from '../../../components/ui/switch';
import { Input } from '../../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';

export interface ForkMonitorSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: ForkMonitorConfig;
  lastSummary: ForkMonitorSummary | null;
  nextRunAt?: string | null;
  schedulerMode?: ForkMonitorSchedulerMode;
  isMonitoringNow: boolean;
  language: AppLanguage;
  onSave: (
    config: ForkMonitorConfig,
  ) =>
    | Promise<ForkMonitorOperationResult<unknown> | void>
    | ForkMonitorOperationResult<unknown>
    | void;
  onRunNow: () =>
    | Promise<ForkMonitorOperationResult<unknown> | unknown>
    | ForkMonitorOperationResult<unknown>
    | void;
}

type ModalInlineError = {
  kind: 'sync' | 'run';
  message: string;
};

const isFailedOperationResult = (
  value: unknown,
): value is ForkMonitorOperationResult<unknown> & { ok: false } =>
  typeof value === 'object' &&
  value !== null &&
  'ok' in value &&
  (value as { ok?: unknown }).ok === false;

const INTERVAL_OPTIONS: readonly ForkMonitorIntervalMinutes[] = [30, 60, 180, 360];

const isSameForkMonitorConfig = (a: ForkMonitorConfig, b: ForkMonitorConfig): boolean =>
  a.enabled === b.enabled &&
  a.intervalMinutes === b.intervalMinutes &&
  a.desktopNotificationEnabled === b.desktopNotificationEnabled &&
  a.aggregateSummary === b.aggregateSummary &&
  a.quietHours.enabled === b.quietHours.enabled &&
  a.quietHours.start === b.quietHours.start &&
  a.quietHours.end === b.quietHours.end;

export const ForkMonitorSettingsModal: React.FC<ForkMonitorSettingsModalProps> = ({
  isOpen,
  onClose,
  config,
  lastSummary,
  nextRunAt = null,
  schedulerMode = 'renderer',
  isMonitoringNow,
  language,
  onSave,
  onRunNow,
}) => {
  const t = useT('services');
  const [draft, setDraft] = useState<ForkMonitorConfig>(config);
  const [isSaving, setIsSaving] = useState(false);
  const [inlineError, setInlineError] = useState<ModalInlineError | null>(null);
  const [isCloudSyncOpen, setIsCloudSyncOpen] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setDraft({
        ...config,
        quietHours: { ...config.quietHours },
      });
    } else {
      setInlineError(null);
    }
  }, [isOpen, config]);

  const capabilities = getForkMonitorSchedulerCapabilities(schedulerMode);
  const hasUnsavedChanges = useMemo(() => !isSameForkMonitorConfig(draft, config), [draft, config]);
  const subControlsDisabled = !draft.enabled || isSaving;
  const notificationPermissionDenied =
    capabilities.usesBrowserNotificationPermission &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'denied';
  const isSyncFailed = inlineError?.kind === 'sync';

  const lastCheckedDate = parseValidDate(lastSummary?.checkedAt);
  const nextRunDate = parseValidDate(nextRunAt);

  const runSave = async (closeOnSuccess: boolean): Promise<boolean> => {
    setIsSaving(true);
    try {
      const result = await onSave(draft);
      if (isFailedOperationResult(result)) {
        setInlineError({
          kind: 'sync',
          message: result.error || t('forkMonitor.sync-failed-fallback'),
        });
        return false;
      }
      setInlineError(null);
      if (closeOnSuccess) {
        onClose();
      }
      return true;
    } catch (error) {
      setInlineError({
        kind: 'sync',
        message:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : t('forkMonitor.sync-failed-fallback'),
      });
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handleSave = async () => {
    await runSave(true);
  };

  const handleRunNow = async () => {
    if (hasUnsavedChanges) {
      const savedOk = await runSave(false);
      if (!savedOk) return;
    }
    try {
      const result = await onRunNow();
      if (isFailedOperationResult(result)) {
        setInlineError({
          kind: 'run',
          message: result.error || t('forkMonitor.run-failed-fallback'),
        });
        return;
      }
      setInlineError(null);
    } catch (error) {
      setInlineError({
        kind: 'run',
        message:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : t('forkMonitor.run-failed-fallback'),
      });
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('forkMonitor.modal-title')}
      hasUnsavedChanges={hasUnsavedChanges}
      closeDisabled={isSaving}
    >
      {({ requestClose }) => (
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-lg border border-subtle bg-sunken px-3 py-2.5 text-label-sm text-secondary">
            <ShieldCheck className="size-4 mt-0.5 shrink-0 text-status-green" aria-hidden="true" />
            <span>{t('forkMonitor.readonly-notice')}</span>
          </div>

          <div
            data-testid="fork-monitor-cloud-sync-callout"
            className="flex items-center justify-between gap-3 rounded-lg border border-subtle bg-raised px-3 py-2.5"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-1.5 text-label-sm font-medium text-foreground">
                <CloudCog className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
                <span>{t('forkCloudSync.monitor-compare-title')}</span>
              </div>
              <p className="text-caption text-secondary">
                {t('forkCloudSync.monitor-compare-desc')}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="fork-monitor-open-cloud-sync-btn"
              onClick={() => setIsCloudSyncOpen(true)}
              className="h-7 shrink-0 gap-1.5 px-2.5 text-caption"
            >
              <CloudCog className="size-3.5" aria-hidden="true" />
              <span>{t('forkCloudSync.monitor-open-cloud-sync')}</span>
            </Button>
          </div>

          {/* Background scheduler status strip */}
          <div
            data-testid="fork-monitor-scheduler-status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-sunken px-3 py-2 text-caption text-secondary"
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <Server className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
              <span>{t(`forkMonitor.scheduler-mode-${schedulerMode}`)}</span>
            </span>
            {isSyncFailed ? (
              <div
                data-testid="fork-monitor-sync-failed-badges"
                className="flex items-center gap-1.5"
              >
                <span className="rounded border border-destructive/30 bg-destructive-tint px-2 py-0.5 text-caption font-medium text-destructive">
                  {t('forkMonitor.scheduler-status-unsynced')}
                </span>
                <span className="rounded border border-destructive/30 bg-destructive-tint px-2 py-0.5 text-caption font-medium text-destructive">
                  {t('forkMonitor.scheduler-status-pending-retry')}
                </span>
              </div>
            ) : (
              <span className="text-tertiary tabular-nums">
                {config.enabled && nextRunDate
                  ? t('forkMonitor.scheduler-next-run', {
                      time: formatDistanceToNow(nextRunDate, {
                        addSuffix: true,
                        locale: getDateFnsLocale(language),
                      }),
                    })
                  : t('forkMonitor.scheduler-paused')}
              </span>
            )}
          </div>

          {inlineError && (
            <div
              role="alert"
              data-testid="fork-monitor-inline-error"
              className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive-tint px-3 py-2.5 text-caption text-destructive"
            >
              <div className="flex min-w-0 items-start gap-2">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="wrap-break-word">{inlineError.message}</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving || isMonitoringNow}
                onClick={() => void (inlineError.kind === 'sync' ? runSave(true) : handleRunNow())}
                className="h-7 shrink-0 border-destructive/40 px-2.5 text-destructive hover:bg-destructive-tint hover:text-destructive"
              >
                {inlineError.kind === 'sync'
                  ? t('forkMonitor.retry-sync')
                  : t('forkMonitor.retry-run')}
              </Button>
            </div>
          )}

          <div className="space-y-3">
            {/* Enable scheduled monitoring (master switch) */}
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <label
                  htmlFor="fork-monitor-enabled"
                  className="block text-label font-medium text-foreground"
                >
                  {t('forkMonitor.enable-label')}
                </label>
                <p className="text-caption text-tertiary">{t('forkMonitor.enable-desc')}</p>
              </div>
              <Switch
                id="fork-monitor-enabled"
                checked={draft.enabled}
                disabled={isSaving}
                onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
              />
            </div>

            {/* Sub-controls coupled to master switch (disabled & dimmed when disabled, preserving draft values) */}
            <div
              data-testid="fork-monitor-subcontrols"
              aria-disabled={subControlsDisabled}
              className={`space-y-3 transition-opacity ${subControlsDisabled ? 'opacity-50' : ''}`}
            >
              {/* Interval selector */}
              <div className="flex items-center justify-between gap-4">
                <span
                  id="fork-monitor-interval-label"
                  className="text-label font-medium text-foreground"
                >
                  {t('forkMonitor.interval-label')}
                </span>
                <Select
                  value={String(draft.intervalMinutes)}
                  disabled={subControlsDisabled}
                  onValueChange={(value) =>
                    setDraft((prev) => ({
                      ...prev,
                      intervalMinutes: Number(value) as ForkMonitorIntervalMinutes,
                    }))
                  }
                >
                  <SelectTrigger
                    aria-labelledby="fork-monitor-interval-label"
                    disabled={subControlsDisabled}
                    className="w-40 text-label tabular-nums"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTERVAL_OPTIONS.map((minutes) => (
                      <SelectItem key={minutes} value={String(minutes)}>
                        {t(`forkMonitor.interval-${minutes}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Desktop notification (hidden in backend mode where desktop notifications are unsupported) */}
              {capabilities.supportsDesktopNotification ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <label
                        htmlFor="fork-monitor-desktop-notification"
                        className="block text-label font-medium text-foreground"
                      >
                        {t('forkMonitor.desktop-notification-label')}
                      </label>
                      <p className="text-caption text-tertiary">
                        {t('forkMonitor.desktop-notification-desc')}
                      </p>
                    </div>
                    <Switch
                      id="fork-monitor-desktop-notification"
                      checked={draft.desktopNotificationEnabled}
                      disabled={subControlsDisabled}
                      onCheckedChange={(checked) =>
                        setDraft((prev) => ({ ...prev, desktopNotificationEnabled: checked }))
                      }
                    />
                  </div>
                  {notificationPermissionDenied && (
                    <div
                      data-testid="fork-monitor-notification-denied"
                      className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-tint px-3 py-2 text-caption text-warning"
                    >
                      <BellOff className="size-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                      <span>{t('forkMonitor.notification-permission-denied')}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  data-testid="fork-monitor-backend-notification-note"
                  className="flex items-center gap-2 rounded-md bg-sunken px-2.5 py-1.5 text-caption text-secondary"
                >
                  <Info className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                  <span>{t('forkMonitor.backend-notification-unsupported')}</span>
                </div>
              )}

              {capabilities.supportsDesktopNotification && (
                <>
                  {/* Aggregate summary */}
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <label
                        htmlFor="fork-monitor-aggregate"
                        className="block text-label font-medium text-foreground"
                      >
                        {t('forkMonitor.aggregate-label')}
                      </label>
                      <p className="text-caption text-tertiary">
                        {t('forkMonitor.aggregate-desc')}
                      </p>
                    </div>
                    <Switch
                      id="fork-monitor-aggregate"
                      checked={draft.aggregateSummary}
                      disabled={subControlsDisabled}
                      onCheckedChange={(checked) =>
                        setDraft((prev) => ({ ...prev, aggregateSummary: checked }))
                      }
                    />
                  </div>

                  {/* Quiet hours */}
                  <div className="space-y-2 rounded-lg border border-subtle bg-sunken p-3">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <label
                          htmlFor="fork-monitor-quiet-hours"
                          className="block text-label font-medium text-foreground"
                        >
                          {t('forkMonitor.quiet-hours-label')}
                        </label>
                        <p className="text-caption text-tertiary">
                          {t('forkMonitor.quiet-hours-desc')}
                        </p>
                      </div>
                      <Switch
                        id="fork-monitor-quiet-hours"
                        checked={draft.quietHours.enabled}
                        disabled={subControlsDisabled}
                        onCheckedChange={(checked) =>
                          setDraft((prev) => ({
                            ...prev,
                            quietHours: { ...prev.quietHours, enabled: checked },
                          }))
                        }
                      />
                    </div>

                    {draft.quietHours.enabled && (
                      <div className="flex items-center gap-3 pt-1">
                        <div className="flex-1 space-y-1">
                          <label
                            htmlFor="fork-monitor-quiet-start"
                            className="block text-caption text-secondary"
                          >
                            {t('forkMonitor.quiet-start')}
                          </label>
                          <Input
                            id="fork-monitor-quiet-start"
                            type="time"
                            disabled={subControlsDisabled}
                            value={draft.quietHours.start}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                quietHours: { ...prev.quietHours, start: e.target.value },
                              }))
                            }
                            className="tabular-nums"
                          />
                        </div>
                        <div className="flex-1 space-y-1">
                          <label
                            htmlFor="fork-monitor-quiet-end"
                            className="block text-caption text-secondary"
                          >
                            {t('forkMonitor.quiet-end')}
                          </label>
                          <Input
                            id="fork-monitor-quiet-end"
                            type="time"
                            disabled={subControlsDisabled}
                            value={draft.quietHours.end}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                quietHours: { ...prev.quietHours, end: e.target.value },
                              }))
                            }
                            className="tabular-nums"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Last summary */}
          {lastSummary && (
            <div className="rounded-lg border border-subtle bg-sunken px-3 py-2.5 text-label-sm space-y-1">
              <div className="flex items-center gap-1.5 text-secondary">
                <Clock className="size-3.5 text-tertiary" aria-hidden="true" />
                <span>
                  {lastCheckedDate
                    ? t('forkMonitor.last-checked-summary', {
                        time: formatDistanceToNow(lastCheckedDate, {
                          addSuffix: true,
                          locale: getDateFnsLocale(language),
                        }),
                      })
                    : t('forkMonitor.last-checked-unknown')}
                </span>
              </div>
              <p className="text-caption text-tertiary tabular-nums">
                {t('forkMonitor.last-summary-counts', {
                  checked: lastSummary.checkedCount,
                  behind: lastSummary.behindCount,
                  diverged: lastSummary.divergedCount,
                  failed: lastSummary.failedCount,
                })}
              </p>
              {lastSummary.rateLimited && (
                <div className="flex items-center gap-1.5 text-warning text-caption">
                  <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('forkMonitor.rate-limited-notice')}</span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-3">
            <Button
              type="button"
              variant="outline"
              disabled={isMonitoringNow || isSaving}
              onClick={() => void handleRunNow()}
              className="gap-1.5"
            >
              {isMonitoringNow ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="size-3.5" aria-hidden="true" />
              )}
              <span>
                {isMonitoringNow
                  ? t('forkMonitor.running-now')
                  : hasUnsavedChanges
                    ? t('forkMonitor.save-and-run-now')
                    : t('forkMonitor.run-now')}
              </span>
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={isSaving}
                onClick={() => void requestClose()}
              >
                {t('common:githubStatus.cancel')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={isSaving}
                onClick={() => void handleSave()}
                className="gap-1.5"
              >
                {isSaving && <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />}
                <span>{isSaving ? t('forkMonitor.saving') : t('forkMonitor.save')}</span>
              </Button>
            </div>
          </div>
          {isCloudSyncOpen && (
            <ForkCloudSyncModal
              isOpen={isCloudSyncOpen}
              onClose={() => setIsCloudSyncOpen(false)}
              initialMode="batch"
            />
          )}
        </div>
      )}
    </Modal>
  );
};

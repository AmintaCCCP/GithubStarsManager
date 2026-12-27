import React, { useEffect, useState } from 'react';
import { Clock, LoaderCircle, Play, ShieldCheck, TriangleAlert } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import type {
  ForkMonitorConfig,
  ForkMonitorIntervalMinutes,
  ForkMonitorSummary,
} from '../../../types';
import type { AppLanguage } from '../../../i18n/languages';
import { getDateFnsLocale, parseValidDate } from '../../../i18n/format';
import { useT } from '../../../i18n/useT';
import { Modal } from '../../../components/Modal';
import { Button } from '../../../components/ui/button';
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
  isMonitoringNow: boolean;
  language: AppLanguage;
  onSave: (config: ForkMonitorConfig) => Promise<void> | void;
  onRunNow: () => Promise<unknown> | void;
}

const INTERVAL_OPTIONS: readonly ForkMonitorIntervalMinutes[] = [30, 60, 180, 360];

export const ForkMonitorSettingsModal: React.FC<ForkMonitorSettingsModalProps> = ({
  isOpen,
  onClose,
  config,
  lastSummary,
  isMonitoringNow,
  language,
  onSave,
  onRunNow,
}) => {
  const t = useT('services');
  const [draft, setDraft] = useState<ForkMonitorConfig>(config);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setDraft({
        ...config,
        quietHours: { ...config.quietHours },
      });
    }
  }, [isOpen, config]);

  const lastCheckedDate = parseValidDate(lastSummary?.checkedAt);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(draft);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t('forkMonitor.modal-title')}>
      <div className="space-y-4">
        <div className="flex items-start gap-2 rounded-lg border border-subtle bg-sunken px-3 py-2.5 text-label-sm text-secondary">
          <ShieldCheck className="size-4 mt-0.5 shrink-0 text-status-green" aria-hidden="true" />
          <span>{t('forkMonitor.readonly-notice')}</span>
        </div>

        <div className="space-y-3">
          {/* Enable scheduled monitoring */}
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
              onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
            />
          </div>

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
              onValueChange={(value) =>
                setDraft((prev) => ({
                  ...prev,
                  intervalMinutes: Number(value) as ForkMonitorIntervalMinutes,
                }))
              }
            >
              <SelectTrigger
                aria-labelledby="fork-monitor-interval-label"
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

          {/* Desktop notification */}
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
              onCheckedChange={(checked) =>
                setDraft((prev) => ({ ...prev, desktopNotificationEnabled: checked }))
              }
            />
          </div>

          {/* Aggregate summary */}
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <label
                htmlFor="fork-monitor-aggregate"
                className="block text-label font-medium text-foreground"
              >
                {t('forkMonitor.aggregate-label')}
              </label>
              <p className="text-caption text-tertiary">{t('forkMonitor.aggregate-desc')}</p>
            </div>
            <Switch
              id="fork-monitor-aggregate"
              checked={draft.aggregateSummary}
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
                <p className="text-caption text-tertiary">{t('forkMonitor.quiet-hours-desc')}</p>
              </div>
              <Switch
                id="fork-monitor-quiet-hours"
                checked={draft.quietHours.enabled}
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
            disabled={isMonitoringNow}
            onClick={() => void onRunNow()}
            className="gap-1.5"
          >
            {isMonitoringNow ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="size-3.5" aria-hidden="true" />
            )}
            <span>{isMonitoringNow ? t('forkMonitor.running-now') : t('forkMonitor.run-now')}</span>
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common:githubStatus.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={isSaving}
              onClick={() => void handleSave()}
            >
              {t('forkMonitor.save')}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

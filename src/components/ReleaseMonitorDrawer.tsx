import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Clock,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  TriangleAlert,
  Webhook,
  X,
} from 'lucide-react';
import { useT } from '../i18n/useT';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Switch } from './ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { useDialog } from '../hooks/useDialog';
import { redactSensitiveUrl } from '../services/releaseMonitorStorage';
import { WEBHOOK_TEMPLATE_OPTIONS } from '../services/releaseWebhookService';
import {
  classifyWebhookError,
  getWebhookErrorSummaryKey,
  getWebhookValidationErrorKey,
  hasWebhookChannelErrors,
  validateWebhookChannelConfig,
  validateWebhookChannels,
  type WebhookChannelValidationErrors,
} from '../features/releases/application/releaseWebhookValidation';
import { sanitizePeriodicDigestConfig } from '../features/releases/application/periodicReleaseDigest';
import {
  DEFAULT_PERIODIC_DIGEST_CONFIG,
  type PeriodicDigestCadence,
  type PeriodicDigestConfig,
  type QuietHoursWebhookPolicy,
  type ReleaseMonitorConfig,
  type WebhookChannelConfig,
  type WebhookDeliveryFailure,
  type WebhookTemplateType,
} from '../types/releaseMonitor';

interface WebhookTestFeedback {
  ok: boolean;
  statusCode?: number;
  message: string;
}

export interface ReleaseMonitorDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  config: ReleaseMonitorConfig;
  failedDeliveries: WebhookDeliveryFailure[];
  onSaveConfig: (config: ReleaseMonitorConfig) => void;
  onTestWebhook: (channel: WebhookChannelConfig) => Promise<WebhookTestFeedback>;
  onResendFailedWebhook: (failure: WebhookDeliveryFailure) => Promise<boolean>;
  onDismissFailedWebhook: (failureId: string) => void;
  onRunNow: () => Promise<void>;
  onGenerateDigestNow?: (periodicDigest: PeriodicDigestConfig) => Promise<void>;
  isGeneratingDigest?: boolean;
  isRefreshing: boolean;
}

const INTERVAL_OPTIONS = [15, 30, 60, 180] as const;
const WEEKDAY_OPTIONS = [1, 2, 3, 4, 5, 6, 0] as const;

const createEmptyWebhook = (): WebhookChannelConfig => ({
  id: `wh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
  name: '',
  enabled: true,
  template: 'generic',
  url: '',
  method: 'POST',
  headers: {},
  bodyTemplate: '',
});

const serializeHeaders = (headers?: Record<string, string>): string => {
  if (!headers || Object.keys(headers).length === 0) return '';
  return Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
};

const parseHeadersText = (raw: string): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) {
      result[key] = value;
    }
  }
  return result;
};

const formatFailureTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
};

const buildMonitorConfigSnapshot = (
  cfg: ReleaseMonitorConfig,
  headersMap: Record<string, string>,
): string =>
  JSON.stringify({
    enabled: cfg.enabled,
    intervalMinutes: cfg.intervalMinutes,
    desktopNotificationEnabled: cfg.desktopNotificationEnabled,
    aggregateSummary: cfg.aggregateSummary,
    quietHours: cfg.quietHours,
    periodicDigest: sanitizePeriodicDigestConfig(
      cfg.periodicDigest ?? DEFAULT_PERIODIC_DIGEST_CONFIG,
    ),
    webhooks: cfg.webhooks.map((ch) => ({
      id: ch.id,
      name: ch.name,
      enabled: ch.enabled,
      template: ch.template,
      url: ch.url,
      method: ch.method,
      chatId: ch.chatId,
      bodyTemplate: ch.bodyTemplate,
      headersText: headersMap[ch.id] ?? serializeHeaders(ch.headers),
    })),
  });

export const ReleaseMonitorDrawer: React.FC<ReleaseMonitorDrawerProps> = ({
  isOpen,
  onClose,
  config,
  failedDeliveries,
  onSaveConfig,
  onTestWebhook,
  onResendFailedWebhook,
  onDismissFailedWebhook,
  onRunNow,
  onGenerateDigestNow,
  isGeneratingDigest = false,
  isRefreshing,
}) => {
  const t = useT('releases');
  const { confirm } = useDialog();
  const [draft, setDraft] = useState<ReleaseMonitorConfig>(config);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
  const [headersDraftMap, setHeadersDraftMap] = useState<Record<string, string>>({});
  const [validationErrors, setValidationErrors] = useState<
    Record<string, WebhookChannelValidationErrors>
  >({});
  const [expandedTestDetails, setExpandedTestDetails] = useState<Record<string, boolean>>({});
  const [expandedFailureDetails, setExpandedFailureDetails] = useState<Record<string, boolean>>({});
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [pendingFocusTarget, setPendingFocusTarget] = useState<{
    channelId: string;
    field: 'url' | 'chatId';
  } | null>(null);
  const urlInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const chatIdInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const wasOpenRef = useRef(false);
  const baselineSnapshotRef = useRef('');

  const getPeriodicDigest = (cfg: ReleaseMonitorConfig): PeriodicDigestConfig =>
    sanitizePeriodicDigestConfig(cfg.periodicDigest ?? DEFAULT_PERIODIC_DIGEST_CONFIG);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    const nextDraft: ReleaseMonitorConfig = {
      ...config,
      quietHours: { ...config.quietHours },
      periodicDigest: sanitizePeriodicDigestConfig(config.periodicDigest),
      webhooks: config.webhooks.map((ch) => ({ ...ch, headers: { ...(ch.headers ?? {}) } })),
    };
    const nextHeaders: Record<string, string> = {};
    for (const ch of config.webhooks) {
      nextHeaders[ch.id] = serializeHeaders(ch.headers);
    }
    setDraft(nextDraft);
    setHeadersDraftMap(nextHeaders);
    setEditingChannelId(null);
    setValidationErrors({});
    setExpandedTestDetails({});
    setExpandedFailureDetails({});
    setPendingFocusTarget(null);
    baselineSnapshotRef.current = buildMonitorConfigSnapshot(nextDraft, nextHeaders);
  }, [isOpen, config]);

  useEffect(() => {
    if (!pendingFocusTarget) return;
    if (editingChannelId !== pendingFocusTarget.channelId) return;
    const targetInput =
      pendingFocusTarget.field === 'url'
        ? urlInputRefs.current[pendingFocusTarget.channelId]
        : chatIdInputRefs.current[pendingFocusTarget.channelId];
    if (targetInput) {
      targetInput.focus();
      setPendingFocusTarget(null);
    }
  }, [editingChannelId, pendingFocusTarget]);

  const isBusy = Boolean(testingChannelId || resendingId);
  const isDirty =
    buildMonitorConfigSnapshot(draft, headersDraftMap) !== baselineSnapshotRef.current;
  const periodicDigest = getPeriodicDigest(draft);

  const updatePeriodicDigest = (patch: Partial<PeriodicDigestConfig>) => {
    setDraft((prev) => ({
      ...prev,
      periodicDigest: {
        ...getPeriodicDigest(prev),
        ...patch,
      },
    }));
  };

  const handleRequestClose = async () => {
    if (isBusy) return;
    if (isDirty) {
      const discard = await confirm(
        t('app:modal.unsaved-changes-title'),
        t('app:modal.unsaved-changes-message'),
        {
          type: 'warning',
          confirmText: t('app:modal.discard-changes'),
        },
      );
      if (!discard) return;
    }
    onClose();
  };

  const clearChannelFieldError = (channelId: string, field?: 'url' | 'chatId') => {
    setValidationErrors((prev) => {
      const existing = prev[channelId];
      if (!existing) return prev;
      if (!field) {
        const next = { ...prev };
        delete next[channelId];
        return next;
      }
      if (!existing[field]) return prev;
      const updated: WebhookChannelValidationErrors = { ...existing };
      delete updated[field];
      const next = { ...prev };
      if (hasWebhookChannelErrors(updated)) {
        next[channelId] = updated;
      } else {
        delete next[channelId];
      }
      return next;
    });
  };

  const focusFirstInvalidField = (channelId: string, errors: WebhookChannelValidationErrors) => {
    const field: 'url' | 'chatId' = errors.url ? 'url' : 'chatId';
    setEditingChannelId(channelId);
    setPendingFocusTarget({ channelId, field });
  };

  const handleAddWebhook = () => {
    const nextChannel = createEmptyWebhook();
    setDraft((prev) => ({
      ...prev,
      webhooks: [...prev.webhooks, nextChannel],
    }));
    setHeadersDraftMap((prev) => ({ ...prev, [nextChannel.id]: '' }));
    setEditingChannelId(nextChannel.id);
  };

  const handleUpdateChannel = (channelId: string, patch: Partial<WebhookChannelConfig>) => {
    setDraft((prev) => ({
      ...prev,
      webhooks: prev.webhooks.map((ch) => (ch.id === channelId ? { ...ch, ...patch } : ch)),
    }));
    if ('url' in patch) {
      clearChannelFieldError(channelId, 'url');
    }
    if ('chatId' in patch) {
      clearChannelFieldError(channelId, 'chatId');
    }
    if ('template' in patch && patch.template !== 'telegram') {
      clearChannelFieldError(channelId, 'chatId');
    }
    if ('enabled' in patch && patch.enabled === false) {
      clearChannelFieldError(channelId);
    }
  };

  const handleDeleteChannel = (channelId: string) => {
    setDraft((prev) => ({
      ...prev,
      webhooks: prev.webhooks.filter((ch) => ch.id !== channelId),
    }));
    clearChannelFieldError(channelId);
    if (editingChannelId === channelId) {
      setEditingChannelId(null);
    }
  };

  const handleTestChannel = async (channel: WebhookChannelConfig) => {
    const channelErrors = validateWebhookChannelConfig(channel, { requireEnabled: false });
    if (hasWebhookChannelErrors(channelErrors)) {
      setValidationErrors((prev) => ({ ...prev, [channel.id]: channelErrors }));
      focusFirstInvalidField(channel.id, channelErrors);
      return;
    }
    clearChannelFieldError(channel.id);

    setTestingChannelId(channel.id);
    try {
      const prepared: WebhookChannelConfig = {
        ...channel,
        url: channel.url.trim(),
        chatId: channel.chatId?.trim(),
        headers: parseHeadersText(headersDraftMap[channel.id] ?? serializeHeaders(channel.headers)),
      };
      const result = await onTestWebhook(prepared);
      handleUpdateChannel(channel.id, {
        lastTestStatus: result.ok ? 'ok' : 'error',
        lastTestCode: result.statusCode,
        lastTestMessage: result.message,
        lastTestedAt: new Date().toISOString(),
      });
    } finally {
      setTestingChannelId(null);
    }
  };

  const handleSave = () => {
    const errorMap = validateWebhookChannels(draft.webhooks);
    const firstInvalidChannel = draft.webhooks.find((ch) => errorMap[ch.id]);
    if (firstInvalidChannel) {
      setValidationErrors(errorMap);
      focusFirstInvalidField(firstInvalidChannel.id, errorMap[firstInvalidChannel.id]);
      return;
    }

    setValidationErrors({});
    const normalizedWebhooks = draft.webhooks.map((ch) => ({
      ...ch,
      name: ch.name.trim() || ch.template,
      url: ch.url.trim(),
      chatId: ch.chatId?.trim(),
      headers: parseHeadersText(headersDraftMap[ch.id] ?? serializeHeaders(ch.headers)),
    }));
    onSaveConfig({
      ...draft,
      periodicDigest: getPeriodicDigest(draft),
      webhooks: normalizedWebhooks,
    });
    onClose();
  };

  const handleResend = async (failure: WebhookDeliveryFailure) => {
    setResendingId(failure.id);
    try {
      await onResendFailedWebhook(failure);
    } finally {
      setResendingId(null);
    }
  };

  const formatWebhookErrorSummary = (message?: string, statusCode?: number) => {
    const classified = classifyWebhookError({ message, statusCode });
    return {
      summary: t(getWebhookErrorSummaryKey(classified.code), {
        statusCode: classified.statusCode ?? '',
      }),
      detail: classified.detail,
    };
  };

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && void handleRequestClose()}>
      <SheetContent
        side="right"
        closeLabel={t('releaseMonitor.close')}
        aria-describedby={undefined}
        className="flex w-[440px] max-w-[92vw] flex-col gap-0 border-l border-subtle bg-paper p-0"
      >
        <SheetHeader className="border-b border-subtle px-5 py-4 pr-12">
          <div className="flex items-center justify-between gap-2">
            <div>
              <SheetTitle className="text-base font-semibold text-foreground">
                {t('releaseMonitor.drawer-title')}
              </SheetTitle>
              <p className="mt-0.5 text-label-sm text-secondary">
                {t('releaseMonitor.drawer-subtitle')}
              </p>
            </div>
          </div>
        </SheetHeader>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Section 1: Scheduled Polling */}
          <section className="space-y-3 rounded-lg border border-subtle bg-raised p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="size-4 text-accent-text" aria-hidden="true" />
                <h3 className="text-label font-semibold text-foreground">
                  {t('releaseMonitor.polling-section')}
                </h3>
              </div>
              <Switch
                checked={draft.enabled}
                onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, enabled: checked }))}
                aria-label={t('releaseMonitor.enable-polling')}
              />
            </div>

            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between gap-3">
                <span className="text-label-sm text-secondary">
                  {t('releaseMonitor.polling-interval')}
                </span>
                <Select
                  value={String(draft.intervalMinutes)}
                  onValueChange={(value) =>
                    setDraft((prev) => ({ ...prev, intervalMinutes: Number(value) }))
                  }
                >
                  <SelectTrigger
                    aria-label={t('releaseMonitor.polling-interval')}
                    className="h-control w-36 text-label-sm"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTERVAL_OPTIONS.map((minutes) => (
                      <SelectItem key={minutes} value={String(minutes)}>
                        {t('releaseMonitor.interval-minutes', { minutes })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-label-sm text-secondary">
                    {t('releaseMonitor.quiet-hours')}
                  </div>
                  <div className="text-caption text-tertiary">
                    {t('releaseMonitor.quiet-hours-hint')}
                  </div>
                </div>
                <Switch
                  checked={draft.quietHours.enabled}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({
                      ...prev,
                      quietHours: { ...prev.quietHours, enabled: checked },
                    }))
                  }
                  aria-label={t('releaseMonitor.quiet-hours')}
                />
              </div>

              {draft.quietHours.enabled && (
                <div className="space-y-2 rounded-md border border-subtle bg-sunken p-3">
                  <div className="flex items-center gap-2">
                    <Input
                      type="time"
                      value={draft.quietHours.start}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          quietHours: { ...prev.quietHours, start: e.target.value },
                        }))
                      }
                      aria-label={t('releaseMonitor.quiet-hours-start')}
                      className="h-control flex-1 text-label-sm tabular-nums"
                    />
                    <span className="text-label-sm text-tertiary">–</span>
                    <Input
                      type="time"
                      value={draft.quietHours.end}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          quietHours: { ...prev.quietHours, end: e.target.value },
                        }))
                      }
                      aria-label={t('releaseMonitor.quiet-hours-end')}
                      className="h-control flex-1 text-label-sm tabular-nums"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-caption text-secondary">
                      {t('releaseMonitor.quiet-hours-policy')}
                    </span>
                    <Select
                      value={draft.quietHours.webhookPolicy}
                      onValueChange={(value) =>
                        setDraft((prev) => ({
                          ...prev,
                          quietHours: {
                            ...prev.quietHours,
                            webhookPolicy: value as QuietHoursWebhookPolicy,
                          },
                        }))
                      }
                    >
                      <SelectTrigger
                        aria-label={t('releaseMonitor.quiet-hours-policy')}
                        className="h-7 w-40 text-caption"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="skip">
                          {t('releaseMonitor.quiet-policy-skip')}
                        </SelectItem>
                        <SelectItem value="digest_after">
                          {t('releaseMonitor.quiet-policy-digest')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <span className="text-caption text-tertiary">{t('releaseMonitor.etag-hint')}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isRefreshing}
                  onClick={() => void onRunNow()}
                  className="gap-1.5"
                >
                  <RefreshCw className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  {t('releaseMonitor.run-now')}
                </Button>
              </div>
            </div>
          </section>

          {/* Section 2: Desktop Notifications & Aggregation */}
          <section className="space-y-3 rounded-lg border border-subtle bg-raised p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="size-4 text-accent-text" aria-hidden="true" />
                <h3 className="text-label font-semibold text-foreground">
                  {t('releaseMonitor.desktop-notification-section')}
                </h3>
              </div>
              <Switch
                checked={draft.desktopNotificationEnabled}
                onCheckedChange={(checked) =>
                  setDraft((prev) => ({ ...prev, desktopNotificationEnabled: checked }))
                }
                aria-label={t('releaseMonitor.desktop-notification-section')}
              />
            </div>
            <p className="text-caption text-tertiary">
              {t('releaseMonitor.desktop-notification-hint')}
            </p>
            <div className="flex items-center justify-between gap-3 border-t border-subtle pt-2.5">
              <div>
                <div className="text-label-sm text-secondary">
                  {t('releaseMonitor.aggregate-summary')}
                </div>
                <div className="text-caption text-tertiary">
                  {t('releaseMonitor.aggregate-summary-hint')}
                </div>
              </div>
              <Switch
                checked={draft.aggregateSummary}
                onCheckedChange={(checked) =>
                  setDraft((prev) => ({ ...prev, aggregateSummary: checked }))
                }
                aria-label={t('releaseMonitor.aggregate-summary')}
              />
            </div>
          </section>

          {/* Section 2.5: Periodic AI Digest */}
          <section className="space-y-3 rounded-lg border border-subtle bg-raised p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-accent-text" aria-hidden="true" />
                <h3 className="text-label font-semibold text-foreground">
                  {t('periodicDigest.settings-section')}
                </h3>
              </div>
              <Switch
                checked={periodicDigest.enabled}
                onCheckedChange={(checked) => updatePeriodicDigest({ enabled: checked })}
                aria-label={t('periodicDigest.enable-schedule')}
              />
            </div>
            <p className="text-caption text-tertiary">{t('periodicDigest.settings-hint')}</p>

            <div className="space-y-2.5 border-t border-subtle pt-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-label-sm text-secondary">
                  {t('periodicDigest.cadence-label')}
                </span>
                <Select
                  value={periodicDigest.cadence}
                  onValueChange={(value) =>
                    updatePeriodicDigest({ cadence: value as PeriodicDigestCadence })
                  }
                >
                  <SelectTrigger
                    aria-label={t('periodicDigest.cadence-label')}
                    className="h-control w-36 text-label-sm"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">{t('periodicDigest.cadence-daily')}</SelectItem>
                    <SelectItem value="weekly">{t('periodicDigest.cadence-weekly')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {periodicDigest.cadence === 'weekly' && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-label-sm text-secondary">
                    {t('periodicDigest.weekday-label')}
                  </span>
                  <Select
                    value={String(periodicDigest.weekday)}
                    onValueChange={(value) => updatePeriodicDigest({ weekday: Number(value) })}
                  >
                    <SelectTrigger
                      aria-label={t('periodicDigest.weekday-label')}
                      className="h-control w-36 text-label-sm"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WEEKDAY_OPTIONS.map((day) => (
                        <SelectItem key={day} value={String(day)}>
                          {t(`periodicDigest.weekday-${day}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="flex items-center justify-between gap-3">
                <span className="text-label-sm text-secondary">
                  {t('periodicDigest.time-label')}
                </span>
                <Input
                  type="time"
                  value={periodicDigest.time}
                  onChange={(e) => updatePeriodicDigest({ time: e.target.value })}
                  aria-label={t('periodicDigest.time-label')}
                  className="h-control w-36 text-label-sm tabular-nums"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-label-sm text-secondary">
                  {t('periodicDigest.unread-only-label')}
                </span>
                <Switch
                  checked={periodicDigest.includeUnreadOnly}
                  onCheckedChange={(checked) =>
                    updatePeriodicDigest({ includeUnreadOnly: checked })
                  }
                  aria-label={t('periodicDigest.unread-only-label')}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-label-sm text-secondary">
                  {t('periodicDigest.deliver-webhooks-label')}
                </span>
                <Switch
                  checked={periodicDigest.deliverToWebhooks}
                  onCheckedChange={(checked) =>
                    updatePeriodicDigest({ deliverToWebhooks: checked })
                  }
                  aria-label={t('periodicDigest.deliver-webhooks-label')}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-label-sm text-secondary">
                  {t('periodicDigest.deliver-desktop-label')}
                </span>
                <Switch
                  checked={periodicDigest.deliverDesktopNotification}
                  onCheckedChange={(checked) =>
                    updatePeriodicDigest({ deliverDesktopNotification: checked })
                  }
                  aria-label={t('periodicDigest.deliver-desktop-label')}
                />
              </div>

              {onGenerateDigestNow && (
                <div className="flex items-center justify-end pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isGeneratingDigest}
                    onClick={() => void onGenerateDigestNow(periodicDigest)}
                    className="gap-1.5"
                  >
                    <Sparkles className={`size-3.5 ${isGeneratingDigest ? 'animate-pulse' : ''}`} />
                    {isGeneratingDigest
                      ? t('periodicDigest.generating')
                      : t('periodicDigest.generate-now')}
                  </Button>
                </div>
              )}
            </div>
          </section>

          {/* Section 3: Webhook Channels */}
          <section className="space-y-3 rounded-lg border border-subtle bg-raised p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Webhook className="size-4 text-accent-text" aria-hidden="true" />
                <h3 className="text-label font-semibold text-foreground">
                  {t('releaseMonitor.webhooks-section')}
                </h3>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddWebhook}
                className="gap-1"
              >
                <Plus className="size-3.5" />
                {t('releaseMonitor.add-webhook')}
              </Button>
            </div>
            <p className="text-caption text-tertiary">
              {t('releaseMonitor.local-first-webhook-hint')}
            </p>

            {draft.webhooks.length === 0 ? (
              <div className="rounded-md border border-dashed border-subtle bg-sunken px-3 py-4 text-center text-label-sm text-tertiary">
                {t('releaseMonitor.no-webhooks')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {draft.webhooks.map((channel) => {
                  const isEditing = editingChannelId === channel.id;
                  const channelErrors = validationErrors[channel.id];
                  const templateMeta =
                    WEBHOOK_TEMPLATE_OPTIONS.find((item) => item.type === channel.template) ??
                    WEBHOOK_TEMPLATE_OPTIONS[0];
                  const testErrorInfo =
                    channel.lastTestStatus === 'error'
                      ? formatWebhookErrorSummary(channel.lastTestMessage, channel.lastTestCode)
                      : null;
                  const isTestDetailExpanded = Boolean(expandedTestDetails[channel.id]);

                  return (
                    <div
                      key={channel.id}
                      className="rounded-md border border-subtle bg-sunken p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-label-sm font-medium text-foreground">
                              {channel.name || t(templateMeta.labelKey)}
                            </span>
                            <span className="rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption text-secondary">
                              {t(templateMeta.labelKey)}
                            </span>
                            {channel.lastTestStatus === 'ok' && (
                              <span
                                className="inline-flex items-center gap-0.5 text-caption text-success"
                                title={channel.lastTestMessage}
                              >
                                <CircleCheck className="size-3" />
                                {channel.lastTestCode ?? 'OK'}
                              </span>
                            )}
                          </div>
                          {channel.url && !isEditing && (
                            <div className="truncate font-mono text-caption text-tertiary">
                              {redactSensitiveUrl(channel.url)}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Switch
                            checked={channel.enabled}
                            onCheckedChange={(checked) =>
                              handleUpdateChannel(channel.id, { enabled: checked })
                            }
                            aria-label={t('releaseMonitor.toggle-webhook')}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditingChannelId(isEditing ? null : channel.id)}
                            className="h-7 px-2 text-caption"
                          >
                            {isEditing ? t('releaseMonitor.collapse') : t('releaseMonitor.edit')}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            disabled={testingChannelId === channel.id}
                            onClick={() => void handleTestChannel(channel)}
                            title={t('releaseMonitor.test-webhook')}
                            aria-label={t('releaseMonitor.test-webhook')}
                          >
                            {testingChannelId === channel.id ? (
                              <RefreshCw className="size-3.5 animate-spin" />
                            ) : (
                              <Send className="size-3.5" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => handleDeleteChannel(channel.id)}
                            className="text-tertiary hover:text-destructive"
                            title={t('releaseMonitor.delete-webhook')}
                            aria-label={t('releaseMonitor.delete-webhook')}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </div>

                      {/* Inline Test Error Banner (visible without hover, keyboard expandable) */}
                      {testErrorInfo && (
                        <div className="space-y-1.5">
                          <div
                            role="alert"
                            className="flex items-start justify-between gap-2 rounded-md border border-destructive/35 bg-destructive-tint/50 px-2.5 py-2 text-caption text-destructive"
                          >
                            <div className="flex min-w-0 items-start gap-1.5">
                              <CircleAlert
                                className="mt-0.5 size-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span className="leading-snug">{testErrorInfo.summary}</span>
                            </div>
                            {testErrorInfo.detail && (
                              <button
                                type="button"
                                aria-expanded={isTestDetailExpanded}
                                onClick={() =>
                                  setExpandedTestDetails((prev) => ({
                                    ...prev,
                                    [channel.id]: !prev[channel.id],
                                  }))
                                }
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-xs font-medium text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <span>
                                  {isTestDetailExpanded
                                    ? t('releaseMonitor.hide-error-details')
                                    : t('releaseMonitor.show-error-details')}
                                </span>
                                {isTestDetailExpanded ? (
                                  <ChevronUp className="size-3" aria-hidden="true" />
                                ) : (
                                  <ChevronDown className="size-3" aria-hidden="true" />
                                )}
                              </button>
                            )}
                          </div>
                          {isTestDetailExpanded && testErrorInfo.detail && (
                            <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-destructive/25 bg-paper px-2.5 py-2 font-mono text-caption text-destructive">
                              {testErrorInfo.detail}
                            </pre>
                          )}
                        </div>
                      )}

                      {isEditing && (
                        <div className="space-y-2.5 border-t border-subtle pt-2.5">
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <label className="text-caption text-secondary">
                                {t('releaseMonitor.webhook-name')}
                              </label>
                              <Input
                                value={channel.name}
                                aria-label={t('releaseMonitor.webhook-name')}
                                onChange={(e) =>
                                  handleUpdateChannel(channel.id, { name: e.target.value })
                                }
                                placeholder={t(templateMeta.labelKey)}
                                className="h-control text-label-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-caption text-secondary">
                                {t('releaseMonitor.webhook-template')}
                              </label>
                              <Select
                                value={channel.template}
                                onValueChange={(value) =>
                                  handleUpdateChannel(channel.id, {
                                    template: value as WebhookTemplateType,
                                  })
                                }
                              >
                                <SelectTrigger
                                  aria-label={t('releaseMonitor.webhook-template')}
                                  className="h-control text-label-sm"
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {WEBHOOK_TEMPLATE_OPTIONS.map((tpl) => (
                                    <SelectItem key={tpl.type} value={tpl.type}>
                                      {t(tpl.labelKey)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          </div>

                          <div className="space-y-1">
                            <label className="text-caption text-secondary">
                              {t('releaseMonitor.webhook-url')}
                            </label>
                            <Input
                              ref={(el) => {
                                urlInputRefs.current[channel.id] = el;
                              }}
                              value={channel.url}
                              aria-label={t('releaseMonitor.webhook-url')}
                              aria-invalid={Boolean(channelErrors?.url)}
                              onChange={(e) =>
                                handleUpdateChannel(channel.id, { url: e.target.value })
                              }
                              placeholder={templateMeta.placeholderUrl}
                              className={`h-control font-mono text-label-sm ${
                                channelErrors?.url
                                  ? 'border-destructive bg-destructive-tint/20 focus-visible:ring-destructive/30'
                                  : ''
                              }`}
                            />
                            {channelErrors?.url && (
                              <p
                                role="alert"
                                className="flex items-center gap-1 text-caption text-destructive"
                              >
                                <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
                                <span>{t(getWebhookValidationErrorKey(channelErrors.url))}</span>
                              </p>
                            )}
                          </div>

                          {channel.template === 'telegram' && (
                            <div className="space-y-1">
                              <label className="text-caption text-secondary">
                                {t('releaseMonitor.telegram-chat-id')}
                              </label>
                              <Input
                                ref={(el) => {
                                  chatIdInputRefs.current[channel.id] = el;
                                }}
                                value={channel.chatId ?? ''}
                                aria-label={t('releaseMonitor.telegram-chat-id')}
                                aria-invalid={Boolean(channelErrors?.chatId)}
                                onChange={(e) =>
                                  handleUpdateChannel(channel.id, { chatId: e.target.value })
                                }
                                placeholder="-1001234567890"
                                className={`h-control font-mono text-label-sm ${
                                  channelErrors?.chatId
                                    ? 'border-destructive bg-destructive-tint/20 focus-visible:ring-destructive/30'
                                    : ''
                                }`}
                              />
                              {channelErrors?.chatId && (
                                <p
                                  role="alert"
                                  className="flex items-center gap-1 text-caption text-destructive"
                                >
                                  <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
                                  <span>
                                    {t(getWebhookValidationErrorKey(channelErrors.chatId))}
                                  </span>
                                </p>
                              )}
                            </div>
                          )}

                          <div className="space-y-1">
                            <label className="text-caption text-secondary">
                              {t('releaseMonitor.custom-headers')}
                            </label>
                            <Textarea
                              rows={2}
                              aria-label={t('releaseMonitor.custom-headers')}
                              value={headersDraftMap[channel.id] ?? ''}
                              onChange={(e) =>
                                setHeadersDraftMap((prev) => ({
                                  ...prev,
                                  [channel.id]: e.target.value,
                                }))
                              }
                              placeholder="Authorization: Bearer your-token"
                              className="font-mono text-caption"
                            />
                          </div>

                          <div className="space-y-1">
                            <label className="text-caption text-secondary">
                              {t('releaseMonitor.custom-body-template')}
                            </label>
                            <Textarea
                              rows={3}
                              aria-label={t('releaseMonitor.custom-body-template')}
                              value={channel.bodyTemplate ?? ''}
                              onChange={(e) =>
                                handleUpdateChannel(channel.id, {
                                  bodyTemplate: e.target.value,
                                })
                              }
                              placeholder='{"text":"{{repo}} {{tag}} - {{url}}"}'
                              className="font-mono text-caption"
                            />
                            <p className="text-caption text-tertiary">
                              {t('releaseMonitor.placeholders-hint')}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 4: Failed Deliveries */}
          {failedDeliveries.length > 0 && (
            <section className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive-tint/30 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <CircleAlert className="size-4 text-destructive" aria-hidden="true" />
                  <h3 className="text-label font-semibold text-destructive">
                    {t('releaseMonitor.failed-deliveries', { count: failedDeliveries.length })}
                  </h3>
                </div>
                <span className="rounded-xs bg-destructive-tint px-1.5 py-0.5 text-caption font-medium text-destructive">
                  {t('releaseMonitor.action-required')}
                </span>
              </div>
              <div className="space-y-2">
                {failedDeliveries.slice(0, 10).map((failure) => {
                  const errorInfo = formatWebhookErrorSummary(failure.error, failure.statusCode);
                  const isDetailOpen = Boolean(expandedFailureDetails[failure.id]);
                  const timeText = formatFailureTime(failure.failedAt);

                  return (
                    <div
                      key={failure.id}
                      className="space-y-2 rounded-md border border-subtle bg-paper p-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="truncate text-label-sm font-medium text-foreground">
                            {failure.channelName} · {failure.repoFullName} {failure.tagName}
                          </div>
                          <div className="text-caption leading-snug text-destructive">
                            {errorInfo.summary}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={resendingId === failure.id}
                            onClick={() => void handleResend(failure)}
                            className="h-7 px-2 text-caption"
                          >
                            {t('releaseMonitor.resend')}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => onDismissFailedWebhook(failure.id)}
                            aria-label={t('releaseMonitor.dismiss')}
                          >
                            <X className="size-3.5" />
                          </Button>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        {errorInfo.detail ? (
                          <button
                            type="button"
                            aria-expanded={isDetailOpen}
                            onClick={() =>
                              setExpandedFailureDetails((prev) => ({
                                ...prev,
                                [failure.id]: !prev[failure.id],
                              }))
                            }
                            className="inline-flex items-center gap-0.5 rounded-xs text-caption text-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span>
                              {isDetailOpen
                                ? t('releaseMonitor.hide-error-details')
                                : t('releaseMonitor.show-error-details')}
                            </span>
                            {isDetailOpen ? (
                              <ChevronUp className="size-3" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="size-3" aria-hidden="true" />
                            )}
                          </button>
                        ) : (
                          <span />
                        )}
                        {timeText && (
                          <span className="font-mono text-caption text-tertiary tabular-nums">
                            {timeText}
                          </span>
                        )}
                      </div>

                      {isDetailOpen && errorInfo.detail && (
                        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-subtle bg-sunken px-2.5 py-2 font-mono text-caption text-secondary">
                          {errorInfo.detail}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-subtle bg-raised px-5 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={isBusy}
            onClick={() => void handleRequestClose()}
          >
            {t('releaseMonitor.cancel')}
          </Button>
          <Button type="button" variant="primary" disabled={isBusy} onClick={handleSave}>
            {t('releaseMonitor.save')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
};

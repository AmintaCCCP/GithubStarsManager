import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  Clock,
  Plus,
  RefreshCw,
  Send,
  Trash2,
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
import type {
  QuietHoursWebhookPolicy,
  ReleaseMonitorConfig,
  WebhookChannelConfig,
  WebhookDeliveryFailure,
  WebhookTemplateType,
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
  isRefreshing: boolean;
}

const INTERVAL_OPTIONS = [15, 30, 60, 180] as const;

const WEBHOOK_TEMPLATES: Array<{
  type: WebhookTemplateType;
  labelKey: string;
  placeholderUrl: string;
}> = [
  {
    type: 'generic',
    labelKey: 'releaseMonitor.template-generic',
    placeholderUrl: 'http://127.0.0.1:8080/webhook',
  },
  {
    type: 'bark',
    labelKey: 'releaseMonitor.template-bark',
    placeholderUrl: 'http://192.168.1.20:8080/push',
  },
  {
    type: 'ntfy',
    labelKey: 'releaseMonitor.template-ntfy',
    placeholderUrl: 'http://127.0.0.1:8090/github-releases',
  },
  {
    type: 'telegram',
    labelKey: 'releaseMonitor.template-telegram',
    placeholderUrl: 'https://api.telegram.org/bot<TOKEN>/sendMessage',
  },
  {
    type: 'wecom',
    labelKey: 'releaseMonitor.template-wecom',
    placeholderUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<KEY>',
  },
  {
    type: 'dingtalk',
    labelKey: 'releaseMonitor.template-dingtalk',
    placeholderUrl: 'https://oapi.dingtalk.com/robot/send?access_token=<TOKEN>',
  },
];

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
  isRefreshing,
}) => {
  const t = useT('releases');
  const { confirm } = useDialog();
  const [draft, setDraft] = useState<ReleaseMonitorConfig>(config);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
  const [headersDraftMap, setHeadersDraftMap] = useState<Record<string, string>>({});
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const baselineSnapshotRef = useRef('');

  const buildSnapshot = (cfg: ReleaseMonitorConfig, headersMap: Record<string, string>) =>
    JSON.stringify({
      enabled: cfg.enabled,
      intervalMinutes: cfg.intervalMinutes,
      desktopNotificationEnabled: cfg.desktopNotificationEnabled,
      aggregateSummary: cfg.aggregateSummary,
      quietHours: cfg.quietHours,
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
      webhooks: config.webhooks.map((ch) => ({ ...ch, headers: { ...(ch.headers ?? {}) } })),
    };
    const nextHeaders: Record<string, string> = {};
    for (const ch of config.webhooks) {
      nextHeaders[ch.id] = serializeHeaders(ch.headers);
    }
    setDraft(nextDraft);
    setHeadersDraftMap(nextHeaders);
    setEditingChannelId(null);
    baselineSnapshotRef.current = buildSnapshot(nextDraft, nextHeaders);
  }, [isOpen, config]);

  const isBusy = Boolean(testingChannelId || resendingId);
  const isDirty = buildSnapshot(draft, headersDraftMap) !== baselineSnapshotRef.current;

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
  };

  const handleDeleteChannel = (channelId: string) => {
    setDraft((prev) => ({
      ...prev,
      webhooks: prev.webhooks.filter((ch) => ch.id !== channelId),
    }));
    if (editingChannelId === channelId) {
      setEditingChannelId(null);
    }
  };

  const handleTestChannel = async (channel: WebhookChannelConfig) => {
    setTestingChannelId(channel.id);
    try {
      const prepared: WebhookChannelConfig = {
        ...channel,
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
    const normalizedWebhooks = draft.webhooks.map((ch) => ({
      ...ch,
      name: ch.name.trim() || ch.template,
      url: ch.url.trim(),
      headers: parseHeadersText(headersDraftMap[ch.id] ?? serializeHeaders(ch.headers)),
    }));
    onSaveConfig({
      ...draft,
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
                  const templateMeta =
                    WEBHOOK_TEMPLATES.find((item) => item.type === channel.template) ??
                    WEBHOOK_TEMPLATES[0];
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
                                <CheckCircle2 className="size-3" />
                                {channel.lastTestCode ?? 'OK'}
                              </span>
                            )}
                            {channel.lastTestStatus === 'error' && (
                              <span
                                className="inline-flex items-center gap-0.5 text-caption text-destructive"
                                title={channel.lastTestMessage}
                              >
                                <AlertCircle className="size-3" />
                                {channel.lastTestCode ?? 'ERR'}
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
                            disabled={testingChannelId === channel.id || !channel.url.trim()}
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
                                  {WEBHOOK_TEMPLATES.map((tpl) => (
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
                              value={channel.url}
                              aria-label={t('releaseMonitor.webhook-url')}
                              onChange={(e) =>
                                handleUpdateChannel(channel.id, { url: e.target.value })
                              }
                              placeholder={templateMeta.placeholderUrl}
                              className="h-control font-mono text-label-sm"
                            />
                          </div>

                          {channel.template === 'telegram' && (
                            <div className="space-y-1">
                              <label className="text-caption text-secondary">
                                {t('releaseMonitor.telegram-chat-id')}
                              </label>
                              <Input
                                value={channel.chatId ?? ''}
                                aria-label={t('releaseMonitor.telegram-chat-id')}
                                onChange={(e) =>
                                  handleUpdateChannel(channel.id, { chatId: e.target.value })
                                }
                                placeholder="-1001234567890"
                                className="h-control font-mono text-label-sm"
                              />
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
              <div className="flex items-center justify-between">
                <h3 className="text-label font-semibold text-destructive">
                  {t('releaseMonitor.failed-deliveries', { count: failedDeliveries.length })}
                </h3>
              </div>
              <div className="space-y-2">
                {failedDeliveries.slice(0, 10).map((failure) => (
                  <div
                    key={failure.id}
                    className="flex items-start justify-between gap-2 rounded-md border border-subtle bg-paper p-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate text-label-sm font-medium text-foreground">
                        {failure.channelName} · {failure.repoFullName} {failure.tagName}
                      </div>
                      <div className="truncate text-caption text-destructive">{failure.error}</div>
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
                ))}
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

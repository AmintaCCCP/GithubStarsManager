import type { Release } from '../types';
import type {
  PeriodicDigestCadence,
  QuietHoursConfig,
  WebhookChannelConfig,
  WebhookDeliveryFailure,
  WebhookTemplateType,
} from '../types/releaseMonitor';
import { logger } from './logger';
import { redactSensitiveUrl } from './releaseMonitorStorage';

export {
  classifyWebhookError,
  getWebhookErrorSummaryKey,
  getWebhookValidationErrorKey,
  hasWebhookChannelErrors,
  validateWebhookChannelConfig,
  validateWebhookChannels,
  type ClassifiedWebhookError,
  type WebhookChannelValidationErrors,
  type WebhookErrorCode,
  type WebhookValidationErrorCode,
} from '../features/releases/application/releaseWebhookValidation';

export interface PeriodicDigestWebhookInput {
  cadence: PeriodicDigestCadence;
  generatedAt: string;
  markdown: string;
  stats: {
    totalReleases: number;
    repoCount: number;
    securityFixCount: number;
    breakingChangeCount: number;
  };
  entries: Array<{
    repoFullName: string;
    tagName: string;
    htmlUrl: string;
    hasSecurityFix: boolean;
    hasBreakingChange: boolean;
    securityIdentifiers: string[];
  }>;
}

export interface ReleaseNotificationPayload {
  repo: string;
  tag: string;
  name: string;
  url: string;
  published_at: string;
  summary: string;
}

export interface WebhookSendResult {
  ok: boolean;
  statusCode?: number;
  message: string;
}

export const WEBHOOK_TEMPLATE_OPTIONS: Array<{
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

export function renderTemplatePlaceholders(
  template: string,
  payload: ReleaseNotificationPayload,
): string {
  return template.replace(
    /\{\{\s*(repo|tag|name|url|published_at|summary)\s*\}\}/g,
    (_match, key: keyof ReleaseNotificationPayload) => payload[key] ?? '',
  );
}

const parseTimeToMinutes = (hhmm: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
};

/**
 * Determines if `now` falls within the configured quiet hours window.
 * Properly handles overnight windows such as 23:00 -> 08:00.
 */
export function isInQuietHours(quietHours: QuietHoursConfig, now: Date = new Date()): boolean {
  if (!quietHours.enabled) return false;
  const startMin = parseTimeToMinutes(quietHours.start);
  const endMin = parseTimeToMinutes(quietHours.end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const currentMin = now.getHours() * 60 + now.getMinutes();
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight window (e.g. 23:00 -> 08:00)
  return currentMin >= startMin || currentMin < endMin;
}

export function buildReleasePayload(release: Release): ReleaseNotificationPayload {
  const rawBody = (release.body || '').replace(/\r\n/g, '\n').trim();
  const summary = rawBody.length > 260 ? `${rawBody.slice(0, 257)}...` : rawBody;
  return {
    repo: release.repository.full_name,
    tag: release.tag_name,
    name: release.name || release.tag_name,
    url: release.html_url,
    published_at: release.published_at,
    summary,
  };
}

export function buildAggregatedPayload(releases: Release[]): ReleaseNotificationPayload {
  if (releases.length === 1) {
    return buildReleasePayload(releases[0]);
  }
  const first = releases[0];
  const lines = releases
    .slice(0, 10)
    .map((item) => `- ${item.repository.full_name} ${item.tag_name}`)
    .join('\n');
  const suffix = releases.length > 10 ? `\n... +${releases.length - 10}` : '';
  return {
    repo: `${first.repository.full_name} (+${releases.length - 1})`,
    tag: `${releases.length} releases`,
    name: `${releases.length} new GitHub releases`,
    url: first.html_url,
    published_at: first.published_at,
    summary: `${lines}${suffix}`,
  };
}

export function buildPeriodicDigestPayload(
  digest: PeriodicDigestWebhookInput,
): ReleaseNotificationPayload {
  const cadenceLabel = digest.cadence === 'weekly' ? 'Weekly' : 'Daily';
  const firstEntry = digest.entries[0];
  const overview = [
    `${digest.stats.totalReleases} releases · ${digest.stats.repoCount} repos`,
    `Security fixes: ${digest.stats.securityFixCount}`,
    `Breaking changes: ${digest.stats.breakingChangeCount}`,
  ].join(' | ');

  const trimmedMarkdown = digest.markdown.trim();
  const bodyContent =
    trimmedMarkdown.length > 1400 ? `${trimmedMarkdown.slice(0, 1397)}...` : trimmedMarkdown;

  return {
    repo: `Release Digest (${cadenceLabel})`,
    tag: `${digest.stats.totalReleases} releases`,
    name: `${cadenceLabel} Release Digest (${digest.stats.securityFixCount} security, ${digest.stats.breakingChangeCount} breaking)`,
    url: firstEntry?.htmlUrl || 'https://github.com',
    published_at: digest.generatedAt,
    summary: bodyContent ? `${overview}\n\n${bodyContent}` : overview,
  };
}

export function buildWebhookRequest(
  channel: WebhookChannelConfig,
  payload: ReleaseNotificationPayload,
): { url: string; method: string; headers: Record<string, string>; body: string } {
  const sanitizeVal = (val: string) => val.replace(/[\r\n]+/g, ' ').trim();
  const customHeaders: Record<string, string> = {};
  if (channel.headers) {
    for (const [k, v] of Object.entries(channel.headers)) {
      const key = k.replace(/[\r\n]+/g, '').trim();
      if (key && typeof v === 'string') {
        customHeaders[key] = sanitizeVal(renderTemplatePlaceholders(v, payload));
      }
    }
  }

  const method = channel.method || 'POST';
  const title = `${payload.repo} ${payload.tag}`;
  const textBody = payload.summary
    ? `${payload.name}\n${payload.summary}\n${payload.url}`
    : `${payload.name}\n${payload.url}`;

  if (channel.bodyTemplate?.trim()) {
    return {
      url: channel.url.trim(),
      method,
      headers: {
        'Content-Type': 'application/json',
        ...customHeaders,
      },
      body: renderTemplatePlaceholders(channel.bodyTemplate, payload),
    };
  }

  switch (channel.template) {
    case 'bark':
      return {
        url: channel.url.trim(),
        method,
        headers: {
          'Content-Type': 'application/json',
          ...customHeaders,
        },
        body: JSON.stringify({
          title,
          body: payload.summary || payload.name,
          url: payload.url,
          group: 'GitHubStarsManager',
          ...(channel.token ? { device_key: channel.token } : {}),
        }),
      };

    case 'ntfy':
      return {
        url: channel.url.trim(),
        method,
        headers: {
          Title: title,
          Click: payload.url,
          Tags: 'package,rocket',
          ...(channel.token ? { Authorization: `Bearer ${channel.token}` } : {}),
          ...customHeaders,
        },
        body: payload.summary || payload.name,
      };

    case 'telegram':
      return {
        url: channel.url.trim(),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...customHeaders,
        },
        body: JSON.stringify({
          chat_id: channel.chatId || '',
          text: `${title}\n${textBody}`,
          disable_web_page_preview: false,
        }),
      };

    case 'wecom':
      return {
        url: channel.url.trim(),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...customHeaders,
        },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: {
            content: `### [${title}](${payload.url})\n> ${payload.name}\n\n${payload.summary || ''}`,
          },
        }),
      };

    case 'dingtalk':
      return {
        url: channel.url.trim(),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...customHeaders,
        },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: {
            title,
            text: `### [${title}](${payload.url})\n\n${payload.name}\n\n${payload.summary || ''}`,
          },
        }),
      };

    case 'generic':
    default:
      return {
        url: channel.url.trim(),
        method,
        headers: {
          'Content-Type': 'application/json',
          ...customHeaders,
        },
        body: JSON.stringify({
          event: 'release.published',
          repo: payload.repo,
          tag: payload.tag,
          name: payload.name,
          url: payload.url,
          published_at: payload.published_at,
          summary: payload.summary,
        }),
      };
  }
}

const WEBHOOK_TIMEOUT_MS = 15_000;

/**
 * Pure local-first webhook sender.
 * Intentionally allows localhost, private LAN IPs, and plain HTTP URLs for local desktop use,
 * while still validating http(s) scheme, rejecting embedded credentials, and enforcing a timeout.
 */
export async function sendWebhookPayload(
  channel: WebhookChannelConfig,
  payload: ReleaseNotificationPayload,
  signal?: AbortSignal,
): Promise<WebhookSendResult> {
  const url = channel.url.trim();
  if (!url) {
    return { ok: false, message: 'Webhook URL is empty' };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, message: `Unsupported webhook protocol: ${parsed.protocol}` };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, message: 'Webhook URL must not contain embedded credentials' };
    }
  } catch {
    return { ok: false, message: 'Invalid webhook URL' };
  }

  const req = buildWebhookRequest(channel, payload);
  const safeLogUrl = redactSensitiveUrl(req.url);
  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
      : undefined;
  const effectiveSignal =
    signal && timeoutSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : (signal ?? timeoutSignal);

  try {
    const response = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: effectiveSignal,
    });
    if (response.ok) {
      logger.info('releaseWebhook', 'Webhook delivered', {
        channelId: channel.id,
        template: channel.template,
        url: safeLogUrl,
        status: response.status,
      });
      return {
        ok: true,
        statusCode: response.status,
        message: `${response.status} ${response.statusText || 'OK'}`.trim(),
      };
    }

    const detail = await response.text().catch(() => '');
    const shortDetail = detail.trim().slice(0, 160);
    const message = shortDetail
      ? `HTTP ${response.status}: ${shortDetail}`
      : `HTTP ${response.status} ${response.statusText || ''}`.trim();
    logger.warn('releaseWebhook', 'Webhook returned non-OK status', {
      channelId: channel.id,
      template: channel.template,
      url: safeLogUrl,
      status: response.status,
    });
    return { ok: false, statusCode: response.status, message };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('releaseWebhook', 'Webhook network error', {
      channelId: channel.id,
      template: channel.template,
      url: safeLogUrl,
      error: message,
    });
    return { ok: false, message };
  }
}

export async function sendWebhookTest(
  channel: WebhookChannelConfig,
  signal?: AbortSignal,
): Promise<WebhookSendResult> {
  const testPayload: ReleaseNotificationPayload = {
    repo: 'owner/example-repo',
    tag: 'v1.0.0-test',
    name: 'GitHub Stars Manager Webhook Test',
    url: 'https://github.com/owner/example-repo/releases/tag/v1.0.0-test',
    published_at: new Date().toISOString(),
    summary: 'This is a test notification from GitHub Stars Manager.',
  };
  return sendWebhookPayload(channel, testPayload, signal);
}

export async function dispatchReleaseWebhooks(options: {
  releases: Release[];
  channels: WebhookChannelConfig[];
  aggregateSummary: boolean;
  quietHours: QuietHoursConfig;
  now?: Date;
  signal?: AbortSignal;
}): Promise<{
  sentCount: number;
  skippedQuietHours: boolean;
  failures: WebhookDeliveryFailure[];
}> {
  const { releases, channels, aggregateSummary, quietHours, now, signal } = options;
  const enabledChannels = channels.filter((ch) => ch.enabled && ch.url.trim());
  if (releases.length === 0 || enabledChannels.length === 0) {
    return { sentCount: 0, skippedQuietHours: false, failures: [] };
  }

  if (isInQuietHours(quietHours, now)) {
    return { sentCount: 0, skippedQuietHours: true, failures: [] };
  }

  const payloads = aggregateSummary
    ? [buildAggregatedPayload(releases)]
    : releases.map(buildReleasePayload);

  let sentCount = 0;
  const failures: WebhookDeliveryFailure[] = [];

  for (const channel of enabledChannels) {
    for (const payload of payloads) {
      if (signal?.aborted) break;
      const result = await sendWebhookPayload(channel, payload, signal);
      if (result.ok) {
        sentCount++;
      } else {
        failures.push({
          id: `${channel.id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
          channelId: channel.id,
          channelName: channel.name || channel.template,
          repoFullName: payload.repo,
          tagName: payload.tag,
          releaseName: payload.name,
          releaseUrl: payload.url,
          publishedAt: payload.published_at,
          summary: payload.summary,
          error: result.message,
          statusCode: result.statusCode,
          failedAt: new Date().toISOString(),
        });
      }
    }
  }

  return { sentCount, skippedQuietHours: false, failures };
}

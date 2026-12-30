import type { WebhookChannelConfig } from '../../../types/releaseMonitor';

export type WebhookValidationErrorCode =
  | 'url_empty'
  | 'url_invalid_protocol'
  | 'url_invalid_syntax'
  | 'url_invalid_credentials'
  | 'telegram_chat_id_required';

export interface WebhookChannelValidationErrors {
  url?: WebhookValidationErrorCode;
  chatId?: WebhookValidationErrorCode;
}

export type WebhookErrorCode =
  | 'url_empty'
  | 'url_invalid_protocol'
  | 'url_invalid_syntax'
  | 'url_embedded_credentials'
  | 'telegram_chat_id_required'
  | 'http_401'
  | 'http_403'
  | 'http_404'
  | 'http_429'
  | 'http_5xx'
  | 'http_4xx'
  | 'timeout'
  | 'network'
  | 'unknown';

export interface ClassifiedWebhookError {
  code: WebhookErrorCode;
  detail: string;
  statusCode?: number;
}

/**
 * Pure local-first webhook channel validator.
 * Only validates non-empty URL, basic http:// or https:// URL syntax, and required Telegram chatId.
 * Intentionally permits localhost, private LAN IPs, and plain HTTP URLs.
 */
export function validateWebhookChannelConfig(
  channel: WebhookChannelConfig,
  options?: { requireEnabled?: boolean },
): WebhookChannelValidationErrors {
  const requireEnabled = options?.requireEnabled ?? true;
  if (requireEnabled && !channel.enabled) {
    return {};
  }

  const errors: WebhookChannelValidationErrors = {};
  const trimmedUrl = (channel.url ?? '').trim();

  if (!trimmedUrl) {
    errors.url = 'url_empty';
  } else {
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.url = 'url_invalid_protocol';
      } else if (parsed.username || parsed.password) {
        errors.url = 'url_invalid_credentials';
      }
    } catch {
      errors.url = 'url_invalid_syntax';
    }
  }

  if (channel.template === 'telegram' && !(channel.chatId ?? '').trim()) {
    errors.chatId = 'telegram_chat_id_required';
  }

  return errors;
}

export function hasWebhookChannelErrors(errors: WebhookChannelValidationErrors): boolean {
  return Boolean(errors.url || errors.chatId);
}

export function validateWebhookChannels(
  channels: readonly WebhookChannelConfig[],
): Record<string, WebhookChannelValidationErrors> {
  const errorMap: Record<string, WebhookChannelValidationErrors> = {};
  for (const channel of channels) {
    const channelErrors = validateWebhookChannelConfig(channel, { requireEnabled: true });
    if (hasWebhookChannelErrors(channelErrors)) {
      errorMap[channel.id] = channelErrors;
    }
  }
  return errorMap;
}

export function getWebhookValidationErrorKey(code: WebhookValidationErrorCode): string {
  switch (code) {
    case 'url_empty':
      return 'releaseMonitor.validation-url-empty';
    case 'url_invalid_protocol':
      return 'releaseMonitor.validation-url-protocol';
    case 'url_invalid_syntax':
      return 'releaseMonitor.validation-url-invalid';
    case 'url_invalid_credentials':
      return 'releaseMonitor.error-url-credentials';
    case 'telegram_chat_id_required':
      return 'releaseMonitor.validation-telegram-chat-id';
  }
}

export function classifyWebhookError(input: {
  message?: string;
  statusCode?: number;
}): ClassifiedWebhookError {
  const rawMessage = (input.message ?? '').trim();
  const lower = rawMessage.toLowerCase();

  let statusCode = input.statusCode;
  if (typeof statusCode !== 'number') {
    const httpMatch = /\bhttp\s+(\d{3})\b/i.exec(rawMessage);
    if (httpMatch) {
      statusCode = Number(httpMatch[1]);
    }
  }

  if (lower.includes('webhook url is empty')) {
    return { code: 'url_empty', detail: rawMessage };
  }
  if (lower.includes('unsupported webhook protocol')) {
    return { code: 'url_invalid_protocol', detail: rawMessage };
  }
  if (lower.includes('embedded credentials')) {
    return { code: 'url_embedded_credentials', detail: rawMessage };
  }
  if (lower.includes('invalid webhook url')) {
    return { code: 'url_invalid_syntax', detail: rawMessage };
  }
  if (lower.includes('chat_id') || lower.includes('chat id')) {
    return { code: 'telegram_chat_id_required', detail: rawMessage };
  }

  if (typeof statusCode === 'number' && statusCode >= 400) {
    if (statusCode === 401) return { code: 'http_401', detail: rawMessage, statusCode };
    if (statusCode === 403) return { code: 'http_403', detail: rawMessage, statusCode };
    if (statusCode === 404) return { code: 'http_404', detail: rawMessage, statusCode };
    if (statusCode === 429) return { code: 'http_429', detail: rawMessage, statusCode };
    if (statusCode >= 500 && statusCode <= 599) {
      return { code: 'http_5xx', detail: rawMessage, statusCode };
    }
    return { code: 'http_4xx', detail: rawMessage, statusCode };
  }

  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    lower.includes('aborted due to timeout')
  ) {
    return { code: 'timeout', detail: rawMessage };
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('econnreset') ||
    lower.includes('ehostunreach') ||
    lower.includes('enetunreach') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('err_connection') ||
    lower.includes('err_name_not_resolved')
  ) {
    return { code: 'network', detail: rawMessage };
  }

  return { code: 'unknown', detail: rawMessage, statusCode };
}

export function getWebhookErrorSummaryKey(code: WebhookErrorCode): string {
  switch (code) {
    case 'url_empty':
      return 'releaseMonitor.error-url-empty';
    case 'url_invalid_protocol':
      return 'releaseMonitor.error-url-protocol';
    case 'url_invalid_syntax':
      return 'releaseMonitor.error-url-invalid';
    case 'url_embedded_credentials':
      return 'releaseMonitor.error-url-credentials';
    case 'telegram_chat_id_required':
      return 'releaseMonitor.error-telegram-chat-id';
    case 'http_401':
      return 'releaseMonitor.error-http-401';
    case 'http_403':
      return 'releaseMonitor.error-http-403';
    case 'http_404':
      return 'releaseMonitor.error-http-404';
    case 'http_429':
      return 'releaseMonitor.error-http-429';
    case 'http_5xx':
      return 'releaseMonitor.error-http-5xx';
    case 'http_4xx':
      return 'releaseMonitor.error-http-4xx';
    case 'timeout':
      return 'releaseMonitor.error-timeout';
    case 'network':
      return 'releaseMonitor.error-network';
    case 'unknown':
    default:
      return 'releaseMonitor.error-unknown';
  }
}

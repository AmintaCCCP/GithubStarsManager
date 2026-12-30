import { describe, expect, it } from 'vitest';
import type { WebhookChannelConfig } from '../../../types/releaseMonitor';
import {
  classifyWebhookError,
  getWebhookErrorSummaryKey,
  getWebhookValidationErrorKey,
  hasWebhookChannelErrors,
  validateWebhookChannelConfig,
  validateWebhookChannels,
} from './releaseWebhookValidation';

const makeChannel = (overrides: Partial<WebhookChannelConfig> = {}): WebhookChannelConfig => ({
  id: 'ch-1',
  name: 'Test Webhook',
  enabled: true,
  template: 'generic',
  url: 'https://example.com/webhook',
  method: 'POST',
  ...overrides,
});

describe('releaseWebhookValidation', () => {
  it('accepts valid https, http, localhost, and private LAN URLs without SSRF blocking', () => {
    const allowedUrls = [
      'https://hooks.slack.com/services/T000/B000/XXXX',
      'http://localhost:8080/webhook',
      'http://127.0.0.1:3000/hook',
      'http://192.168.1.50:9000/notify',
      'http://10.0.0.5/release-hook',
    ];
    for (const url of allowedUrls) {
      const errors = validateWebhookChannelConfig(makeChannel({ url }));
      expect(errors).toEqual({});
    }
  });

  it('rejects empty URL, missing protocol, unsupported protocol, and malformed URLs', () => {
    expect(validateWebhookChannelConfig(makeChannel({ url: '   ' }))).toEqual({
      url: 'url_empty',
    });
    expect(validateWebhookChannelConfig(makeChannel({ url: 'example.com/hook' }))).toEqual({
      url: 'url_invalid_syntax',
    });
    expect(validateWebhookChannelConfig(makeChannel({ url: 'ftp://example.com/hook' }))).toEqual({
      url: 'url_invalid_protocol',
    });
    expect(validateWebhookChannelConfig(makeChannel({ url: 'https://' }))).toEqual({
      url: 'url_invalid_syntax',
    });
  });

  it('requires chatId only for Telegram template', () => {
    expect(
      validateWebhookChannelConfig(
        makeChannel({
          template: 'telegram',
          url: 'https://api.telegram.org/bot123/sendMessage',
          chatId: '   ',
        }),
      ),
    ).toEqual({
      chatId: 'telegram_chat_id_required',
    });

    expect(
      validateWebhookChannelConfig(
        makeChannel({
          template: 'telegram',
          url: 'https://api.telegram.org/bot123/sendMessage',
          chatId: '-100123456',
        }),
      ),
    ).toEqual({});
  });

  it('skips disabled draft channels during batch save validation by default', () => {
    const channels = [
      makeChannel({ id: 'draft', enabled: false, url: '' }),
      makeChannel({ id: 'active', enabled: true, url: 'http://localhost:8787/hook' }),
    ];

    const map = validateWebhookChannels(channels);
    expect(Object.keys(map)).toHaveLength(0);
    expect(map).toEqual({});
  });

  it('reports errors for enabled invalid channels during batch save validation', () => {
    const channels = [
      makeChannel({ id: 'bad-url', enabled: true, url: 'ftp://example.com/hook' }),
      makeChannel({
        id: 'bad-tg',
        enabled: true,
        template: 'telegram',
        url: 'https://api.telegram.org/bot123/sendMessage',
        chatId: '',
      }),
    ];

    const map = validateWebhookChannels(channels);
    expect(hasWebhookChannelErrors(map['bad-url'])).toBe(true);
    expect(map['bad-url']).toEqual({ url: 'url_invalid_protocol' });
    expect(map['bad-tg']).toEqual({ chatId: 'telegram_chat_id_required' });
    expect(getWebhookValidationErrorKey('url_empty')).toBe('releaseMonitor.validation-url-empty');
    expect(getWebhookValidationErrorKey('telegram_chat_id_required')).toBe(
      'releaseMonitor.validation-telegram-chat-id',
    );
  });

  it('classifies HTTP status and network/timeout errors into localized summary keys', () => {
    expect(classifyWebhookError({ message: 'HTTP 401 Unauthorized' }).code).toBe('http_401');
    expect(classifyWebhookError({ message: 'HTTP 403 Forbidden' }).code).toBe('http_403');
    expect(classifyWebhookError({ message: 'HTTP 404 Not Found' }).code).toBe('http_404');
    expect(classifyWebhookError({ message: 'HTTP 429 Too Many Requests' }).code).toBe('http_429');
    expect(classifyWebhookError({ message: 'HTTP 502 Bad Gateway' }).code).toBe('http_5xx');
    expect(classifyWebhookError({ message: 'AbortError: signal timed out' }).code).toBe('timeout');
    expect(classifyWebhookError({ message: 'TypeError: Failed to fetch' }).code).toBe('network');
    expect(classifyWebhookError({ message: 'Something unexpected' }).code).toBe('unknown');

    expect(getWebhookErrorSummaryKey('http_401')).toBe('releaseMonitor.error-http-401');
    expect(getWebhookErrorSummaryKey('http_403')).toBe('releaseMonitor.error-http-403');
    expect(getWebhookErrorSummaryKey('http_404')).toBe('releaseMonitor.error-http-404');
    expect(getWebhookErrorSummaryKey('http_429')).toBe('releaseMonitor.error-http-429');
    expect(getWebhookErrorSummaryKey('http_5xx')).toBe('releaseMonitor.error-http-5xx');
    expect(getWebhookErrorSummaryKey('timeout')).toBe('releaseMonitor.error-timeout');
    expect(getWebhookErrorSummaryKey('network')).toBe('releaseMonitor.error-network');
    expect(getWebhookErrorSummaryKey('unknown')).toBe('releaseMonitor.error-unknown');
  });
});

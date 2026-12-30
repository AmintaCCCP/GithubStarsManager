import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WEBHOOK_TEMPLATE_OPTIONS,
  buildPeriodicDigestPayload,
  buildWebhookRequest,
  isInQuietHours,
  renderTemplatePlaceholders,
  sendWebhookPayload,
  type ReleaseNotificationPayload,
} from './releaseWebhookService';
import type { WebhookChannelConfig } from '../types/releaseMonitor';

const samplePayload: ReleaseNotificationPayload = {
  repo: 'owner/demo',
  tag: 'v1.5.0',
  name: 'v1.5.0 Release',
  url: 'https://github.com/owner/demo/releases/tag/v1.5.0',
  published_at: '2026-06-01T10:00:00Z',
  summary: 'New features and fixes',
};

describe('releaseWebhookService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('evaluates daytime and overnight quiet hours accurately', () => {
    const overnight = {
      enabled: true,
      start: '23:00',
      end: '08:00',
      webhookPolicy: 'skip' as const,
    };
    expect(isInQuietHours(overnight, new Date('2026-06-01T23:30:00'))).toBe(true);
    expect(isInQuietHours(overnight, new Date('2026-06-02T07:59:00'))).toBe(true);
    expect(isInQuietHours(overnight, new Date('2026-06-02T08:00:00'))).toBe(false);
    expect(isInQuietHours(overnight, new Date('2026-06-02T14:00:00'))).toBe(false);

    const daytime = {
      enabled: true,
      start: '12:00',
      end: '14:00',
      webhookPolicy: 'digest_after' as const,
    };
    expect(isInQuietHours(daytime, new Date('2026-06-01T13:00:00'))).toBe(true);
    expect(isInQuietHours(daytime, new Date('2026-06-01T15:00:00'))).toBe(false);

    expect(isInQuietHours({ ...overnight, enabled: false }, new Date('2026-06-01T23:30:00'))).toBe(
      false,
    );
  });

  it('renders custom template placeholders accurately', () => {
    const rendered = renderTemplatePlaceholders(
      '{{repo}} released {{tag}}: {{url}}',
      samplePayload,
    );
    expect(rendered).toBe(
      'owner/demo released v1.5.0: https://github.com/owner/demo/releases/tag/v1.5.0',
    );
  });

  it('builds template-specific webhook payloads and allows localhost/LAN local-first URLs', async () => {
    const ntfyChannel: WebhookChannelConfig = {
      id: 'ch-1',
      name: 'Local ntfy',
      template: 'ntfy',
      url: 'http://127.0.0.1:8080/releases',
      enabled: true,
    };
    const req = buildWebhookRequest(ntfyChannel, samplePayload);
    expect(req.url).toBe('http://127.0.0.1:8080/releases');
    expect(req.headers['Title']).toContain('owner/demo');

    const wecomChannel: WebhookChannelConfig = {
      id: 'ch-2',
      name: 'WeCom',
      template: 'wecom',
      url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
      enabled: true,
    };
    const wecomReq = buildWebhookRequest(wecomChannel, samplePayload);
    expect(JSON.parse(wecomReq.body).msgtype).toBe('markdown');

    const fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendWebhookPayload(ntfyChannel, samplePayload);
    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/releases',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('exports WEBHOOK_TEMPLATE_OPTIONS with generic fallback first and valid metadata', () => {
    expect(WEBHOOK_TEMPLATE_OPTIONS.map((item) => item.type)).toEqual([
      'generic',
      'bark',
      'ntfy',
      'telegram',
      'wecom',
      'dingtalk',
    ]);
    for (const option of WEBHOOK_TEMPLATE_OPTIONS) {
      expect(option.labelKey).toMatch(/^releaseMonitor\.template-/);
      expect(option.placeholderUrl).toMatch(/^https?:\/\//);
    }
  });

  it('builds periodic digest webhook payload with title, markdown body, and cadence tag', () => {
    const payload = buildPeriodicDigestPayload({
      cadence: 'weekly',
      generatedAt: '2026-06-10T09:00:00.000Z',
      stats: {
        totalReleases: 3,
        repoCount: 2,
        securityFixCount: 1,
        breakingChangeCount: 1,
      },
      markdown: '## Security\n- acme/demo v2.0.0 (CVE-2026-12345)',
      entries: [
        {
          repoFullName: 'acme/demo',
          tagName: 'v2.0.0',
          htmlUrl: 'https://github.com/acme/demo/releases/tag/v2.0.0',
          hasSecurityFix: true,
          hasBreakingChange: true,
          securityIdentifiers: ['CVE-2026-12345'],
        },
      ],
    });

    expect(payload.tag).toBe('3 releases');
    expect(payload.summary).toContain('CVE-2026-12345');
    expect(payload.url).toBe('https://github.com/acme/demo/releases/tag/v2.0.0');
  });
});

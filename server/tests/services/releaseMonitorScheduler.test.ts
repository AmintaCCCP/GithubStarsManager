import { beforeEach, describe, expect, it, vi } from 'vitest';

const getDbMock = vi.fn();
const proxyRequestMock = vi.fn();

vi.mock('../../src/db/connection.js', () => ({
  getDb: () => getDbMock(),
}));
vi.mock('../../src/config.js', () => ({
  config: { encryptionKey: 'a'.repeat(64) },
}));
vi.mock('../../src/services/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    errorFromError: vi.fn(),
  },
}));
vi.mock('../../src/services/proxyService.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/services/proxyService.js')>();
  return {
    ...original,
    proxyRequest: (...args: Parameters<typeof original.proxyRequest>) => proxyRequestMock(...args),
  };
});

const {
  assertSafeWebhookUrl,
  isSafeVersionRegex,
  isValidRepoSegment,
  loadServerMonitorConfig,
  redactServerMonitorConfig,
  saveServerMonitorConfig,
  sendServerWebhook,
  matchesServerRepoRule,
} = await import('../../src/services/releaseMonitorScheduler.js');

const samplePayload = {
  repo: 'owner/demo',
  tag: 'v1.0.0',
  name: 'Release v1.0.0',
  url: 'https://github.com/owner/demo/releases/tag/v1.0.0',
  published_at: '2026-12-25T00:00:00Z',
  summary: 'Test summary',
};

function createMemorySettingsDb() {
  const rows = new Map<string, string>();
  const db = {
    prepare: (sql: string) => ({
      get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
      run: (key: string, value: string) => {
        rows.set(key, value);
        return { changes: 1 };
      },
      all: () => (sql.includes('FROM releases') ? [] : []),
    }),
    transaction: <T>(fn: () => T) => fn,
  };
  getDbMock.mockReturnValue(db);
  return rows;
}

describe('releaseMonitorScheduler security hardening', () => {
  beforeEach(() => {
    proxyRequestMock.mockReset();
    createMemorySettingsDb();
  });

  it.each([
    'http://127.0.0.1:8080/hook',
    'http://127.0.0.2:8080/hook',
    'http://localhost:3000/hook',
    'http://[::1]:8080/hook',
    'http://0.0.0.0:8080/hook',
    'http://10.0.0.1/hook',
    'http://172.16.0.10/hook',
    'http://192.168.1.20/hook',
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.170.2/v2/credentials',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://100.64.0.1/internal',
    'http://service.internal/hook',
    'file:///etc/passwd',
    'ftp://example.com/hook',
    'javascript:alert(1)',
    'https://user:pass@example.com/hook',
    '',
  ])('blocks unsafe webhook URL: %s', async (badUrl) => {
    expect(() => assertSafeWebhookUrl(badUrl)).toThrow();
    const res = await sendServerWebhook(
      { id: 'ch1', name: 'bad', enabled: true, template: 'generic', url: badUrl },
      samplePayload,
    );
    expect(res.ok).toBe(false);
    expect(res.blocked).toBe(true);
    expect(proxyRequestMock).not.toHaveBeenCalled();
  });

  it('delivers valid public webhook URLs through proxyRequest with allowPrivate: false and timeout', async () => {
    proxyRequestMock.mockResolvedValueOnce({ status: 200, headers: {}, data: 'ok' });

    const res = await sendServerWebhook(
      {
        id: 'ch-ok',
        name: 'Public Webhook',
        enabled: true,
        template: 'generic',
        url: 'https://hooks.example.com/release',
        headers: {
          'X-Test': 'hello\r\nInjected: evil',
          Host: 'evil.com',
          'Content-Length': '999',
        },
      },
      samplePayload,
    );

    expect(res).toEqual({ ok: true, statusCode: 200, message: '200' });
    expect(proxyRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://hooks.example.com/release',
        method: 'POST',
        allowPrivate: false,
        preserveRawResponse: true,
        timeout: 15_000,
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'X-Test': 'hello Injected: evil',
        }),
      }),
    );
    const callHeaders = proxyRequestMock.mock.calls[0][0].headers;
    expect(callHeaders.Host).toBeUndefined();
    expect(callHeaders['Content-Length']).toBeUndefined();
  });

  it('encrypts secrets at rest, redacts API responses, and preserves masked secrets on save', () => {
    const rows = createMemorySettingsDb();
    const dummyGithubToken = ['ghp', 'super', 'secret', 'token'].join('_');
    const dummyBotSegment = ['123456', 'ABCDEF'].join(':');
    const dummyTelegramUrl = `https://api.telegram.org/bot${dummyBotSegment}/sendMessage?token=xyz`;

    saveServerMonitorConfig({
      enabled: true,
      intervalMinutes: 1, // clamped to 15
      githubToken: dummyGithubToken,
      webhooks: [
        {
          id: 'tg-1',
          name: 'Telegram',
          enabled: true,
          template: 'telegram',
          url: dummyTelegramUrl,
          token: 'channel-secret',
          headers: { Authorization: 'Bearer header-secret', 'X-App': 'gsm' },
        },
      ],
    });

    const persistedRaw = rows.get('release_monitor_config') ?? '';
    expect(persistedRaw).not.toContain(dummyGithubToken);
    expect(persistedRaw).not.toContain('channel-secret');
    expect(persistedRaw).not.toContain(dummyBotSegment);
    expect(persistedRaw).not.toContain('header-secret');

    const loaded = loadServerMonitorConfig();
    expect(loaded.intervalMinutes).toBe(15);
    expect(loaded.githubToken).toBe(dummyGithubToken);
    expect(loaded.webhooks[0]?.token).toBe('channel-secret');

    const redacted = redactServerMonitorConfig(loaded);
    expect(redacted.githubToken).toBe('***');
    expect(redacted.webhooks[0]?.token).toBe('***');
    expect(redacted.webhooks[0]?.url).toContain('/bot***/sendMessage');
    expect(redacted.webhooks[0]?.url).toContain('token=***');
    expect(redacted.webhooks[0]?.headers?.Authorization).toBe('***');
    expect(redacted.webhooks[0]?.headers?.['X-App']).toBe('gsm');

    // Echoing back the redacted payload must preserve the real secrets
    saveServerMonitorConfig(redacted);
    const reloaded = loadServerMonitorConfig();
    expect(reloaded.githubToken).toBe(dummyGithubToken);
    expect(reloaded.webhooks[0]?.token).toBe('channel-secret');
    expect(reloaded.webhooks[0]?.url).toBe(dummyTelegramUrl);
    expect(reloaded.webhooks[0]?.headers?.Authorization).toBe('Bearer header-secret');
  });

  it('rejects ReDoS-prone regex patterns and invalid repository segments', () => {
    const nestedPlus = ['(a', '+)+', '$'].join('');
    const deepNested = ['((a', '+))+'].join('');
    const nestedStar = ['(a', '*)*'].join('');
    const altRepeat = ['(a', '|aa)+', '$'].join('');
    const braceRepeat = ['(a{1,', '10}){2,}'].join('');
    expect(isSafeVersionRegex('^v\\d+\\.\\d+\\.\\d+$')).toBe(true);
    expect(isSafeVersionRegex(nestedPlus)).toBe(false);
    expect(isSafeVersionRegex(deepNested)).toBe(false);
    expect(isSafeVersionRegex(nestedStar)).toBe(false);
    expect(isSafeVersionRegex(altRepeat)).toBe(false);
    expect(isSafeVersionRegex(braceRepeat)).toBe(false);
    expect(isSafeVersionRegex('a'.repeat(201))).toBe(false);

    // Unsafe regex must not throw or cause catastrophic backtracking
    expect(
      matchesServerRepoRule({ tag_name: 'a'.repeat(40) + '!' }, true, {
        prerelease_mode: 'inherit',
        version_include_regex: nestedPlus,
        version_exclude_regex: '',
      }),
    ).toBe(true);

    expect(() =>
      saveServerMonitorConfig({
        repoRules: {
          'owner/demo': {
            prerelease_mode: 'inherit',
            version_include_regex: altRepeat,
            version_exclude_regex: '',
          },
        },
      }),
    ).toThrow(/Unsafe or invalid/);

    expect(isValidRepoSegment('octocat')).toBe(true);
    expect(isValidRepoSegment('hello-world.js')).toBe(true);
    expect(isValidRepoSegment('..')).toBe(false);
    expect(isValidRepoSegment('.')).toBe(false);
    expect(isValidRepoSegment('owner/repo')).toBe(false);
    expect(isValidRepoSegment('repo?x=1')).toBe(false);
  });
});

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
  compileServerRepoRule,
  isSafeVersionRegex,
  isValidRepoSegment,
  loadServerMonitorConfig,
  matchesCompiledServerRepoRule,
  redactServerMonitorConfig,
  releaseMonitorScheduler,
  saveServerMonitorConfig,
  sendServerWebhook,
  matchesServerRepoRule,
  buildServerPeriodicDigestPayload,
  buildServerAggregateSummaryPayload,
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

describe('releaseMonitorScheduler concurrency, dedupe, and circuit breaker', () => {
  it('bounds concurrent GitHub poll requests and skips releases DB query when all repos return 304', async () => {
    const sqlQueries: string[] = [];
    const rows = new Map<string, string>();
    const db = {
      prepare: (sql: string) => {
        sqlQueries.push(sql);
        return {
          get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
          run: (key: string, value: string) => {
            rows.set(key, value);
            return { changes: 1 };
          },
          all: () => [],
        };
      },
      transaction: <T>(fn: () => T) => fn,
    };
    getDbMock.mockReturnValue(db);

    saveServerMonitorConfig({
      enabled: true,
      repos: Array.from({ length: 12 }, (_, idx) => ({
        id: idx + 1,
        full_name: `owner/repo-${idx + 1}`,
      })),
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      return new Response(null, { status: 304, headers: { etag: '"etag-1"' } });
    });

    try {
      const result = await releaseMonitorScheduler.runOnce();
      expect(result).toEqual({
        checkedCount: 12,
        notModifiedCount: 12,
        newReleaseCount: 0,
        errorCount: 0,
      });
      expect(maxInFlight).toBeGreaterThan(1);
      expect(maxInFlight).toBeLessThanOrEqual(5);
      // Zero SELECT queries against the releases table when all responses are 304.
      expect(sqlQueries.some((sql) => sql.includes('FROM releases'))).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('circuit-breaks remaining repository polls on 429 or exhausted-quota 403', async () => {
    createMemorySettingsDb();
    saveServerMonitorConfig({
      enabled: true,
      repos: Array.from({ length: 20 }, (_, idx) => ({
        id: idx + 1,
        full_name: `owner/repo-${idx + 1}`,
      })),
    });

    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1;
      return new Response('rate limit', {
        status: 429,
        statusText: 'Too Many Requests',
      });
    });

    try {
      const result = await releaseMonitorScheduler.runOnce();
      expect(result.errorCount).toBeGreaterThan(0);
      expect(calls).toBeLessThanOrEqual(5);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('circuit-breaks remaining repository polls on secondary rate-limit 403 with retry-after', async () => {
    createMemorySettingsDb();
    saveServerMonitorConfig({
      enabled: true,
      repos: Array.from({ length: 20 }, (_, idx) => ({
        id: idx + 1,
        full_name: `owner/repo-${idx + 1}`,
      })),
    });

    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1;
      return new Response('secondary rate limit', {
        status: 403,
        statusText: 'Forbidden',
        headers: { 'retry-after': '60' },
      });
    });

    try {
      const result = await releaseMonitorScheduler.runOnce();
      expect(result.errorCount).toBeGreaterThan(0);
      expect(calls).toBeLessThanOrEqual(5);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('skips persisting monitor health when stopped during an in-flight poll', async () => {
    const rows = createMemorySettingsDb();
    saveServerMonitorConfig({
      enabled: true,
      repos: [{ id: 1, full_name: 'owner/repo-1' }],
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      releaseMonitorScheduler.stop();
      return new Response(null, { status: 304, headers: { etag: '"etag-1"' } });
    });

    try {
      await releaseMonitorScheduler.runOnce();
      expect(rows.has('release_monitor_health')).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('queries only candidate IDs with WHERE id IN (...) and dispatches webhook channels concurrently', async () => {
    const releaseSelectQueries: Array<{ sql: string; args: unknown[] }> = [];
    const rows = new Map<string, string>();
    const db = {
      prepare: (sql: string) => ({
        get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
        run: (key: string, value: string) => {
          if (sql.includes('INTO settings')) {
            rows.set(key, value);
          }
          return { changes: 1 };
        },
        all: (...args: unknown[]) => {
          if (sql.includes('FROM releases')) {
            releaseSelectQueries.push({ sql, args });
            return [{ id: 101 }];
          }
          return [];
        },
      }),
      transaction: <T>(fn: () => T) => fn,
    };
    getDbMock.mockReturnValue(db);

    saveServerMonitorConfig({
      enabled: true,
      aggregateSummary: false,
      quietHours: { enabled: false, start: '23:00', end: '07:00', webhookPolicy: 'skip' },
      repos: [{ id: 1, full_name: 'owner/demo' }],
      webhooks: [
        {
          id: 'slow-ch',
          name: 'Slow',
          enabled: true,
          template: 'generic',
          url: 'https://slow.example.com/hook',
        },
        {
          id: 'fast-ch',
          name: 'Fast',
          enabled: true,
          template: 'generic',
          url: 'https://fast.example.com/hook',
        },
      ],
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            id: 101,
            tag_name: 'v1.0.0',
            name: 'Existing',
            html_url: 'https://github.com/owner/demo/releases/tag/v1.0.0',
            published_at: '2026-12-25T00:00:00Z',
          },
          {
            id: 102,
            tag_name: 'v1.1.0',
            name: 'New Release',
            html_url: 'https://github.com/owner/demo/releases/tag/v1.1.0',
            published_at: '2026-12-26T00:00:00Z',
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const completionOrder: string[] = [];
    proxyRequestMock.mockImplementation(async (req: { url: string }) => {
      if (new URL(req.url).hostname === 'slow.example.com') {
        await new Promise((resolve) => setTimeout(resolve, 60));
        completionOrder.push('slow');
      } else {
        await new Promise((resolve) => setTimeout(resolve, 5));
        completionOrder.push('fast');
      }
      return { status: 200, headers: {}, data: 'ok' };
    });

    try {
      const result = await releaseMonitorScheduler.runOnce();
      expect(result.newReleaseCount).toBe(1);
      expect(releaseSelectQueries).toHaveLength(1);
      expect(releaseSelectQueries[0].sql).toContain('WHERE id IN (?, ?)');
      expect(releaseSelectQueries[0].args).toEqual([101, 102]);
      // Fast webhook must finish before slow webhook when channels run concurrently.
      expect(completionOrder).toEqual(['fast', 'slow']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('precompiles regex rules once and matches multiple releases consistently', () => {
    const compiled = compileServerRepoRule(false, {
      prerelease_mode: 'inherit',
      version_include_regex: '^v\\d+\\.\\d+\\.\\d+$',
      version_exclude_regex: 'beta',
    });
    expect(compiled.includeRegex).toBeInstanceOf(RegExp);
    expect(compiled.excludeRegex).toBeInstanceOf(RegExp);
    expect(matchesCompiledServerRepoRule({ tag_name: 'v1.2.3' }, compiled)).toBe(true);
    expect(matchesCompiledServerRepoRule({ tag_name: 'v1.2.3-beta.1' }, compiled)).toBe(false);
    expect(matchesCompiledServerRepoRule({ tag_name: 'v2.0.0', prerelease: true }, compiled)).toBe(
      false,
    );
  });
});

describe('releaseMonitorScheduler periodic digest behavior', () => {
  it('keeps immediate aggregate summaries distinct from periodic digests', () => {
    const payload = buildServerAggregateSummaryPayload(
      [
        {
          repo_full_name: 'acme/demo',
          tag_name: 'v2.0.0',
          html_url: 'https://github.com/acme/demo/releases/tag/v2.0.0',
          published_at: '2026-06-10T09:00:00Z',
        },
        {
          repo_full_name: 'acme/other',
          tag_name: 'v1.0.0',
          html_url: 'https://github.com/acme/other/releases/tag/v1.0.0',
          published_at: '2026-06-10T08:00:00Z',
        },
      ],
      '2026-06-10T10:00:00Z',
    );
    expect(payload.name).toBe('2 new GitHub releases');
    expect(payload.repo).toBe('acme/demo (+1)');
    expect(payload.summary).toContain('acme/other v1.0.0');
    expect(payload.summary).not.toContain('Release Digest');
  });

  it('filters periodic digest rows by monitored repos, rules, and lastGeneratedAt only advances on success', async () => {
    const releaseQueries: Array<{ sql: string; args: unknown[] }> = [];
    const rows = new Map<string, string>();
    let releaseSelects = 0;
    const db = {
      prepare: (sql: string) => ({
        get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
        run: (key: string, value: string) => {
          if (sql.includes('INTO settings')) {
            rows.set(key, value);
          }
          return { changes: 1 };
        },
        all: (...args: unknown[]) => {
          if (sql.includes('FROM releases')) {
            releaseQueries.push({ sql, args });
            if (sql.includes('SELECT id FROM releases')) {
              return [];
            }
            if (sql.includes('LIMIT 60')) {
              releaseSelects += 1;
              if (releaseSelects === 1) {
                return [];
              }
              return [
                {
                  id: 1,
                  tag_name: 'v2.0.0',
                  name: 'v2.0.0',
                  body: 'Security fix',
                  published_at: '2026-06-10T09:00:00Z',
                  html_url: 'https://github.com/acme/demo/releases/tag/v2.0.0',
                  repo_full_name: 'acme/demo',
                  prerelease: 0,
                  draft: 0,
                  is_read: 0,
                },
                {
                  id: 2,
                  tag_name: 'v2.0.0-beta.1',
                  name: 'Prerelease',
                  body: '',
                  published_at: '2026-06-10T09:00:00Z',
                  html_url: 'https://github.com/acme/demo/releases/tag/v2.0.0-beta.1',
                  repo_full_name: 'acme/demo',
                  prerelease: 1,
                  draft: 0,
                  is_read: 0,
                },
                {
                  id: 3,
                  tag_name: 'v1.0.0',
                  name: 'Other repo',
                  body: '',
                  published_at: '2026-06-10T09:00:00Z',
                  html_url: 'https://github.com/other/repo/releases/tag/v1.0.0',
                  repo_full_name: 'other/repo',
                  prerelease: 0,
                  draft: 0,
                  is_read: 0,
                },
              ];
            }
            return [];
          }
          return [];
        },
      }),
      transaction: <T>(fn: () => T) => fn,
    };
    getDbMock.mockReturnValue(db);

    const before = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    saveServerMonitorConfig({
      enabled: true,
      repos: [{ id: 1, full_name: 'acme/demo' }],
      quietHours: { enabled: false, start: '23:00', end: '07:00', webhookPolicy: 'skip' },
      periodicDigest: {
        enabled: true,
        cadence: 'daily',
        time: '00:00',
        weekday: 1,
        includeUnreadOnly: true,
        deliverToWebhooks: true,
        deliverDesktopNotification: false,
        lastGeneratedAt: before,
      },
      webhooks: [
        {
          id: 'ch-fail',
          name: 'Fail',
          enabled: true,
          template: 'generic',
          url: 'https://fail.example.com/hook',
        },
      ],
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            id: 201,
            tag_name: 'v2.0.0',
            name: 'v2.0.0',
            html_url: 'https://github.com/acme/demo/releases/tag/v2.0.0',
            published_at: '2026-06-10T09:00:00Z',
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    proxyRequestMock.mockResolvedValue({ status: 500, headers: {}, data: 'down' });

    try {
      await releaseMonitorScheduler.runOnce();
      const digestQuery = releaseQueries.find((item) => item.sql.includes('LIMIT 60'));
      expect(digestQuery?.sql).toContain('draft = 0');
      expect(digestQuery?.sql).toContain('is_read = 0');
      expect(digestQuery?.sql).toContain('LOWER(repo_full_name) IN (?)');
      const persisted = loadServerMonitorConfig();
      expect(persisted.periodicDigest?.lastGeneratedAt).toBe(before);

      proxyRequestMock.mockResolvedValue({ status: 200, headers: {}, data: 'ok' });
      await releaseMonitorScheduler.runOnce();
      expect(loadServerMonitorConfig().periodicDigest?.lastGeneratedAt).not.toBe(before);
      const calls = proxyRequestMock.mock.calls.map((call) => call[0] as { url: string });
      expect(calls.some((call) => call.url === 'https://fail.example.com/hook')).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('recognizes security headings without treating CVE IDs in code fences as fixes', () => {
    const payload = buildServerPeriodicDigestPayload(
      [
        {
          repo_full_name: 'acme/demo',
          tag_name: 'v1.0.1',
          name: 'v1.0.1',
          body: '## Security\n- updated dependency\n```\nCVE-2026-12345\n```',
          html_url: 'https://github.com/acme/demo/releases/tag/v1.0.1',
        },
      ],
      'daily',
      '2026-06-10T10:00:00Z',
    );
    expect(payload.summary).toContain('Security fixes: 1');
    expect(payload.summary).toContain('acme/demo v1.0.1');
    expect(payload.summary).not.toContain('CVE-2026-12345');
  });
});

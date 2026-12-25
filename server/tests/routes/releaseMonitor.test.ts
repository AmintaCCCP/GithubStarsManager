import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getDbMock = vi.fn();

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

const { default: releaseMonitorRouter } = await import('../../src/routes/releaseMonitor.js');

function createTestApp() {
  const rows = new Map<string, string>();
  const db = {
    prepare: () => ({
      get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
      run: (key: string, value: string) => {
        rows.set(key, value);
        return { changes: 1 };
      },
      all: () => [],
    }),
    transaction: <T>(fn: () => T) => fn,
  };
  getDbMock.mockReturnValue(db);

  const app = express();
  app.use(express.json());
  app.use(releaseMonitorRouter);
  return app;
}

describe('releaseMonitor routes SSRF protection', () => {
  let app: express.Express;

  beforeEach(() => {
    app = createTestApp();
  });

  it.each([
    'http://127.0.0.1:8080/hook',
    'http://localhost:8080/hook',
    'http://10.0.0.1/hook',
    'http://172.16.0.1/hook',
    'http://192.168.1.1/hook',
    'http://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd',
  ])('POST /api/release-monitor/test-webhook rejects %s with 400', async (url) => {
    const res = await request(app)
      .post('/api/release-monitor/test-webhook')
      .send({ id: 'w1', name: 'test', enabled: true, template: 'generic', url });
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe('WEBHOOK_URL_BLOCKED');
  });

  it('PUT /api/release-monitor/config rejects blocked webhook URLs even when containing ***', async () => {
    const res = await request(app)
      .put('/api/release-monitor/config')
      .send({
        webhooks: [
          {
            id: 'forged',
            name: 'forged',
            enabled: true,
            template: 'generic',
            url: 'http://169.254.169.254/latest/meta-data/?token=***',
          },
        ],
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('WEBHOOK_URL_BLOCKED');
  });

  it('PUT /api/release-monitor/config rejects unsafe ReDoS rule regexes with 400', async () => {
    const res = await request(app)
      .put('/api/release-monitor/config')
      .send({
        repoRules: {
          'owner/repo': {
            prerelease_mode: 'inherit',
            version_include_regex: ['((a', '+))+'].join(''),
            version_exclude_regex: '',
          },
        },
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_RULE_REGEX');
  });
});

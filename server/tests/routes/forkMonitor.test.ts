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

const { default: forkMonitorRouter } = await import('../../src/routes/forkMonitor.js');

function createTestApp() {
  const rows = new Map<string, string>();
  const db = {
    prepare: () => ({
      get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
      run: (key: string, value: string) => {
        rows.set(key, value);
        return { changes: 1 };
      },
    }),
  };
  getDbMock.mockReturnValue(db);

  const app = express();
  app.use(express.json());
  app.use(forkMonitorRouter);
  return app;
}

describe('forkMonitor routes', () => {
  let app: express.Express;

  beforeEach(() => {
    app = createTestApp();
  });

  it('redacts the stored token and preserves it across a masked PUT round-trip', async () => {
    const putRes = await request(app)
      .put('/api/fork-monitor/config')
      .send({
        enabled: true,
        intervalMinutes: 60,
        githubToken: 'test-token-value',
        forks: [
          {
            id: 1,
            full_name: 'alice/demo',
            default_branch: 'main',
            parent_full_name: 'upstream/demo',
          },
        ],
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body.githubToken).toBe('***');
    expect(putRes.body.enabled).toBe(true);

    const getRes = await request(app).get('/api/fork-monitor/config');
    expect(getRes.status).toBe(200);
    expect(getRes.body.githubToken).toBe('***');
    expect(JSON.stringify(getRes.body)).not.toContain('test-token-value');

    // Saving the redacted config back must not overwrite the stored token.
    const roundTripRes = await request(app)
      .put('/api/fork-monitor/config')
      .send({ ...getRes.body, enabled: false });
    expect(roundTripRes.status).toBe(200);
    expect(roundTripRes.body.enabled).toBe(false);
    expect(roundTripRes.body.githubToken).toBe('***');

    const { loadServerForkMonitorConfig } =
      await import('../../src/services/forkMonitorScheduler.js');
    expect(loadServerForkMonitorConfig().githubToken).toBe('test-token-value');
  });

  it('rejects invalid config payloads with 400', async () => {
    const invalidForks = await request(app)
      .put('/api/fork-monitor/config')
      .send({ forks: 'alice/demo' });
    expect(invalidForks.status).toBe(400);

    const arrayBody = await request(app).put('/api/fork-monitor/config').send([]);
    expect(arrayBody.status).toBe(400);
  });

  it('exposes scheduler status and supports a manual read-only run', async () => {
    await request(app)
      .put('/api/fork-monitor/config')
      .send({ enabled: true, intervalMinutes: 30, forks: [] });

    const statusRes = await request(app).get('/api/fork-monitor/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.enabled).toBe(true);
    expect(statusRes.body.intervalMinutes).toBe(30);

    const runRes = await request(app).post('/api/fork-monitor/run-now');
    expect(runRes.status).toBe(200);
    expect(runRes.body.ok).toBe(true);
    expect(runRes.body.checkedCount).toBe(0);
  });
});

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-batch-route-'));
const TEST_API_SECRET = 'gsm-batch-route-mock-auth';
process.env.DB_PATH = path.join(tmpDir, 'data.db');
process.env.ENCRYPTION_KEY = 'b'.repeat(64);
process.env.API_SECRET = TEST_API_SECRET;

const proxyRequestMock = vi.fn();

vi.mock('../../src/services/proxyService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/proxyService.js')>();
  return {
    ...actual,
    proxyRequest: proxyRequestMock,
  };
});

const conn = await import('../../src/db/connection.js');
const migrations = await import('../../src/db/migrations.js');
const { config } = await import('../../src/config.js');
const { encrypt } = await import('../../src/services/crypto.js');
const { createApp, createShutdownHandler } = await import('../../src/index.js');
const {
  beginBatchAnalysisShutdown,
  resetBatchAnalysisJobsForTest,
  startBatchAnalysisJob,
  defaultFetchReadme,
  defaultInvokeAi,
} = await import('../../src/services/aiBatchAnalysisService.js');
const supertest = (await import('supertest')).default;

const AUTH_HEADER = ['Bearer', TEST_API_SECRET].join(' ');

function seedData(profileId = 'default'): void {
  conn.runWithProfileDb(profileId, () => {
    const db = conn.getDb();
    db.prepare(`
      INSERT OR REPLACE INTO ai_configs (id, name, api_type, base_url, api_key_encrypted, model, is_active, concurrency)
      VALUES (?, ?, ?, ?, ?, ?, 1, 1)
    `).run('cfg-1', 'Test AI', 'openai', 'https://ai.example.com/v1', encrypt('secret', config.encryptionKey), 'gpt-4o-mini');

    db.prepare(`
      INSERT OR REPLACE INTO repositories (
        id, name, full_name, description, html_url, stargazers_count, language,
        owner_login, owner_avatar_url, topics
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(101, 'demo', 'acme/demo', 'Demo repository', 'https://github.com/acme/demo', 42, 'TypeScript', 'acme', 'https://github.com/acme.png', '[]');
  });
}

async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('Timed out waiting for route condition');
}

describe('Batch AI analysis routes (/api/ai/batch-analysis/*)', () => {
  let app: import('express').Express;

  beforeAll(() => {
    const db = conn.getDb();
    migrations.runMigrations(db);
    seedData('default');
    app = createApp();
  });

  afterEach(() => {
    resetBatchAnalysisJobsForTest();
    proxyRequestMock.mockReset();
  });

  afterAll(() => {
    resetBatchAnalysisJobsForTest();
    conn.closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('requires API_SECRET authentication', async () => {
    const res = await supertest(app).get('/api/ai/batch-analysis/current');
    expect(res.status).toBe(401);
  });

  it('validates start request body and missing AI config', async () => {
    const emptyIds = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [], configId: 'cfg-1' });
    expect(emptyIds.status).toBe(400);

    const missingCfg = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'nonexistent' });
    expect(missingCfg.status).toBe(404);

    const noMatchingRepo = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [999999], configId: 'cfg-1' });
    expect(noMatchingRepo.status).toBe(400);
    expect(noMatchingRepo.body.code).toBe('NO_MATCHING_REPOSITORIES');

    const badKeywords = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({
        repositoryIds: [101],
        configId: 'cfg-1',
        categories: [{ id: 'c1', name: 'CLI', keywords: ['cli', 7], isCustom: true }],
      });
    expect(badKeywords.status).toBe(400);
    expect(badKeywords.body.code).toBe('INVALID_CATEGORY_KEYWORDS');

    const nonArrayKeywords = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({
        repositoryIds: [101],
        configId: 'cfg-1',
        categories: [{ id: 'c1', name: 'CLI', keywords: 'cli', isCustom: true }],
      });
    expect(nonArrayKeywords.status).toBe(400);
    expect(nonArrayKeywords.body.code).toBe('INVALID_CATEGORY_KEYWORDS');
  });

  it('accepts omitted or string-array category keywords when starting batch analysis', async () => {
    proxyRequestMock.mockResolvedValue({
      status: 200,
      headers: {},
      data: {
        choices: [{ message: { content: JSON.stringify({ summary: 'Valid summary', tags: ['CLI'], platforms: ['cli'] }) } }],
      },
    });

    const omittedKeywords = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({
        repositoryIds: [101],
        configId: 'cfg-1',
        categories: [{ id: 'c1', name: 'CLI', isCustom: true }],
      });
    expect(omittedKeywords.status).toBe(202);

    await waitUntil(async () => {
      const cur = await supertest(app).get('/api/ai/batch-analysis/current').set('Authorization', AUTH_HEADER);
      return cur.body?.job?.status === 'completed';
    });

    const validKeywords = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({
        repositoryIds: [101],
        configId: 'cfg-1',
        categories: [{ id: 'c1', name: 'CLI', keywords: ['cli', 'terminal'], isCustom: true }],
      });
    expect(validKeywords.status).toBe(202);

    await waitUntil(async () => {
      const cur = await supertest(app).get('/api/ai/batch-analysis/current').set('Authorization', AUTH_HEADER);
      return cur.body?.job?.status === 'completed';
    });
  });

  it('runs a batch analysis job asynchronously and persists results in SQLite', async () => {
    proxyRequestMock.mockImplementation(async (opts: { url: string }) => {
      if (new URL(opts.url).hostname === 'api.github.com') {
        return {
          status: 200,
          headers: {},
          data: { encoding: 'base64', content: Buffer.from('# Demo').toString('base64') },
        };
      }
      return {
        status: 200,
        headers: {},
        data: {
          choices: [{
            message: {
              content: JSON.stringify({
                summary: '后端后台分析结果',
                tags: ['工具'],
                platforms: ['web'],
              }),
            },
          }],
        },
      };
    });

    const startRes = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({
        repositoryIds: [101],
        configId: 'cfg-1',
        scope: 'all',
        language: 'zh',
      });

    expect(startRes.status).toBe(202);
    expect(startRes.body.job.total).toBe(1);

    await waitUntil(async () => {
      const cur = await supertest(app)
        .get('/api/ai/batch-analysis/current')
        .set('Authorization', AUTH_HEADER);
      return cur.body?.job?.status === 'completed';
    });

    const row = conn.getDb()
      .prepare('SELECT ai_summary, analysis_failed FROM repositories WHERE id = 101')
      .get() as Record<string, unknown>;
    expect(row.ai_summary).toBe('后端后台分析结果');
    expect(row.analysis_failed).toBe(0);
  });

  it('returns 409 when a job is already active and supports pause/resume/stop controls', async () => {
    proxyRequestMock.mockImplementation(async (opts: { url: string; signal?: AbortSignal }) => {
      if (new URL(opts.url).hostname === 'api.github.com') {
        return { status: 404, headers: {}, data: {} };
      }
      return await new Promise((_resolve, reject) => {
        opts.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    });

    const startRes = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1' });
    expect(startRes.status).toBe(202);
    const jobId = startRes.body.job.jobId as string;

    const conflictRes = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1' });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('BATCH_ANALYSIS_ALREADY_RUNNING');

    const pauseRes = await supertest(app)
      .post(`/api/ai/batch-analysis/${jobId}/pause`)
      .set('Authorization', AUTH_HEADER);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.job.status).toBe('paused');

    const resumeRes = await supertest(app)
      .post(`/api/ai/batch-analysis/${jobId}/resume`)
      .set('Authorization', AUTH_HEADER);
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.job.status).toBe('running');

    const stopRes = await supertest(app)
      .post(`/api/ai/batch-analysis/${jobId}/stop`)
      .set('Authorization', AUTH_HEADER);
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.job.status).toBe('stopped');

    const missingStop = await supertest(app)
      .post('/api/ai/batch-analysis/unknown-id/stop')
      .set('Authorization', AUTH_HEADER);
    expect(missingStop.status).toBe(404);
  });

  it('distinguishes upstream HTTP 499 from local aborted cancellation in proxy responses', async () => {
    const controller = new AbortController();
    proxyRequestMock.mockResolvedValueOnce({ status: 499, headers: {}, data: { error: 'Client closed request' } });

    await expect(defaultInvokeAi(
      {
        id: 'cfg-1',
        name: 'Test',
        apiType: 'openai',
        baseUrl: 'https://ai.example.com/v1',
        apiKey: 'secret',
        model: 'gpt-4o-mini',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    )).rejects.toThrow('AI API error: HTTP 499');

    proxyRequestMock.mockResolvedValueOnce({ status: 499, headers: {}, data: {}, aborted: true });
    await expect(defaultInvokeAi(
      {
        id: 'cfg-1',
        name: 'Test',
        apiType: 'openai',
        baseUrl: 'https://ai.example.com/v1',
        apiKey: 'secret',
        model: 'gpt-4o-mini',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    )).rejects.toMatchObject({ name: 'AbortError' });

    proxyRequestMock.mockResolvedValueOnce({ status: 499, headers: {}, data: {}, aborted: true });
    await expect(defaultFetchReadme(
      {
        id: 101,
        name: 'demo',
        full_name: 'acme/demo',
        description: null,
        language: null,
        stargazers_count: 1,
        created_at: null,
        updated_at: null,
        pushed_at: null,
        topics: [],
        ai_summary: null,
        custom_category: null,
        category_locked: false,
        license: null,
      },
      null,
      null,
      controller.signal,
    )).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('injects reasoning for openai-compatible, openai, and openai-responses when non-empty and omits when empty', async () => {
    const controller = new AbortController();
    proxyRequestMock.mockResolvedValue({
      status: 200,
      headers: {},
      data: { choices: [{ message: { content: '{"summary":"ok","tags":[],"platforms":[]}' } }], output_text: '{"summary":"ok","tags":[],"platforms":[]}' },
    });

    await defaultInvokeAi(
      {
        id: 'cfg-compat',
        name: 'Compat',
        apiType: 'openai-compatible',
        baseUrl: 'https://compat.example.com/v1',
        apiKey: 'secret',
        model: 'qwen3-32b',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: 'high',
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    );
    expect(proxyRequestMock.mock.calls[0][0].body.reasoning).toEqual({ effort: 'high' });

    await defaultInvokeAi(
      {
        id: 'cfg-compat-empty',
        name: 'Compat Empty',
        apiType: 'openai-compatible',
        baseUrl: 'https://compat.example.com/v1',
        apiKey: 'secret',
        model: 'qwen3-32b',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    );
    expect(proxyRequestMock.mock.calls[1][0].body).not.toHaveProperty('reasoning');

    await defaultInvokeAi(
      {
        id: 'cfg-openai',
        name: 'OpenAI',
        apiType: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'secret',
        model: 'gpt-5',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: 'medium',
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    );
    expect(proxyRequestMock.mock.calls[2][0].body.reasoning).toEqual({ effort: 'medium' });

    await defaultInvokeAi(
      {
        id: 'cfg-resp',
        name: 'Responses',
        apiType: 'openai-responses',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'secret',
        model: 'gpt-5',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: 'low',
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    );
    expect(proxyRequestMock.mock.calls[3][0].body.reasoning).toEqual({ effort: 'low' });
  });

  it('uses max_completion_tokens and omits temperature for gpt-5 chat completions while keeping max_tokens for gpt-4o', async () => {
    const controller = new AbortController();
    proxyRequestMock.mockResolvedValue({
      status: 200,
      headers: {},
      data: { choices: [{ message: { content: '{"summary":"ok","tags":[],"platforms":[]}' } }] },
    });

    await defaultInvokeAi(
      {
        id: 'cfg-gpt5',
        name: 'OpenAI GPT-5',
        apiType: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'secret',
        model: 'gpt-5',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.3, maxTokens: 2048 },
      null,
      controller.signal,
    );
    const gpt5Body = proxyRequestMock.mock.calls[0][0].body as Record<string, unknown>;
    expect(gpt5Body.max_completion_tokens).toBe(2048);
    expect(gpt5Body).not.toHaveProperty('max_tokens');
    expect(gpt5Body).not.toHaveProperty('temperature');

    await defaultInvokeAi(
      {
        id: 'cfg-gpt5-compat',
        name: 'Compat GPT-5 Mini',
        apiType: 'openai-compatible',
        baseUrl: 'https://compat.example.com/v1',
        apiKey: 'secret',
        model: 'gpt-5-mini',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.3, maxTokens: 1024 },
      null,
      controller.signal,
    );
    const gpt5CompatBody = proxyRequestMock.mock.calls[1][0].body as Record<string, unknown>;
    expect(gpt5CompatBody.max_completion_tokens).toBe(1024);
    expect(gpt5CompatBody).not.toHaveProperty('max_tokens');
    expect(gpt5CompatBody).not.toHaveProperty('temperature');

    await defaultInvokeAi(
      {
        id: 'cfg-gpt4o',
        name: 'OpenAI GPT-4o',
        apiType: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'secret',
        model: 'gpt-4o',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.3, maxTokens: 4096 },
      null,
      controller.signal,
    );
    const gpt4oBody = proxyRequestMock.mock.calls[2][0].body as Record<string, unknown>;
    expect(gpt4oBody.max_tokens).toBe(4096);
    expect(gpt4oBody.temperature).toBe(0.3);
    expect(gpt4oBody).not.toHaveProperty('max_completion_tokens');
  });

  it('never leaks raw upstream HTTP 200 or non-2xx error text into thrown errors, lastError, or /current', async () => {
    const controller = new AbortController();
    const leakedSecret = 'secret-embedded-provider-key-xyz987';

    // HTTP 200 with non-rate-limit error payload containing secret
    proxyRequestMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { error: { message: `Invalid key ${leakedSecret} for upstream`, code: 'invalid_api_key' } },
    });
    await expect(defaultInvokeAi(
      {
        id: 'cfg-1',
        name: 'Test',
        apiType: 'openai',
        baseUrl: 'https://ai.example.com/v1',
        apiKey: 'secret',
        model: 'gpt-4o-mini',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    )).rejects.toSatisfy((err: Error) => !err.message.includes(leakedSecret));

    // HTTP 200 with rate-limit error payload containing secret preserves UpstreamRateLimitError without leaking secret
    proxyRequestMock.mockResolvedValueOnce({
      status: 200,
      headers: {},
      data: { error: { message: `Rate limit exceeded for ${leakedSecret}`, type: 'rate_limit_error', code: 'rate_limit_exceeded' } },
    });
    await expect(defaultInvokeAi(
      {
        id: 'cfg-1',
        name: 'Test',
        apiType: 'openai',
        baseUrl: 'https://ai.example.com/v1',
        apiKey: 'secret',
        model: 'gpt-4o-mini',
        useCustomPrompt: false,
        concurrency: 1,
        reasoningEffort: null,
      },
      { system: 's', user: 'u', temperature: 0.2, maxTokens: 100 },
      null,
      controller.signal,
    )).rejects.toSatisfy((err: Error) => err.name === 'UpstreamRateLimitError' && !err.message.includes(leakedSecret));

    // End-to-end route check: /current lastError must not contain raw upstream secret
    proxyRequestMock.mockImplementation(async (opts: { url: string }) => {
      if (new URL(opts.url).hostname === 'api.github.com') {
        return { status: 404, headers: {}, data: {} };
      }
      return {
        status: 200,
        headers: {},
        data: { error: { message: `Upstream failure with ${leakedSecret}`, code: 'bad_gateway' } },
      };
    });

    const job = startBatchAnalysisJob(
      { repositoryIds: [101], configId: 'cfg-1' },
      'default',
      { waitMs: async () => undefined },
    );
    expect(job.status).toBe('running');

    await waitUntil(async () => {
      const cur = await supertest(app).get('/api/ai/batch-analysis/current').set('Authorization', AUTH_HEADER);
      return cur.body?.job?.status === 'completed';
    });

    const cur = await supertest(app).get('/api/ai/batch-analysis/current').set('Authorization', AUTH_HEADER);
    expect(cur.body.job.failed).toBe(1);
    expect(cur.body.job.lastError).toBeTruthy();
    expect(cur.body.job.lastError).not.toContain(leakedSecret);

    // Also verify non-2xx error body with embedded secret is not leaked into lastError
    resetBatchAnalysisJobsForTest();
    proxyRequestMock.mockImplementation(async (opts: { url: string }) => {
      if (new URL(opts.url).hostname === 'api.github.com') {
        return { status: 404, headers: {}, data: {} };
      }
      return {
        status: 400,
        headers: {},
        data: { error: { message: `Bad request key=${leakedSecret}` } },
      };
    });

    startBatchAnalysisJob(
      { repositoryIds: [101], configId: 'cfg-1' },
      'default',
      { waitMs: async () => undefined },
    );

    await waitUntil(async () => {
      const nextCur = await supertest(app).get('/api/ai/batch-analysis/current').set('Authorization', AUTH_HEADER);
      return nextCur.body?.job?.status === 'completed';
    });

    const nextCur = await supertest(app).get('/api/ai/batch-analysis/current').set('Authorization', AUTH_HEADER);
    expect(nextCur.body.job.failed).toBe(1);
    expect(nextCur.body.job.lastError).toBe('AI API error: HTTP 400');
    expect(nextCur.body.job.lastError).not.toContain(leakedSecret);
  });

  it('stores and returns trimmed clientRequestId across lifecycle endpoints and validates invalid values', async () => {
    const tooLong = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1', clientRequestId: 'x'.repeat(129) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.code).toBe('INVALID_CLIENT_REQUEST_ID');

    const badType = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1', clientRequestId: 12345 });
    expect(badType.status).toBe(400);
    expect(badType.body.code).toBe('INVALID_CLIENT_REQUEST_ID');

    proxyRequestMock.mockImplementation(async (opts: { url: string; signal?: AbortSignal }) => {
      if (new URL(opts.url).hostname === 'api.github.com') {
        return { status: 404, headers: {}, data: {} };
      }
      return await new Promise((_resolve, reject) => {
        opts.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    });

    const startRes = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1', clientRequestId: '  req-abc-123  ' });
    expect(startRes.status).toBe(202);
    expect(startRes.body.job.clientRequestId).toBe('req-abc-123');
    const jobId = startRes.body.job.jobId as string;

    const currentRes = await supertest(app)
      .get('/api/ai/batch-analysis/current')
      .set('Authorization', AUTH_HEADER);
    expect(currentRes.status).toBe(200);
    expect(currentRes.body.job.clientRequestId).toBe('req-abc-123');

    const pauseRes = await supertest(app)
      .post(`/api/ai/batch-analysis/${jobId}/pause`)
      .set('Authorization', AUTH_HEADER);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.job.clientRequestId).toBe('req-abc-123');

    const resumeRes = await supertest(app)
      .post(`/api/ai/batch-analysis/${jobId}/resume`)
      .set('Authorization', AUTH_HEADER);
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.job.clientRequestId).toBe('req-abc-123');

    const stopRes = await supertest(app)
      .post(`/api/ai/batch-analysis/${jobId}/stop`)
      .set('Authorization', AUTH_HEADER);
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.job.clientRequestId).toBe('req-abc-123');
  });

  it('rejects new batch jobs with 503 during graceful shutdown and stops active jobs before closeDb', async () => {
    proxyRequestMock.mockImplementation(async (opts: { url: string; signal?: AbortSignal }) => {
      if (new URL(opts.url).hostname === 'api.github.com') {
        return { status: 404, headers: {}, data: {} };
      }
      return await new Promise((_resolve, reject) => {
        opts.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    });

    const startRes = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1' });
    expect(startRes.status).toBe(202);

    const exitMock = vi.fn();
    const closeMock = vi.fn((cb: () => void) => cb());
    const shutdown = createShutdownHandler({ close: closeMock }, exitMock);
    shutdown();

    const rejectedRes = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1' });
    expect(rejectedRes.status).toBe(503);
    expect(rejectedRes.body.code).toBe('SERVER_SHUTTING_DOWN');

    await waitUntil(async () => exitMock.mock.calls.length > 0);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(exitMock).toHaveBeenCalledWith(0);

    // Direct shutdown flag helper also gates new jobs
    resetBatchAnalysisJobsForTest();
    beginBatchAnalysisShutdown();
    const directRejected = await supertest(app)
      .post('/api/ai/batch-analysis/start')
      .set('Authorization', AUTH_HEADER)
      .send({ repositoryIds: [101], configId: 'cfg-1' });
    expect(directRejected.status).toBe(503);
    expect(directRejected.body.code).toBe('SERVER_SHUTTING_DOWN');
  });
});
